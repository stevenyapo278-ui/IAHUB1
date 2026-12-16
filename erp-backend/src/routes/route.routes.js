const express = require('express');
const { Prisma } = require('@prisma/client');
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
const { resolveRouting, computeRoadRoute } = require('../services/routingService');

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

// Configuration d'itinéraire stockée (fournisseur + clé). Tolère l'absence de
// table/modèle (tests) en retombant sur OSRM sans clé.
async function getRoutingConfig() {
  try {
    const settings = await prisma.systemSettings?.findUnique?.({ where: { id: 1 } });
    return resolveRouting(settings || {});
  } catch {
    return resolveRouting({});
  }
}

function parseDepartAt(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Construit la séquence de points réellement parcourue (départ éventuel + arrêts
// + retour éventuel au point de départ), dans l'ordre où computeItinerary produit
// ses tronçons : sert au calcul routier réel.
function routeSequence(points, { start, roundTrip }) {
  const sequence = hasCoordinates(start)
    ? [{ latitude: start.latitude, longitude: start.longitude }, ...points]
    : [...points];
  if (roundTrip && sequence.length > 1) sequence.push(sequence[0]);
  return sequence;
}

// Itinéraire d'une sortie : essaie d'abord un vrai itinéraire routier (routes,
// trafic à l'heure de départ si le fournisseur le permet), puis retombe sur
// l'estimation à vol d'oiseau si le service ne répond pas.
async function itineraryFor(orderedTickets, { start, roundTrip, avgSpeedKmh, serviceMinutes, departAt = null }) {
  const points = orderedTickets.map((ticket) => ({
    latitude: Number(ticket.latitude),
    longitude: Number(ticket.longitude),
    title: ticket.title,
    label: stopLabel(ticket),
  }));
  const itinerary = computeItinerary(points, { start, roundTrip, avgSpeedKmh, serviceMinutes });

  let geometry = null;
  let routing = {
    provider: 'haversine', label: 'Estimation à vol d\'oiseau', traffic: false, trafficIncluded: false,
    trafficDelayMin: 0, fallback: true,
  };

  if (itinerary.legs.length > 0) {
    const config = await getRoutingConfig();
    const sequence = routeSequence(points, { start, roundTrip });
    let road = await computeRoadRoute(sequence, { config, departAt });
    // Une réponse incohérente (nombre de tronçons différent) est ignorée.
    if (road && road.legs.length !== itinerary.legs.length) road = null;

    if (road) {
      itinerary.legs = itinerary.legs.map((leg, index) => ({
        ...leg,
        distanceKm: road.legs[index].distanceKm,
        durationMin: road.legs[index].durationMin,
        trafficDelayMin: road.legs[index].trafficDelayMin || 0,
      }));
      const totalDistanceKm = itinerary.legs.reduce((sum, leg) => sum + leg.distanceKm, 0);
      const driveDurationMin = itinerary.legs.reduce((sum, leg) => sum + leg.durationMin, 0);
      itinerary.totalDistanceKm = Math.round(totalDistanceKm * 10) / 10;
      itinerary.driveDurationMin = driveDurationMin;
      itinerary.totalDurationMin = driveDurationMin + itinerary.serviceDurationMin;
      geometry = road.geometry?.length > 1 ? road.geometry : null;
      routing = {
        provider: road.provider,
        label: road.trafficIncluded ? 'Itinéraire réel avec trafic' : 'Itinéraire routier réel',
        traffic: road.trafficIncluded,
        trafficIncluded: road.trafficIncluded,
        trafficDelayMin: road.trafficDelayMin || 0,
        fallback: false,
      };
    } else {
      routing = { ...routing, configuredProvider: config.provider };
    }
  }

  // Arrivée cumulée : temps de trajet + temps de service passé sur chaque arrêt. Le
  // temps de service d'un arrêt ne compte qu'une fois l'arrêt atteint (arrivée affichée
  // = trajet seul jusque-là), et s'ajoute avant de partir vers le suivant.
  let elapsedMin = 0;
  const stops = orderedTickets.map((ticket, index) => {
    const incoming = hasCoordinates(start)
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

  return { itinerary, stops, geometry, routing };
}

const PRIORITY_ORDER = ['P1', 'P2', 'P3', 'P4'];

// Ordre de visite : optimisation classique (distance) ou, si demandé, groupes par
// priorité (P1 d'abord, puis P2, P3, P4) optimisés chacun depuis le dernier arrêt
// du groupe précédent.Sans départ imposé, chaque groupe choisit son meilleur départ.
function optimizeTicketOrder(tickets, { start, roundTrip, priorityFirst }) {
  if (!priorityFirst) {
    const points = tickets.map((ticket) => ({ latitude: ticket.latitude, longitude: ticket.longitude }));
    return optimizeOrder(points, { start, roundTrip });
  }

  const indices = [];
  let cursor = start;
  for (const priority of PRIORITY_ORDER) {
    const group = tickets
      .map((ticket, index) => ({ ticket, index }))
      .filter(({ ticket }) => (ticket.priority || 'P4') === priority);
    if (group.length === 0) continue;
    const points = group.map(({ ticket }) => ({ latitude: ticket.latitude, longitude: ticket.longitude }));
    const localOrder = optimizeOrder(points, { start: cursor, roundTrip: false });
    for (const localIndex of localOrder) {
      indices.push(group[localIndex].index);
      cursor = {
        latitude: points[localIndex].latitude,
        longitude: points[localIndex].longitude,
        label: 'Départ',
      };
    }
  }
  return indices;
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

  // Nombre de tickets ouverts à planifier par lieu : affiché sur la carte des lieux.
  const ticketCountByLocation = new Map();
  for (const ticket of enriched) {
    const locationId = ticket.location?.id ?? ticket.locationId;
    if (Number.isInteger(locationId)) {
      ticketCountByLocation.set(locationId, (ticketCountByLocation.get(locationId) || 0) + 1);
    }
  }

  res.json({
    tickets: enriched,
    locations: locations.map((location) => ({
      ...location,
      ticketCount: ticketCountByLocation.get(location.id) || 0,
    })),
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

// ── Calcul d'un plan d'itinéraire (sans persistance) ─────────────────────
// `fixOrder` = true → l'ordre envoyé par le client est conservé (prévisualisation
// après un déplacement manuel) ; sinon l'ordre est optimisé (distance ou priorités).
async function buildPlan(body, { fixOrder = false } = {}) {
  const ticketIds = [...new Set(
    (Array.isArray(body.ticketIds) ? body.ticketIds : [])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0)
  )];

  if (ticketIds.length === 0) return { status: 400, error: 'Sélectionnez au moins un ticket' };
  if (ticketIds.length > MAX_STOPS) return { status: 400, error: `Maximum ${MAX_STOPS} arrêts par sortie` };

  const tickets = await prisma.ticket.findMany({
    where: { id: { in: ticketIds }, deletedAt: null },
    select: TICKET_SELECT,
  });
  if (tickets.length === 0) return { status: 400, error: 'Aucun ticket valide sélectionné' };

  const enriched = await withLocations(tickets);
  const missing = enriched.filter((ticket) => !hasCoordinates(ticket));
  if (missing.length > 0) {
    return {
      status: 400,
      error: 'Certains lieux n’ont pas de coordonnées GPS',
      missing: missing.map((ticket) => ({ id: ticket.id, title: ticket.title, locationName: ticket.locationName })),
    };
  }

  // Ordre d'entrée = ordre des identifiants reçus (findMany ne garantit pas l'ordre).
  const byTicketId = new Map(enriched.map((ticket) => [ticket.id, ticket]));
  const orderedInput = ticketIds.map((id) => byTicketId.get(id)).filter(Boolean);

  const start = normalizeStart(body.start);
  const roundTrip = body.roundTrip === true;
  const priorityFirst = body.priorityFirst === true;
  const avgSpeedKmh = clampNumber(body.avgSpeedKmh, 5, 90, DEFAULT_AVG_SPEED_KMH);
  const serviceMinutes = clampNumber(body.serviceMinutes, 0, 240, DEFAULT_SERVICE_MINUTES);
  const departAt = parseDepartAt(body.departAt);

  let orderedTickets = orderedInput;
  if (!fixOrder) {
    const order = optimizeTicketOrder(orderedInput, { start, roundTrip, priorityFirst });
    orderedTickets = order.map((index) => orderedInput[index]);
  }
  const { itinerary, stops, geometry, routing } = await itineraryFor(orderedTickets, {
    start, roundTrip, avgSpeedKmh, serviceMinutes, departAt,
  });

  return {
    status: 200,
    payload: {
      start,
      roundTrip,
      departAt: departAt ? departAt.toISOString() : null,
      stops,
      legs: itinerary.legs,
      geometry,
      routing,
      totals: {
        distanceKm: itinerary.totalDistanceKm,
        driveDurationMin: itinerary.driveDurationMin,
        serviceDurationMin: itinerary.serviceDurationMin,
        totalDurationMin: itinerary.totalDurationMin,
      },
      settings: { avgSpeedKmh, serviceMinutes },
    },
  };
}

async function sendPlan(res, body, options) {
  const result = await buildPlan(body, options);
  if (result.status !== 200) {
    const { status, ...rest } = result;
    return res.status(status).json(rest);
  }
  return res.json(result.payload);
}

// Optimisation d'un itinéraire (sans persistance).
router.post('/optimize', async (req, res) => sendPlan(res, req.body));

// Prévisualisation d'un itinéraire dans l'ordre exact fourni (déplacement manuel).
router.post('/preview', async (req, res) => sendPlan(res, req.body, { fixOrder: true }));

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

  // Heure d'arrivée estimée des arrêts restants : recalculée à chaque lecture
  // (trafic actuel si la sortie est en cours, sinon trafic prévu à l'heure
  // planifiée), en repartant du dernier arrêt fait ou du point de départ.
  let eta = null;
  const pendingStops = route.stops.filter((stop) => stop.status === 'PENDING');
  if (pendingStops.length > 0 && !['DONE', 'CANCELLED'].includes(route.status)) {
    const doneStops = route.stops.filter((stop) => stop.status === 'DONE');
    const lastDone = doneStops.length > 0 ? doneStops[doneStops.length - 1] : null;
    const etaStart = lastDone
      ? { latitude: lastDone.latitude, longitude: lastDone.longitude, label: lastDone.locationName || lastDone.title }
      : (route.startLatitude != null && route.startLongitude != null
        ? { latitude: route.startLatitude, longitude: route.startLongitude, label: route.startLabel || 'Point de départ' }
        : null);
    const reference = route.status === 'IN_PROGRESS' ? new Date() : route.scheduledFor;
    try {
      const computed = await itineraryFor(pendingStops, {
        start: etaStart,
        roundTrip: false,
        avgSpeedKmh: route.avgSpeedKmh || DEFAULT_AVG_SPEED_KMH,
        serviceMinutes: route.serviceMinutes ?? DEFAULT_SERVICE_MINUTES,
        departAt: reference,
      });
      eta = {
        reference: reference.toISOString(),
        routing: computed.routing,
        totals: {
          distanceKm: computed.itinerary.totalDistanceKm,
          driveDurationMin: computed.itinerary.driveDurationMin,
          totalDurationMin: computed.itinerary.totalDurationMin,
        },
        stops: computed.stops.map((stop) => ({
          id: stop.id,
          arrivalMin: stop.arrivalMin,
          driveMinutesFromPrevious: stop.driveMinutesFromPrevious,
          distanceFromPreviousKm: stop.distanceFromPreviousKm,
        })),
      };
    } catch (err) {
      console.error(`[routes] Estimation ETA de la sortie ${id} échouée:`, err.message);
    }
  }

  res.json({
    ...route,
    stops: route.stops.map((stop) => ({ ...stop, ticket: byId.get(stop.ticketId) || null })),
    eta,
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
  const { itinerary, geometry, routing } = await itineraryFor(orderedTickets, {
    start, roundTrip, avgSpeedKmh, serviceMinutes, departAt: scheduledFor,
  });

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
      avgSpeedKmh,
      serviceMinutes,
      routingProvider: routing.provider,
      trafficDelayMin: routing.trafficDelayMin || 0,
      ...(geometry ? { geometry } : {}),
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
    const departAt = data.scheduledFor || existing.scheduledFor || null;
    const { itinerary, geometry, routing } = await itineraryFor(orderedTickets, {
      start, roundTrip, avgSpeedKmh, serviceMinutes, departAt,
    });
    data.totalDistanceKm = itinerary.totalDistanceKm;
    data.totalDurationMin = itinerary.totalDurationMin;
    data.avgSpeedKmh = avgSpeedKmh;
    data.serviceMinutes = serviceMinutes;
    data.routingProvider = routing.provider;
    data.trafficDelayMin = routing.trafficDelayMin || 0;
    data.geometry = geometry || Prisma.DbNull;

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

// ── Ré-optimiser la suite d'une sortie en cours ─────────────────────────────
// Les arrêts déjà faits/ignorés gardent leur place ; les arrêts restants (PENDING)
// sont réordonnés depuis le dernier arrêt fait (ou le point de départ), avec le
// même calcul routier réel (et le trafic à l'heure prévue).
router.post('/:id/reoptimize', requirePlannerWrite, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Identifiant invalide' });

  const route = await prisma.routePlan.findUnique({
    where: { id },
    include: { stops: { orderBy: { position: 'asc' } } },
  });
  if (!route) return res.status(404).json({ error: 'Sortie introuvable' });
  if (['DONE', 'CANCELLED'].includes(route.status)) {
    return res.status(400).json({ error: 'Cette sortie est déjà terminée ou annulée' });
  }

  const fixedStops = route.stops.filter((stop) => stop.status !== 'PENDING');
  const pendingStops = route.stops.filter((stop) => stop.status === 'PENDING');
  if (pendingStops.length < 2) {
    return res.status(400).json({ error: 'Il faut au moins deux arrêts restants à réordonner' });
  }

  const doneStops = fixedStops.filter((stop) => stop.status === 'DONE');
  const lastDone = doneStops.length > 0 ? doneStops[doneStops.length - 1] : null;
  const remainingStart = lastDone
    ? { latitude: lastDone.latitude, longitude: lastDone.longitude, label: lastDone.locationName || lastDone.title }
    : (route.startLatitude != null && route.startLongitude != null
      ? { latitude: route.startLatitude, longitude: route.startLongitude, label: route.startLabel || 'Point de départ' }
      : null);

  const priorityFirst = req.body?.priorityFirst === true;
  const order = optimizeTicketOrder(pendingStops, { start: remainingStart, roundTrip: false, priorityFirst });
  const orderedPending = order.map((index) => pendingStops[index]);
  const newOrder = [...fixedStops, ...orderedPending];

  const routeStart = route.startLatitude != null && route.startLongitude != null
    ? { latitude: route.startLatitude, longitude: route.startLongitude, label: route.startLabel || 'Point de départ' }
    : null;
  const { itinerary, geometry, routing } = await itineraryFor(newOrder, {
    start: routeStart,
    roundTrip: route.roundTrip,
    avgSpeedKmh: route.avgSpeedKmh || DEFAULT_AVG_SPEED_KMH,
    serviceMinutes: route.serviceMinutes ?? DEFAULT_SERVICE_MINUTES,
    departAt: route.status === 'IN_PROGRESS' ? new Date() : route.scheduledFor,
  });

  const updated = await prisma.$transaction(async (tx) => {
    for (let index = 0; index < newOrder.length; index += 1) {
      await tx.routeStop.update({
        where: { id: newOrder[index].id },
        data: { position: index + 1 },
      });
    }
    return tx.routePlan.update({
      where: { id },
      data: {
        totalDistanceKm: itinerary.totalDistanceKm,
        totalDurationMin: itinerary.totalDurationMin,
        routingProvider: routing.provider,
        trafficDelayMin: routing.trafficDelayMin || 0,
        geometry: geometry || Prisma.DbNull,
      },
      include: { stops: { orderBy: { position: 'asc' } } },
    });
  });

  auditLog('ROUTE_REOPTIMIZED', {
    actor: req.user,
    targetType: 'RoutePlan',
    targetId: id,
    targetLabel: updated.title,
    metadata: { pendingStops: pendingStops.length, priorityFirst, provider: routing.provider },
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
