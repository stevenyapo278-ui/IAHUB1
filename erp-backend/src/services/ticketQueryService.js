const prisma = require('../prismaClient');

// ── Périmètre RBAC des tickets ───────────────────────────────────────────────
// Fonctions déplacées depuis routes/ticket.routes.js pour être réutilisables par
// les services (chatbot, rapports email) sans passer par le routeur Express.

// Un compte REQUESTER (créé automatiquement via AD/LDAP ou manuellement) ne voit que ses propres
// tickets : liste, détail, pièces jointes, corrections et export sont forcés sur ses tickets —
// aucun contenu des autres demandeurs ne doit fuiter, même si le client manipule les filtres.
function isRequesterOnly(user) {
  return user.role === 'REQUESTER';
}

// Champs ciblés pour la recherche filtrée (paramètre `field` de l'UI).
// Sans `field` → recherche globale sur tous les champs (comportement historique).
const SEARCH_FIELD_CONDITIONS = {
  id: (term) => {
    const numericId = parseInt(String(term).replace(/^#/, '').trim(), 10);
    return Number.isInteger(numericId) && numericId > 0 ? { id: numericId } : null;
  },
  title: (term) => ({ title: { contains: term, mode: 'insensitive' } }),
  content: (term) => ({ content: { contains: term, mode: 'insensitive' } }),
  category: (term) => ({ category: { contains: term, mode: 'insensitive' } }),
  location: (term) => ({ locationName: { contains: term, mode: 'insensitive' } }),
  requester: (term) => ({
    OR: [
      { requester: { fullName: { contains: term, mode: 'insensitive' } } },
      { requester: { email: { contains: term, mode: 'insensitive' } } },
      { secondaryRequester: { fullName: { contains: term, mode: 'insensitive' } } },
      { secondaryRequester: { email: { contains: term, mode: 'insensitive' } } },
    ],
  }),
  assignedTo: (term) => ({
    OR: [
      { assignedTo: { fullName: { contains: term, mode: 'insensitive' } } },
      { assignedTo: { email: { contains: term, mode: 'insensitive' } } },
      { assignees: { some: { fullName: { contains: term, mode: 'insensitive' } } } },
      { assignees: { some: { email: { contains: term, mode: 'insensitive' } } } },
    ],
  }),
  team: (term) => ({ team: { name: { contains: term, mode: 'insensitive' } } }),
  priority: (term) => {
    const upper = term.toUpperCase();
    return ['P1', 'P2', 'P3', 'P4'].includes(upper) ? { priority: upper } : null;
  },
};

function buildTicketSearchCondition(rawTerm, field) {
  if (!rawTerm || typeof rawTerm !== 'string') return null;
  const term = rawTerm.trim();
  if (!term) return null;

  // Recherche ciblée sur un seul champ
  if (field && SEARCH_FIELD_CONDITIONS[field]) {
    return SEARCH_FIELD_CONDITIONS[field](term);
  }

  const conditions = [
    { title: { contains: term, mode: 'insensitive' } },
    { content: { contains: term, mode: 'insensitive' } },
    { category: { contains: term, mode: 'insensitive' } },
    { locationName: { contains: term, mode: 'insensitive' } },
    { sourceEmail: { contains: term, mode: 'insensitive' } },
    { sourceName: { contains: term, mode: 'insensitive' } },
    { sourceSubject: { contains: term, mode: 'insensitive' } },
    { aiSummary: { contains: term, mode: 'insensitive' } },
    { requester: { fullName: { contains: term, mode: 'insensitive' } } },
    { requester: { email: { contains: term, mode: 'insensitive' } } },
    { secondaryRequester: { fullName: { contains: term, mode: 'insensitive' } } },
    { secondaryRequester: { email: { contains: term, mode: 'insensitive' } } },
    { assignedTo: { fullName: { contains: term, mode: 'insensitive' } } },
    { assignedTo: { email: { contains: term, mode: 'insensitive' } } },
    { assignees: { some: { fullName: { contains: term, mode: 'insensitive' } } } },
    { assignees: { some: { email: { contains: term, mode: 'insensitive' } } } },
    { team: { name: { contains: term, mode: 'insensitive' } } },
    { observers: { some: { fullName: { contains: term, mode: 'insensitive' } } } },
    { observers: { some: { email: { contains: term, mode: 'insensitive' } } } },
  ];

  // Identifiant numérique (#9, ticket #9, ou 9)
  const numericStr = term.replace(/^#/, '').replace(/^ticket\s*#?/i, '').trim();
  const numericId = parseInt(numericStr, 10);
  if (!isNaN(numericId) && numericId > 0 && String(numericId) === numericStr) {
    conditions.push({ id: numericId });
  }

  // Recherche par niveau de priorité (P1, P2, P3, P4)
  const upperTerm = term.toUpperCase();
  if (['P1', 'P2', 'P3', 'P4'].includes(upperTerm)) {
    conditions.push({ priority: upperTerm });
  }

  return { OR: conditions };
}

// Groupes de statuts exposés par l'UI (Ouverts, En attente, Résolus, Fermés…).
// Ils sont développés en liste concrète dès qu'une sélection multiple est reçue.
const STATUS_GROUPS = {
  OPEN_GROUP: ['NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'],
  PENDING_GROUP: ['PENDING', 'WAITING_FOR_USER'],
  PENDING: ['PENDING', 'WAITING_FOR_USER'],
  CLOSED_GROUP: ['SOLVED', 'CLOSED'],
  SOLVED_GROUP: ['SOLVED'],
};

// Un filtre multi-valeurs arrive de l'UI sous la forme « a,b,c » (liste encodée
// dans l'URL et la query string de l'API). Une valeur simple reste inchangée.
function parseListFilter(value) {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  return raw.map((item) => String(item).trim()).filter(Boolean);
}

// Statut → condition Prisma. Comprend les groupes utilisés par l'UI (Ouverts,
// En attente, Résolus, Fermés, Non résolus) en plus d'un statut exact, et
// l'union de plusieurs valeurs sélectionnées dans la modale de filtres.
// Renvoie null si aucun filtre n'est demandé — réutilisé par les exports.
function statusToCondition(status) {
  if (!status) return null;
  const tokens = parseListFilter(status);
  if (tokens.length === 0) return null;
  if (tokens.length === 1) {
    const single = tokens[0];
    if (single === 'OPEN_GROUP') return { status: { in: STATUS_GROUPS.OPEN_GROUP } };
    if (single === 'PENDING_GROUP' || single === 'PENDING') return { status: { in: STATUS_GROUPS.PENDING_GROUP } };
    if (single === 'CLOSED_GROUP') return { status: { in: STATUS_GROUPS.CLOSED_GROUP } };
    if (single === 'NOT_CLOSED') return { status: { notIn: STATUS_GROUPS.CLOSED_GROUP } };
    if (single === 'SOLVED_GROUP') return { status: 'SOLVED' };
    return { status: single };
  }

  // Sélection multiple : union des statuts concrets et des groupes.
  const values = new Set();
  const orConditions = [];
  for (const token of tokens) {
    if (token === 'NOT_CLOSED') {
      orConditions.push({ status: { notIn: STATUS_GROUPS.CLOSED_GROUP } });
      continue;
    }
    (STATUS_GROUPS[token] || [token]).forEach((value) => values.add(value));
  }
  if (values.size > 0) orConditions.push({ status: { in: [...values] } });
  if (orConditions.length === 0) return null;
  return orConditions.length === 1 ? orConditions[0] : { OR: orConditions };
}

function buildTicketWhereClause(user, queryParams = {}) {
  const {
    status, priority, teamId, assignedToId, mine, title, search, query, field,
    category, locationId, aiProcessed, due, closeSuggested, approvalStatus,
    dateFrom, dateTo, source, origin, replyOnClosedSuggested,
    resolutionFrom, resolutionTo, slaBreached,
  } = queryParams;

  const andConditions = [
    { deletedAt: null },
  ];

  if (approvalStatus) {
    andConditions.push({ approvalStatus });
  } else {
    andConditions.push({ approvalStatus: { notIn: ['PENDING', 'REJECTED'] } });
  }

  if (isRequesterOnly(user)) {
    andConditions.push({
      OR: [
        { requesterId: user.sub },
        { secondaryRequesterId: user.sub },
        { requesterIds: { has: user.sub } },
        { observers: { some: { id: user.sub } } },
      ],
    });
  }

  const statusCond = statusToCondition(status);
  if (statusCond) andConditions.push(statusCond);

  const priorities = parseListFilter(priority);
  if (priorities.length === 1) andConditions.push({ priority: priorities[0] });
  else if (priorities.length > 1) andConditions.push({ priority: { in: priorities } });

  const sources = parseListFilter(source);
  if (sources.length === 1) andConditions.push({ source: sources[0] });
  else if (sources.length > 1) andConditions.push({ source: { in: sources } });

  const origins = parseListFilter(origin);
  if (origins.length === 1) andConditions.push({ origin: origins[0] });
  else if (origins.length > 1) andConditions.push({ origin: { in: origins } });

  const teamIds = parseListFilter(teamId)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
  if (teamIds.length === 1) andConditions.push({ teamId: teamIds[0] });
  else if (teamIds.length > 1) andConditions.push({ teamId: { in: teamIds } });

  const assigneeTokens = parseListFilter(assignedToId);
  if (assigneeTokens.length > 0) {
    const wantsUnassigned = assigneeTokens.includes('none');
    const techIds = [...new Set(
      assigneeTokens
        .filter((token) => token !== 'none')
        .map((token) => Number(token))
        .filter((value) => Number.isInteger(value) && value > 0)
    )];

    if (!wantsUnassigned && techIds.length === 1) {
      andConditions.push({
        OR: [
          { assignedToId: techIds[0] },
          { assignees: { some: { id: techIds[0] } } },
        ],
      });
    } else {
      // Plusieurs techniciens et/ou « non assigné » : union de périmètres.
      const orConditions = [];
      if (wantsUnassigned) orConditions.push({ assignedToId: null, assignees: { none: {} } });
      for (const techId of techIds) {
        orConditions.push({
          OR: [
            { assignedToId: techId },
            { assignees: { some: { id: techId } } },
          ],
        });
      }
      if (orConditions.length === 1) andConditions.push(orConditions[0]);
      else if (orConditions.length > 1) andConditions.push({ OR: orConditions });
    }
  }

  const categories = parseListFilter(category);
  if (categories.length === 1) {
    andConditions.push({ category: { contains: categories[0], mode: 'insensitive' } });
  } else if (categories.length > 1) {
    andConditions.push({
      OR: categories.map((value) => ({ category: { contains: value, mode: 'insensitive' } })),
    });
  }
  if (locationId) andConditions.push({ locationId: Number(locationId) });
  if (aiProcessed === 'true') andConditions.push({ aiProcessed: true });

  if (mine === 'true') {
    if (user.role === 'REQUESTER') {
      andConditions.push({
        OR: [
          { requesterId: user.sub },
          { observers: { some: { id: user.sub } } },
        ],
      });
    } else {
      andConditions.push({
        OR: [
          { assignedToId: user.sub },
          { assignees: { some: { id: user.sub } } },
          { requesterId: user.sub },
          { observers: { some: { id: user.sub } } },
        ],
      });
    }
  }

  if (approvalStatus) andConditions.push({ approvalStatus });

  if (due === 'overdue') {
    andConditions.push({ dueDate: { not: null, lt: new Date() } });
    if (!status) andConditions.push({ status: { notIn: STATUS_GROUPS.CLOSED_GROUP } });
  } else if (due === 'due') {
    andConditions.push({ dueDate: { not: null } });
  } else if (due === 'undue') {
    andConditions.push({ dueDate: null });
  }

  if (closeSuggested === 'true') andConditions.push({ closeSuggested: true });
  if (closeSuggested === 'false') andConditions.push({ closeSuggested: false });

  // Drill-down « Résolus » du dashboard : la résolution (passage en SOLVED puis CLOSED)
  // doit être survenue dans la fenêtre, même si le ticket est créé avant. On force le statut
  // résolu : la réouverture ne remet pas solvedAt à null, un ticket réouvert n'est pas résolu.
  if (resolutionFrom || resolutionTo) {
    const cond = {};
    if (resolutionFrom) cond.gte = new Date(resolutionFrom);
    if (resolutionTo) {
      const end = new Date(resolutionTo);
      if (!resolutionTo.includes('T')) end.setHours(23, 59, 59, 999);
      cond.lte = end;
    }
    andConditions.push({ status: { in: ['SOLVED', 'CLOSED'] } });
    andConditions.push({ OR: [{ solvedAt: cond }, { closedAt: cond }] });
  }

  // Drill-down « SLA dépassés » : slaBreachedAt (distinct de due=overdue = dueDate < maintenant)
  if (slaBreached === 'true') andConditions.push({ slaBreachedAt: { not: null } });
  else if (slaBreached === 'false') andConditions.push({ slaBreachedAt: null });

  if (replyOnClosedSuggested === 'true') andConditions.push({ replyOnClosedSuggested: true });
  if (replyOnClosedSuggested === 'false') andConditions.push({ replyOnClosedSuggested: false });

  if (dateFrom || dateTo) {
    const dateCond = {};
    if (dateFrom) dateCond.gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      // Only append end-of-day if no time was provided (plain date like "2026-09-13")
      if (!dateTo.includes('T')) end.setHours(23, 59, 59, 999);
      dateCond.lte = end;
    }
    andConditions.push({ createdAt: dateCond });
  }

  const searchQuery = title || search || query;
  const searchCond = buildTicketSearchCondition(searchQuery, field);
  if (searchCond) {
    andConditions.push(searchCond);
  }

  return { AND: andConditions };
}

module.exports = { isRequesterOnly, buildTicketSearchCondition, buildTicketWhereClause, statusToCondition };
