const prisma = require('../prismaClient');
const { sendTicketReportEmail, MAIL_COLUMN_KEYS } = require('./ticketReportService');
const {
  isValidTimeZone,
  parseTimeOfDay,
  getZonedParts,
  zonedTimeToUtc,
} = require('../utils/timeZone');

// Types de tâches supportés. Extensible : ajouter ici + brancher dans runTaskAction.
const TASK_TYPES = ['TICKET_EXPORT'];
const SCHEDULE_TYPES = ['ONCE', 'RECURRING'];
const RECURRENCES = ['INTERVAL', 'DAILY', 'WEEKLY', 'MONTHLY'];
const REPORT_FORMATS = ['xlsx', 'csv'];
const REPORT_PERIODS = ['today', 'yesterday', '7d', '30d', '90d', 'this_week', 'last_week', 'this_month', 'last_month'];
const REPORT_STATUSES = [
  'OPEN_GROUP', 'PENDING_GROUP', 'CLOSED_GROUP', 'NOT_CLOSED', 'SOLVED_GROUP',
  'NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER', 'SOLVED', 'CLOSED',
];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
const EXTRA_COLUMN_KEYS = ['description', 'description_courte', ...MAIL_COLUMN_KEYS, 'suivis'];
const SCOPES = ['filtered', 'all'];

class ValidationError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
    this.details = details;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeEmailList(raw, { fieldLabel = 'Destinataires', required = false } = {}) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[\s,;]+/);
  const cleaned = [...new Set(
    list
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean)
  )];
  const invalid = cleaned.filter((email) => !EMAIL_RE.test(email));
  if (invalid.length > 0) {
    throw new ValidationError(`${fieldLabel} : adresse(s) invalide(s) — ${invalid.join(', ')}`);
  }
  if (required && cleaned.length === 0) {
    throw new ValidationError(`${fieldLabel} : au moins une adresse email est requise`);
  }
  return cleaned.slice(0, 20);
}

// Normalise la configuration métier d'une tâche (pour l'instant : extraction de tickets).
// Les filtres reprennent ceux de la vue Tickets : période/dates, statut, priorité, catégorie,
// équipe, assigné, source, origine, approbation, IA, fermeture suggérée, SLA, « mes tickets »,
// recherche — ainsi que le périmètre, les colonnes supplémentaires et le format d'export.
function normalizeTaskConfig(rawConfig, { existing = null } = {}) {
  const raw = rawConfig !== undefined ? rawConfig : existing;
  if (!isPlainObject(raw)) {
    throw new ValidationError('Configuration de la tâche invalide');
  }

  const format = String(raw.format || 'xlsx').toLowerCase();
  if (!REPORT_FORMATS.includes(format)) {
    throw new ValidationError('Format d\'extraction invalide (xlsx ou csv attendu)');
  }

  const scope = raw.scope === 'all' ? 'all' : 'filtered';
  if (raw.scope !== undefined && raw.scope !== null && raw.scope !== '' && !SCOPES.includes(raw.scope)) {
    throw new ValidationError('Périmètre d\'extraction invalide');
  }

  const recipients = normalizeEmailList(raw.recipients, { fieldLabel: 'Destinataires', required: true });
  const cc = normalizeEmailList(raw.cc, { fieldLabel: 'Copie (CC)', required: false })
    .filter((email) => !recipients.includes(email));

  // Colonnes supplémentaires : uniquement celles comprises par le générateur XLSX/CSV.
  const rawColumns = Array.isArray(raw.columns)
    ? raw.columns
    : (raw.columns ? String(raw.columns).split(',') : []);
  const columns = [...new Set(
    rawColumns.map((c) => String(c || '').trim()).filter((c) => EXTRA_COLUMN_KEYS.includes(c))
  )];

  const periodRaw = raw.period === undefined ? '7d' : raw.period;
  let period = null;
  if (periodRaw !== null && periodRaw !== '') {
    if (String(periodRaw) !== 'custom') {
      const value = String(periodRaw);
      if (!REPORT_PERIODS.includes(value)) {
        throw new ValidationError('Période d\'extraction invalide');
      }
      period = value;
    }
  }

  const dateFrom = raw.dateFrom ? String(raw.dateFrom).trim() : null;
  const dateTo = raw.dateTo ? String(raw.dateTo).trim() : null;
  if (dateFrom && !DATE_RE.test(dateFrom)) throw new ValidationError('Date de début invalide (AAAA-MM-JJ)');
  if (dateTo && !DATE_RE.test(dateTo)) throw new ValidationError('Date de fin invalide (AAAA-MM-JJ)');
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new ValidationError('La date de début doit précéder la date de fin');
  }
  if (String(periodRaw) === 'custom' && !dateFrom && !dateTo) {
    throw new ValidationError('Renseignez au moins une date pour une période personnalisée');
  }
  // Une période prédéfinie prime sur les dates explicites.
  const finalDateFrom = period ? null : dateFrom;
  const finalDateTo = period ? null : dateTo;

  const normalizeMulti = (value, allowed, label) => {
    if (value === undefined || value === null || value === '') return null;
    const list = Array.isArray(value) ? value : String(value).split(',');
    const tokens = [...new Set(list.map((v) => String(v || '').trim().toUpperCase()).filter(Boolean))];
    if (tokens.length === 0) return null;
    const invalid = tokens.filter((t) => !allowed.includes(t));
    if (invalid.length > 0) throw new ValidationError(`${label} invalide`);
    return tokens.join(',');
  };

  const status = normalizeMulti(raw.status, REPORT_STATUSES, 'Filtre de statut');
  const priority = normalizeMulti(raw.priority, ['P1', 'P2', 'P3', 'P4'], 'Filtre de priorité');

  const cleanText = (value, max = 200) => {
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text ? text.slice(0, max) : null;
  };

  return {
    format,
    scope,
    columns,
    recipients,
    cc,
    period,
    dateFrom: finalDateFrom,
    dateTo: finalDateTo,
    status,
    priority,
    category: cleanText(raw.category, 200),
    team: cleanText(raw.team, 200),
    teamId: cleanText(raw.teamId, 200),
    assignedToId: cleanText(raw.assignedToId, 200),
    source: cleanText(raw.source, 200),
    origin: cleanText(raw.origin, 200),
    approvalStatus: cleanText(raw.approvalStatus, 100),
    aiProcessed: cleanText(raw.aiProcessed, 20),
    closeSuggested: cleanText(raw.closeSuggested, 20),
    slaBreached: cleanText(raw.slaBreached, 20),
    mine: cleanText(raw.mine, 20),
    search: cleanText(raw.search, 200),
    subject: cleanText(raw.subject, 200),
    message: cleanText(raw.message, 2000),
  };
}

function normalizeScheduleType(value) {
  return String(value || '').trim().toUpperCase();
}

// Construit l'objet complet d'une tâche à partir d'une entrée (create ou patch),
// en validant chaque champ. Lève ValidationError (status 400) en cas d'erreur.
function normalizeScheduledTaskInput(input = {}, existing = null) {
  if (!isPlainObject(input)) throw new ValidationError('Données de tâche invalides');

  const pick = (key) => (input[key] !== undefined ? input[key] : existing?.[key]);

  const name = String(pick('name') || '').trim();
  if (!name) throw new ValidationError('Le nom de la tâche est requis');
  if (name.length > 200) throw new ValidationError('Le nom est limité à 200 caractères');

  const type = String(pick('type') || 'TICKET_EXPORT').toUpperCase();
  if (!TASK_TYPES.includes(type)) throw new ValidationError('Type de tâche invalide');

  const isActive = typeof pick('isActive') === 'boolean' ? pick('isActive') : true;

  const scheduleType = normalizeScheduleType(pick('scheduleType'));
  if (!SCHEDULE_TYPES.includes(scheduleType)) {
    throw new ValidationError('Type de planification invalide (ponctuelle ou récurrente)');
  }

  const timezoneRaw = pick('timezone') || 'Africa/Abidjan';
  if (!isValidTimeZone(timezoneRaw)) {
    throw new ValidationError('Fuseau horaire invalide');
  }

  const schedule = {
    scheduleType,
    recurrence: null,
    runAt: null,
    timeOfDay: null,
    dayOfWeek: null,
    dayOfMonth: null,
    intervalMinutes: null,
    timezone: timezoneRaw,
  };

  if (scheduleType === 'ONCE') {
    const rawRunAt = pick('runAt');
    const runAt = rawRunAt ? new Date(rawRunAt) : null;
    if (!runAt || Number.isNaN(runAt.getTime())) {
      throw new ValidationError('Date et heure d\'exécution requises pour une tâche ponctuelle');
    }
    schedule.runAt = runAt;
  } else {
    const recurrence = normalizeScheduleType(pick('recurrence'));
    if (!RECURRENCES.includes(recurrence)) {
      throw new ValidationError('Récurrence invalide (intervalle, quotidienne, hebdomadaire ou mensuelle)');
    }
    schedule.recurrence = recurrence;

    if (recurrence === 'INTERVAL') {
      const intervalMinutes = Number(pick('intervalMinutes'));
      if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 525600) {
        throw new ValidationError('Intervalle invalide (entre 1 minute et 1 an)');
      }
      schedule.intervalMinutes = intervalMinutes;
    } else {
      const timeOfDay = String(pick('timeOfDay') || '');
      if (!TIME_RE.test(timeOfDay)) {
        throw new ValidationError('Heure d\'exécution invalide (format HH:mm attendu)');
      }
      schedule.timeOfDay = timeOfDay;

      if (recurrence === 'WEEKLY') {
        const dayOfWeek = Number(pick('dayOfWeek'));
        if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
          throw new ValidationError('Jour de la semaine invalide (0 = dimanche … 6 = samedi)');
        }
        schedule.dayOfWeek = dayOfWeek;
      }

      if (recurrence === 'MONTHLY') {
        const dayOfMonth = Number(pick('dayOfMonth'));
        if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
          throw new ValidationError('Jour du mois invalide (entre 1 et 31)');
        }
        schedule.dayOfMonth = dayOfMonth;
      }
    }
  }

  const config = normalizeTaskConfig(input.config, { existing: existing?.config ?? null });

  return {
    name,
    type,
    isActive,
    ...schedule,
    config,
  };
}

// ── Calcul de la prochaine exécution (fonction pure, testable) ───────────────

function atLocalTime(year, month, day, timeOfDay, timezone) {
  const tod = parseTimeOfDay(timeOfDay, { hours: 0, minutes: 0 });
  return zonedTimeToUtc(year, month, day, tod.hours, tod.minutes, timezone);
}

function computeNextRunAt(task, from = new Date()) {
  if (!task || task.isActive === false) return null;
  const now = from instanceof Date ? from : new Date(from);
  if (Number.isNaN(now.getTime())) return null;

  if (task.scheduleType === 'ONCE') {
    return task.runAt ? new Date(task.runAt) : null;
  }

  if (task.scheduleType !== 'RECURRING') return null;
  const timezone = isValidTimeZone(task.timezone) ? task.timezone : 'Africa/Abidjan';

  if (task.recurrence === 'INTERVAL') {
    const minutes = Number(task.intervalMinutes);
    if (!Number.isInteger(minutes) || minutes < 1) return null;
    return new Date(now.getTime() + minutes * 60 * 1000);
  }

  const timeOfDay = TIME_RE.test(String(task.timeOfDay || '')) ? task.timeOfDay : '00:00';

  if (task.recurrence === 'DAILY') {
    const parts = getZonedParts(now, timezone);
    let candidate = atLocalTime(parts.year, parts.month, parts.day, timeOfDay, timezone);
    if (candidate <= now) {
      candidate = atLocalTime(parts.year, parts.month, parts.day + 1, timeOfDay, timezone);
    }
    return candidate;
  }

  if (task.recurrence === 'WEEKLY') {
    const targetDay = Number(task.dayOfWeek);
    if (!Number.isInteger(targetDay) || targetDay < 0 || targetDay > 6) return null;
    const parts = getZonedParts(now, timezone);
    const delta = (targetDay - parts.weekday + 7) % 7;
    let candidate = atLocalTime(parts.year, parts.month, parts.day + delta, timeOfDay, timezone);
    if (candidate <= now) {
      candidate = atLocalTime(parts.year, parts.month, parts.day + delta + 7, timeOfDay, timezone);
    }
    return candidate;
  }

  if (task.recurrence === 'MONTHLY') {
    const targetDom = Number(task.dayOfMonth);
    if (!Number.isInteger(targetDom) || targetDom < 1 || targetDom > 31) return null;
    const parts = getZonedParts(now, timezone);
    const candidateFor = (year, month) => {
      // Dernier jour du mois (month 1-12) : Date.UTC(year, month, 0) = dernier jour.
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const day = Math.min(targetDom, lastDay);
      return atLocalTime(year, month, day, timeOfDay, timezone);
    };
    let candidate = candidateFor(parts.year, parts.month);
    if (candidate <= now) {
      const nextMonth = parts.month === 12 ? 1 : parts.month + 1;
      const nextYear = parts.month === 12 ? parts.year + 1 : parts.year;
      candidate = candidateFor(nextYear, nextMonth);
    }
    return candidate;
  }

  return null;
}

// ── Exécution ────────────────────────────────────────────────────────────────

async function resolveExecutionUser(task) {
  if (task.createdById) {
    const user = await prisma.user.findUnique({
      where: { id: task.createdById },
      select: { id: true, email: true, role: true, roles: true, teamId: true, isActive: true },
    });
    if (user?.isActive && user.email) {
      return {
        sub: user.id,
        email: user.email,
        fullName: user.fullName || undefined,
        role: user.role,
        roles: user.roles,
        teamId: user.teamId,
      };
    }
  }
  // Repli : premier SUPERADMIN actif, pour qu'une tâche survive à la désactivation
  // de son créateur.
  const admin = await prisma.user.findFirst({
    where: { role: 'SUPERADMIN', isActive: true },
    select: { id: true, email: true, role: true, roles: true, teamId: true },
  });
  if (!admin) throw new Error('Aucun utilisateur actif capable d\'exécuter la tâche');
  return {
    sub: admin.id,
    email: admin.email,
    role: admin.role,
    roles: admin.roles,
    teamId: admin.teamId,
  };
}

function buildTicketReportArgs(config) {
  // Périmètre « tous les tickets » : aucun filtre de la vue n'est repris.
  if (config.scope === 'all') return {};
  const args = {};
  if (config.dateFrom || config.dateTo) {
    if (config.dateFrom) args.dateFrom = config.dateFrom;
    if (config.dateTo) args.dateTo = config.dateTo;
  } else if (config.period) {
    args.period = config.period;
  }
  const passthrough = [
    'status', 'priority', 'category', 'team', 'teamId', 'assignedToId',
    'source', 'origin', 'approvalStatus', 'aiProcessed', 'closeSuggested',
    'slaBreached', 'mine', 'search',
  ];
  for (const key of passthrough) {
    if (config[key]) args[key] = config[key];
  }
  return args;
}

async function runTaskAction(task) {
  if (task.type !== 'TICKET_EXPORT') {
    throw new Error(`Type de tâche non supporté : ${task.type}`);
  }

  const config = normalizeTaskConfig(task.config);
  const user = await resolveExecutionUser(task);
  const args = buildTicketReportArgs(config);

  const result = await sendTicketReportEmail({
    user,
    args,
    to: config.recipients,
    cc: config.cc,
    format: config.format,
    subject: config.subject,
    message: config.message,
    extraColumns: config.columns,
  });

  if (!result.sent) {
    return {
      skipped: true,
      ticketCount: 0,
      message: `Aucun ticket correspondant aux filtres (${result.filtersLabel || 'filtres actuels'})`,
    };
  }

  return {
    skipped: false,
    ticketCount: result.count,
    message: `Extraction envoyée à ${Array.isArray(result.to) ? result.to.join(', ') : result.to} (${result.count} ticket(s), ${result.filename})`,
  };
}

async function executeScheduledTask(task, { triggeredBy = 'SCHEDULER' } = {}) {
  const startedAt = new Date();
  const run = await prisma.scheduledTaskRun.create({
    data: {
      taskId: task.id,
      startedAt,
      status: 'RUNNING',
      triggeredBy,
    },
  });

  let status = 'success';
  let message = '';
  let ticketCount = null;

  try {
    const result = await runTaskAction(task);
    status = result.skipped ? 'skipped' : 'success';
    message = result.message || (result.skipped ? 'Aucun ticket à envoyer' : 'Extraction envoyée');
    ticketCount = result.ticketCount ?? null;
  } catch (err) {
    status = 'error';
    message = err?.message || 'Erreur inconnue';
  }

  const finishedAt = new Date();
  await prisma.scheduledTaskRun.update({
    where: { id: run.id },
    data: { finishedAt, status, message, ticketCount },
  });

  const isOnce = task.scheduleType === 'ONCE';
  const updateData = {
    lastRunAt: finishedAt,
    lastStatus: status,
    lastError: status === 'error' ? message : null,
    runCount: { increment: 1 },
  };
  if (isOnce) {
    updateData.isActive = false;
    updateData.nextRunAt = null;
  } else {
    updateData.nextRunAt = computeNextRunAt(task, finishedAt);
  }

  const updatedTask = await prisma.scheduledTask.update({
    where: { id: task.id },
    data: updateData,
  });

  return { status, message, ticketCount, runId: run.id, task: updatedTask };
}

// Prochaines occurrences (aperçu dans l'interface avant enregistrement).
function getUpcomingRuns(task, from = new Date(), count = 5) {
  const max = Math.min(Math.max(Number(count) || 5, 1), 10);
  const results = [];
  if (!task || task.isActive === false) return results;

  if (task.scheduleType === 'ONCE') {
    const runAt = task.runAt ? new Date(task.runAt) : null;
    if (runAt && !Number.isNaN(runAt.getTime())) results.push(runAt);
    return results;
  }

  const fromDate = from instanceof Date ? from : new Date(from);
  if (task.recurrence === 'INTERVAL') {
    const minutes = Number(task.intervalMinutes);
    if (!Number.isInteger(minutes) || minutes < 1) return results;
    const first = computeNextRunAt(task, fromDate);
    if (!first) return results;
    for (let index = 0; index < max; index += 1) {
      results.push(new Date(first.getTime() + index * minutes * 60 * 1000));
    }
    return results;
  }

  let cursor = fromDate;
  for (let index = 0; index < max; index += 1) {
    const next = computeNextRunAt(task, cursor);
    if (!next) break;
    results.push(next);
    cursor = new Date(next.getTime() + 1000);
  }
  return results;
}

async function runDueScheduledTasks() {
  const now = new Date();
  const due = await prisma.scheduledTask.findMany({
    where: { isActive: true, nextRunAt: { not: null, lte: now } },
    orderBy: { nextRunAt: 'asc' },
    take: 20,
  });

  let executedCount = 0;
  let successCount = 0;
  let errorCount = 0;

  for (const task of due) {
    try {
      const result = await executeScheduledTask(task, { triggeredBy: 'SCHEDULER' });
      executedCount += 1;
      if (result.status === 'error') errorCount += 1;
      else successCount += 1;
    } catch (err) {
      errorCount += 1;
      console.error(`[scheduledTask] Échec d'exécution de la tâche #${task.id}:`, err.message);
    }
  }

  // Rétention de l'historique : 90 jours (purge au plus une fois par heure environ).
  try {
    const cutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    await prisma.scheduledTaskRun.deleteMany({ where: { createdAt: { lt: cutoff } } });
  } catch (err) {
    console.error('[scheduledTask] Purge historique impossible:', err.message);
  }

  return { executedCount, successCount, errorCount };
}

// ── CRUD ─────────────────────────────────────────────────────────────────────

function serializeTask(task) {
  if (!task) return null;
  return {
    ...task,
    config: isPlainObject(task.config) ? task.config : {},
  };
}

async function listScheduledTasks() {
  const tasks = await prisma.scheduledTask.findMany({
    orderBy: [{ isActive: 'desc' }, { nextRunAt: 'asc' }, { createdAt: 'desc' }],
    include: {
      createdBy: { select: { id: true, fullName: true, email: true } },
      _count: { select: { runs: true } },
    },
  });
  return tasks.map(serializeTask);
}

function computeScheduleChanged(normalized, existing) {
  if (!existing) return true;
  const fields = [
    'scheduleType', 'recurrence', 'runAt', 'timeOfDay', 'dayOfWeek',
    'dayOfMonth', 'intervalMinutes', 'timezone', 'isActive',
  ];
  return fields.some((field) => {
    const a = normalized[field];
    const b = existing[field];
    if (a instanceof Date || b instanceof Date) {
      return (a ? new Date(a).getTime() : null) !== (b ? new Date(b).getTime() : null);
    }
    return (a ?? null) !== (b ?? null);
  });
}

async function createScheduledTask(input, actor) {
  const data = normalizeScheduledTaskInput(input);
  const nextRunAt = data.isActive ? computeNextRunAt(data, new Date()) : null;
  const task = await prisma.scheduledTask.create({
    data: {
      ...data,
      nextRunAt,
      createdById: actor?.sub ? Number(actor.sub) : null,
    },
  });
  return serializeTask(task);
}

async function updateScheduledTask(id, input) {
  const taskId = Number(id);
  const existing = await prisma.scheduledTask.findUnique({ where: { id: taskId } });
  if (!existing) {
    const err = new Error('Tâche introuvable');
    err.status = 404;
    throw err;
  }
  const data = normalizeScheduledTaskInput(input, existing);
  const scheduleChanged = computeScheduleChanged(data, existing);
  if (scheduleChanged) {
    data.nextRunAt = data.isActive ? computeNextRunAt(data, new Date()) : null;
  }
  const updated = await prisma.scheduledTask.update({ where: { id: taskId }, data });
  return serializeTask(updated);
}

async function deleteScheduledTask(id) {
  const taskId = Number(id);
  const existing = await prisma.scheduledTask.findUnique({ where: { id: taskId }, select: { id: true } });
  if (!existing) {
    const err = new Error('Tâche introuvable');
    err.status = 404;
    throw err;
  }
  await prisma.scheduledTask.delete({ where: { id: taskId } });
  return { id: taskId };
}

async function listTaskRuns(taskId, take = 20) {
  const id = Number(taskId);
  const task = await prisma.scheduledTask.findUnique({ where: { id }, select: { id: true } });
  if (!task) {
    const err = new Error('Tâche introuvable');
    err.status = 404;
    throw err;
  }
  return prisma.scheduledTaskRun.findMany({
    where: { taskId: id },
    orderBy: { startedAt: 'desc' },
    take: Math.min(Math.max(Number(take) || 20, 1), 100),
  });
}

async function runScheduledTaskNow(id) {
  const taskId = Number(id);
  const task = await prisma.scheduledTask.findUnique({ where: { id: taskId } });
  if (!task) {
    const err = new Error('Tâche introuvable');
    err.status = 404;
    throw err;
  }
  const result = await executeScheduledTask(task, { triggeredBy: 'MANUAL' });
  return {
    status: result.status,
    message: result.message,
    ticketCount: result.ticketCount,
    runId: result.runId,
    task: serializeTask(result.task),
  };
}

module.exports = {
  TASK_TYPES,
  SCHEDULE_TYPES,
  RECURRENCES,
  REPORT_FORMATS,
  REPORT_PERIODS,
  REPORT_STATUSES,
  ValidationError,
  normalizeTaskConfig,
  normalizeScheduledTaskInput,
  computeNextRunAt,
  getUpcomingRuns,
  executeScheduledTask,
  runDueScheduledTasks,
  listScheduledTasks,
  createScheduledTask,
  updateScheduledTask,
  deleteScheduledTask,
  listTaskRuns,
  runScheduledTaskNow,
};
