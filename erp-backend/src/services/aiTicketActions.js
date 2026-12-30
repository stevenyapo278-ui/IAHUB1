// ── Actions métier de l'agent IA ─────────────────────────────────────────────
// Les outils d'écriture du chatbot texte et de l'assistant vocal partagent ces
// fonctions : une seule implémentation, donc un seul comportement (RBAC, gardes,
// événements, emails). Les fonctions ne vérifient PAS la politique d'outil :
// `authorizeToolCall` est appelé en amont par chatbotService/voiceLive.

const prisma = require('../prismaClient');
const { logEvent } = require('./ticketEvent');
const { applySla } = require('./slaService');
const { escalateTicket, ESCALATABLE_STATUSES } = require('./escalationService');
const { sendRequesterFacingEmail, buildEmailLayout } = require('./emailSender');
const { emitTicketUpdated } = require('../utils/socket');
const { normalizeLinkType, normalizeLinkEndpoints } = require('../utils/ticketLinks');
const { buildKnowledgeContextHeader, buildEmbeddingText } = require('../utils/chunkContext');
const { generateEmbedding, toVectorLiteral } = require('../utils/embeddings');
const { auditLog } = require('./auditLogService');

const OPEN_STATUSES = ['NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'];
const PRIORITIES = ['P1', 'P2', 'P3', 'P4'];
const CLOSE_TARGETS = ['SOLVED', 'CLOSED'];
const MAX_BULK = 100;

function toId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function findTicketOrThrow(ticketId) {
  const id = toId(ticketId);
  if (!id) throw new Error('Numéro de ticket invalide.');
  const ticket = await prisma.ticket.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true, title: true, status: true, priority: true, category: true,
      teamId: true, assignedToId: true, locationId: true, locationName: true,
      requesterId: true,
      requester: { select: { id: true, fullName: true, email: true } },
      sourceEmail: true, sourceName: true, sourceSubject: true,
      team: { select: { id: true, name: true } },
      assignedTo: { select: { id: true, fullName: true, email: true } },
    },
  });
  if (!ticket) throw new Error(`Ticket #${id} introuvable.`);
  return ticket;
}

// ── Modification d'un ticket ────────────────────────────────────────────────
async function resolveTeamByName(name) {
  if (!name) return null;
  const team = await prisma.team.findFirst({
    where: { name: { equals: String(name).trim(), mode: 'insensitive' } },
    select: { id: true, name: true },
  });
  if (!team) throw new Error(`Équipe introuvable : ${name}`);
  return team;
}

async function resolveTechnician(name, { teamId = null } = {}) {
  if (!name) return null;
  const query = String(name).trim();
  const user = await prisma.user.findFirst({
    where: {
      isActive: true,
      role: 'TECHNICIAN',
      ...(teamId ? { teamId } : {}),
      OR: [
        { fullName: { equals: query, mode: 'insensitive' } },
        { email: { equals: query, mode: 'insensitive' } },
        { fullName: { contains: query, mode: 'insensitive' } },
      ],
    },
    select: { id: true, fullName: true, email: true, teamId: true },
  });
  if (!user) throw new Error(`Technicien introuvable : ${name}`);
  return user;
}

async function resolveLocationByName(name) {
  if (!name) return null;
  const location = await prisma.location.findFirst({
    where: { name: { contains: String(name).trim(), mode: 'insensitive' } },
    select: { id: true, name: true, completename: true },
  });
  if (!location) throw new Error(`Lieu introuvable : ${name}`);
  return location;
}

async function updateTicket(ticketId, args = {}, user = null) {
  const ticket = await findTicketOrThrow(ticketId);
  const data = {};
  const changes = [];

  if (args.priority) {
    const priority = String(args.priority).toUpperCase();
    if (!PRIORITIES.includes(priority)) throw new Error('Priorité invalide (P1, P2, P3 ou P4).');
    if (priority !== ticket.priority) {
      data.priority = priority;
      changes.push({ field: 'priority', from: ticket.priority, to: priority });
    }
  }
  if (args.category !== undefined && args.category !== null && String(args.category).trim()) {
    const category = String(args.category).trim();
    if (category !== ticket.category) {
      data.category = category;
      changes.push({ field: 'category', from: ticket.category, to: category });
    }
  }
  let targetTeam = null;
  if (args.team) {
    targetTeam = await resolveTeamByName(args.team);
    if (targetTeam.id !== ticket.teamId) {
      data.teamId = targetTeam.id;
      changes.push({ field: 'team', from: ticket.team?.name || null, to: targetTeam.name });
    }
  }
  if (args.assignedTo) {
    const technician = await resolveTechnician(args.assignedTo, { teamId: data.teamId || ticket.teamId });
    if (technician.id !== ticket.assignedToId) {
      data.assignedToId = technician.id;
      changes.push({ field: 'assignedTo', from: ticket.assignedTo?.fullName || null, to: technician.fullName });
    }
  }
  if (args.locationName) {
    const location = await resolveLocationByName(args.locationName);
    if (location.id !== ticket.locationId) {
      data.locationId = location.id;
      data.locationName = location.completename || location.name;
      changes.push({ field: 'location', from: ticket.locationName || null, to: data.locationName });
    }
  }

  if (Object.keys(data).length === 0) {
    return { success: true, ticketId: ticket.id, message: 'Aucune modification nécessaire : le ticket est déjà dans cet état.', changes: [] };
  }

  const updated = await prisma.ticket.update({
    where: { id: ticket.id },
    data,
    select: { id: true, title: true, status: true, priority: true, category: true, teamId: true, assignedToId: true, locationName: true },
  });

  if (data.priority || data.teamId || data.assignedToId) {
    try { await applySla(updated); } catch { /* SLA recalculé au prochain cycle */ }
  }
  try {
    await logEvent(ticket.id, 'TICKET_UPDATED', user?.email || 'ASSISTANT_IA', { changes, via: 'AI' });
  } catch { /* journalisation non bloquante */ }
  try { emitTicketUpdated(updated); } catch { /* Socket.IO optionnel */ }
  auditLog('AI_TICKET_UPDATED', {
    actor: user,
    targetType: 'Ticket',
    targetId: ticket.id,
    targetLabel: ticket.title,
    metadata: { changes, via: 'AI' },
  }).catch(() => {});

  return {
    success: true,
    ticketId: updated.id,
    title: updated.title,
    message: `Ticket #${updated.id} mis à jour (${changes.map((c) => c.field).join(', ')}).`,
    changes,
    ticket: updated,
  };
}

// ── Escalade ────────────────────────────────────────────────────────────────
async function escalateTicketFromAI(ticketId, args = {}, user = null) {
  const ticket = await findTicketOrThrow(ticketId);
  // Même plafond que la route manuelle : un TECHNICIAN ne peut escalader que
  // les tickets de SON ÉQUIPE (l'outil IA ne doit pas contourner le garde-fou).
  if (user?.role === 'TECHNICIAN' && (!ticket.teamId || ticket.teamId !== user.teamId)) {
    throw new Error("Vous ne pouvez escalader qu'un ticket de votre équipe.");
  }
  if (!ESCALATABLE_STATUSES.includes(ticket.status)) {
    throw new Error("Impossible d'escalader un ticket résolu, fermé ou rejeté.");
  }
  const team = args.targetTeam ? await resolveTeamByName(args.targetTeam) : ticket.team;
  if (!team) throw new Error("Indiquez l'équipe cible de l'escalade.");
  const technician = args.targetTechnician
    ? await resolveTechnician(args.targetTechnician, { teamId: team.id })
    : undefined;

  const result = await escalateTicket(ticket.id, {
    reason: args.reason ? String(args.reason).slice(0, 1000) : null,
    actor: user?.email || 'ASSISTANT_IA',
    source: 'ai',
    targetTeamId: team.id,
    ...(technician ? { assignedToId: technician.id } : {}),
  });

  auditLog('AI_TICKET_ESCALATED', {
    actor: user,
    targetType: 'Ticket',
    targetId: ticket.id,
    targetLabel: ticket.title,
    metadata: { targetTeam: team.name, targetTechnician: technician?.fullName || null, reason: args.reason || null },
  }).catch(() => {});

  return {
    success: true,
    ticketId: ticket.id,
    message: `Ticket #${ticket.id} escaladé vers l'équipe ${team.name}${technician ? ` (${technician.fullName})` : ''}.`,
    team: team.name,
    technician: technician?.fullName || null,
    result: result && typeof result === 'object' ? { id: result.id, status: result.status } : undefined,
  };
}

// ── Temps passé ─────────────────────────────────────────────────────────────
async function addTicketTime(ticketId, args = {}, user = null) {
  const ticket = await findTicketOrThrow(ticketId);
  const minutes = Number(args.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error('La durée doit être comprise entre 1 et 1440 minutes.');
  }
  let entryDate = new Date();
  if (args.entryDate) {
    const parsed = new Date(args.entryDate);
    if (Number.isNaN(parsed.getTime())) throw new Error('Date de saisie invalide.');
    entryDate = parsed;
  }
  const userId = Number(user?.sub || user?.id);
  if (!Number.isInteger(userId) || userId <= 0) throw new Error('Utilisateur introuvable pour la saisie du temps.');
  const entry = await prisma.ticketTimeEntry.create({
    data: {
      ticketId: ticket.id,
      userId,
      minutes,
      description: args.description ? String(args.description).slice(0, 2000) : null,
      entryDate,
    },
  });
  try {
    await logEvent(ticket.id, 'TICKET_UPDATED', user?.email || 'ASSISTANT_IA', { action: 'TIME_ADDED', minutes, entryId: entry.id, via: 'AI' });
  } catch { /* non bloquant */ }
  auditLog('AI_TICKET_TIME_ADDED', {
    actor: user,
    targetType: 'Ticket',
    targetId: ticket.id,
    targetLabel: ticket.title,
    metadata: { minutes, entryId: entry.id },
  }).catch(() => {});
  return {
    success: true,
    ticketId: ticket.id,
    entryId: entry.id,
    minutes,
    message: `${minutes} minute(s) ajoutée(s) au ticket #${ticket.id}.`,
  };
}

// ── Liens entre tickets ─────────────────────────────────────────────────────
async function linkTickets(ticketId, targetTicketId, linkType = 'RELATED', user = null) {
  const source = await findTicketOrThrow(ticketId);
  const target = await findTicketOrThrow(targetTicketId);
  if (source.id === target.id) throw new Error('Impossible de lier un ticket à lui-même.');
  const type = normalizeLinkType(linkType);
  const { idA, idB } = normalizeLinkEndpoints(source.id, target.id);
  const existing = await prisma.ticketLink.findFirst({ where: { ticketAId: idA, ticketBId: idB, type } });
  if (existing) {
    return { success: true, alreadyLinked: true, message: `Les tickets #${source.id} et #${target.id} sont déjà liés (${type}).` };
  }
  const link = await prisma.ticketLink.create({
    data: { ticketAId: idA, ticketBId: idB, type, createdById: user?.sub || user?.id || null },
  });
  await Promise.all([
    logEvent(source.id, 'LINKED', user?.email || 'ASSISTANT_IA', { linkedTicketId: target.id, type, via: 'AI' }).catch(() => {}),
    logEvent(target.id, 'LINKED', user?.email || 'ASSISTANT_IA', { linkedTicketId: source.id, type, via: 'AI' }).catch(() => {}),
  ]);
  auditLog('AI_TICKETS_LINKED', {
    actor: user,
    targetType: 'Ticket',
    targetId: source.id,
    targetLabel: source.title,
    metadata: { linkedTicketId: target.id, type },
  }).catch(() => {});
  return {
    success: true,
    linkId: link.id,
    message: `Ticket #${source.id} lié au ticket #${target.id} (${type}).`,
  };
}

// ── Réponse au demandeur ────────────────────────────────────────────────────
async function replyToRequester(ticketId, args = {}, user = null) {
  const ticket = await findTicketOrThrow(ticketId);
  const message = String(args.message || '').trim();
  if (!message) throw new Error('Le message est requis.');
  const to = ticket.requester?.email || ticket.sourceEmail;
  if (!to) throw new Error("Aucune adresse email n'est disponible pour le demandeur de ce ticket.");

  const subject = String(args.subject || ticket.sourceSubject || ticket.title || `Ticket #${ticket.id}`).trim();
  const bodyHtml = buildEmailLayout({
    headerTitle: `Réponse au ticket #${ticket.id}`,
    headerSubtitle: ticket.title,
    children: `<p style="color:#374151;font-size:14px;line-height:1.7;margin:0">${escapeHtml(message).replace(/\n/g, '<br/>')}</p>`,
  });
  await sendRequesterFacingEmail({ ticketId: ticket.id, to, subject, bodyHtml, saveAsMessage: true });
  await logEvent(ticket.id, 'EMAIL_SENT', user?.email || 'ASSISTANT_IA', { via: 'AI', to, subject, action: 'REQUESTER_REPLIED' }).catch(() => {});
  auditLog('AI_REQUESTER_REPLIED', {
    actor: user,
    targetType: 'Ticket',
    targetId: ticket.id,
    targetLabel: ticket.title,
    metadata: { to, subject },
  }).catch(() => {});
  return {
    success: true,
    ticketId: ticket.id,
    to,
    subject,
    message: `Réponse envoyée au demandeur du ticket #${ticket.id} (${to}).`,
  };
}

// ── Clôture en masse ────────────────────────────────────────────────────────
function buildBulkCloseWhere(args = {}) {
  const where = { deletedAt: null, approvalStatus: { notIn: ['PENDING', 'REJECTED'] } };
  const ids = Array.isArray(args.ticketIds)
    ? args.ticketIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  if (ids.length > 0) {
    where.id = { in: ids.slice(0, MAX_BULK) };
    where.status = { notIn: ['SOLVED', 'CLOSED'] };
  } else {
    const status = String(args.status || 'OPEN_GROUP').toUpperCase();
    if (status === 'OPEN_GROUP' || status === 'OPEN') where.status = { in: OPEN_STATUSES };
    else if (status === 'PENDING_GROUP') where.status = { in: ['PENDING', 'WAITING_FOR_USER'] };
    else if (status === 'NOT_CLOSED') where.status = { notIn: ['SOLVED', 'CLOSED'] };
    else where.status = status;
  }
  if (args.priority) where.priority = String(args.priority).toUpperCase();
  if (args.category) where.category = { contains: String(args.category), mode: 'insensitive' };
  if (args.search) {
    where.OR = [
      { title: { contains: String(args.search), mode: 'insensitive' } },
      { content: { contains: String(args.search), mode: 'insensitive' } },
    ];
  }
  return where;
}

async function previewBulkClose(args = {}) {
  const where = buildBulkCloseWhere(args);
  if (args.team) {
    const team = await resolveTeamByName(args.team);
    where.teamId = team.id;
  }
  const [count, sample] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      take: 8,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, status: true, priority: true },
    }),
  ]);
  return { count, sample, capped: Math.min(count, MAX_BULK) };
}

async function bulkCloseTickets(args = {}, user = null) {
  const preview = await previewBulkClose(args);
  if (preview.count === 0) return { success: true, count: 0, message: 'Aucun ticket ne correspond aux filtres.' };
  if (preview.count > MAX_BULK) {
    throw new Error(`Trop de tickets concernés (${preview.count}). Affinez les filtres : ${MAX_BULK} clôtures maximum par action.`);
  }
  const where = buildBulkCloseWhere(args);
  if (args.team) where.teamId = (await resolveTeamByName(args.team)).id;
  const tickets = await prisma.ticket.findMany({
    where,
    select: { id: true, title: true, status: true },
    orderBy: { id: 'asc' },
  });
  const targetStatus = CLOSE_TARGETS.includes(String(args.targetStatus || '').toUpperCase())
    ? String(args.targetStatus).toUpperCase()
    : 'CLOSED';
  const now = new Date();
  let updated = 0;
  for (const ticket of tickets) {
    try {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: {
          status: targetStatus,
          ...(targetStatus === 'SOLVED' ? { solvedAt: now } : { closedAt: now }),
          closeSuggested: false,
          closeSuggestedAt: null,
          closeSuggestionConfidence: null,
        },
      });
      if (args.note) {
        await prisma.followup.create({
          data: {
            ticketId: ticket.id,
            authorId: user?.sub || user?.id || null,
            source: 'chatbot',
            content: sanitizePlainNote(args.note),
            isPrivate: true,
          },
        }).catch(() => {});
      }
      await logEvent(ticket.id, 'STATUS_CHANGED', user?.email || 'ASSISTANT_IA', {
        from: ticket.status, to: targetStatus, via: 'AI_BULK_CLOSE',
      }).catch(() => {});
      updated += 1;
    } catch (err) {
      // Un ticket en échec ne doit pas annuler les autres clôtures.
      console.warn(`[aiTicketActions] Clôture #${ticket.id} impossible: ${err.message}`);
    }
  }
  auditLog('AI_TICKETS_BULK_CLOSED', {
    actor: user,
    targetType: 'Ticket',
    targetLabel: `${updated} ticket(s)`,
    metadata: { count: updated, targetStatus, filters: { ...args, ticketIds: undefined }, ticketIds: tickets.map((t) => t.id) },
  }).catch(() => {});
  return {
    success: true,
    count: updated,
    targetStatus,
    ticketIds: tickets.map((t) => t.id),
    message: `${updated} ticket(s) clôturé(s) en statut ${targetStatus}.`,
  };
}

function sanitizePlainNote(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .slice(0, 4000);
}

// ── Article de base de connaissances ────────────────────────────────────────
async function createKnowledgeArticle(args = {}, user = null) {
  const title = String(args.title || '').trim();
  const problem = String(args.problem || '').trim();
  const solution = String(args.solution || '').trim();
  if (!title || !problem || !solution) throw new Error('Titre, problème et solution sont requis.');

  const tags = Array.isArray(args.tags)
    ? args.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12)
    : [];
  const category = args.category ? String(args.category).trim() : null;
  const cause = args.cause ? String(args.cause).trim() : '';
  const articleContent = [
    `Problème :\n${problem}`,
    cause ? `Cause :\n${cause}` : null,
    `Solution :\n${solution}`,
    tags.length ? `Mots-clés : ${tags.join(', ')}` : null,
  ].filter(Boolean).join('\n\n');

  const document = await prisma.knowledgeDocument.create({
    data: {
      title: title.slice(0, 200),
      sourceType: 'article',
      status: 'READY',
      category,
      tags,
      author: user?.fullName || user?.email || 'Assistant IA',
    },
  });

  const contextHeader = buildKnowledgeContextHeader({ title: document.title, category: category || '', tags });
  try {
    const embedding = await generateEmbedding(buildEmbeddingText(contextHeader, articleContent));
    await prisma.$executeRawUnsafe(
      `INSERT INTO "KnowledgeChunk" (id, "documentId", "chunkIndex", content, "contextHeader", embedding, "createdAt")
       VALUES (DEFAULT, $1, $2, $3, $4, $5::vector, now())`,
      document.id,
      0,
      articleContent,
      contextHeader,
      toVectorLiteral(embedding)
    );
  } catch (err) {
    // Recherche textuelle possible même sans embedding : ne pas perdre l'article.
    console.warn(`[aiTicketActions] Embedding article #${document.id} impossible: ${err.message}`);
  }

  if (args.sourceTicketId) {
    const ticketId = toId(args.sourceTicketId);
    if (ticketId) {
      await logEvent(ticketId, 'KNOWLEDGE_CREATED', user?.email || 'ASSISTANT_IA', { documentId: document.id, via: 'AI' }).catch(() => {});
    }
  }
  auditLog('AI_KNOWLEDGE_ARTICLE_CREATED', {
    actor: user,
    targetType: 'KnowledgeDocument',
    targetId: document.id,
    targetLabel: document.title,
    metadata: { category, tags, sourceTicketId: args.sourceTicketId || null, sourceConversationId: args.sourceConversationId || null },
  }).catch(() => {});

  return {
    success: true,
    documentId: document.id,
    title: document.title,
    message: `Article « ${document.title} » créé dans la base de connaissances.`,
  };
}

// ── SLA à risque ────────────────────────────────────────────────────────────
async function getSlaRiskTickets(args = {}) {
  const hours = Math.min(Math.max(Number(args.hours) || 24, 1), 24 * 30);
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
  const now = new Date();
  const until = new Date(now.getTime() + hours * 3600 * 1000);
  const tickets = await prisma.ticket.findMany({
    where: {
      deletedAt: null,
      approvalStatus: { notIn: ['PENDING', 'REJECTED'] },
      status: { in: OPEN_STATUSES },
      OR: [
        { slaResponseDueAt: { not: null, lte: until } },
        { slaResolutionDueAt: { not: null, lte: until } },
      ],
    },
    take: limit,
    orderBy: [{ slaResolutionDueAt: 'asc' }, { slaResponseDueAt: 'asc' }],
    select: {
      id: true, title: true, status: true, priority: true,
      slaResponseDueAt: true, slaResolutionDueAt: true, slaBreachedAt: true,
      assignedTo: { select: { fullName: true } },
      team: { select: { name: true } },
    },
  });
  return {
    hours,
    total: tickets.length,
    tickets: tickets.map((t) => {
      const due = t.slaResolutionDueAt || t.slaResponseDueAt;
      const minutesLeft = due ? Math.round((due.getTime() - now.getTime()) / 60000) : null;
      return {
        id: t.id,
        titre: t.title,
        statut: t.status,
        priorite: t.priority,
        echeance: due,
        minutesRestantes: minutesLeft,
        depasse: Boolean(t.slaBreachedAt) || (minutesLeft != null && minutesLeft < 0),
        technicien: t.assignedTo?.fullName || null,
        equipe: t.team?.name || null,
      };
    }),
  };
}

module.exports = {
  OPEN_STATUSES,
  updateTicket,
  escalateTicketFromAI,
  addTicketTime,
  linkTickets,
  replyToRequester,
  previewBulkClose,
  bulkCloseTickets,
  createKnowledgeArticle,
  getSlaRiskTickets,
  resolveTeamByName,
  resolveTechnician,
  resolveLocationByName,
};
