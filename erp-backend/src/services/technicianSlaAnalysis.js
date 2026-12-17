const prisma = require('../prismaClient');
const { getActiveProviders, callProviderWithFallback, callAiWithRetry } = require('./mailAnalyzer');
const { getPrompt } = require('./promptTemplates');
const { parseSlaHours, parseSlaAdvanced, computeSlaDeadlines, resolveSlaStart } = require('./slaService');

// Rôles considérés comme « support » pour la prise en charge et la première réponse.
const STAFF_ROLES = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN'];
const RESOLVED_STATUSES = ['SOLVED', 'CLOSED'];
const HOUR_MS = 1000 * 60 * 60;
const MAX_TICKETS = 2000;
const AI_SAMPLE_SIZE = 60;

const round1 = (n) => (n == null || Number.isNaN(n) ? null : Math.round(n * 10) / 10);
const hoursBetween = (from, to) => (from && to ? (new Date(to) - new Date(from)) / HOUR_MS : null);
const earliest = (...dates) => dates
  .filter(Boolean)
  .map((d) => (d instanceof Date ? d : new Date(d)))
  .filter((d) => !Number.isNaN(d.getTime()))
  .sort((a, b) => a - b)[0] || null;

function average(values) {
  const pool = values.filter((v) => v != null && !Number.isNaN(v));
  if (!pool.length) return null;
  return pool.reduce((s, v) => s + v, 0) / pool.length;
}

function median(values) {
  const pool = values.filter((v) => v != null && !Number.isNaN(v)).sort((a, b) => a - b);
  if (!pool.length) return null;
  const mid = Math.floor(pool.length / 2);
  return pool.length % 2 ? pool[mid] : (pool[mid - 1] + pool[mid]) / 2;
}

/**
 * Construit la chronologie « réelle » d'un ticket : création, validation, assignation,
 * prise en charge et résolution. Fonction pure (aucun accès base) pour rester testable.
 *
 * @param {object} ticket          ticket Prisma (dates + priorités + statut)
 * @param {object} ctx
 * @param {Date|null} ctx.assignmentAt     première assignation connue (TicketEvent/ReassignmentLog)
 * @param {Date|null} ctx.validationAt     approbation hiérarchique (TicketApproval) si approvedAt vide
 * @param {Date|null} ctx.takeoverAt       premier suivi/mail d'un membre du support
 * @param {object} ctx.slaHours            seuils SLA fusionnés (parseSlaHours)
 * @param {object} [ctx.slaAdvanced]       config du moteur SLA avancé (horaires ouvrés)
 * @param {Date} [ctx.now]                 horloge de référence (tests)
 */
function computeTicketTimeline(ticket, {
  assignmentAt = null,
  validationAt = null,
  takeoverAt = null,
  slaHours = {},
  slaAdvanced = null,
  now = new Date(),
} = {}) {
  const createdAt = ticket.createdAt ? new Date(ticket.createdAt) : null;
  const approvedAt = ticket.approvedAt ? new Date(ticket.approvedAt) : (validationAt ? new Date(validationAt) : null);
  const validationRequired = ticket.approvalStatus && ticket.approvalStatus !== 'NOT_REQUIRED';
  const resolvedAt = ticket.solvedAt
    ? new Date(ticket.solvedAt)
    : ticket.closedAt
      ? new Date(ticket.closedAt)
      : null;

  const assignment = earliest(assignmentAt);
  const takeover = earliest(takeoverAt, ticket.firstResponseAt);
  // Un ticket créé déjà assigné n'a pas d'événement ASSIGNED : la création fait foi.
  const effectiveAssignment = assignment || (ticket.assignedToId ? createdAt : null);

  // Point de départ du SLA : approbation si le ticket en dépend, sinon création.
  const slaStart = resolveSlaStart({
    approvalStatus: ticket.approvalStatus,
    approvedAt,
    createdAt,
  });
  // Échéances calculées avec le même moteur que les tickets (mode simple ou avancé).
  const computedDeadlines = slaStart
    ? computeSlaDeadlines({ start: slaStart, priority: ticket.priority, slaHours, slaAdvanced })
    : { slaResponseDueAt: null, slaResolutionDueAt: null };
  const responseDueAt = computedDeadlines.slaResponseDueAt;
  const resolutionDueAt = ticket.slaResolutionDueAt
    ? new Date(ticket.slaResolutionDueAt)
    : computedDeadlines.slaResolutionDueAt;

  // true = respecté, false = dépassé, null = encore en cours / non applicable.
  const responseRespected = takeover
    ? (responseDueAt ? takeover <= responseDueAt : true)
    : (responseDueAt ? (now > responseDueAt ? false : null) : null);
  const resolutionRespected = resolvedAt
    ? (resolutionDueAt ? resolvedAt <= resolutionDueAt : true)
    : (resolutionDueAt ? (now > resolutionDueAt ? false : null) : null);

  return {
    id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    priority: ticket.priority,
    teamId: ticket.teamId ?? null,
    teamName: ticket.team?.name || null,
    assignedToId: ticket.assignedToId ?? null,
    assignedToName: ticket.assignedTo?.fullName || null,
    createdAt: createdAt ? createdAt.toISOString() : null,
    validationAt: approvedAt ? approvedAt.toISOString() : null,
    validationRequired: !!validationRequired,
    assignmentAt: effectiveAssignment ? effectiveAssignment.toISOString() : null,
    takeoverAt: takeover ? takeover.toISOString() : null,
    resolvedAt: resolvedAt ? resolvedAt.toISOString() : null,
    loggedMinutes: ticket._loggedMinutes || 0,
    delays: {
      validationHours: round1(hoursBetween(createdAt, approvedAt)),
      assignmentHours: round1(hoursBetween(createdAt, effectiveAssignment)),
      takeoverHours: round1(hoursBetween(createdAt, takeover)),
      takeoverAfterAssignmentHours: round1(hoursBetween(effectiveAssignment, takeover)),
      resolutionHours: round1(hoursBetween(createdAt, resolvedAt)),
    },
    sla: {
      responseDueAt: responseDueAt ? responseDueAt.toISOString() : null,
      resolutionDueAt: resolutionDueAt ? resolutionDueAt.toISOString() : null,
      responseRespected,
      resolutionRespected,
      breached: !!ticket.slaBreachedAt,
    },
  };
}

/** Agrège les tickets en indicateurs d'équipe (moyennes, médianes, taux). */
function buildTeamMetrics(rows) {
  const total = rows.length;
  const resolved = rows.filter((r) => RESOLVED_STATUSES.includes(r.status));
  const open = total - resolved.length;
  const notAssigned = rows.filter((r) => !r.assignmentAt).length;
  const notTakenOver = rows.filter((r) => !r.takeoverAt).length;
  const validationDelays = rows.map((r) => r.delays.validationHours);
  const assignmentDelays = rows.map((r) => r.delays.assignmentHours);
  const takeoverDelays = rows.map((r) => r.delays.takeoverHours);
  const resolutionDelays = resolved.map((r) => r.delays.resolutionHours);

  const withResponseSla = rows.filter((r) => r.sla.responseRespected !== null);
  const responseOk = rows.filter((r) => r.sla.responseRespected === true);
  const withResolutionSla = rows.filter((r) => r.sla.resolutionRespected !== null);
  const resolutionOk = rows.filter((r) => r.sla.resolutionRespected === true);

  const byPriority = {};
  for (const priority of ['P1', 'P2', 'P3', 'P4']) {
    const pool = rows.filter((r) => r.priority === priority);
    if (!pool.length) continue;
    byPriority[priority] = {
      total: pool.length,
      resolved: pool.filter((r) => RESOLVED_STATUSES.includes(r.status)).length,
      avgTakeoverHours: round1(average(pool.map((r) => r.delays.takeoverHours))),
      avgResolutionHours: round1(average(pool.filter((r) => RESOLVED_STATUSES.includes(r.status)).map((r) => r.delays.resolutionHours))),
      responseLate: pool.filter((r) => r.sla.responseRespected === false).length,
      resolutionLate: pool.filter((r) => r.sla.resolutionRespected === false).length,
      notTakenOver: pool.filter((r) => !r.takeoverAt).length,
    };
  }

  const memberMap = new Map();
  for (const row of rows) {
    if (!row.assignedToId) continue;
    const key = row.assignedToId;
    if (!memberMap.has(key)) {
      memberMap.set(key, {
        memberId: key,
        memberName: row.assignedToName || `#${key}`,
        tickets: 0,
        resolved: 0,
        notTakenOver: 0,
        takeoverDelays: [],
        resolutionDelays: [],
        responseLate: 0,
        resolutionLate: 0,
      });
    }
    const m = memberMap.get(key);
    m.tickets += 1;
    if (RESOLVED_STATUSES.includes(row.status)) {
      m.resolved += 1;
      if (row.delays.resolutionHours != null) m.resolutionDelays.push(row.delays.resolutionHours);
    }
    if (!row.takeoverAt) m.notTakenOver += 1;
    if (row.delays.takeoverHours != null) m.takeoverDelays.push(row.delays.takeoverHours);
    if (row.sla.responseRespected === false) m.responseLate += 1;
    if (row.sla.resolutionRespected === false) m.resolutionLate += 1;
  }
  const byMember = [...memberMap.values()]
    .map((m) => ({
      memberId: m.memberId,
      memberName: m.memberName,
      tickets: m.tickets,
      resolved: m.resolved,
      notTakenOver: m.notTakenOver,
      avgTakeoverHours: round1(average(m.takeoverDelays)),
      avgResolutionHours: round1(average(m.resolutionDelays)),
      responseLate: m.responseLate,
      resolutionLate: m.resolutionLate,
      responseCompliancePct: m.tickets ? Math.round(((m.tickets - m.responseLate) / m.tickets) * 100) : null,
      resolutionCompliancePct: m.tickets ? Math.round(((m.tickets - m.resolutionLate) / m.tickets) * 100) : null,
    }))
    .sort((a, b) => b.tickets - a.tickets);

  return {
    total,
    resolved: resolved.length,
    open,
    notAssigned,
    notTakenOver,
    assigned: total - notAssigned,
    takeoverCount: total - notTakenOver,
    avgValidationHours: round1(average(validationDelays)),
    medianValidationHours: round1(median(validationDelays)),
    avgAssignmentHours: round1(average(assignmentDelays)),
    medianAssignmentHours: round1(median(assignmentDelays)),
    avgTakeoverHours: round1(average(takeoverDelays)),
    medianTakeoverHours: round1(median(takeoverDelays)),
    avgResolutionHours: round1(average(resolutionDelays)),
    medianResolutionHours: round1(median(resolutionDelays)),
    responseSlaTotal: withResponseSla.length,
    responseSlaRespected: responseOk.length,
    responseSlaPct: withResponseSla.length ? Math.round((responseOk.length / withResponseSla.length) * 100) : null,
    resolutionSlaTotal: withResolutionSla.length,
    resolutionSlaRespected: resolutionOk.length,
    resolutionSlaPct: withResolutionSla.length ? Math.round((resolutionOk.length / withResolutionSla.length) * 100) : null,
    breached: rows.filter((r) => r.sla.breached).length,
    loggedMinutes: rows.reduce((s, r) => s + (r.loggedMinutes || 0), 0),
    byPriority,
    byMember,
  };
}

/** Charge les tickets de l'équipe sur la période (créés OU résolus pendant la fenêtre). */
async function loadTeamTickets({ teamId, since, until, assignedToId = null, memberIds = [] }) {
  const range = { gte: since, lte: until };
  // Un ticket appartient à l'équipe s'il lui est rattaché explicitement, s'il est porté par
  // un de ses membres (titulaire ou co-affecté) — sinon un ticket sans teamId disparaîtrait
  // de l'analyse alors que l'équipe l'a bien traité.
  const scope = [{ teamId }];
  if (memberIds.length) {
    scope.push({ assignedToId: { in: memberIds } });
    scope.push({ assignees: { some: { id: { in: memberIds } } } });
  }
  return prisma.ticket.findMany({
    where: {
      deletedAt: null,
      ...(assignedToId ? { assignedToId } : {}),
      AND: [
        { OR: scope },
        { OR: [{ createdAt: range }, { solvedAt: range }, { closedAt: range }] },
      ],
    },
    select: {
      id: true, title: true, status: true, priority: true, teamId: true,
      createdAt: true, solvedAt: true, closedAt: true,
      approvalStatus: true, approvedAt: true,
      assignedToId: true, firstResponseAt: true,
      slaResolutionDueAt: true, slaBreachedAt: true,
      assignedTo: { select: { id: true, fullName: true } },
      team: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'asc' },
    take: MAX_TICKETS,
  });
}

/**
 * Analyse SLA réelle d'une équipe : chronologie des tickets + métriques + lecture IA.
 */
async function analyzeTeamSla({ teamId, since, until, assignedToId = null, withAi = true, createdById = null }) {
  const team = await prisma.team.findUnique({ where: { id: Number(teamId) }, select: { id: true, name: true } });
  if (!team) {
    const err = new Error('Équipe introuvable');
    err.statusCode = 404;
    throw err;
  }

  const members = await prisma.user.findMany({
    where: { teamId: team.id, role: { in: STAFF_ROLES } },
    select: { id: true },
  });
  const [tickets, settings, staff] = await Promise.all([
    loadTeamTickets({
      teamId: team.id,
      since,
      until,
      assignedToId,
      memberIds: members.map((u) => u.id),
    }),
    prisma.systemSettings.findUnique({ where: { id: 1 }, select: { slaHours: true } }),
    prisma.user.findMany({ where: { role: { in: STAFF_ROLES } }, select: { email: true } }),
  ]);

  const ticketIds = tickets.map((t) => t.id);
  let assignmentEvents = [];
  let reassignments = [];
  let followups = [];
  let outboundMessages = [];
  let staffInboundMessages = [];
  let approvals = [];
  let timeEntries = [];

  if (ticketIds.length) {
    const staffEmails = staff.map((s) => (s.email || '').toLowerCase()).filter(Boolean);
    [assignmentEvents, reassignments, followups, outboundMessages, staffInboundMessages, approvals, timeEntries] = await Promise.all([
      prisma.ticketEvent.findMany({
        where: { ticketId: { in: ticketIds }, type: { in: ['ASSIGNED', 'APPROVED'] } },
        select: { ticketId: true, type: true, createdAt: true, payload: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.reassignmentLog.findMany({
        where: { ticketId: { in: ticketIds } },
        select: { ticketId: true, createdAt: true, newTechnicianId: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.followup.findMany({
        where: {
          ticketId: { in: ticketIds },
          author: { is: { role: { in: STAFF_ROLES } } },
        },
        select: { ticketId: true, createdAt: true, isPrivate: true, authorId: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.ticketMessage.findMany({
        where: { ticketId: { in: ticketIds }, direction: 'OUTBOUND' },
        select: { ticketId: true, timestamp: true, createdAt: true },
        orderBy: { timestamp: 'asc' },
      }),
      staffEmails.length
        ? prisma.ticketMessage.findMany({
          where: {
            ticketId: { in: ticketIds },
            direction: 'INBOUND',
            sender: { in: staffEmails, mode: 'insensitive' },
          },
          select: { ticketId: true, timestamp: true, createdAt: true },
          orderBy: { timestamp: 'asc' },
        })
        : [],
      prisma.ticketApproval.findMany({
        where: { ticketId: { in: ticketIds }, status: 'APPROVED' },
        select: { ticketId: true, decidedAt: true },
        orderBy: { decidedAt: 'asc' },
      }),
      prisma.ticketTimeEntry.groupBy({
        by: ['ticketId'],
        where: { ticketId: { in: ticketIds } },
        _sum: { minutes: true },
      }),
    ]);
  }

  const index = (rows, key, value) => {
    const map = new Map();
    for (const row of rows) {
      const k = row[key];
      if (k == null) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(value(row));
    }
    return map;
  };

  const assignmentByTicket = index(
    assignmentEvents.filter((e) => e.type === 'ASSIGNED'),
    'ticketId',
    (r) => ({ at: r.createdAt, to: r.payload?.to })
  );
  const reassignmentByTicket = index(reassignments, 'ticketId', (r) => ({ at: r.createdAt, to: r.newTechnicianId }));
  const followupByTicket = index(followups, 'ticketId', (r) => r.createdAt);
  const outboundByTicket = index(outboundMessages, 'ticketId', (r) => r.timestamp || r.createdAt);
  const staffInboundByTicket = index(staffInboundMessages, 'ticketId', (r) => r.timestamp || r.createdAt);
  const approvalByTicket = index(approvals, 'ticketId', (r) => r.decidedAt);
  // Repli : journal d'audit du ticket (événement APPROVED) quand approvedAt et TicketApproval manquent.
  for (const event of assignmentEvents) {
    if (event.type !== 'APPROVED') continue;
    const list = approvalByTicket.get(event.ticketId) || [];
    list.push(event.createdAt);
    approvalByTicket.set(event.ticketId, list);
  }
  const loggedByTicket = new Map(timeEntries.map((r) => [r.ticketId, r._sum.minutes || 0]));

  // Première assignation : on privilégie celle du technicien porteur du ticket, sinon la plus ancienne.
  const pickAssignment = (ticket) => {
    const candidates = [
      ...(assignmentByTicket.get(ticket.id) || []),
      ...(reassignmentByTicket.get(ticket.id) || []),
    ].filter((c) => c.at);
    if (!candidates.length) return null;
    const target = ticket.assignedToId;
    const matching = candidates
      .filter((c) => c.to != null && Number(c.to) === Number(target))
      .sort((a, b) => new Date(a.at) - new Date(b.at));
    if (matching.length) return matching[0].at;
    return candidates.sort((a, b) => new Date(a.at) - new Date(b.at))[0].at;
  };

  const allSlaHours = parseSlaHours(settings?.slaHours);
  const allSlaAdvanced = parseSlaAdvanced(settings?.slaAdvancedConfig);
  const now = new Date();

  const rows = tickets.map((ticket) => computeTicketTimeline(
    { ...ticket, _loggedMinutes: loggedByTicket.get(ticket.id) || 0 },
    {
      assignmentAt: pickAssignment(ticket),
      validationAt: earliest(...(approvalByTicket.get(ticket.id) || [])),
      takeoverAt: earliest(
        ...(followupByTicket.get(ticket.id) || []),
        ...(outboundByTicket.get(ticket.id) || []),
        ...(staffInboundByTicket.get(ticket.id) || []),
      ),
      slaHours: allSlaHours,
      slaAdvanced: allSlaAdvanced,
      now,
    }
  ));

  const metrics = buildTeamMetrics(rows);
  const result = {
    team: { id: team.id, name: team.name },
    period: { since: since.toISOString(), until: until.toISOString() },
    metrics,
    tickets: rows,
    ai: null,
    generatedAt: now.toISOString(),
  };

  if (withAi) {
    result.ai = await runAiEvaluation({ team, rows, metrics, since, until });
  }

  // Historique : chaque lancement est figé en base (métriques, lecture IA, tickets).
  // Une panne d'écriture ne doit pas priver l'utilisateur de son analyse : on la renvoie
  // quand même, simplement sans identifiant d'historique.
  try {
    const saved = await prisma.slaAnalysis.create({
      data: {
        teamId: team.id,
        teamName: team.name,
        assignedToId: assignedToId || null,
        createdById: createdById || null,
        periodStart: since,
        periodEnd: until,
        ticketCount: metrics.total,
        resolvedCount: metrics.resolved,
        score: result.ai?.scoreGlobal ?? null,
        niveau: result.ai?.niveau ?? null,
        aiAvailable: !!result.ai?.available,
        metrics,
        ai: result.ai || null,
        tickets: rows,
        createdAt: now,
      },
      select: { id: true, createdAt: true },
    });

    return {
      ...result,
      id: saved.id,
      assignedToId: assignedToId || null,
      createdAt: saved.createdAt.toISOString(),
    };
  } catch (err) {
    console.error('[sla-analysis] historique non enregistré:', err.message);
    return { ...result, id: null, assignedToId: assignedToId || null };
  }
}

function formatSample(rows) {
  const sample = rows.slice(0, AI_SAMPLE_SIZE);
  const fmt = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');
  const hours = (v) => (v == null ? '—' : `${v} h`);
  return sample.map((r) => [
    `#${r.id}`,
    r.priority || '—',
    r.status || '—',
    r.assignedToName || 'non assigné',
    `créé ${fmt(r.createdAt)}`,
    `validé ${fmt(r.validationAt)}`,
    `assigné ${fmt(r.assignmentAt)}`,
    `pris en charge ${fmt(r.takeoverAt)}`,
    `résolu ${fmt(r.resolvedAt)}`,
    `prise en charge ${hours(r.delays.takeoverHours)}`,
    `résolution ${hours(r.delays.resolutionHours)}`,
    `SLA réponse ${r.sla.responseRespected === true ? 'OK' : r.sla.responseRespected === false ? 'DÉPASSÉ' : 'en cours'}`,
    `SLA résolution ${r.sla.resolutionRespected === true ? 'OK' : r.sla.resolutionRespected === false ? 'DÉPASSÉ' : 'en cours'}`,
  ].join(' | ')).join('\n');
}

function formatNumber(v, suffix = '') {
  return v == null ? 'non mesurable' : `${v}${suffix}`;
}

function parseAiJson(raw) {
  const text = String(raw || '').replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('Réponse IA non exploitable');
  return JSON.parse(text.slice(start, end + 1));
}

async function runAiEvaluation({ team, rows, metrics, since, until }) {
  const periodLabel = `${new Date(since).toLocaleDateString('fr-FR')} → ${new Date(until).toLocaleDateString('fr-FR')}`;
  const byPriority = Object.entries(metrics.byPriority)
    .map(([p, m]) => `${p}: ${m.total} tickets, ${m.resolved} résolus, prise en charge moy. ${formatNumber(m.avgTakeoverHours, ' h')}, résolution moy. ${formatNumber(m.avgResolutionHours, ' h')}, réponse en retard ${m.responseLate}, résolution en retard ${m.resolutionLate}, jamais pris en charge ${m.notTakenOver}`)
    .join('\n') || 'Aucune donnée par priorité';
  const byMember = metrics.byMember
    .map((m) => `${m.memberName}: ${m.tickets} tickets, ${m.resolved} résolus, prise en charge moy. ${formatNumber(m.avgTakeoverHours, ' h')}, résolution moy. ${formatNumber(m.avgResolutionHours, ' h')}, réponse en retard ${m.responseLate}, résolution en retard ${m.resolutionLate}, jamais pris en charge ${m.notTakenOver}`)
    .join('\n') || 'Aucun membre identifié';

  try {
    const providers = await getActiveProviders();
    if (!providers.length) {
      return { available: false, error: 'Aucun fournisseur IA configuré (Paramètres → Intelligence Artificielle)' };
    }
    const prompt = await getPrompt('technicianSlaAnalysis', {
      teamName: team.name,
      period: periodLabel,
      ticketCount: String(metrics.total),
      resolvedCount: String(metrics.resolved),
      openCount: String(metrics.open),
      notAssigned: String(metrics.notAssigned),
      notTakenOver: String(metrics.notTakenOver),
      avgValidationHours: formatNumber(metrics.avgValidationHours, ' h'),
      medianValidationHours: formatNumber(metrics.medianValidationHours, ' h'),
      avgAssignmentHours: formatNumber(metrics.avgAssignmentHours, ' h'),
      avgTakeoverHours: formatNumber(metrics.avgTakeoverHours, ' h'),
      medianTakeoverHours: formatNumber(metrics.medianTakeoverHours, ' h'),
      avgResolutionHours: formatNumber(metrics.avgResolutionHours, ' h'),
      responseSlaPct: formatNumber(metrics.responseSlaPct, ' %'),
      resolutionSlaPct: formatNumber(metrics.resolutionSlaPct, ' %'),
      breached: String(metrics.breached),
      byPriority,
      byMember,
      ticketsSample: formatSample(rows) || 'Aucun ticket',
    });
    const raw = await callAiWithRetry(
      () => callProviderWithFallback(providers, prompt, 'background', { source: 'technicianSlaAnalysis' }),
      { maxRetries: 2, baseDelay: 1000 }
    );
    const parsed = parseAiJson(raw);
    return {
      available: true,
      scoreGlobal: Number.isFinite(Number(parsed.scoreGlobal)) ? Math.max(0, Math.min(100, Math.round(Number(parsed.scoreGlobal)))) : null,
      niveau: parsed.niveau ? String(parsed.niveau) : null,
      resume: parsed.resume ? String(parsed.resume) : null,
      pointsForts: Array.isArray(parsed.pointsForts) ? parsed.pointsForts.map(String).slice(0, 10) : [],
      pointsFaibles: Array.isArray(parsed.pointsFaibles) ? parsed.pointsFaibles.map(String).slice(0, 10) : [],
      recommandations: Array.isArray(parsed.recommandations)
        ? parsed.recommandations.slice(0, 10).map((r) => ({
          priorite: r?.priorite ? String(r.priorite) : 'MOYENNE',
          action: r?.action ? String(r.action) : '',
          impact: r?.impact ? String(r.impact) : '',
        })).filter((r) => r.action)
        : [],
      alertes: Array.isArray(parsed.alertes)
        ? parsed.alertes.slice(0, 20).map((a) => {
          const id = Number(String(a?.ticketId ?? '').replace(/[^\d]/g, ''));
          return {
            ticketId: Number.isFinite(id) && id > 0 ? id : null,
            message: a?.message ? String(a.message) : String(a || ''),
          };
        }).filter((a) => a.message)
        : [],
      evaluationMembres: Array.isArray(parsed.evaluationMembres)
        ? parsed.evaluationMembres.slice(0, 50).map((m) => ({
          membre: m?.membre ? String(m.membre) : '',
          note: Number.isFinite(Number(m?.note)) ? Math.max(0, Math.min(100, Math.round(Number(m.note)))) : null,
          commentaire: m?.commentaire ? String(m.commentaire) : '',
        })).filter((m) => m.membre)
        : [],
    };
  } catch (err) {
    return { available: false, error: err.message || 'Analyse IA indisponible' };
  }
}

module.exports = {
  STAFF_ROLES,
  computeTicketTimeline,
  buildTeamMetrics,
  analyzeTeamSla,
};
