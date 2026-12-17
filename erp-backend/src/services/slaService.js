const prisma = require('../prismaClient');
const { logEvent } = require('./ticketEvent');
const { emitSlaBreach } = require('../utils/socket');
const { sendSlaBreachEmail } = require('./emailSender');
const { runEscalationMonitor } = require('./escalationService');

// Seuils SLA par défaut (en heures), appliqués si SystemSettings.slaHours est vide ou partiel.
// Un seul seuil de réponse et un seul seuil de résolution par priorité. Le mode simple
// compte en heures calendaires ; le mode avancé (slaAdvancedConfig.enabled) ne compte
// que les heures ouvrées.
const DEFAULT_SLA_HOURS = {
  P1: { response: 1, resolution: 4 },
  P2: { response: 2, resolution: 8 },
  P3: { response: 4, resolution: 24 },
  P4: { response: 8, resolution: 72 },
};

// Configuration par défaut du moteur avancé : lundi-vendredi, 08:00-17:00, Abidjan (UTC+0).
// Le mode avancé est désactivé par défaut : aucune régression pour les installations existantes.
const DEFAULT_SLA_ADVANCED_CONFIG = {
  enabled: false,
  timezone: 'Africa/Abidjan',
  businessDays: [1, 2, 3, 4, 5], // 0 = dimanche … 6 = samedi
  startTime: '08:00',
  endTime: '17:00',
  // Horaires spécifiques par jour (optionnel) : { "1": { startTime: "08:00", endTime: "17:00" } }.
  // Un jour sans entrée utilise la plage globale startTime/endTime.
  daySchedules: {},
  holidays: [], // dates locales "YYYY-MM-DD"
};

const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HOLIDAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const ACTIVE_STATUSES = ['NEW', 'OPEN', 'PLANNED', 'PENDING'];
const CLOSED_STATUSES = ['SOLVED', 'CLOSED'];

// Fusionne la config stockée (JSON) avec les valeurs par défaut : un champ absent d'une priorité
// retombe sur le défaut, une priorité absente de la config garde ses valeurs par défaut.
function parseSlaHours(raw) {
  const merged = JSON.parse(JSON.stringify(DEFAULT_SLA_HOURS));
  if (!raw || typeof raw !== 'object') return merged;
  for (const priority of Object.keys(DEFAULT_SLA_HOURS)) {
    const entry = raw[priority];
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.response === 'number' && entry.response >= 0) merged[priority].response = entry.response;
    if (typeof entry.resolution === 'number' && entry.resolution >= 0) merged[priority].resolution = entry.resolution;
  }
  return merged;
}

function addHours(date, hours) {
  return new Date(date.getTime() + hours * 3600 * 1000);
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function parseTimeOfDay(value, fallback) {
  const match = TIME_OF_DAY_RE.exec(String(value || ''));
  if (!match) return fallback;
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

// Fusionne/normalise la configuration du moteur avancé. Toute valeur invalide retombe
// sur le défaut, ce qui évite qu'un réglage corrompu bloque le calcul des échéances.
function parseSlaAdvanced(raw) {
  const base = DEFAULT_SLA_ADVANCED_CONFIG;
  const result = {
    enabled: base.enabled,
    timezone: base.timezone,
    businessDays: [...base.businessDays],
    startTime: base.startTime,
    endTime: base.endTime,
    daySchedules: {},
    holidays: [],
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;

  if (typeof raw.enabled === 'boolean') result.enabled = raw.enabled;
  if (isValidTimeZone(raw.timezone)) result.timezone = raw.timezone;

  if (Array.isArray(raw.businessDays)) {
    const days = [...new Set(
      raw.businessDays
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    )].sort((a, b) => a - b);
    if (days.length > 0) result.businessDays = days;
  }

  if (TIME_OF_DAY_RE.test(String(raw.startTime || ''))) result.startTime = raw.startTime;
  if (TIME_OF_DAY_RE.test(String(raw.endTime || ''))) result.endTime = raw.endTime;

  if (raw.daySchedules && typeof raw.daySchedules === 'object' && !Array.isArray(raw.daySchedules)) {
    const schedules = {};
    for (const [key, value] of Object.entries(raw.daySchedules)) {
      const day = Number(key);
      if (!Number.isInteger(day) || day < 0 || day > 6) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      if (!TIME_OF_DAY_RE.test(String(value.startTime || ''))) continue;
      if (!TIME_OF_DAY_RE.test(String(value.endTime || ''))) continue;
      const start = parseTimeOfDay(value.startTime, null);
      const end = parseTimeOfDay(value.endTime, null);
      if (!start || !end || start.hours * 60 + start.minutes >= end.hours * 60 + end.minutes) continue;
      schedules[String(day)] = { startTime: value.startTime, endTime: value.endTime };
    }
    result.daySchedules = schedules;
  }

  if (Array.isArray(raw.holidays)) {
    result.holidays = [...new Set(
      raw.holidays
        .map((d) => String(d || '').trim())
        .filter((d) => HOLIDAY_RE.test(d))
    )].sort();
  }

  // Une plage vide ou inversée revient aux horaires par défaut (pas de plage 24 h implicite).
  const start = parseTimeOfDay(result.startTime, { hours: 8, minutes: 0 });
  const end = parseTimeOfDay(result.endTime, { hours: 17, minutes: 0 });
  if (start.hours * 60 + start.minutes >= end.hours * 60 + end.minutes) {
    result.startTime = base.startTime;
    result.endTime = base.endTime;
  }

  return result;
}

// ── Conversions de fuseau horaire (sans dépendance externe) ──────────────────
// Retourne les composantes « heure locale » d'un instant dans le fuseau demandé.
function getZonedParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    year,
    month,
    day,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

// Décalage (ms) entre l'heure locale du fuseau et UTC à cet instant.
function timeZoneOffsetMs(date, timeZone) {
  const parts = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - (date.getTime() - date.getMilliseconds());
}

// Convertit une heure murale (année/mois/jour/heure/minute dans le fuseau) en instant UTC.
function zonedTimeToUtc(year, month, day, hour, minute, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let offset = timeZoneOffsetMs(new Date(wall), timeZone);
  let timestamp = wall - offset;
  // Deuxième passe : couvre les transitions d'heure d'été où le décalage change.
  const refined = timeZoneOffsetMs(new Date(timestamp), timeZone);
  if (refined !== offset) timestamp = wall - refined;
  return new Date(timestamp);
}

function startOfNextLocalDay(parts, timeZone) {
  return zonedTimeToUtc(parts.year, parts.month, parts.day + 1, 0, 0, timeZone);
}

function formatHolidayKey(parts) {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

// Ajoute `hours` heures ouvrées à `start`, en sautant les périodes fermées.
// Fonction pure et testable. `config` = config brute ou normalisée.
function computeBusinessDeadline(start, hours, config) {
  const cfg = parseSlaAdvanced(config);
  const from = start instanceof Date ? start : new Date(start);
  if (!(hours > 0)) return null;
  if (!cfg.enabled) return addHours(from, hours);

  const defaultOpen = parseTimeOfDay(cfg.startTime, { hours: 8, minutes: 0 });
  const defaultClose = parseTimeOfDay(cfg.endTime, { hours: 17, minutes: 0 });
  const businessDays = new Set(cfg.businessDays);
  const holidays = new Set(cfg.holidays);

  let remainingMs = hours * 3600 * 1000;
  let cursor = new Date(from);

  // Garde-fou : 10 ans de jours ouvrables, largement au-delà de tout seuil réaliste.
  for (let guard = 0; guard < 3660 && remainingMs > 0; guard += 1) {
    const parts = getZonedParts(cursor, cfg.timezone);
    // Horaires propres au jour s'ils existent, sinon plage globale.
    const daySchedule = cfg.daySchedules?.[String(parts.weekday)];
    const open = daySchedule ? parseTimeOfDay(daySchedule.startTime, defaultOpen) : defaultOpen;
    const close = daySchedule ? parseTimeOfDay(daySchedule.endTime, defaultClose) : defaultClose;
    const opensAt = zonedTimeToUtc(parts.year, parts.month, parts.day, open.hours, open.minutes, cfg.timezone);
    const closesAt = zonedTimeToUtc(parts.year, parts.month, parts.day, close.hours, close.minutes, cfg.timezone);
    const isWorkingDay = businessDays.has(parts.weekday) && !holidays.has(formatHolidayKey(parts));

    if (!isWorkingDay) {
      cursor = startOfNextLocalDay(parts, cfg.timezone);
      continue;
    }
    if (cursor < opensAt) cursor = opensAt;
    if (cursor >= closesAt) {
      cursor = startOfNextLocalDay(parts, cfg.timezone);
      continue;
    }

    const availableMs = closesAt.getTime() - cursor.getTime();
    if (remainingMs <= availableMs) return new Date(cursor.getTime() + remainingMs);
    remainingMs -= availableMs;
    cursor = startOfNextLocalDay(parts, cfg.timezone);
  }

  return cursor;
}

// Calcule les échéances SLA à partir d'un point de départ et de la priorité.
// `start` (date d'approbation) prime sur `createdAt` : le SLA ne démarre qu'une fois
// le ticket approuvé. Fonction pure et testable. Seuil à 0 = SLA désactivé.
// `slaAdvanced` active le décompte en heures ouvrées.
function computeSlaDeadlines({ createdAt, start, priority, slaHours, slaAdvanced }) {
  const cfg = parseSlaHours(slaHours)[priority] || DEFAULT_SLA_HOURS[priority] || { response: 0, resolution: 0 };
  const from = start || createdAt || new Date();
  return {
    slaResponseDueAt: cfg.response > 0 ? computeBusinessDeadline(from, cfg.response, slaAdvanced) : null,
    slaResolutionDueAt: cfg.resolution > 0 ? computeBusinessDeadline(from, cfg.resolution, slaAdvanced) : null,
  };
}

// Point de départ du SLA :
//  - PENDING / REJECTED / SUPERSEDED : aucun SLA (le chrono démarre à l'approbation) ;
//  - APPROVED : la date d'approbation (approvedAt), sinon la création ;
//  - approbation non requise (NOT_REQUIRED) : la création.
// Retourne null = « pas encore de SLA à courir ».
function resolveSlaStart({ approvalStatus, approvedAt, createdAt } = {}) {
  if (approvalStatus === 'PENDING' || approvalStatus === 'REJECTED' || approvalStatus === 'SUPERSEDED') return null;
  if (approvalStatus === 'APPROVED' && approvedAt) return approvedAt;
  return createdAt || new Date();
}

// Recalcule et persiste les échéances SLA d'un ticket (création, approbation,
// changement de priorité). Log un événement SLA_UPDATED uniquement si elles ont changé.
async function applySla(ticket) {
  if (!ticket || CLOSED_STATUSES.includes(ticket.status)) return ticket;

  // Certains appelants passent un objet partiel (select réduit) : sans les champs
  // d'approbation on risquerait de démarrer le SLA « à la création » sur un ticket
  // encore PENDING — on va donc les lire en base.
  let { approvalStatus, approvedAt, createdAt } = ticket;
  if (approvalStatus === undefined || approvedAt === undefined || createdAt === undefined) {
    const fresh = await prisma.ticket.findUnique({
      where: { id: ticket.id },
      select: { approvalStatus: true, approvedAt: true, createdAt: true },
    });
    if (fresh) ({ approvalStatus, approvedAt, createdAt } = fresh);
  }

  const start = resolveSlaStart({ approvalStatus, approvedAt, createdAt });
  const settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
  const deadlines = start
    ? computeSlaDeadlines({
      start,
      priority: ticket.priority,
      slaHours: settings?.slaHours,
      slaAdvanced: settings?.slaAdvancedConfig,
    })
    : { slaResponseDueAt: null, slaResolutionDueAt: null };
  // Première réponse déjà donnée : l'échéance de réponse n'a plus lieu d'être.
  if (ticket.firstResponseAt) deadlines.slaResponseDueAt = null;

  const changed =
    (ticket.slaResponseDueAt?.getTime() || null) !== (deadlines.slaResponseDueAt?.getTime() || null) ||
    (ticket.slaResolutionDueAt?.getTime() || null) !== (deadlines.slaResolutionDueAt?.getTime() || null) ||
    (!!ticket.slaBreachedAt && !start);

  const data = { ...deadlines };
  // Sans échéance, un éventuel dépassement enregistré ne peut plus être valable.
  if (!start && ticket.slaBreachedAt) data.slaBreachedAt = null;

  const updated = await prisma.ticket.update({
    where: { id: ticket.id },
    data,
  });

  if (changed) {
    await logEvent(ticket.id, 'SLA_UPDATED', 'SYSTEM', {
      priority: ticket.priority,
      approvalStatus: approvalStatus || null,
      slaResponseDueAt: deadlines.slaResponseDueAt,
      slaResolutionDueAt: deadlines.slaResolutionDueAt,
    });
  }
  return updated;
}

// Enregistre le temps de première réponse : fixé au premier suivi ou email d'un technicien,
// hotline ou admin (tout rôle autre que demandeur), ou à l'assignation ; jamais écrasé ensuite.
// La première réponse donnée, l'échéance de réponse et un éventuel dépassement sont neutralisés.
async function recordFirstResponse(ticketId, actorId) {
  const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { firstResponseAt: true, id: true } });
  if (!ticket || ticket.firstResponseAt) return ticket;
  return prisma.ticket.update({
    where: { id: ticket.id },
    data: { firstResponseAt: new Date(), slaResponseDueAt: null, slaBreachedAt: null },
  });
}

// Détecte les dépassements de délai de réponse des tickets actifs et notifie.
// Tourne à slaMonitorIntervalSeconds (Paramètres > Automatisation), 0 = désactivé.
// Déclenche aussi le moniteur d'escalade (même cycle de surveillance).
async function runSlaMonitor() {
  const settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
  const slaHours = parseSlaHours(settings?.slaHours);
  const now = new Date();

  const overdue = await prisma.ticket.findMany({
    where: {
      status: { in: ACTIVE_STATUSES },
      // Le SLA ne court que sur un ticket approuvé (garde de sécurité : les échéances
      // des tickets non approuvées sont normalement nulles).
      approvalStatus: { notIn: ['PENDING', 'REJECTED', 'SUPERSEDED'] },
      // Un ticket qui a déjà reçu une première réponse (suivi ou email d'un technicien/admin)
      // ne peut plus être en dépassement de délai de réponse.
      firstResponseAt: null,
      slaResponseDueAt: { not: null, lt: now },
      slaBreachedAt: null,
    },
    include: {
      assignedTo: { select: { id: true, email: true, fullName: true } },
      requester: { select: { id: true, email: true, fullName: true } },
      observers: { select: { id: true } },
    },
  });

  let breachedCount = 0;
  for (const ticket of overdue) {
    await prisma.ticket.update({ where: { id: ticket.id }, data: { slaBreachedAt: now } });
    await logEvent(ticket.id, 'SLA_BREACHED', 'SYSTEM', {
      slaResponseDueAt: ticket.slaResponseDueAt,
      breachedAt: now,
      overdueMinutes: Math.round((now - ticket.slaResponseDueAt) / 60000),
    });

    emitSlaBreach(ticket, slaHours[ticket.priority]);

    if (ticket.assignedTo?.email) {
      sendSlaBreachEmail({
        ticketId: ticket.id,
        ticketTitle: ticket.title,
        priority: ticket.priority,
        slaResponseDueAt: ticket.slaResponseDueAt,
        technicianEmail: ticket.assignedTo.email,
        technicianName: ticket.assignedTo.fullName,
      }).catch((err) => console.error(`[slaService] Échec email dépassement SLA (ticket ${ticket.id}):`, err.message));
    }
    breachedCount += 1;
  }

  // Même cycle de surveillance : déclenche les escalades planifiées arrivées à échéance
  let escalatedCount = 0;
  try {
    const escResult = await runEscalationMonitor();
    escalatedCount = escResult.escalatedCount;
  } catch (err) {
    console.error('[slaService] Erreur moniteur d\'escalade:', err.message);
  }

  return { breachedCount, escalatedCount };
}

// Recalage one-shot (au démarrage) des échéances sur la date d'approbation :
//  - tickets non approuvés : échéances purgées (le SLA ne doit pas courir avant) ;
//  - tickets approuvés : échéances recalculées depuis approvedAt, et dépassement
//    éventellement effacé si la nouvelle échéance est encore dans le futur.
// Idempotent, sans événement SLA_UPDATED : c'est une reprise de données, pas un
// changement de suivi.
async function realignSlaWithApproval() {
  const settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
  const now = new Date();
  const candidates = await prisma.ticket.findMany({
    where: {
      deletedAt: null,
      status: { notIn: CLOSED_STATUSES },
      OR: [
        { approvalStatus: { in: ['PENDING', 'REJECTED', 'SUPERSEDED'] } },
        { approvalStatus: 'APPROVED', approvedAt: { not: null } },
      ],
    },
    select: {
      id: true, approvalStatus: true, approvedAt: true, createdAt: true, priority: true,
      slaResponseDueAt: true, slaResolutionDueAt: true, slaBreachedAt: true, firstResponseAt: true,
    },
  });

  let updatedCount = 0;
  for (const t of candidates) {
    const start = resolveSlaStart(t);
    const deadlines = start
      ? computeSlaDeadlines({
        start,
        priority: t.priority,
        slaHours: settings?.slaHours,
        slaAdvanced: settings?.slaAdvancedConfig,
      })
      : { slaResponseDueAt: null, slaResolutionDueAt: null };
    // Première réponse déjà donnée : plus d'échéance de réponse ni de dépassement valable.
    if (t.firstResponseAt) deadlines.slaResponseDueAt = null;

    const changed =
      (t.slaResponseDueAt?.getTime() || null) !== (deadlines.slaResponseDueAt?.getTime() || null) ||
      (t.slaResolutionDueAt?.getTime() || null) !== (deadlines.slaResolutionDueAt?.getTime() || null);
    const breachStale = !!t.slaBreachedAt && (
      !start ||
      !!t.firstResponseAt ||
      (deadlines.slaResponseDueAt && deadlines.slaResponseDueAt > now)
    );
    if (!changed && !breachStale) continue;

    const data = { ...deadlines };
    if (breachStale) data.slaBreachedAt = null;
    await prisma.ticket.update({ where: { id: t.id }, data });
    updatedCount += 1;
  }
  return { scannedCount: candidates.length, updatedCount };
}

// Recalcule en masse les échéances SLA des tickets existants avec la configuration
// courante (seuils + moteur avancé). Utilisé par le bouton « Recalculer » des
// paramètres : c'est une reprise de données, donc pas d'événement SLA_UPDATED.
async function recalculateSlaForTickets({ includeClosed = false } = {}) {
  const settings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
  const now = new Date();
  const where = { deletedAt: null };
  if (!includeClosed) where.status = { notIn: CLOSED_STATUSES };

  const tickets = await prisma.ticket.findMany({
    where,
    select: {
      id: true, status: true, priority: true,
      approvalStatus: true, approvedAt: true, createdAt: true,
      slaResponseDueAt: true, slaResolutionDueAt: true, slaBreachedAt: true, firstResponseAt: true,
    },
  });

  let updatedCount = 0;
  for (const ticket of tickets) {
    const start = resolveSlaStart(ticket);
    const deadlines = start
      ? computeSlaDeadlines({
        start,
        priority: ticket.priority,
        slaHours: settings?.slaHours,
        slaAdvanced: settings?.slaAdvancedConfig,
      })
      : { slaResponseDueAt: null, slaResolutionDueAt: null };
    if (ticket.firstResponseAt) deadlines.slaResponseDueAt = null;

    const changed =
      (ticket.slaResponseDueAt?.getTime() || null) !== (deadlines.slaResponseDueAt?.getTime() || null) ||
      (ticket.slaResolutionDueAt?.getTime() || null) !== (deadlines.slaResolutionDueAt?.getTime() || null);
    const breachStale = !!ticket.slaBreachedAt && (
      !start ||
      !!ticket.firstResponseAt ||
      (deadlines.slaResponseDueAt && deadlines.slaResponseDueAt > now)
    );
    if (!changed && !breachStale) continue;

    const data = { ...deadlines };
    if (breachStale) data.slaBreachedAt = null;
    await prisma.ticket.update({ where: { id: ticket.id }, data });
    updatedCount += 1;
  }

  return {
    scannedCount: tickets.length,
    updatedCount,
    advancedEnabled: parseSlaAdvanced(settings?.slaAdvancedConfig).enabled,
  };
}

module.exports = {
  DEFAULT_SLA_HOURS,
  DEFAULT_SLA_ADVANCED_CONFIG,
  ACTIVE_STATUSES,
  parseSlaHours,
  parseSlaAdvanced,
  computeBusinessDeadline,
  computeSlaDeadlines,
  resolveSlaStart,
  applySla,
  realignSlaWithApproval,
  recalculateSlaForTickets,
  recordFirstResponse,
  runSlaMonitor,
};
