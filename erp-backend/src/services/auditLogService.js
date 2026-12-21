const prisma = require('../prismaClient');

async function auditLog(action, options = {}) {
  const {
    actor,
    targetType,
    targetId,
    targetLabel,
    metadata = {},
    ipAddress,
    tx,
  } = options;

  // Extract comment from metadata if present
  const comment = metadata?.comment || metadata?.commentFr || null;
  const cleanedMetadata = {
    ...metadata,
    comment,
  };

  const data = {
    action,
    actorId: actor?.id || null,
    actorEmail: actor?.email || actor || null,
    targetType: targetType || null,
    targetId: targetId || null,
    targetLabel: targetLabel || null,
    metadata: metadata || undefined,
    ipAddress: ipAddress || null,
  };

  const client = tx || prisma;
  return client.auditLog.create({ data });
}

async function getAuditLogs(filters = {}) {
  const { order, page = 1, pageSize = 50 } = filters;

  const where = buildAuditWhere(filters);

  const pageNum = Math.max(1, Number(page));
  const size = Math.min(Math.max(1, Number(pageSize) || 50), 200);
  const skip = (pageNum - 1) * size;

  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: order === 'asc' ? 'asc' : 'desc' },
      skip,
      take: size,
    }),
    prisma.auditLog.count({ where }),
  ]);

  return {
    logs,
    pagination: { page: pageNum, pageSize: size, total, totalPages: Math.ceil(total / size) },
  };
}

// Regroupements métier des actions d'audit par domaine (partagés route / export / filtres UI)
const ACTION_DOMAINS = {
  TICKETS: ['TICKET_UPDATED', 'TICKET_REASSIGNED', 'TICKETS_BULK_UPDATED', 'TICKET_SOFT_DELETED', 'TICKET_RESTORED', 'TICKET_DELETED_PERMANENTLY', 'TICKETS_SOFT_DELETED', 'TICKETS_RESTORED', 'TICKETS_DELETED_PERMANENTLY', 'TICKETS_PURGED', 'TICKET_REINSTATED', 'TICKET_APPROVED', 'TICKET_REJECTED', 'TICKET_CLOSURE_VALIDATED', 'TICKET_CLOSURE_REJECTED', 'TICKET_CLOSURE_RECOVERED'],
  UTILISATEURS: ['USER_CREATED', 'USER_UPDATED', 'USER_DELETED', 'USER_PASSWORD_RESET', 'USER_REGISTERED', 'USER_LOGIN', 'USER_LOGIN_FAILED', 'USER_LOGIN_LOCKED', 'USER_LOGOUT', 'AUTH_REFRESH_REUSED'],
  EQUIPES: ['TEAM_CREATED', 'TEAM_UPDATED', 'TEAM_DELETED', 'TEAMS_SYNCED_FROM_GLPI'],
  LIEUX: ['LOCATION_CREATED', 'LOCATION_UPDATED', 'LOCATION_DEACTIVATED', 'LOCATION_PUSHED_TO_GLPI', 'LOCATIONS_SYNCED_FROM_GLPI'],
  DROITS: ['PERMISSION_GROUP_CREATED', 'PERMISSION_GROUP_UPDATED', 'PERMISSION_GROUP_DELETED', 'PERMISSION_GROUP_ASSIGNED'],
  SYSTEME: ['SYSTEM_SETTINGS_UPDATED', 'ADVANCED_SETTINGS_UPDATED', 'PROMPT_TEMPLATE_UPDATED'],
  EMAIL_IA: ['EMAIL_ACCOUNT_CREATED', 'EMAIL_ACCOUNT_DELETED', 'AI_PROVIDER_CREATED', 'AI_PROVIDER_DELETED', 'AI_MODEL_CREATED', 'AI_KEY_CREATED'],
  CONNAISSANCES: ['KNOWLEDGE_DOCUMENT_UPLOADED', 'KNOWLEDGE_DOCUMENT_DELETED'],
  GLPI: ['GLPI_TICKETS_SYNCED', 'GLPI_LOCATIONS_SYNCED', 'GLPI_USERS_SYNCED', 'TEAMS_SYNCED_FROM_GLPI', 'LOCATIONS_SYNCED_FROM_GLPI'],
  // Journal des actions de l'agent IA (consultable dans Paramètres > Intelligence Artificielle)
  IA: [
    'AI_TOOL_EXECUTED', 'AI_TOOL_DENIED', 'AI_SEQUENCE_CONFIRMED', 'AI_DRY_RUN_PREVIEW',
    'AI_KILL_SWITCH_ENABLED', 'AI_KILL_SWITCH_DISABLED', 'AI_WRITES_TOGGLED',
    'AI_TOOLS_POLICY_UPDATED', 'AI_GOVERNANCE_UPDATED',
    'AI_TICKET_UPDATED', 'AI_TICKET_ESCALATED', 'AI_TICKET_TIME_ADDED',
    'AI_TICKETS_LINKED', 'AI_REQUESTER_REPLIED', 'AI_TICKETS_BULK_CLOSED',
    'AI_KNOWLEDGE_ARTICLE_CREATED',
  ],
};

// Construction du where — partagée par la liste (GET /) et l'export (GET /export)
// pour que l'extraction reflète EXACTEMENT les filtres affichés à l'écran.
function buildAuditWhere(filters = {}) {
  const {
    action,
    domain,
    actor,
    targetType,
    targetId,
    search,
    startDate,
    endDate,
    ticketName,
  } = filters;

  const where = {};



  if (action) where.action = action;
  if (domain && ACTION_DOMAINS[domain]) {
    where.action = where.action || {};
    // Combinaison domain + action explicite : l'action précise reste prioritaire
    if (typeof where.action === 'string') {
      // garder l'action précise
    } else {
      where.action = { in: ACTION_DOMAINS[domain] };
    }
  }
  if (targetType) where.targetType = targetType;
  if (targetId && !Number.isNaN(Number(targetId))) where.targetId = Number(targetId);
  if (actor) where.actorEmail = { contains: actor, mode: 'insensitive' };
  if (search) {
    where.OR = [
      { targetLabel: { contains: search, mode: 'insensitive' } },
      { actorEmail: { contains: search, mode: 'insensitive' } },
      { action: { contains: search, mode: 'insensitive' } },
      // Search in metadata comment field
      { metadata: { contains: search } },
    ];
  }
  if (ticketName) {
    where.targetLabel = { contains: ticketName, mode: 'insensitive' };
  }
  if (startDate || endDate) {
    where.createdAt = {};
    if (startDate) where.createdAt.gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      where.createdAt.lte = end;
    }
  }

  return where;
}

// Acteurs distincts (les plus fréquents en premier) → liste déroulante du filtre « Acteur »
async function getAuditLogActors() {
  const grouped = await prisma.auditLog.groupBy({
    by: ['actorEmail'],
    _count: { _all: true },
    orderBy: { _count: { actorEmail: 'desc' } },
    take: 200,
  });
  return grouped
    .filter((g) => g.actorEmail)
    .map((g) => ({ actor: g.actorEmail, count: g._count?._all ?? 0 }));
}

// Export CSV/XLSX : mêmes filtres que la liste affichée (jusqu'à 10 000 lignes)
async function getAuditLogsExport(filters = {}) {
  const where = buildAuditWhere(filters);
  return prisma.auditLog.findMany({
    where,
    orderBy: { createdAt: filters.order === 'asc' ? 'asc' : 'desc' },
    take: 10000,
  });
}

module.exports = { auditLog, getAuditLogs, getAuditLogActors, getAuditLogsExport, buildAuditWhere, ACTION_DOMAINS };
