const express = require('express');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { hasPermission } = require('../middleware/permissions');
const { auditLog } = require('../services/auditLogService');
const {
  hasCoordinates,
  optimizeOrder,
  computeItinerary,
  DEFAULT_AVG_SPEED_KMH,
  DEFAULT_SERVICE_MINUTES,
} = require('../utils/routeOptimizer');

const router = express.Router();
router.use(authenticate);

// Statuts de tickets proposés au planificateur : tout ce qui reste à traiter.
const OPEN_STATUSES = ['NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'];
const ROUTE_STATUSES = ['PLANNED', 'IN_PROGRESS', 'DONE', 'CANCELLED'];
const STOP_STATUSES = ['PENDING', 'DONE', 'SKIPPED'];
const MAX_STOPS = 50;

const TICKET_SELECT = {
  id: true,
  title: true,
  status: true,
  priority: true,
  category: true,
  locationId: true,
  locationName: true,
  createdAt: true,
  slaResolutionDueAt: true,
  requester: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
  assignedTo: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
  team: { select: { id: true, name: true } },
};

// Lecture ouverte à tout utilisateur connecté (la page est déjà filtrée par rôle) ;
// les écritures restent réservées aux rôles terrain et aux gestionnaires de lieux.
async function requirePlannerWrite(req, res, next) {
  const role = req.user?.role;
  if (['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN'].includes(role)) return next();
  if (await hasPermission(req.user, 'locations.manage')) return next();
  return res.status(403).json({ error: 'Accès refusé' });
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function normalizeStart(raw) {
  if (!raw || !hasCoordinates(raw)) return null;
  return {
    latitude: Number(raw.latitude),
    longitude: Number(raw.longitude),
    label: (raw.label || '').trim() || 'Point de départ',
  };
}

function stopLabel(ticket) {
  return ticket.location?.name || ticket.locationName || `Ticket #${ticket.id}`;
}

// Résout les coordonnées d'une liste de tickets : d'abord par locationId, puis par
// correspondance du libellé (les tickets historiques n'ont pas toujours l'id).
async function withLocations(tickets) {
  const ids = [...new Set(tickets.map((ticket) => ticket.locationId).filter(Number.isInteger))];
  const locationsById = ids.length
    ? await prisma.location.findMany({ where: { id: { in: ids } } })
    : [];
  const byId = new Map(locationsById.map((location) => [location.id, location]));

  const names = [...new Set(
    tickets
      .filter((ticket) => !byId.has(ticket.locationId) && ticket.locationName && ticket.locationName !== 'INDÉTERMINÉ')
      .map((ticket) => ticket.locationName)
  )];
  const byName = new Map();
  if (names.length > 0) {
    const named = await prisma.location.findMany({
      where: {
        OR: names.flatMap((name) => [
          { completename: { equals: name, mode: 'insensitive' } },
          { name: { equals: name, mode: 'insensitive' } },
        ]),
      },
    });
    for (const location of named) {
      if (location.completename) byName.set(location.completename.toLowerCase(), location);
      byName.set(location.name.toLowerCase(), location);
    }
  }

  return tickets.map((ticket) => {
    const location = byId.get(ticket.locationId)
      || byName.get((ticket.locationName || '').toLowerCase())
      || null;
    return {
      ...ticket,
      location,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
    };
  });
}

function itineraryFor(orderedTickets, { start, roundTrip, avgSpeedKmh, serviceMinutes }) {
  const points = orderedTickets.map((ticket) => ({
    latitude: Number(ticket.latitude),
    longitude: Number(ticket.longitude),
    title: ticket.title,
    label: stopLabel(ticket),
  }));
  const itinerary = computeItinerary(points, { start, roundTrip, avgSpeedKmh, serviceMinutes });

  // Arrivée cumulée : temps de trajet + temps de service passé sur chaque arrêt. Le
  // temps de service d'un arrêt ne compte qu'une fois l'arrêt atteint (arrivée affichée
  // = trajet seul jusque-là), et s'ajoute avant de partir vers le suivant.
  let elapsedMin = 0;
  const stops = orderedTickets.map((ticket, index) => {
    const incoming = start
      ? itinerary.legs[index]
      : (index > 0 ? itinerary.legs[index - 1] : null);
    const driveMin = incoming?.durationMin ?? 0;
    elapsedMin += driveMin;
    const arrivalMin = elapsedMin;
    elapsedMin += itinerary.serviceMinutes;
    return {
      ...ticket,
      position: index + 1,
      latitude: Number(ticket.latitude),
      longitude: Number(ticket.longitude),
      label: stopLabel(ticket),
      distanceFromPreviousKm: incoming?.distanceKm ?? 0,
      driveMinutesFromPrevious: driveMin,
      arrivalMin: Math.round(arrivalMin),
    };
  });

  return { itinerary, stops };
}

// ── Tickets à planifier (avec coordonnées GPS résolues) ─────────────────────
router.get('/candidates', async (req, res) => {
  const { search, teamId, priority, status } = req.query;
  const where = {
    deletedAt: null,
    status: { in: OPEN_STATUSES },
    // Même périmètre que la liste des tickets : on ne planifie pas un ticket en
    // attente d'approbation ou rejeté par la Hotline.
    approvalStatus: { notIn: ['PENDING', 'REJECTED'] },
  };
  if (status && OPEN_STATUSES.includes(status)) where.status = status;
  if (priority) where.priority = priority;
  if (teamId) where.teamId = Number(teamId);
  if (search && String(search).trim()) {
    const q = String(search).trim();
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { locationName: { contains: q, mode: 'insensitive' } },
    ];
  }

  const [tickets, locations] = await Promise.all([
    prisma.ticket.findMany({
      where,
      take: 400,
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      select: TICKET_SELECT,
    }),
    prisma.location.findMany({
      where: { isActive: true, latitude: { not: null }, longitude: { not: null } },
      select: { id: true, name: true, completename: true, town: true, address: true, latitude: true, longitude: true, isCentral: true },
      orderBy: [{ completename: 'asc' }, { name: 'asc' }],
    }),
  ]);

  const enriched = await withLocations(tickets);
  const withGps = enriched.filter((ticket) => hasCoordinates(ticket));

  res.json({
    tickets: enriched,
    locations,
    stats: {
      total: enriched.length,
      withCoordinates: withGps.length,
      withoutCoordinates: enriched.length - withGps.length,
    },
  });
});

// ── Chauffeurs / techniciens proposés ───────────────────────────────────────
router.get('/drivers', async (req, res) => {
  const drivers = await prisma.user.findMany({
    where: { isActive: true, role: { in: ['TECHNICIAN', 'HOTLINE', 'ADMIN', 'SUPERADMIN'] } },
    select: { id: true, fullName: true, email: true, role: true, avatarUrl: true },
    orderBy: { fullName: 'asc' },
    take: 200,
  });
  res.json(drivers);
});

// ── Optimisation d'un itinéraire (sans persistance) ─────────────────────────
router.post('/optimize', async (req, res) => {
  const ticketIds = [...new Set(
    (Array.isArray(req.body.ticketIds) ? req.body.ticketIds : [])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0)
  )];

  if (ticketIds.length === 0) return res.status(400).json({ error: 'Sélectionnez au moins un ticket' });
  if (ticketIds.length > MAX_STOPS) return res.status(400).json({ error: `Maximum ${MAX_STOPS} arrêts par sortie` });

  const tickets = await prisma.ticket.findMany({
    where: { id: { in: ticketIds }, deletedAt: null },
    select: TICKET_SELECT,
  });
  if (tickets.length === 0) return res.status(400).json({ error: 'Aucun ticket valide sélectionné' });

  const enriched = await withLocations(tickets);
  const missing = enriched.filter((ticket) => !hasCoordinates(ticket));
  if (missing.length > 0) {
    return res.status(400).json({
      error: 'Certains lieux n’ont pas de coordonnées GPS',
      missing: missing.map((ticket) => ({ id: ticket.id, title: ticket.title, locationName: ticket.locationName })),
    });
  }

  const start = normalizeStart(req.body.start);
  const roundTrip = req.body.roundTrip === true;
  const avgSpeedKmh = clampNumber(req.body.avgSpeedKmh, 5, 90, DEFAULT_AVG_SPEED_KMH);
  const serviceMinutes = clampNumber(req.body.serviceMinutes, 0, 240, DEFAULT_SERVICE_MINUTES);

  const points = enriched.map((ticket) => ({ latitude: ticket.latitude, longitude: ticket.longitude }));
  const order = optimizeOrder(points, { start, roundTrip });
  const orderedTickets = order.map((index) => enriched[index]);
  const { itinerary, stops } = itineraryFor(orderedTickets, { start, roundTrip, avgSpeedKmh, serviceMinutes });

  res.json({
    start,
    roundTrip,
    stops,
    legs: itinerary.legs,
    totals: {
      distanceKm: itinerary.totalDistanceKm,
      driveDurationMin: itinerary.driveDurationMin,
      serviceDurationMin: itinerary.serviceDurationMin,
      totalDurationMin: itinerary.totalDurationMin,
    },
    settings: { avgSpeedKmh, serviceMinutes },
  });
});

// ── Liste des sorties enregistrées ──────────────────────────────────────────
router.get('/', async (req, res) => {
  const { status } = req.query;
  const routes = await prisma.routePlan.findMany({
    where: status && ROUTE_STATUSES.includes(status) ? { status } : undefined,
    orderBy: [{ scheduledFor: 'desc' }, { id: 'desc' }],
    include: {
      _count: { select: { stops: true } },
      // Statuts seulement : la liste affiche l'avancement (faits / total) sans
      // transporter la feuille de route complète (chargée au clic).
      stops: { select: { status: true } },
    },
  });
  res.json(routes);
});

// ── Détail d'une sortie (avec statut live des tickets) ──────────────────────
router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Identifiant invalide' });

  const route = await prisma.routePlan.findUnique({
    where: { id },
    include: { stops: { orderBy: { position: 'asc' } } },
  });
  if (!route) return res.status(404).json({ error: 'Sortie introuvable' });

  const ticketIds = route.stops.map((stop) => stop.ticketId);
  const tickets = ticketIds.length
    ? await prisma.ticket.findMany({
        where: { id: { in: ticketIds } },
        select: {
          id: true, status: true, priority: true, requester: { select: { id: true, fullName: true } },
          assignedTo: { select: { id: true, fullName: true } }, team: { select: { id: true, name: true } },
        },
      })
    : [];
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));

  res.json({
    ...route,
    stops: route.stops.map((stop) => ({ ...stop, ticket: byId.get(stop.ticketId) || null })),
  });
});

// ── Enregistrer une sortie ──────────────────────────────────────────────────
router.post('/', requirePlannerWrite, async (req, res) => {
  const title = String(req.body.title || '').trim();
  const scheduledFor = new Date(req.body.scheduledFor);
  const rawStops = Array.isArray(req.body.stops) ? req.body.stops : [];

  if (!title) return res.status(400).json({ error: 'Le titre est obligatoire' });
  if (Number.isNaN(scheduledFor.getTime())) return res.status(400).json({ error: 'Date de sortie invalide' });
  if (rawStops.length === 0) return res.status(400).json({ error: 'Ajoutez au moins un arrêt' });
  if (rawStops.length > MAX_STOPS) return res.status(400).json({ error: `Maximum ${MAX_STOPS} arrêts par sortie` });

  const ticketIds = [...new Set(rawStops.map((stop) => Number(stop.ticketId)).filter(Number.isInteger))];
  const tickets = await prisma.ticket.findMany({
    where: { id: { in: ticketIds }, deletedAt: null },
    select: TICKET_SELECT,
  });
  if (tickets.length !== ticketIds.length) return res.status(400).json({ error: 'Un des tickets sélectionnés n’existe plus' });

  const enriched = await withLocations(tickets);
  const missing = enriched.filter((ticket) => !hasCoordinates(ticket));
  if (missing.length > 0) return res.status(400).json({ error: 'Certains lieux n’ont pas de coordonnées GPS' });

  // L'ordre choisi par l'utilisateur (après optimisation ou réordonnancement manuel)
  // fait foi ; les totaux sont recalculés côté serveur, jamais lus depuis le client.
  const byTicketId = new Map(enriched.map((ticket) => [ticket.id, ticket]));
  // Un ticket ne peut apparaître qu'une fois dans la feuille de route, même si le
  // client envoie un doublon : on conserve la première position envoyée.
  const orderedTickets = [];
  const seenTickets = new Set();
  for (const stop of rawStops) {
    const ticket = byTicketId.get(Number(stop.ticketId));
    if (ticket && !seenTickets.has(ticket.id)) {
      seenTickets.add(ticket.id);
      orderedTickets.push(ticket);
    }
  }
  const notesByTicket = new Map(rawStops.map((stop) => [Number(stop.ticketId), stop.notes ? String(stop.notes).slice(0, 500) : null]));

  const start = normalizeStart(req.body.start);
  const roundTrip = req.body.roundTrip === true;
  const avgSpeedKmh = clampNumber(req.body.avgSpeedKmh, 5, 90, DEFAULT_AVG_SPEED_KMH);
  const serviceMinutes = clampNumber(req.body.serviceMinutes, 0, 240, DEFAULT_SERVICE_MINUTES);
  const { itinerary } = itineraryFor(orderedTickets, { start, roundTrip, avgSpeedKmh, serviceMinutes });

  let driverId = req.body.driverId ? Number(req.body.driverId) : null;
  let driverName = String(req.body.driverName || '').trim() || null;
  if (driverId) {
    const driver = await prisma.user.findUnique({ where: { id: driverId }, select: { fullName: true } }).catch(() => null);
    if (driver?.fullName) driverName = driver.fullName;
    else driverId = null;
  }

  const route = await prisma.routePlan.create({
    data: {
      title,
      scheduledFor,
      status: 'PLANNED',
      driverId,
      driverName,
      startLabel: start?.label || null,
      startLatitude: start?.latitude ?? null,
      startLongitude: start?.longitude ?? null,
      roundTrip,
      totalDistanceKm: itinerary.totalDistanceKm,
      totalDurationMin: itinerary.totalDurationMin,
      notes: req.body.notes ? String(req.body.notes).slice(0, 2000) : null,
      createdById: req.user?.sub || null,
      stops: {
        create: orderedTickets.map((ticket, index) => ({
          ticketId: ticket.id,
          position: index + 1,
          title: ticket.title,
          locationName: stopLabel(ticket),
          address: ticket.location?.address || null,
          latitude: Number(ticket.latitude),
          longitude: Number(ticket.longitude),
          notes: notesByTicket.get(ticket.id) || null,
        })),
      },
    },
    include: { stops: { orderBy: { position: 'asc' } } },
  });

  auditLog('ROUTE_CREATED', {
    actor: req.user,
    targetType: 'RoutePlan',
    targetId: route.id,
    targetLabel: title,
    metadata: { stops: route.stops.length, distanceKm: route.totalDistanceKm, driverName },
  }).catch(() => {});

  res.status(201).json(route);
});

// ── Modifier une sortie (titre, date, chauffeur, statut, arrêts) ────────────
router.patch('/:id', requirePlannerWrite, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Identifiant invalide' });

  const existing = await prisma.routePlan.findUnique({ where: { id }, include: { stops: true } });
  if (!existing) return res.status(404).json({ error: 'Sortie introuvable' });

  const data = {};
  if (req.body.title !== undefined) {
    const title = String(req.body.title).trim();
    if (!title) return res.status(400).json({ error: 'Le titre est obligatoire' });
    data.title = title;
  }
  if (req.body.scheduledFor !== undefined) {
    const date = new Date(req.body.scheduledFor);
    if (Number.isNaN(date.getTime())) return res.status(400).json({ error: 'Date de sortie invalide' });
    data.scheduledFor = date;
  }
  if (req.body.status !== undefined) {
    if (!ROUTE_STATUSES.includes(req.body.status)) return res.status(400).json({ error: 'Statut invalide' });
    data.status = req.body.status;
  }
  if (req.body.notes !== undefined) data.notes = req.body.notes ? String(req.body.notes).slice(0, 2000) : null;

  if (req.body.driverId !== undefined) {
    const driverId = req.body.driverId ? Number(req.body.driverId) : null;
    if (driverId) {
      const driver = await prisma.user.findUnique({ where: { id: driverId }, select: { fullName: true } }).catch(() => null);
      if (!driver) return res.status(400).json({ error: 'Chauffeur introuvable' });
      data.driverId = driverId;
      data.driverName = driver.fullName;
    } else {
      data.driverId = null;
      data.driverName = req.body.driverName ? String(req.body.driverName).trim() : null;
    }
  } else if (req.body.driverName !== undefined) {
    data.driverName = req.body.driverName ? String(req.body.driverName).trim() : null;
  }

  const start = req.body.start !== undefined ? normalizeStart(req.body.start) : (
    existing.startLatitude != null && existing.startLongitude != null
      ? { latitude: existing.startLatitude, longitude: existing.startLongitude, label: existing.startLabel || 'Point de départ' }
      : null
  );
  if (req.body.start !== undefined || req.body.roundTrip !== undefined) {
    data.startLabel = start?.label || null;
    data.startLatitude = start?.latitude ?? null;
    data.startLongitude = start?.longitude ?? null;
    data.roundTrip = req.body.roundTrip !== undefined ? req.body.roundTrip === true : existing.roundTrip;
  }

  let replacementStops = null;
  if (Array.isArray(req.body.stops)) {
    if (req.body.stops.length === 0) return res.status(400).json({ error: 'Ajoutez au moins un arrêt' });
    if (req.body.stops.length > MAX_STOPS) return res.status(400).json({ error: `Maximum ${MAX_STOPS} arrêts par sortie` });

    const ticketIds = [...new Set(req.body.stops.map((stop) => Number(stop.ticketId)).filter(Number.isInteger))];
    const tickets = await prisma.ticket.findMany({ where: { id: { in: ticketIds }, deletedAt: null }, select: TICKET_SELECT });
    if (tickets.length !== ticketIds.length) return res.status(400).json({ error: 'Un des tickets sélectionnés n’existe plus' });

    const enriched = await withLocations(tickets);
    if (enriched.some((ticket) => !hasCoordinates(ticket))) {
      return res.status(400).json({ error: 'Certains lieux n’ont pas de coordonnées GPS' });
    }
    const byTicketId = new Map(enriched.map((ticket) => [ticket.id, ticket]));
    const notesByTicket = new Map(req.body.stops.map((stop) => [Number(stop.ticketId), stop.notes ? String(stop.notes).slice(0, 500) : null]));
    const orderedTickets = [];
    const seenTickets = new Set();
    for (const stop of req.body.stops) {
      const ticket = byTicketId.get(Number(stop.ticketId));
      if (ticket && !seenTickets.has(ticket.id)) {
        seenTickets.add(ticket.id);
        orderedTickets.push(ticket);
      }
    }

    const roundTrip = data.roundTrip !== undefined ? data.roundTrip : existing.roundTrip;
    const avgSpeedKmh = clampNumber(req.body.avgSpeedKmh, 5, 90, DEFAULT_AVG_SPEED_KMH);
    const serviceMinutes = clampNumber(req.body.serviceMinutes, 0, 240, DEFAULT_SERVICE_MINUTES);
    const { itinerary } = itineraryFor(orderedTickets, { start, roundTrip, avgSpeedKmh, serviceMinutes });
    data.totalDistanceKm = itinerary.totalDistanceKm;
    data.totalDurationMin = itinerary.totalDurationMin;

    replacementStops = orderedTickets.map((ticket, index) => ({
      ticketId: ticket.id,
      position: index + 1,
      title: ticket.title,
      locationName: stopLabel(ticket),
      address: ticket.location?.address || null,
      latitude: Number(ticket.latitude),
      longitude: Number(ticket.longitude),
      notes: notesByTicket.get(ticket.id) || null,
    }));
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (replacementStops) {
      await tx.routeStop.deleteMany({ where: { routeId: id } });
      await tx.routeStop.createMany({ data: replacementStops.map((stop) => ({ ...stop, routeId: id })) });
    }
    return tx.routePlan.update({
      where: { id },
      data,
      include: { stops: { orderBy: { position: 'asc' } } },
    });
  });

  auditLog('ROUTE_UPDATED', {
    actor: req.user,
    targetType: 'RoutePlan',
    targetId: id,
    targetLabel: updated.title,
    metadata: { changedFields: Object.keys(data) },
  }).catch(() => {});

  res.json(updated);
});

// ── Marquer un arrêt comme fait / ignoré ────────────────────────────────────
router.patch('/:id/stops/:stopId', requirePlannerWrite, async (req, res) => {
  const id = Number(req.params.id);
  const stopId = Number(req.params.stopId);
  if (!Number.isInteger(id) || !Number.isInteger(stopId)) return res.status(400).json({ error: 'Identifiant invalide' });
  if (!STOP_STATUSES.includes(req.body.status)) return res.status(400).json({ error: 'Statut d’arrêt invalide' });

  const stop = await prisma.routeStop.findFirst({ where: { id: stopId, routeId: id } });
  if (!stop) return res.status(404).json({ error: 'Arrêt introuvable' });

  const updated = await prisma.routeStop.update({
    where: { id: stopId },
    data: {
      status: req.body.status,
      completedAt: req.body.status === 'DONE' ? new Date() : null,
      ...(req.body.notes !== undefined ? { notes: req.body.notes ? String(req.body.notes).slice(0, 500) : null } : {}),
    },
  });
  res.json(updated);
});

// ── Supprimer une sortie ────────────────────────────────────────────────────
router.delete('/:id', requirePlannerWrite, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Identifiant invalide' });

  const existing = await prisma.routePlan.findUnique({ where: { id }, select: { id: true, title: true } });
  if (!existing) return res.status(404).json({ error: 'Sortie introuvable' });

  await prisma.routePlan.delete({ where: { id } });
  auditLog('ROUTE_DELETED', {
    actor: req.user,
    targetType: 'RoutePlan',
    targetId: id,
    targetLabel: existing.title,
  }).catch(() => {});
  res.json({ ok: true });
});

module.exports = router;
