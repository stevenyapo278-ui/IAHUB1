const express = require('express');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { requirePermission, hasPermission } = require('../middleware/permissions');
const { generateReport } = require('../services/pdfReportService');
const { getInboxCounts, buildEmailScope } = require('../services/inboxThreading');
const { isRequesterOnly } = require('../services/ticketQueryService');
const { getFields, getFilterOptions, runCustomQuery } = require('../services/dashboardCustomQuery');
const { attachTicketHistoryInfo } = require('../services/ticketHistoryService');

const router = express.Router();
router.use(authenticate);

// Tous les endpoints dashboard nécessitent au minimum tickets.view
router.use(requirePermission('tickets.view'));

// Définition « ouverts » partagée, identique au badge « Ouverts » de la vue tickets (OPEN_GROUP)
const OPEN_STATUSES = ['NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'];

// La corbeille n'apparaît dans AUCUN comptage : tous les endpoints ci-dessous filtrent
// deletedAt = null (aligné sur buildTicketWhereClause de la vue tickets).
const NOT_DELETED = { deletedAt: null };

// Rôles suivis dans les vues de performance : SUPERADMIN et HOTLINE traitent aussi des
// tickets, ils ne doivent pas être exclus des stats (contrairement aux REQUESTER/CLIENT).
const STAFF_ROLES = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN'];

router.get('/stats', async (req, res) => {
  const { startDate, endDate, days: daysParam, scope } = req.query;
  const where = {};
  where.deletedAt = null;
  // Les tickets en attente d'approbation ou rejetés restent hors des statistiques principales
  where.approvalStatus = { notIn: ['PENDING', 'REJECTED'] };

  // Période : dates explicites, sinon `days` (sélecteur de période de la barre d'outils)
  if (startDate || endDate) {
    where.createdAt = {};
    if (startDate) where.createdAt.gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      if (endDate.length <= 10) end.setHours(23, 59, 59, 999);
      where.createdAt.lte = end;
    }
  } else if (daysParam) {
    const days = Math.min(Math.max(parseInt(daysParam, 10) || 0, 1), 365);
    const since = new Date();
    since.setDate(since.getDate() - days);
    since.setHours(0, 0, 0, 0);
    where.createdAt = { gte: since };
  }

  // Périmètre statuts : all (défaut) | open | closed — sélecteur par widget
  const statusScope = scope === 'open'
    ? OPEN_STATUSES
    : scope === 'closed'
      ? ['SOLVED', 'CLOSED']
      : null;
  if (statusScope) where.status = { in: statusScope };

  // Compteurs dérivés : intersection entre le périmètre demandé et le groupe
  // (scope=closed → 0 ouvert, scope=open → 0 résolu, sans polluer le where).
  const RESOLVED_STATUSES = ['SOLVED', 'CLOSED'];
  const openInScope = statusScope ? OPEN_STATUSES.filter((s) => statusScope.includes(s)) : OPEN_STATUSES;
  const resolvedInScope = statusScope ? RESOLVED_STATUSES.filter((s) => statusScope.includes(s)) : RESOLVED_STATUSES;

  const [byStatus, byPriority, byTeam, byCategory, byTeamPriority, total, openCount, resolvedCount, aiProcessedCount] = await Promise.all([
    prisma.ticket.groupBy({ by: ['status'], where, _count: true }),
    prisma.ticket.groupBy({ by: ['priority'], where, _count: true }),
    prisma.ticket.groupBy({ by: ['teamId'], where, _count: true }),
    prisma.ticket.groupBy({ by: ['category'], where, _count: true }),
    prisma.ticket.groupBy({ by: ['teamId', 'priority'], where, _count: true }),
    prisma.ticket.count({ where }),
    prisma.ticket.count({ where: { ...where, status: { in: openInScope } } }),
    prisma.ticket.count({ where: { ...where, status: { in: resolvedInScope } } }),
    prisma.ticket.count({ where: { ...where, aiProcessed: true } }),
  ]);

  const teamIds = byTeam.map((t) => t.teamId).filter((id) => id !== null);
  const teams = await prisma.team.findMany({
    where: { id: { in: teamIds } },
    select: { id: true, name: true },
  });
  const teamNameById = Object.fromEntries(teams.map((t) => [t.id, t.name]));
  const teamLabel = (id) => (id ? teamNameById[id] || 'Inconnue' : 'Non assignée');

  return res.json({
    total,
    open: openCount,
    resolved: resolvedCount,
    aiProcessed: aiProcessedCount,
    byStatus: byStatus.map((s) => ({ status: s.status, count: s._count })),
    byPriority: byPriority.map((p) => ({ priority: p.priority, count: p._count })),
    byCategory: byCategory
      .map((c) => ({ category: c.category || 'Sans catégorie', count: c._count }))
      .sort((a, b) => b.count - a.count),
    byTeam: byTeam.map((t) => ({
      teamId: t.teamId,
      teamName: teamLabel(t.teamId),
      count: t._count,
    })),
    // Croisement équipe × priorité (barres groupées)
    byTeamPriority: byTeamPriority
      .map((t) => ({ teamId: t.teamId, teamName: teamLabel(t.teamId), priority: t.priority, count: t._count }))
      .sort((a, b) => b.count - a.count),
  });
});

// ── Tableau personnalisé : colonnes, filtres et graphiques au choix ─────────
// Métadonnées des colonnes disponibles (une seule source de vérité, côté serveur)
router.get('/custom-table/fields', async (req, res) => {
  return res.json(getFields());
});

// Valeurs présentes en base pour alimenter les listes de filtres (équipes, catégories…)
router.get('/custom-table/options', async (req, res) => {
  return res.json(await getFilterOptions());
});

// Exécution : lignes du tableau + agrégats du graphique sur le MÊME périmètre
router.post('/custom-table', async (req, res) => {
  return res.json(await runCustomQuery(req.body || {}, req.user));
});

// Pouls système : TOUS les compteurs des widgets « Pouls système » (flottant SystemPulse.jsx
// ET widget du tableau de bord) en UN SEUL appel. Compteurs ciblés (count agrégés, pas de
// groupBy) pour rester léger : le front le sollicite toutes les 60 s.
// Même définition « ouverts », même exclusion de la corbeille et mêmes règles de périmètre
// que buildTicketWhereClause (un demandeur ne compte QUE ses tickets).
router.get('/pulse', async (req, res) => {
  const notPendingApproval = { ...NOT_DELETED, approvalStatus: { notIn: ['PENDING', 'REJECTED'] } };
  const openWhere = { ...notPendingApproval, status: { in: OPEN_STATUSES } };

  // Périmètre demandeur (miroir de isRequesterOnly dans ticketQueryService)
  const requesterOnly = isRequesterOnly(req.user);
  const requesterScope = requesterOnly
    ? {
      OR: [
        { requesterId: req.user.sub },
        { secondaryRequesterId: req.user.sub },
        { requesterIds: { has: req.user.sub } },
        { observers: { some: { id: req.user.sub } } },
      ],
    }
    : {};
  const scopedOpen = { ...openWhere, ...requesterScope };
  const myWhere = requesterOnly
    ? { ...openWhere, ...requesterScope } // pour un demandeur, « les miens » = son propre périmètre
    : {
      ...openWhere,
      OR: [{ assignedToId: req.user.sub }, { assignees: { some: { id: req.user.sub } } }],
    };

  const [
    openTickets,
    slaBreached,
    unassigned,
    myOpenTickets,
    aiDrafts,
    reminders,
    replySuggestions,
    approvals,
    inboxCounts,
    lastEmailSync,
  ] = await Promise.all([
    prisma.ticket.count({ where: scopedOpen }),
    prisma.ticket.count({ where: { ...scopedOpen, slaBreachedAt: { not: null } } }),
    // Même définition « non assigné » que le filtre assignedToId=none de la vue tickets :
    // ni titulaire (assignedToId) ni co-affecté (assignees).
    prisma.ticket.count({ where: { ...scopedOpen, assignedToId: null, assignees: { none: {} } } }),
    prisma.ticket.count({ where: myWhere }),
    prisma.aiEmailDraft.count({ where: { status: 'PENDING' } }),
    prisma.aiEmailDraft.count({ where: { status: 'PENDING', draftKind: 'REMINDER' } }),
    // AND explicite : la portée demandeur porte déjà sur une clé OR, on ne peut pas
    // l'écraser avec l'OR « suggestions ».
    prisma.ticket.count({
      where: {
        ...NOT_DELETED,
        AND: [
          ...(requesterOnly ? [requesterScope] : []),
          { OR: [{ replyOnClosedSuggested: true }, { newTicketSuggested: true }] },
        ],
      },
    }),
    prisma.ticket.count({ where: { ...NOT_DELETED, ...requesterScope, approvalStatus: 'PENDING' } }),
    // Portée identique à la boîte de réception : un demandeur ne voit que SES emails.
    getInboxCounts(await buildEmailScope(req.user)),
    prisma.emailAccount.aggregate({ _max: { lastSyncAt: true } }),
  ]);

  // Santé des connecteurs : réservée à ceux qui ont le droit de la voir (miroir de
  // GET /dashboard/integrations, gating settings.integrations).
  let integrations = null;
  if (await hasPermission(req.user, 'settings.integrations')) {
    const [glpiConfig, emailAccounts, settings, activeProviders, n8nWorkflows] = await Promise.all([
      prisma.apiConfig.findFirst({
        where: { serviceName: { contains: 'glpi', mode: 'insensitive' }, isActive: true },
        select: { baseUrl: true },
      }),
      prisma.emailAccount.count({ where: { isActive: true } }),
      prisma.systemSettings.findUnique({ where: { id: 1 }, select: { aiEnabled: true } }),
      prisma.aiProvider.count({ where: { isDeleted: false, isActive: true } }),
      prisma.n8nWorkflow.findMany({ select: { isActive: true, lastStatus: true } }),
    ]);
    integrations = {
      glpi: { configured: Boolean(glpiConfig?.baseUrl) },
      email: { accounts: emailAccounts },
      ai: { enabled: settings?.aiEnabled ?? true, providers: activeProviders },
      n8n: {
        active: n8nWorkflows.filter((w) => w.isActive).length,
        failing: n8nWorkflows.filter((w) => w.isActive && w.lastStatus === 'error').length,
      },
    };
  }

  return res.json({
    openTickets,
    slaBreached,
    unassigned,
    myOpenTickets,
    aiDrafts,
    reminders,
    replySuggestions,
    approvals,
    inboxErrors: inboxCounts.error, // ERROR + RETRY + DEAD_LETTER
    inboxUnread: inboxCounts.unread,
    inboxProcessing: inboxCounts.pending + inboxCounts.processing,
    lastEmailSyncAt: lastEmailSync?._max?.lastSyncAt || null,
    integrations,
    fetchedAt: new Date().toISOString(),
  });
});

// Charge active par équipe — tickets ouverts (NEW, OPEN, PLANNED, PENDING, WAITING_FOR_USER) groupés par équipe
router.get('/workload-by-team', async (req, res) => {
  const byTeam = await prisma.$queryRaw`
    SELECT "teamId"::int, COUNT(*)::int AS count
    FROM "Ticket"
    WHERE status IN ('NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER')
      AND "approvalStatus" NOT IN ('PENDING', 'REJECTED')
      AND "deletedAt" IS NULL
    GROUP BY "teamId"
    ORDER BY count DESC
  `;

  const teamIds = byTeam.map((t) => t.teamId).filter((id) => id !== null);
  const teams = await prisma.team.findMany({
    where: { id: { in: teamIds } },
    select: { id: true, name: true },
  });
  const teamNameById = Object.fromEntries(teams.map((t) => [t.id, t.name]));

  // Compter aussi les tickets non assignés à une équipe
  const unassigned = byTeam.find((t) => t.teamId === null);

  const result = byTeam
    .filter((t) => t.teamId !== null)
    .map((t) => ({
      teamId: t.teamId,
      teamName: teamNameById[t.teamId] || 'Inconnue',
      count: t.count,
    }));

  if (unassigned) {
    result.push({ teamId: null, teamName: 'Non assignée', count: unassigned.count });
  }

  return res.json(result);
});

// Tickets en attente d'approbation
router.get('/pending-approvals', async (req, res) => {
  const tickets = await prisma.ticket.findMany({
    where: { ...NOT_DELETED, approvalStatus: 'PENDING' },
    include: {
      requester: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
      assignedTo: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
      team: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'asc' },
    take: 10,
  });
  return res.json(tickets);
});

// Nombre de suggestions en attente de décision au Centre de Validation :
// réponse sur ticket fermé + nouvelle demande détectée sur un ticket en cours
router.get('/reply-suggestions-count', async (req, res) => {
  const count = await prisma.ticket.count({
    where: {
      ...NOT_DELETED,
      OR: [{ replyOnClosedSuggested: true }, { newTicketSuggested: true }],
    },
  });
  return res.json({ count });
});

// Activité récente / derniers tickets
router.get('/recent-activity', async (req, res) => {
  const tickets = await prisma.ticket.findMany({
    where: NOT_DELETED,
    include: {
      requester: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
      assignedTo: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
      team: { select: { id: true, name: true } },
    },
    orderBy: { updatedAt: 'desc' },
    take: 8,
  });
  return res.json(tickets);
});

// Tickets que l'IA n'a pas pu trancher avec assez de confiance (fermeture/réouverture refusée,
// limite de scission atteinte) et qui nécessitent une revue humaine.
router.get('/needs-human-review', async (req, res) => {
  const recentEvents = await prisma.ticketEvent.findMany({
    where: { type: 'NEEDS_HUMAN_REVIEW' },
    orderBy: { createdAt: 'desc' },
    take: 20,
    distinct: ['ticketId'],
    include: {
      ticket: { select: { id: true, title: true, status: true, deletedAt: true } },
    },
  });

  const stillWaiting = recentEvents.filter((e) => e.ticket?.status === 'WAITING_FOR_USER' && !e.ticket.deletedAt);
  return res.json(stillWaiting);
});

// Brouillons en attente de validation (réponses IA + relances automatiques)
router.get('/pending-ai-drafts', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(Math.max(1, parseInt(req.query.limit) || 50), 500);
  const skip = (page - 1) * limit;
  const status = req.query.status || 'PENDING';

  const where = { status };
  const [drafts, total] = await Promise.all([
    prisma.aiEmailDraft.findMany({
      where,
      include: {
        ticket: { select: { id: true, title: true, approvalStatus: true, sourceEmail: true, sourceName: true } },
      },
      orderBy: { createdAt: 'asc' },
      skip,
      take: limit,
    }),
    prisma.aiEmailDraft.count({ where }),
  ]);

  return res.json({ items: drafts, total, page, limit, totalPages: Math.ceil(total / limit) });
});

// Statut des intégrations (GLPI, n8n, IA)
router.get('/integrations', requirePermission('settings.integrations'), async (req, res) => {
  const [apiConfigs, n8nWorkflows, aiProviders] = await Promise.all([
    prisma.apiConfig.findMany({ select: { id: true, serviceName: true, baseUrl: true, isActive: true } }),
    prisma.n8nWorkflow.findMany({ select: { id: true, name: true, isActive: true, lastRunAt: true, lastStatus: true } }),
    prisma.aiProvider.findMany({
      where: { isDeleted: false },
      select: {
        id: true,
        name: true,
        label: true,
        isActive: true,
        keys: { select: { id: true, isActive: true, isDefault: true } },
        models: { where: { isDeleted: false }, select: { id: true, name: true, isActive: true, isDefault: true } },
      },
    }),
  ]);

  return res.json({
    apiConfigs: apiConfigs.map((c) => ({
      id: c.id,
      name: c.serviceName,
      connected: c.isActive && !!c.baseUrl,
      isActive: c.isActive,
    })),
    n8nWorkflows: n8nWorkflows.map((w) => ({
      id: w.id,
      name: w.name,
      isActive: w.isActive,
      lastRunAt: w.lastRunAt,
      lastStatus: w.lastStatus,
    })),
    aiProviders: aiProviders.map((p) => ({
      id: p.id,
      name: p.name,
      label: p.label,
      isActive: p.isActive,
      activeKeys: p.keys.filter((k) => k.isActive).length,
      activeModels: p.models.filter((m) => m.isActive).length,
      connected: p.isActive && p.keys.some((k) => k.isActive),
    })),
  });
});

// Performance par technicien
router.get('/technician-performance', requirePermission('tickets.assign'), async (req, res) => {
  const { startDate, endDate, days: daysParam } = req.query;
  const dateFilter = {};
  if (startDate) dateFilter.gte = new Date(startDate);
  else if (daysParam) {
    const days = Math.min(Math.max(parseInt(daysParam, 10) || 0, 1), 365);
    const since = new Date();
    since.setDate(since.getDate() - days);
    since.setHours(0, 0, 0, 0);
    dateFilter.gte = since;
  }
  if (endDate) {
    const end = new Date(endDate);
    if (endDate.length <= 10) end.setHours(23, 59, 59, 999);
    dateFilter.lte = end;
  }
  const ticketDateWhere = dateFilter.gte || dateFilter.lte ? { createdAt: dateFilter } : {};

  const technicians = await prisma.user.findMany({
    where: { role: { in: STAFF_ROLES }, isActive: true },
    select: { id: true, fullName: true, email: true, avatarUrl: true },
  });

  const results = await Promise.all(
    technicians.map(async (tech) => {
      const [assigned, open, solved] = await Promise.all([
        prisma.ticket.count({ where: { ...NOT_DELETED, assignedToId: tech.id, ...ticketDateWhere } }),
        prisma.ticket.count({ where: { ...NOT_DELETED, assignedToId: tech.id, status: { in: OPEN_STATUSES }, ...ticketDateWhere } }),
        prisma.ticket.count({ where: { ...NOT_DELETED, assignedToId: tech.id, status: { in: ['SOLVED', 'CLOSED'] }, ...ticketDateWhere } }),
      ]);
      return { id: tech.id, fullName: tech.fullName, email: tech.email, assigned, open, solved };
    })
  );

  return res.json(results.filter((r) => r.assigned > 0).sort((a, b) => b.assigned - a.assigned));
});

// ── Performance détaillée des techniciens : délais de résolution, SLA, CSAT, temps loggé ──
router.get('/technician-stats', async (req, res) => {
  if (!['SUPERADMIN', 'ADMIN', 'TECHNICIAN', 'HOTLINE'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Accès réservé à l\'équipe' });
  }
  try {
    const { startDate, endDate, teamId, assignedToId } = req.query;
    let since, until, days;
    if (startDate && endDate) {
      since = new Date(startDate);
      since.setHours(0, 0, 0, 0);
      until = new Date(endDate);
      until.setHours(23, 59, 59, 999);
      days = Math.min(Math.ceil((until - since) / (1000 * 60 * 60 * 24)), 365);
    } else {
      days = Math.min(parseInt(req.query.days) || 30, 365);
      until = new Date();
      since = new Date();
      since.setDate(since.getDate() - days);
      since.setHours(0, 0, 0, 0);
    }
    const range = { gte: since, lte: until };
    const memberSelect = { id: true, fullName: true, email: true, teamId: true, avatarUrl: true, role: true };

    // Un technicien ne voit que ses propres stats (écrase les filtres ci-dessus)
    const isolatedToSelf = req.user.role === 'TECHNICIAN';
    const rosterWhere = {
      role: { in: STAFF_ROLES },
      ...(teamId ? { teamId: Number(teamId) } : {}),
      ...(isolatedToSelf ? { id: req.user.sub } : assignedToId ? { id: Number(assignedToId) } : {}),
    };
    const staffUsers = await prisma.user.findMany({ where: { ...rosterWhere, isActive: true }, select: memberSelect });

    // « Toute personne ayant traité un ticket » : un compte hors staff actif (admin ou
    // superadmin désactivé, hotline oublié…) qui a saisi un suivi ou du temps pendant la
    // période garde sa ligne de stats — son activité ne doit pas disparaître de la vue.
    const [followupRows, loggedRows] = await Promise.all([
      prisma.followup.groupBy({ by: ['authorId'], where: { createdAt: range, authorId: { not: null } }, _count: true }),
      prisma.ticketTimeEntry.groupBy({
        by: ['userId'],
        where: { entryDate: range },
        _sum: { minutes: true },
      }),
    ]);
    const followupCounts = Object.fromEntries(followupRows.map((r) => [r.authorId, r._count || 0]));
    const knownIds = new Set(staffUsers.map((u) => u.id));
    const extraIds = [...new Set([
      ...followupRows.map((r) => r.authorId),
      ...loggedRows.map((r) => r.userId),
    ])].filter((id) => id != null && !knownIds.has(id));
    const handledUsers = (!isolatedToSelf && extraIds.length)
      ? await prisma.user.findMany({ where: { ...rosterWhere, id: { in: extraIds } }, select: memberSelect })
      : [];
    const technicians = [...staffUsers, ...handledUsers];
    const memberIds = technicians.map((u) => u.id);

    const teams = await prisma.team.findMany({ select: { id: true, name: true } });
    const teamNames = Object.fromEntries(teams.map((t) => [t.id, t.name]));

    // Clés d'acteur permettant de retrouver les tickets résolus par un membre
    // même s'il n'y était pas affecté (ex. technicien qui prend un ticket du pool).
    const resolutionActorKeys = technicians.flatMap((u) => {
      const keys = [];
      if (u.email) keys.push(u.email);
      if (u.id != null) keys.push(`user:${u.id}`);
      return keys;
    });

    // Tickets de la période liés aux membres : reçus en assignation (titulaire OU
    // co-affecté), saisis par eux (les rôles admin/hotline qui enregistrent pour un
    // utilisateur restent visibles), résolus par eux (acteur de l'événement de
    // résolution), dans la plage créés / résolus / clôturés.
    const tickets = await prisma.ticket.findMany({
      where: {
        ...NOT_DELETED,
        OR: [
          { assignedToId: { in: memberIds } },
          { assignees: { some: { id: { in: memberIds } } } },
          { requesterId: { in: memberIds } },
          ...(resolutionActorKeys.length ? [{
            events: {
              some: {
                type: { in: ['STATUS_CHANGED', 'STATUS_UPDATED', 'CLOSURE_VALIDATED', 'CLOSED_AUTO'] },
                OR: [
                  { actor: { in: resolutionActorKeys } },
                  ...(technicians.some((u) => u.email) ? [{
                    actor: { in: technicians.map((u) => u.email).filter(Boolean), mode: 'insensitive' },
                  }] : []),
                ],
              },
            },
          }] : []),
        ],
        AND: [{ OR: [{ createdAt: range }, { solvedAt: range }, { closedAt: range }] }],
      },
      select: {
        id: true, assignedToId: true, requesterId: true, status: true, createdAt: true,
        solvedAt: true, closedAt: true, firstResponseAt: true,
        slaResolutionDueAt: true, slaBreachedAt: true, csatScore: true,
        assignees: { select: { id: true } },
      },
    });

    // Qui a réellement passé le ticket en Résolu/Fermé (historique TicketEvent).
    // Les tickets sans trace d'acteur conservent l'ancien repli (affectés).
    await attachTicketHistoryInfo(tickets);

    const loggedMinutes = Object.fromEntries(loggedRows.map((r) => [r.userId, r._sum.minutes || 0]));

    const RESOLVED = ['SOLVED', 'CLOSED'];
    const HOUR_MS = 1000 * 60 * 60;
    const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

    const isResolvedByTech = (t, tech) => {
      const r = t.resolvedBy;
      if (r?.source === 'event' && (r.id != null || r.email)) {
        if (r.id != null) return Number(r.id) === Number(tech.id);
        return String(r.email).toLowerCase() === String(tech.email || '').toLowerCase();
      }
      // Repli (tickets historiques sans acteur tracé / clôture automatique) :
      // le ticket compte pour ses techniciens affectés, comme auparavant.
      return t.assignedToId === tech.id || (t.assignees || []).some((a) => a.id === tech.id);
    };

    const stats = technicians.map((tech) => {
      // Le membre « traite » le ticket s'il en est le titulaire ou un co-affecté
      const mine = tickets.filter((t) => t.assignedToId === tech.id || (t.assignees || []).some((a) => a.id === tech.id));
      const createdInPeriod = mine.filter((t) => t.createdAt >= since && t.createdAt <= until);
      // Tickets SAISIS par ce membre (requester) sur la période : compteur « Créés »
      const authoredInPeriod = tickets.filter((t) => t.requesterId === tech.id && t.createdAt >= since && t.createdAt <= until);
      const resolvedInPeriod = tickets.filter(
        (t) => RESOLVED.includes(t.status)
          && (t.solvedAt || t.closedAt) >= since && (t.solvedAt || t.closedAt) <= until
          && isResolvedByTech(t, tech)
      );
      const resolvedDates = resolvedInPeriod.map((t) => t.solvedAt || t.closedAt);
      const withResponse = createdInPeriod.filter((t) => t.firstResponseAt);
      const withSlaResolved = resolvedInPeriod.filter((t) => t.slaResolutionDueAt);
      const slaRespected = resolvedInPeriod.filter((t) => {
        if (!t.slaResolutionDueAt) return false;
        const end = t.solvedAt || t.closedAt;
        return !t.slaBreachedAt && end <= t.slaResolutionDueAt;
      });
      const csatPool = resolvedInPeriod.filter((t) => t.csatScore != null);

      const avgResolutionH = resolvedDates.length
        ? round1(resolvedDates.reduce((s, d, i) => s + (d - resolvedInPeriod[i].createdAt), 0) / resolvedDates.length / HOUR_MS)
        : null;
      const avgFirstResponseH = withResponse.length
        ? round1(withResponse.reduce((s, t) => s + (new Date(t.firstResponseAt) - t.createdAt), 0) / withResponse.length / HOUR_MS)
        : null;

      return {
        id: tech.id,
        fullName: tech.fullName,
        email: tech.email,
        role: tech.role,
        avatarUrl: tech.avatarUrl,
        teamName: teamNames[tech.teamId] || null,
        created: authoredInPeriod.length,
        assigned: createdInPeriod.length,
        open: createdInPeriod.filter((t) => !RESOLVED.includes(t.status)).length,
        resolved: resolvedInPeriod.length,
        followups: followupCounts[tech.id] || 0,
        avgResolutionHours: avgResolutionH,
        avgFirstResponseHours: avgFirstResponseH,
        slaTotal: withSlaResolved.length,
        slaRespected: slaRespected.length,
        slaCompliancePct: withSlaResolved.length ? Math.round((slaRespected.length / withSlaResolved.length) * 100) : null,
        breaches: resolvedInPeriod.filter((t) => t.slaBreachedAt).length,
        csatAvg: csatPool.length ? round1(csatPool.reduce((s, t) => s + t.csatScore, 0) / csatPool.length) : null,
        csatCount: csatPool.length,
        loggedMinutes: loggedMinutes[tech.id] || 0,
      };
    });

    // Totaux globaux pondérés
    const totalResolved = stats.reduce((s, x) => s + x.resolved, 0);
    const weightedResolution = stats.reduce((s, x) => s + (x.avgResolutionHours ?? 0) * x.resolved, 0);
    const totals = {
      technicians: stats.filter((x) => x.assigned > 0 || x.resolved > 0 || x.created > 0 || x.followups > 0).length,
      created: stats.reduce((s, x) => s + x.created, 0),
      assigned: stats.reduce((s, x) => s + x.assigned, 0),
      open: stats.reduce((s, x) => s + x.open, 0),
      resolved: totalResolved,
      followups: stats.reduce((s, x) => s + x.followups, 0),
      avgResolutionHours: totalResolved ? round1(weightedResolution / totalResolved) : null,
      slaTotal: stats.reduce((s, x) => s + x.slaTotal, 0),
      slaRespected: stats.reduce((s, x) => s + x.slaRespected, 0),
      csatAvg: (() => {
        const n = stats.reduce((s, x) => s + x.csatCount, 0);
        return n ? round1(stats.reduce((s, x) => s + (x.csatAvg ?? 0) * x.csatCount, 0) / n) : null;
      })(),
      loggedMinutes: stats.reduce((s, x) => s + x.loggedMinutes, 0),
    };
    totals.slaCompliancePct = totals.slaTotal ? Math.round((totals.slaRespected / totals.slaTotal) * 100) : null;

    // Série journalière créés vs résolus (tous techniciens confondus)
    const trend = {};
    const trendKey = (d) => d.toISOString().slice(0, 10);
    for (let i = 0; i <= days; i++) {
      const d = new Date(since);
      d.setDate(d.getDate() + i);
      trend[trendKey(d)] = { date: trendKey(d), created: 0, resolved: 0 };
    }
    for (const t of tickets) {
      const createdKey = t.createdAt >= since && t.createdAt <= until ? trendKey(t.createdAt) : null;
      if (createdKey && trend[createdKey]) trend[createdKey].created += 1;
      if (!RESOLVED.includes(t.status)) continue;
      const end = t.solvedAt || t.closedAt;
      const resolvedKey = end >= since && end <= until ? trendKey(end) : null;
      if (resolvedKey && trend[resolvedKey]) trend[resolvedKey].resolved += 1;
    }

    return res.json({
      items: stats.sort((a, b) => b.resolved - a.resolved || b.assigned - a.assigned || b.followups - a.followups || b.created - a.created),
      totals,
      trend: Object.values(trend),
      period: { since: since.toISOString(), until: until.toISOString() },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Analyses SLA réelles d'équipe : lancement, historique, consultation ──────
// Mesure, pour chaque ticket : création, validation, assignation, prise en charge
// (premier suivi ou mail d'un membre du support) et résolution ; puis agrège par
// priorité et par technicien et demande à l'IA une évaluation argumentée.
// Chaque lancement est conservé dans l'historique (SlaAnalysis).
async function runSlaAnalysis(req, res) {
  if (!['SUPERADMIN', 'ADMIN', 'TECHNICIAN', 'HOTLINE'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Accès réservé à l\'équipe' });
  }
  try {
    const { startDate, endDate, teamId: rawTeamId, assignedToId: rawAssignedToId, withAi } = req.body || {};
    if (!startDate || !endDate) {
      return res.status(400).json({ error: 'Période requise (startDate et endDate)' });
    }
    const since = new Date(startDate);
    const until = new Date(endDate);
    if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) {
      return res.status(400).json({ error: 'Dates invalides' });
    }
    since.setHours(0, 0, 0, 0);
    until.setHours(23, 59, 59, 999);
    if (until < since) return res.status(400).json({ error: 'La date de fin doit suivre la date de début' });
    // Sécurité : bornage à 1 an pour éviter des analyses ingérables.
    if ((until - since) / (1000 * 60 * 60 * 24) > 366) {
      return res.status(400).json({ error: 'Période limitée à 12 mois' });
    }

    const isolatedToSelf = req.user.role === 'TECHNICIAN';
    let teamId = rawTeamId ? Number(rawTeamId) : null;
    if (isolatedToSelf) {
      // Un technicien n'analyse que sa propre équipe, quel que soit le teamId envoyé.
      const me = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { teamId: true } });
      teamId = me?.teamId || null;
    }
    if (!teamId) return res.status(400).json({ error: 'Sélectionnez une équipe à analyser' });

    const { analyzeTeamSla } = require('../services/technicianSlaAnalysis');
    const analysis = await analyzeTeamSla({
      teamId,
      since,
      until,
      assignedToId: isolatedToSelf ? req.user.sub : (rawAssignedToId ? Number(rawAssignedToId) : null),
      withAi: withAi !== false,
      createdById: req.user.sub,
    });
    return res.json(analysis);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message });
  }
}
router.post('/technician-sla-analyses', runSlaAnalysis);
// Ancien nom conservé : même handler, pour ne pas casser un appel déjà déployé.
router.post('/technician-sla-analysis', runSlaAnalysis);

// Historique des analyses : liste légère (sans le détail figé des tickets).
router.get('/technician-sla-analyses', async (req, res) => {
  if (!['SUPERADMIN', 'ADMIN', 'TECHNICIAN', 'HOTLINE'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Accès réservé à l\'équipe' });
  }
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const teamId = req.query.teamId ? Number(req.query.teamId) : null;
    const where = {
      ...(teamId ? { teamId } : {}),
      // Un technicien ne consulte que ses propres analyses (il n'a vu que ses tickets).
      ...(req.user.role === 'TECHNICIAN' ? { createdById: req.user.sub } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.slaAnalysis.findMany({
        where,
        select: {
          id: true, teamId: true, teamName: true, assignedToId: true,
          periodStart: true, periodEnd: true, ticketCount: true, resolvedCount: true,
          score: true, niveau: true, aiAvailable: true, createdAt: true,
          createdBy: { select: { id: true, fullName: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      prisma.slaAnalysis.count({ where }),
    ]);
    return res.json({ items, total });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Détail complet d'une analyse (métriques + lecture IA + chronologie des tickets).
router.get('/technician-sla-analyses/:id', async (req, res) => {
  if (!['SUPERADMIN', 'ADMIN', 'TECHNICIAN', 'HOTLINE'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Accès réservé à l\'équipe' });
  }
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide' });
    const analysis = await prisma.slaAnalysis.findUnique({
      where: { id },
      include: { createdBy: { select: { id: true, fullName: true } } },
    });
    if (!analysis) return res.status(404).json({ error: 'Analyse introuvable' });
    if (req.user.role === 'TECHNICIAN' && analysis.createdById !== req.user.sub) {
      return res.status(403).json({ error: 'Accès refusé' });
    }
    return res.json({
      id: analysis.id,
      teamId: analysis.teamId,
      team: { id: analysis.teamId, name: analysis.teamName },
      assignedToId: analysis.assignedToId,
      createdBy: analysis.createdBy,
      createdAt: analysis.createdAt,
      period: { since: analysis.periodStart.toISOString(), until: analysis.periodEnd.toISOString() },
      metrics: analysis.metrics,
      ai: analysis.ai,
      tickets: analysis.tickets || [],
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Suppression : l'auteur de l'analyse, ou un administrateur.
router.delete('/technician-sla-analyses/:id', async (req, res) => {
  if (!['SUPERADMIN', 'ADMIN', 'TECHNICIAN', 'HOTLINE'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Accès réservé à l\'équipe' });
  }
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Identifiant invalide' });
    const analysis = await prisma.slaAnalysis.findUnique({ where: { id }, select: { id: true, createdById: true } });
    if (!analysis) return res.status(404).json({ error: 'Analyse introuvable' });
    const isAdmin = ['SUPERADMIN', 'ADMIN'].includes(req.user.role);
    if (!isAdmin && analysis.createdById !== req.user.sub) {
      return res.status(403).json({ error: 'Seul l\'auteur de l\'analyse ou un administrateur peut la supprimer' });
    }
    await prisma.slaAnalysis.delete({ where: { id } });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Tendance d'activité des tickets sur N jours (données réelles)
router.get('/activity-trend', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    let since, until, days;

    if (startDate && endDate) {
      since = new Date(startDate);
      since.setHours(0, 0, 0, 0);
      until = new Date(endDate);
      until.setHours(23, 59, 59, 999);
      // Différence en jours
      const diffTime = Math.abs(until - since);
      days = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      if (days > 365) days = 365; // Sécurité
    } else {
      days = Math.min(parseInt(req.query.days) || 30, 365);
      since = new Date();
      since.setDate(since.getDate() - days);
      since.setHours(0, 0, 0, 0);
      until = new Date();
    }

    // Récupère tous les tickets créés dans la période
    const tickets = await prisma.ticket.findMany({
      where: { ...NOT_DELETED, createdAt: { gte: since, lte: until } },
      select: { createdAt: true, status: true, priority: true },
    });

    // Groupe par jour
    const byDay = {};
    for (let i = 0; i <= days; i++) {
      const d = new Date(since);
      d.setDate(d.getDate() + i);
      const key = d.toISOString().slice(0, 10);
      byDay[key] = { date: key, tickets: 0, resolved: 0 };
    }

    for (const t of tickets) {
      const key = t.createdAt.toISOString().slice(0, 10);
      if (byDay[key]) {
        byDay[key].tickets += 1;
        if (t.status === 'SOLVED' || t.status === 'CLOSED') byDay[key].resolved += 1;
      }
    }

    return res.json(Object.values(byDay));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Export rapport CSV
 router.get('/report', requirePermission('tickets.assign'), async (req, res) => {
   try {
     const { startDate, endDate } = req.query;
     const format = req.query.format === 'pdf' ? 'pdf' : 'csv';
     let since, until, periodStr;

    if (startDate && endDate) {
      since = new Date(startDate);
      since.setHours(0, 0, 0, 0);
      until = new Date(endDate);
      until.setHours(23, 59, 59, 999);
      periodStr = `du ${new Date(startDate).toLocaleDateString('fr-FR')} au ${new Date(endDate).toLocaleDateString('fr-FR')}`;
    } else {
      const days = Math.min(parseInt(req.query.days) || 30, 365);
      since = new Date();
      since.setDate(since.getDate() - days);
      since.setHours(0, 0, 0, 0);
      until = new Date();
      periodStr = `${days} derniers jours`;
    }

    const dateFilter = { gte: since, lte: until };
    const [tickets, techPerf, aiDrafts, byStatus, byPriority, byCategory, byTeam, slaTickets, teams] = await Promise.all([
      prisma.ticket.findMany({
        where: { ...NOT_DELETED, createdAt: dateFilter },
        include: {
          requester: { select: { fullName: true, email: true, avatarUrl: true } },
          assignedTo: { select: { fullName: true, avatarUrl: true } },
          team: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.user.findMany({
        where: { role: { in: STAFF_ROLES }, isActive: true },
        select: { fullName: true, email: true, avatarUrl: true },
      }),
      prisma.aiEmailDraft.count({ where: { status: 'APPROVED', createdAt: dateFilter } }),
      prisma.ticket.groupBy({ by: ['status'], where: { ...NOT_DELETED, createdAt: dateFilter }, _count: true }),
      prisma.ticket.groupBy({ by: ['priority'], where: { ...NOT_DELETED, createdAt: dateFilter }, _count: true }),
      prisma.ticket.groupBy({ by: ['category'], where: { ...NOT_DELETED, createdAt: dateFilter }, _count: true }),
      prisma.ticket.groupBy({ by: ['teamId'], where: { ...NOT_DELETED, createdAt: dateFilter }, _count: true }),
      prisma.ticket.findMany({
        where: { ...NOT_DELETED, createdAt: dateFilter },
        select: {
          priority: true, status: true, slaBreachedAt: true, slaResolutionDueAt: true,
          firstResponseAt: true, csatScore: true, createdAt: true, solvedAt: true, closedAt: true,
        },
      }),
      prisma.team.findMany({ select: { id: true, name: true } }),
    ]);

    const totalTickets = tickets.length;
    const resolved = tickets.filter((t) => ['SOLVED', 'CLOSED'].includes(t.status)).length;
    const p1 = tickets.filter((t) => t.priority === 'P1').length;
    const avgResolution = resolved > 0
      ? Math.round(
          tickets
            .filter((t) => ['SOLVED', 'CLOSED'].includes(t.status))
            .reduce((sum, t) => sum + (new Date(t.updatedAt) - new Date(t.createdAt)), 0) /
            resolved /
            (1000 * 60 * 60)
        )
      : 0;

    // Génération CSV
    const lines = [];
    lines.push(`Rapport ERP ITSM — ${new Date().toLocaleDateString('fr-FR')}`);
    lines.push(`Période: ${periodStr}`);
    lines.push('');
    lines.push('=== RÉSUMÉ ===');
    lines.push(`Total tickets,${totalTickets}`);
    lines.push(`Tickets résolus,${resolved}`);
    lines.push(`Taux résolution,${totalTickets > 0 ? Math.round((resolved / totalTickets) * 100) : 0}%`);
    lines.push(`Tickets P1 critiques,${p1}`);
    lines.push(`Délai résolution moyen (h),${avgResolution}`);
    lines.push(`Brouillons IA approuvés,${aiDrafts}`);
    lines.push(`Techniciens actifs,${techPerf.length}`);
    lines.push('');
    lines.push('=== TICKETS ===');
    lines.push('ID,Titre,Statut,Priorité,Demandeur,Assigné,Équipe,Créé le');
    for (const t of tickets) {
      lines.push([
        t.id,
        `"${(t.title || '').replace(/"/g, '""')}"`,
        t.status,
        t.priority,
        t.requester?.fullName || '',
        t.assignedTo?.fullName || '',
        t.team?.name || 'Non assignée',
        new Date(t.createdAt).toLocaleDateString('fr-FR'),
      ].join(','));
    }

    if (format === 'pdf') {
      // SLA data pour le rapport
      const RESOLVED = ['SOLVED', 'CLOSED'];
      const slaByPriority = {};
      for (const p of ['P1', 'P2', 'P3', 'P4']) {
        const pool = slaTickets.filter((t) => t.priority === p);
        const resolvedPool = pool.filter((t) => RESOLVED.includes(t.status));
        const breached = pool.filter((t) => t.slaBreachedAt);
        const withSla = pool.filter((t) => t.slaResolutionDueAt);
        const avgResolutionH = resolvedPool.length
          ? Math.round(resolvedPool.reduce((sum, t) => sum + (new Date(t.solvedAt) - new Date(t.createdAt)), 0) / resolvedPool.length / (1000 * 60 * 60) * 10) / 10
          : null;
        slaByPriority[p] = {
          total: pool.length,
          resolved: resolvedPool.length,
          breached: breached.length,
          breachRate: withSla.length ? Math.round((breached.length / withSla.length) * 100) : 0,
          avgResolutionHours: avgResolutionH,
        };
      }
      const slaTotals = {
        total: slaTickets.length,
        breached: slaTickets.filter((t) => t.slaBreachedAt).length,
        breachRate: slaTickets.filter((t) => t.slaResolutionDueAt).length
          ? Math.round((slaTickets.filter((t) => t.slaBreachedAt).length / slaTickets.filter((t) => t.slaResolutionDueAt).length) * 100)
          : 0,
      };
      const rated = slaTickets.filter((t) => t.csatScore);
      const csat = {
        average: rated.length ? Math.round((rated.reduce((s, t) => s + t.csatScore, 0) / rated.length) * 10) / 10 : null,
      };

      // Stats techniciens pour le rapport
      const techStats = await prisma.user.findMany({
        where: { role: { in: STAFF_ROLES }, isActive: true },
        select: { id: true, fullName: true },
      });
      const techIds = techStats.map((t) => t.id);
      const techTickets = await prisma.ticket.findMany({
        where: { ...NOT_DELETED, assignedToId: { in: techIds }, createdAt: dateFilter },
        select: { assignedToId: true, status: true, slaBreachedAt: true, slaResolutionDueAt: true, csatScore: true, createdAt: true, solvedAt: true, closedAt: true },
      });

      const enrichedTechStats = techStats.map((tech) => {
        const mine = techTickets.filter((t) => t.assignedToId === tech.id);
        const myResolved = mine.filter((t) => RESOLVED.includes(t.status));
        const withSla = myResolved.filter((t) => t.slaResolutionDueAt);
        const slaRespected = myResolved.filter((t) => !t.slaBreachedAt);
        const csatPool = myResolved.filter((t) => t.csatScore != null);
        const avgH = myResolved.length
          ? Math.round(myResolved.reduce((s, t) => s + (new Date(t.solvedAt || t.closedAt) - new Date(t.createdAt)), 0) / myResolved.length / (1000 * 60 * 60) * 10) / 10
          : null;
        return {
          fullName: tech.fullName,
          assigned: mine.length,
          resolved: myResolved.length,
          slaCompliancePct: withSla.length ? Math.round((slaRespected.length / withSla.length) * 100) : null,
          csatAvg: csatPool.length ? Math.round((csatPool.reduce((s, t) => s + t.csatScore, 0) / csatPool.length) * 10) / 10 : null,
          avgResolutionHours: avgH,
        };
      }).filter((t) => t.assigned > 0).sort((a, b) => b.resolved - a.resolved);

      const pdfBuffer = await generateReport({
        periodStr,
        tickets,
        totalTickets,
        resolved,
        p1,
        avgResolution,
        aiDrafts,
        techCount: techPerf.length,
        byStatus,
        byPriority,
        byCategory,
        byTeam,
        teams,
        slaData: { byPriority: slaByPriority, totals: slaTotals, csat },
        techStats: enrichedTechStats,
      });

      const filename = `rapport-itsm-${new Date().toISOString().slice(0, 10)}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(pdfBuffer);
      return;
    }

    const csv = lines.join('\n');
    const filename = `rapport-itsm-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send('\uFEFF' + csv); // BOM pour Excel
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Pilotage SLA : respect des échéances, temps de réponse/résolution, CSAT ──
router.get('/sla-analytics', requirePermission('tickets.assign'), async (req, res) => {
  try {
    const days = Math.min(parseInt(req.query.days) || 30, 365);
    const since = new Date();
    since.setDate(since.getDate() - days);
    since.setHours(0, 0, 0, 0);

    const tickets = await prisma.ticket.findMany({
      where: { ...NOT_DELETED, createdAt: { gte: since } },
      select: {
        id: true, priority: true, status: true, createdAt: true, solvedAt: true,
        slaBreachedAt: true, slaResolutionDueAt: true, slaResponseDueAt: true,
        firstResponseAt: true, csatScore: true,
      },
    });

    const RESOLVED = ['SOLVED', 'CLOSED'];
    const OPEN = OPEN_STATUSES;

    // Statistiques par priorité
    const byPriority = {};
    for (const p of ['P1', 'P2', 'P3', 'P4']) {
      const pool = tickets.filter((t) => t.priority === p);
      const resolvedPool = pool.filter((t) => RESOLVED.includes(t.status));
      const withSla = pool.filter((t) => t.slaResolutionDueAt || t.slaResponseDueAt);
      const breached = pool.filter((t) => t.slaBreachedAt);
      const avgResolutionH = resolvedPool.length
        ? Math.round(
            resolvedPool.reduce((sum, t) => sum + (new Date(t.solvedAt) - new Date(t.createdAt)), 0) /
            resolvedPool.length / (1000 * 60 * 60) * 10) / 10
        : null;
      const avgFirstResponseH = pool.filter((t) => t.firstResponseAt).length
        ? Math.round(
            pool.filter((t) => t.firstResponseAt)
              .reduce((sum, t) => sum + (new Date(t.firstResponseAt) - new Date(t.createdAt)), 0) /
            pool.filter((t) => t.firstResponseAt).length / (1000 * 60 * 60) * 10) / 10
        : null;
      byPriority[p] = {
        total: pool.length,
        resolved: resolvedPool.length,
        open: pool.filter((t) => OPEN.includes(t.status)).length,
        withSla,
        breached: breached.length,
        breachRate: withSla.length ? Math.round((breached.length / withSla.length) * 100) : 0,
        avgResolutionHours: avgResolutionH,
        avgFirstResponseHours: avgFirstResponseH,
      };
    }

    // Tickets ouverts en retard SLA (échéance de résolution dépassée)
    const overdue = await prisma.ticket.findMany({
      where: {
        ...NOT_DELETED,
        status: { in: OPEN },
        slaResolutionDueAt: { not: null, lt: new Date() },
        slaBreachedAt: null,
      },
      select: { id: true, title: true, priority: true, status: true, slaResolutionDueAt: true, assignedTo: { select: { fullName: true, avatarUrl: true } } },
      orderBy: { slaResolutionDueAt: 'asc' },
      take: 50,
    });

    // CSAT global
    const rated = tickets.filter((t) => t.csatScore);
    const csat = {
      rated: rated.length,
      average: rated.length ? Math.round((rated.reduce((s, t) => s + t.csatScore, 0) / rated.length) * 10) / 10 : null,
      distribution: [5, 4, 3, 2, 1].map((star) => ({ star, count: rated.filter((t) => t.csatScore === star).length })),
    };

    const totals = {
      total: tickets.length,
      breached: tickets.filter((t) => t.slaBreachedAt).length,
      breachRate: tickets.filter((t) => t.slaResponseDueAt || t.slaResolutionDueAt).length
        ? Math.round((tickets.filter((t) => t.slaBreachedAt).length / tickets.filter((t) => t.slaResponseDueAt || t.slaResolutionDueAt).length) * 100)
        : 0,
    };

    return res.json({ days, byPriority, overdue, csat, totals });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Santé des suggestions de clôture : taux d'acceptation sur une fenêtre glissante
// (CLOSURE_VALIDATED vs CLOSURE_REJECTED par la Hotline). Permet de détecter une dérive de l'IA.
// Sert aussi au suivi de l'évolution : série temporelle journalière (suggérées/validées/rejetées)
// et file d'attente actuelle (tickets marqués closeSuggested=true) pour le Centre de Validation.
router.get('/closure-stats', async (req, res) => {
  const days = Math.min(parseInt(req.query.days, 10) || 30, 90);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const groups = await prisma.ticketEvent.groupBy({
    by: ['type'],
    where: { createdAt: { gte: since }, type: { in: ['CLOSURE_VALIDATED', 'CLOSURE_REJECTED'] } },
    _count: true,
  });

  const validated = groups.find((g) => g.type === 'CLOSURE_VALIDATED')?._count || 0;
  const rejected = groups.find((g) => g.type === 'CLOSURE_REJECTED')?._count || 0;
  const total = validated + rejected;

  // Série temporelle journalière : événements de clôture (suggérées + décisions Hotline)
  const events = await prisma.ticketEvent.findMany({
    where: {
      createdAt: { gte: since },
      type: { in: ['CLOSURE_SUGGESTED', 'CLOSURE_VALIDATED', 'CLOSURE_REJECTED'] },
    },
    select: { type: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });

  const toDayKey = (d) => d.toISOString().slice(0, 10);
  const byDay = new Map();
  for (let i = 0; i < days; i++) {
    const d = new Date(since.getTime() + i * 24 * 60 * 60 * 1000);
    byDay.set(toDayKey(d), { date: toDayKey(d), suggested: 0, validated: 0, rejected: 0 });
  }
  for (const e of events) {
    const bucket = byDay.get(toDayKey(new Date(e.createdAt)));
    if (!bucket) continue;
    if (e.type === 'CLOSURE_SUGGESTED') bucket.suggested += 1;
    else if (e.type === 'CLOSURE_VALIDATED') bucket.validated += 1;
    else bucket.rejected += 1;
  }

  const pending = await prisma.ticket.count({ where: { ...NOT_DELETED, closeSuggested: true } });
  const suggested = events.filter((e) => e.type === 'CLOSURE_SUGGESTED').length;

  return res.json({
    days,
    suggested,
    validated,
    rejected,
    total,
    pending,
    acceptanceRate: total > 0 ? Math.round((validated / total) * 1000) / 10 : null,
    lowTrust: await prisma.senderReputation.count({ where: { closureStatus: 'LOW_TRUST_CLOSURE' } }),
    series: [...byDay.values()],
  });
});

// ── Heatmap activité tickets (jour de la semaine × semaine) ──────────────
router.get('/ticket-heatmap', async (req, res) => {
  try {
    const maxWeeks = Math.min(parseInt(req.query.weeks) || 20, 52);
    const since = new Date();
    // Calculer le lundi de début selon le nombre de semaines demandé
    const startDate = new Date();
    const dayOfWeek = startDate.getDay(); // 0=dim, 1=lun...
    const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    startDate.setDate(startDate.getDate() + mondayOffset);
    // Reculer de maxWeeks-1 semaines pour afficher les dernières semaines complètes
    startDate.setDate(startDate.getDate() - (maxWeeks - 1) * 7);

    const tickets = await prisma.ticket.findMany({
      where: { ...NOT_DELETED, createdAt: { gte: startDate } },
      select: { createdAt: true },
    });

    // Grille 7 lignes (lun-dim) × maxWeeks colonnes
    const grid = Array.from({ length: 7 }, () => []);

    const weeks = [];
    const cursor = new Date(startDate);

    for (let w = 0; w < maxWeeks; w++) {
      const weekLabel = `S${w + 1}`;
      weeks.push(weekLabel);
      for (let day = 0; day < 7; day++) {
        grid[day].push({ week: weekLabel, date: cursor.toISOString().slice(0, 10), count: 0 });
        cursor.setDate(cursor.getDate() + 1);
      }
    }

    // Remplir les compteurs
    for (const t of tickets) {
      const d = new Date(t.createdAt);
      const dayIdx = d.getDay() === 0 ? 6 : d.getDay() - 1; // 0=lun, 6=dim
      const diffDays = Math.floor((d - startDate) / (1000 * 60 * 60 * 24));
      const weekIdx = Math.floor(diffDays / 7);

      if (weekIdx >= 0 && weekIdx < maxWeeks && dayIdx >= 0 && dayIdx < 7) {
        grid[dayIdx][weekIdx].count += 1;
      }
    }

    return res.json({
      weeks,
      days: ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'],
      grid: grid.map((row) => row.map((cell) => cell.count)),
      total: tickets.length,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Évolution des tickets dans le temps ────────────────────────────────────
// Série temporelle avec groupement par jour/semaine/mois, filtres multiples.
router.get('/ticket-evolution', async (req, res) => {
  try {
    const {
      startDate, endDate, days: daysParam,
      status, priority, teamId, category, assignedToId, source,
      groupBy: groupByParam,
    } = req.query;

    let since, until, totalDays;
    if (startDate && endDate) {
      since = new Date(startDate);
      since.setHours(0, 0, 0, 0);
      until = new Date(endDate);
      until.setHours(23, 59, 59, 999);
      totalDays = Math.ceil((until - since) / (1000 * 60 * 60 * 24));
    } else {
      totalDays = Math.min(parseInt(daysParam) || 30, 365);
      since = new Date();
      since.setDate(since.getDate() - totalDays);
      since.setHours(0, 0, 0, 0);
      until = new Date();
    }
    if (totalDays > 365) totalDays = 365;

    // Déterminer le groupement (jour/semaine/mois)
    const groupBy = groupByParam || (totalDays > 90 ? 'month' : totalDays > 30 ? 'week' : 'day');

    // Périmètre commun aligné sur /stats et la vue tickets :
    // corbeille exclue + tickets en attente d'approbation ou rejetés exclus.
    const sharedScope = { ...NOT_DELETED, approvalStatus: { notIn: ['PENDING', 'REJECTED'] } };
    if (priority) sharedScope.priority = priority;
    if (teamId) sharedScope.teamId = Number(teamId);
    if (category) sharedScope.category = category;
    if (assignedToId) sharedScope.assignedToId = Number(assignedToId);
    if (source) sharedScope.source = source;

    // Tickets CRÉÉS sur la période (séries créées/P1-P4/SLA, breakdown, taux de réponse)
    const ticketWhere = { ...sharedScope, createdAt: { gte: since, lte: until } };
    if (status) ticketWhere.status = status;

    // Tickets RÉSOLUS sur la période : la résolution doit être survenue pendant, même si le
    // ticket a été créé avant (sinon les « Résolus » de la carte et de la série divergent).
    // Statut résolu exigé : la réouverture ne remet pas solvedAt à null.
    const RESOLVED_STATUSES = ['SOLVED', 'CLOSED'];
    const resolvedStatuses = status
      ? RESOLVED_STATUSES.filter((s) => s === status)
      : RESOLVED_STATUSES;
    const resolvedWhere = {
      ...sharedScope,
      status: { in: resolvedStatuses },
      OR: [{ solvedAt: { gte: since, lte: until } }, { closedAt: { gte: since, lte: until } }],
    };

    const SELECT_FIELDS = {
      id: true, status: true, priority: true, category: true, source: true,
      createdAt: true, solvedAt: true, closedAt: true, teamId: true, assignedToId: true,
      slaBreachedAt: true, firstResponseAt: true,
    };
    const [tickets, resolvedTickets] = await Promise.all([
      prisma.ticket.findMany({ where: ticketWhere, select: SELECT_FIELDS }),
      prisma.ticket.findMany({ where: resolvedWhere, select: SELECT_FIELDS }),
    ]);

    // Fonction de groupement temporel (buckets en date locale, cohérents avec since/until)
    function getDateKey(date) {
      const d = new Date(date);
      if (groupBy === 'month') return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (groupBy === 'week') {
        const startOfYear = new Date(d.getFullYear(), 0, 1);
        const weekNum = Math.ceil(((d - startOfYear) / 86400000 + startOfYear.getDay() + 1) / 7);
        return `${d.getFullYear()}-W${String(weekNum).padStart(2, '0')}`;
      }
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function getLabel(key) {
      if (groupBy === 'month') {
        const [y, m] = key.split('-');
        const monthNames = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Jun', 'Jul', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'];
        return `${monthNames[parseInt(m) - 1]} ${y}`;
      }
      if (groupBy === 'week') return key;
      const d = new Date(key + 'T00:00:00');
      return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    }

    // Construire toutes les clés temporelles
    const allKeys = new Map();
    const cursor = new Date(since);
    while (cursor <= until) {
      const key = getDateKey(cursor);
      if (!allKeys.has(key)) allKeys.set(key, { date: key, label: getLabel(key) });
      if (groupBy === 'day') cursor.setDate(cursor.getDate() + 1);
      else if (groupBy === 'week') cursor.setDate(cursor.getDate() + 7);
      else cursor.setMonth(cursor.getMonth() + 1);
    }

    // Remplir les séries
    const series = {};
    for (const [key, val] of allKeys) {
      series[key] = { ...val, created: 0, resolved: 0, p1: 0, p2: 0, p3: 0, p4: 0, slaBreached: 0 };
    }

    for (const t of tickets) {
      const key = getDateKey(t.createdAt);
      if (series[key]) {
        series[key].created += 1;
        if (t.priority === 'P1') series[key].p1 += 1;
        else if (t.priority === 'P2') series[key].p2 += 1;
        else if (t.priority === 'P3') series[key].p3 += 1;
        else if (t.priority === 'P4') series[key].p4 += 1;
        if (t.slaBreachedAt) series[key].slaBreached += 1;
      }
    }

    // Résolutions bucketisées sur l'instant de résolution (dataset dédié).
    // On retient la date qui tombe DANS la période : un ticket résolu avant puis clos pendant
    // doit rester dans les clés de la série, sinon la carte « Résolus » dépasse sa somme.
    const resolutionDate = (t) => {
      if (t.solvedAt && t.solvedAt >= since && t.solvedAt <= until) return t.solvedAt;
      if (t.closedAt && t.closedAt >= since && t.closedAt <= until) return t.closedAt;
      return t.solvedAt || t.closedAt;
    };
    for (const t of resolvedTickets) {
      const rKey = getDateKey(resolutionDate(t));
      if (series[rKey]) series[rKey].resolved += 1;
    }

    // Totaux : chaque carte = la somme exacte de sa série
    const totalCreated = tickets.length;
    const totalResolved = resolvedTickets.length;
    const totalP1 = tickets.filter((t) => t.priority === 'P1').length;
    const totalBreached = tickets.filter((t) => t.slaBreachedAt).length;
    const totalWithFirstResponse = tickets.filter((t) => t.firstResponseAt).length;
    // Durée moyenne : du ticket à sa PREMIÈRE résolution (solvedAt, sinon closedAt),
    // indépendamment de la date bucketisée (un ticket résolu avant puis clos pendant
    // est compté dans la période, sa durée s'arrête à sa résolution).
    const avgResolutionDays = totalResolved > 0
      ? Math.round(
          resolvedTickets
            .reduce((sum, t) => sum + ((t.solvedAt || t.closedAt) - t.createdAt) / (1000 * 60 * 60 * 24), 0)
          / totalResolved * 10
        ) / 10
      : 0;

    // Répartition par statut/priorité : tickets créés sur la période (cohérent avec « Créés »)
    const statusBreakdown = {};
    for (const t of tickets) {
      statusBreakdown[t.status] = (statusBreakdown[t.status] || 0) + 1;
    }

    // Répartition par priorité (global)
    const priorityBreakdown = {};
    for (const t of tickets) {
      priorityBreakdown[t.priority] = (priorityBreakdown[t.priority] || 0) + 1;
    }

    return res.json({
      series: Object.values(series),
      meta: {
        totalDays,
        groupBy,
        period: { since: since.toISOString(), until: until.toISOString() },
      },
      totals: {
        created: totalCreated,
        resolved: totalResolved,
        p1: totalP1,
        slaBreached: totalBreached,
        avgResolutionDays,
        responseRate: totalCreated > 0 ? Math.round((totalWithFirstResponse / totalCreated) * 100) : 0,
      },
      breakdown: {
        status: Object.entries(statusBreakdown).map(([status, count]) => ({ status, count })),
        priority: Object.entries(priorityBreakdown).map(([priority, count]) => ({ priority, count })),
      },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
