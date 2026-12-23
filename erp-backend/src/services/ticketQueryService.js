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
  CLOSED_GROUP: ['SOLVED', 'CLOSED'],
  SOLVED_GROUP: ['SOLVED'],
};

// Codes stables de l'énumération TicketStatus + libellé français de référence.
// Exposés dans GET /api/tickets pour que les clients externes n'aient pas à
// coder en dur la liste (notamment « En attente » = PENDING).
const TICKET_STATUS_LABELS = {
  NEW: 'Nouveau',
  OPEN: 'En cours',
  PLANNED: 'Planifié',
  PENDING: 'En attente',
  WAITING_FOR_USER: 'En attente demandeur',
  SOLVED: 'Résolu',
  CLOSED: 'Fermé',
};
const TICKET_STATUS_CODES = Object.keys(TICKET_STATUS_LABELS);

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
    // `PENDING` est un code de statut exact (« En attente ») ; le groupe qui
    // englobe PENDING + WAITING_FOR_USER reste `PENDING_GROUP`.
    if (single === 'PENDING_GROUP') return { status: { in: STATUS_GROUPS.PENDING_GROUP } };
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

// Convertit une borne de date ISO 8601 en Date. Pour une date sans heure
// (`YYYY-MM-DD`), `endOfDay` étend la borne à 23:59:59.999 comme les filtres
// historiques dateFrom/dateTo. Renvoie null si la valeur est invalide.
function parseDateBound(value, { endOfDay = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  if (endOfDay && !raw.includes('T')) date.setHours(23, 59, 59, 999);
  return date;
}

function buildTicketWhereClause(user, queryParams = {}) {
  const {
    status, priority, teamId, assignedToId, mine, title, search, query, field,
    category, locationId, aiProcessed, due, closeSuggested, approvalStatus,
    dateFrom, dateTo, dateField, updatedFrom, updatedTo, includeDeleted, onlyDeleted,
    source, origin, replyOnClosedSuggested,
    resolutionFrom, resolutionTo, slaBreached,
  } = queryParams;

  const andConditions = [];

  // Corbeille : exclue par défaut. `includeDeleted=true` ramène aussi les tickets
  // supprimés (champ deletedAt renseigné) pour qu'un client puisse détecter une
  // suppression ; `onlyDeleted=true` ne renvoie que la corbeille.
  if (onlyDeleted === 'true') {
    andConditions.push({ deletedAt: { not: null } });
  } else if (includeDeleted !== 'true') {
    andConditions.push({ deletedAt: null });
  }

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
    const from = parseDateBound(dateFrom);
    if (from) dateCond.gte = from;
    const to = parseDateBound(dateTo, { endOfDay: true });
    if (to) dateCond.lte = to;
    if (Object.keys(dateCond).length > 0) {
      const targetField = dateField === 'updatedAt' ? 'updatedAt' : 'createdAt';
      andConditions.push({ [targetField]: dateCond });
    }
  }

  // Filtre incrémental dédié à la synchronisation : borne sur updatedAt à la
  // seconde (ou milliseconde si fournie), sans confondre avec la date de création.
  if (updatedFrom || updatedTo) {
    const updatedCond = {};
    const from = parseDateBound(updatedFrom);
    const to = parseDateBound(updatedTo, { endOfDay: true });
    if (from) updatedCond.gte = from;
    if (to) updatedCond.lte = to;
    if (Object.keys(updatedCond).length > 0) {
      andConditions.push({ updatedAt: updatedCond });
    }
  }

  const searchQuery = title || search || query;
  const searchCond = buildTicketSearchCondition(searchQuery, field);
  if (searchCond) {
    andConditions.push(searchCond);
  }

  return { AND: andConditions };
}

// ── Pagination par curseur stable (keyset) ──────────────────────────────────
// Évite les doublons et les sauts quand des tickets sont modifiés pendant la
// pagination sur updatedAt/createdAt : le tri secondaire est l'id, et le curseur
// encode donc `<date ISO>,<id>` renvoyé par le champ `nextCursor`.
function normalizeCursorSortField(sortBy) {
  if (sortBy === 'id' || sortBy === 'createdAt' || sortBy === 'updatedAt') return sortBy;
  return null;
}

function cursorError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function buildTicketCursorWhere(after, sortBy = 'createdAt', sortOrder = 'desc') {
  if (!after) return null;
  const field = normalizeCursorSortField(sortBy);
  if (!field) {
    throw cursorError('Le curseur `after` nécessite sortBy=updatedAt, createdAt ou id');
  }
  const order = sortOrder === 'asc' ? 'asc' : 'desc';
  const cmp = order === 'asc' ? 'gt' : 'lt';
  const raw = String(after).trim();

  if (field === 'id') {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) throw cursorError('Curseur `after` invalide pour sortBy=id');
    return { id: { [cmp]: id } };
  }

  const comma = raw.lastIndexOf(',');
  if (comma <= 0) throw cursorError('Curseur `after` invalide : format attendu <ISO 8601>,<id>');
  const dateRaw = raw.slice(0, comma);
  const idRaw = raw.slice(comma + 1);
  const date = new Date(dateRaw);
  const id = Number(idRaw);
  if (Number.isNaN(date.getTime()) || !Number.isInteger(id) || id <= 0) {
    throw cursorError('Curseur `after` invalide : format attendu <ISO 8601>,<id>');
  }
  return {
    OR: [
      { [field]: { [cmp]: date } },
      { [field]: date, id: { [cmp]: id } },
    ],
  };
}

function formatTicketCursor(ticket, sortBy = 'createdAt') {
  if (!ticket) return null;
  const field = normalizeCursorSortField(sortBy) || 'createdAt';
  if (field === 'id') return String(ticket.id);
  const value = ticket[field];
  if (!value) return null;
  const iso = value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  return `${iso},${ticket.id}`;
}

function ticketStatusMetadata() {
  return {
    statuses: TICKET_STATUS_CODES.map((code) => ({
      code,
      label: TICKET_STATUS_LABELS[code],
    })),
    statusGroups: Object.fromEntries(
      Object.entries(STATUS_GROUPS).map(([group, statuses]) => [group, [...statuses]])
    ),
  };
}

module.exports = {
  isRequesterOnly,
  buildTicketSearchCondition,
  buildTicketWhereClause,
  statusToCondition,
  buildTicketCursorWhere,
  formatTicketCursor,
  ticketStatusMetadata,
  TICKET_STATUS_CODES,
  TICKET_STATUS_LABELS,
  STATUS_GROUPS,
};
