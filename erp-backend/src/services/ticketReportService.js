const ExcelJS = require('exceljs');
const prisma = require('../prismaClient');
const { buildTicketWhereClause } = require('./ticketQueryService');
const { sendEmail, getActiveEmailAccount, buildEmailLayout } = require('./emailSender');
const { htmlToText } = require('../utils/htmlToText');
const { isInterventionReportContent } = require('../utils/interventionReport');
const { attachTicketHistoryInfo, computeReopeningInfo } = require('./ticketHistoryService');
const { maskEmailAddress } = require('./dlpFilter');

// Colonnes du rapport — identiques à GET /tickets/export (même perimetre, même rendu).
const REPORT_SELECT = {
  id: true, title: true, status: true, priority: true, category: true, type: true,
  source: true, sourceSubject: true, requesterId: true, assignedToId: true, teamId: true,
  locationName: true,
  createdAt: true, approvedAt: true, solvedAt: true, closedAt: true,
  escalationLevel: true, escalatedAt: true,
  slaResponseDueAt: true, slaResolutionDueAt: true, slaBreachedAt: true, firstResponseAt: true,
  aiProcessed: true, approvalStatus: true,
  requester: { select: { email: true, fullName: true, avatarUrl: true } },
  assignedTo: { select: { email: true, fullName: true, avatarUrl: true } },
  assignees: { select: { id: true, email: true, fullName: true, avatarUrl: true } },
  team: { select: { name: true } },
  observers: { select: { id: true, fullName: true, avatarUrl: true } },
};

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ── Périodes en langage naturel → bornes de date ─────────────────────────────
// period: today | yesterday | 7d | 30d | 90d | this_week | last_week | this_month | last_month
// Retourne { dateFrom, dateTo } (YYYY-MM-DD) ou null si période inconnue/absente.
function periodToRange(period) {
  if (!period) return null;
  const now = new Date();
  const p = String(period).toLowerCase().trim();
  const day = (offset) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return isoDate(d);
  };
  switch (p) {
    case 'today':
      return { dateFrom: day(0), dateTo: day(0) };
    case 'yesterday':
      return { dateFrom: day(-1), dateTo: day(-1) };
    case '7d': case '7_days': case 'last_7d':
      return { dateFrom: day(-6), dateTo: day(0) };
    case '30d': case '30_days': case 'last_30d':
      return { dateFrom: day(-29), dateTo: day(0) };
    case '90d': case '90_days': case 'last_90d':
      return { dateFrom: day(-89), dateTo: day(0) };
    case 'this_week': case 'semaine': case 'week': {
      // Semaine calendaire du lundi au dimanche, bornes calculées à l'exécution.
      const mondayOffset = (now.getDay() + 6) % 7;
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset + 6);
      return { dateFrom: isoDate(from), dateTo: isoDate(to) };
    }
    case 'last_week': case 'semaine_derniere': case 'previous_week': {
      const mondayOffset = (now.getDay() + 6) % 7;
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset - 7);
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset - 1);
      return { dateFrom: isoDate(from), dateTo: isoDate(to) };
    }
    case 'this_month': case 'ce_mois': case 'month': {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      const to = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { dateFrom: isoDate(from), dateTo: isoDate(to) };
    }
    case 'last_month': case 'mois_dernier': case 'previous_month': {
      const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const to = new Date(now.getFullYear(), now.getMonth(), 0);
      return { dateFrom: isoDate(from), dateTo: isoDate(to) };
    }
    default:
      return null;
  }
}

// Étiquette lisible de la période (pour le résumé de confirmation).
function periodLabel(period) {
  if (!period) return null;
  const range = periodToRange(period);
  if (!range) return null;
  const p = String(period).toLowerCase();
  if (p === 'today') return "aujourd'hui";
  if (p === 'yesterday') return 'hier';
  if (p === 'this_week' || p === 'semaine' || p === 'week') return 'cette semaine';
  if (p === 'last_week' || p === 'semaine_derniere' || p === 'previous_week') return 'la semaine dernière';
  if (p === 'this_month' || p === 'ce_mois' || p === 'month') return 'ce mois';
  if (p === 'last_month' || p === 'mois_dernier' || p === 'previous_month') return 'le mois dernier';
  if (/^(\d+)d$/.test(p)) return `les ${p.match(/^(\d+)d$/)[1]} derniers jours`;
  return `${range.dateFrom} → ${range.dateTo}`;
}

// ── Statuts en langage naturel → filtre réel ─────────────────────────────────
// « tickets ouverts » = le groupe Ouverts (badge « Ouverts » du dashboard, filtre
// « Ouverts (actifs) » de l'ERP), PAS le statut exact OPEN qui ne couvre que les
// tickets en cours de traitement. Sans cette conversion, un rapport « ouverts »
// excluait silencieusement NEW, PLANNED, PENDING et WAITING_FOR_USER.
const STATUS_ALIASES = {
  OPEN: 'OPEN_GROUP',
  OUVERT: 'OPEN_GROUP',
  OUVERTS: 'OPEN_GROUP',
  'TICKETS_OUVERTS': 'OPEN_GROUP',
};

const KNOWN_STATUS_VALUES = new Set([
  'NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER', 'SOLVED', 'CLOSED',
  'OPEN_GROUP', 'PENDING_GROUP', 'CLOSED_GROUP', 'NOT_CLOSED', 'SOLVED_GROUP',
  ...Object.keys(STATUS_ALIASES),
]);

function normalizeReportStatus(status) {
  if (!status) return status;
  const key = String(status).trim().toUpperCase().replace(/\s+/g, '_');
  if (!KNOWN_STATUS_VALUES.has(key)) return status;
  return STATUS_ALIASES[key] || key;
}

// Étiquettes lisibles des statuts/groupes pour le résumé affiché avant confirmation.
const STATUS_FILTER_LABELS = {
  OPEN_GROUP: 'Ouverts (NEW, OPEN, PLANNED, PENDING, WAITING_FOR_USER)',
  PENDING_GROUP: 'En attente (PENDING, WAITING_FOR_USER)',
  PENDING: 'En attente (PENDING, WAITING_FOR_USER)',
  CLOSED_GROUP: 'Clôturés / résolus (SOLVED, CLOSED)',
  NOT_CLOSED: 'Tous sauf clôturés',
  SOLVED_GROUP: 'Résolu (SOLVED)',
};

// ── Args de l'outil LLM → paramètres de filtre Prisma ────────────────────────
async function resolveReportQuery(args = {}) {
  const query = {};

  const range = periodToRange(args.period) || null;
  if (range) {
    query.dateFrom = range.dateFrom;
    query.dateTo = range.dateTo;
  }
  if (args.dateFrom) query.dateFrom = args.dateFrom;
  if (args.dateTo) query.dateTo = args.dateTo;

  if (args.status) query.status = normalizeReportStatus(args.status);
  if (args.priority) query.priority = args.priority;
  if (args.category) query.category = args.category;
  if (args.search || args.query) query.search = args.search || args.query;
  // Filtres avancés de la vue Tickets (mêmes clés que buildTicketWhereClause).
  if (args.teamId) query.teamId = args.teamId;
  if (args.assignedToId) query.assignedToId = args.assignedToId;
  if (args.source) query.source = args.source;
  if (args.origin) query.origin = args.origin;
  if (args.approvalStatus) query.approvalStatus = args.approvalStatus;
  if (args.aiProcessed !== undefined && args.aiProcessed !== null && args.aiProcessed !== '') {
    query.aiProcessed = String(args.aiProcessed);
  }
  if (args.closeSuggested !== undefined && args.closeSuggested !== null && args.closeSuggested !== '') {
    query.closeSuggested = String(args.closeSuggested);
  }
  if (args.slaBreached !== undefined && args.slaBreached !== null && args.slaBreached !== '') {
    query.slaBreached = String(args.slaBreached);
  }
  if (args.mine !== undefined && args.mine !== null && args.mine !== '') {
    query.mine = String(args.mine);
  }
  if (args.resolutionFrom) query.resolutionFrom = args.resolutionFrom;
  if (args.resolutionTo) query.resolutionTo = args.resolutionTo;

  if (args.team) {
    const name = String(args.team).trim();
    let team = await prisma.team.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true, name: true },
    });
    if (!team) {
      team = await prisma.team.findFirst({
        where: { name: { contains: name, mode: 'insensitive' } },
        select: { id: true, name: true },
      });
    }
    if (!team) {
      const err = new Error(`Équipe « ${name} » introuvable`);
      err.code = 'TEAM_NOT_FOUND';
      throw err;
    }
    query.teamId = team.id;
    query._teamName = team.name;
  }

  return query;
}

// ── Adresses en copie : explicites + membres des équipes citées ─────────────
// args.cc : adresses littérales · args.ccTeams : noms d'équipes dont on prend
// tous les membres actifs + observateurs par défaut. Le destinataire est exclu,
// la liste est dédupliquée et plafonnée à 20 adresses.
async function resolveCcEmails(args = {}, recipientEmail = null, user = null) {
  const emails = [];
  const push = (e) => {
    const v = String(e || '').trim().toLowerCase();
    if (EMAIL_RE.test(v) && !looksMaskedEmail(v)) emails.push(v);
  };

  const rawCc = (Array.isArray(args.cc) ? args.cc : [args.cc])
    .map((entry) => String(entry || '').trim())
    .filter(Boolean);
  for (const entry of rawCc) {
    if (EMAIL_RE.test(entry) && !looksMaskedEmail(entry)) {
      push(entry);
      continue;
    }
    // Adresse masquée par le filtre DLP (ex. s******@prosuma.ci) ou nom d'un
    // contact : on tente une résolution annuaire côté serveur.
    try {
      const resolved = await resolveDirectoryEmail(entry, user);
      if (resolved) push(resolved);
    } catch (err) {
      if (err.code === 'MASKED_RECIPIENT') throw err;
      // Adresse CC invalide non masquée : ignorée comme auparavant.
    }
  }

  const teamNames = (Array.isArray(args.ccTeams) ? args.ccTeams : (args.ccTeam ? [args.ccTeam] : []))
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .slice(0, 3);
  for (const name of teamNames) {
    const team = await prisma.team.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: {
        name: true,
        members: { select: { email: true, isActive: true } },
        defaultObservers: { select: { email: true, isActive: true } },
      },
    });
    if (!team) {
      const err = new Error(`Équipe « ${name} » introuvable`);
      err.code = 'TEAM_NOT_FOUND';
      throw err;
    }
    [...team.members, ...team.defaultObservers].forEach((u) => {
      if (u.isActive) push(u.email);
    });
  }

  const rcpt = recipientEmail ? String(recipientEmail).trim().toLowerCase() : null;
  return [...new Set(emails)].filter((e) => e !== rcpt).slice(0, 20);
}

// ── Destinataire du rapport ──────────────────────────────────────────────────
// Par défaut : l'utilisateur qui demande le rapport. args.to permet de l'adresser
// à quelqu'un d'autre (« envoie-le à steven.yapo@prosuma.ci ») ou de citer un
// nom de contact.
const EMAIL_RE = /^\S+@\S+\.\S+$/;
const MASKED_EMAIL_RE = /\*{2,}|\[EMAIL_MASQU/i;

function looksMaskedEmail(value) {
  return MASKED_EMAIL_RE.test(String(value || ''));
}

// Résout une adresse fournie par l'agent en adresse réelle. Le filtre DLP (mesure
// ANSSI 4.5) masque la partie locale des e-mails avant l'envoi au modèle hébergé :
// le LLM peut donc nous renvoyer « s******@prosuma.ci » ou le nom du contact.
// La résolution se fait uniquement côté serveur, contre l'annuaire réel — le modèle
// ne voit jamais l'adresse complète.
async function resolveDirectoryEmail(raw, user = null) {
  const value = String(raw || '').trim();
  if (!value) {
    const err = new Error('Adresse email du destinataire introuvable');
    err.code = 'INVALID_RECIPIENT';
    throw err;
  }

  if (EMAIL_RE.test(value) && !looksMaskedEmail(value)) return value;

  if (looksMaskedEmail(value)) {
    const lower = value.toLowerCase();
    if (user?.email && maskEmailAddress(user.email).toLowerCase() === lower) return user.email;

    const domain = lower.includes('@') ? lower.split('@')[1] : null;
    let candidates = [];
    try {
      candidates = await prisma.user.findMany({
        where: domain
          ? { email: { endsWith: `@${domain}`, mode: 'insensitive' } }
          : { isActive: true },
        select: { email: true },
      });
    } catch {
      candidates = [];
    }
    const matches = [...new Set(
      (candidates || [])
        .map((u) => u?.email)
        .filter((email) => email && EMAIL_RE.test(email))
        .filter((email) => maskEmailAddress(email).toLowerCase() === lower)
    )];
    if (matches.length === 1) return matches[0];
    const err = new Error(
      matches.length > 1
        ? `L'adresse « ${value} » a été masquée par la protection des données et correspond à plusieurs contacts. Indiquez l'adresse complète ou le nom exact du destinataire.`
        : `L'adresse « ${value} » a été masquée par la protection des données. Indiquez l'adresse complète ou le nom exact du destinataire.`
    );
    err.code = 'MASKED_RECIPIENT';
    throw err;
  }

  // Nom d'un contact de l'annuaire (solution de repli quand l'e-mail est masqué).
  let byName = [];
  try {
    byName = await prisma.user.findMany({
      where: {
        isActive: true,
        OR: [
          { fullName: { equals: value, mode: 'insensitive' } },
          { email: { contains: value, mode: 'insensitive' } },
        ],
      },
      select: { email: true, fullName: true },
      take: 5,
    });
  } catch {
    byName = [];
  }
  const withEmail = (byName || []).filter((u) => u?.email && EMAIL_RE.test(u.email));
  const exact = withEmail.filter((u) => String(u.fullName || '').toLowerCase() === value.toLowerCase());
  const pool = exact.length > 0 ? exact : withEmail;
  const uniqueEmails = [...new Set(pool.map((u) => u.email))];
  if (uniqueEmails.length === 1) return uniqueEmails[0];
  if (uniqueEmails.length > 1) {
    const err = new Error(`Plusieurs contacts correspondent à « ${value} » : précisez l'adresse email complète.`);
    err.code = 'INVALID_RECIPIENT';
    throw err;
  }

  const err = new Error(`Adresse email du destinataire invalide : « ${value} »`);
  err.code = 'INVALID_RECIPIENT';
  throw err;
}

async function resolveRecipient(user, args = {}, explicitTo = null) {
  const raw = explicitTo || args.to;
  if (!raw) return user?.email || null;
  return resolveDirectoryEmail(raw, user);
}

// ── Récupération des tickets (même périmètre RBAC que GET /export) ───────────
async function fetchReportTickets(user, query, extraColumns = []) {
  const where = buildTicketWhereClause(user, query);
  const extras = Array.isArray(extraColumns) ? extraColumns : [];
  const select = { ...REPORT_SELECT };
  if (extras.includes('description') || extras.includes('description_courte')) {
    select.content = true;
  }
  const tickets = await prisma.ticket.findMany({
    where,
    take: 10000,
    orderBy: { createdAt: 'desc' },
    select,
  });
  if (needsRecentMessages(extras)) {
    await attachRecentMessages(tickets);
  }
  if (needsExchangeHistory(extras)) {
    await attachExchangeHistory(tickets, { includePrivate: canViewPrivateFollowups(user) });
  }
  return tickets;
}

// ── Résumé lisible des filtres (affiché avant confirmation) ──────────────────
function describeFilters(query) {
  const parts = [];
  if (query.dateFrom || query.dateTo) {
    parts.push(`période : du ${query.dateFrom || '…'} au ${query.dateTo || '…'}`);
  }
  if (query._teamName || query.teamId) parts.push(`équipe : ${query._teamName || `#${query.teamId}`}`);
  if (query.category) parts.push(`catégorie : « ${query.category} »`);
  if (query.status) parts.push(`statut : ${STATUS_FILTER_LABELS[query.status] || query.status}`);
  if (query.priority) parts.push(`priorité : ${query.priority}`);
  if (query.source) parts.push(`source : ${query.source}`);
  if (query.origin) parts.push(`origine : ${query.origin}`);
  if (query.assignedToId) parts.push(`assigné : ${query.assignedToId}`);
  if (query.approvalStatus) parts.push(`approbation : ${query.approvalStatus}`);
  if (query.aiProcessed) parts.push(`traité IA : ${query.aiProcessed}`);
  if (query.closeSuggested) parts.push(`fermeture suggérée : ${query.closeSuggested}`);
  if (query.slaBreached) parts.push(`SLA dépassé : ${query.slaBreached}`);
  if (query.mine) parts.push('mes tickets uniquement');
  if (query.search) parts.push(`mot-clé : « ${query.search} »`);
  return parts.length > 0 ? parts.join(' · ') : 'tous les tickets visibles pour vous';
}

// ── Valeurs en français dans les extractions ─────────────────────────────────
// Les codes techniques (OPEN, INCIDENT, NOT_REQUIRED…) sont lisibles par la
// machine mais pas par un export envoyé à un utilisateur : on traduit dans le
// CSV comme dans le XLSX. Libellés alignés sur erp-frontend/src/constants/tickets.js.
const EXPORT_STATUS_LABELS = {
  NEW: 'Nouveau',
  OPEN: 'En cours',
  PLANNED: 'Planifié',
  PENDING: 'En attente',
  WAITING_FOR_USER: 'En attente demandeur',
  SOLVED: 'Résolu',
  CLOSED: 'Fermé',
};
const EXPORT_TYPE_LABELS = { INCIDENT: 'Incident', REQUEST: 'Demande' };
// source est une chaîne libre : on ne traduit que les valeurs connues
const EXPORT_SOURCE_LABELS = { Phone: 'Téléphone', Other: 'Autre' };
const EXPORT_APPROVAL_LABELS = {
  NOT_REQUIRED: 'Non requise',
  PENDING: 'En attente Hotline',
  APPROVED: 'Approuvé',
  REJECTED: 'Rejeté',
  SUPERSEDED: 'Remplacé',
};

// Libellé français d'une valeur technique (vide si absent, sinon valeur brute)
function frLabel(map, value) {
  if (value === null || value === undefined || value === '') return '';
  return map[value] || value;
}

// Convertit une valeur date Prisma en Date valide, sinon null.
function toValidDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Indique si le SLA de réponse est dépassé pour un ticket.
// Même logique que le badge SLA de l'interface :
//   • une première réponse existe : on compare sa date à l'échéance de réponse ;
//   • sinon, le dépassement est effectif si `slaBreachedAt` est renseigné ou si
//     l'échéance de réponse est déjà passée.
function isResponseSlaBreached(ticket, now = new Date()) {
  if (!ticket) return false;
  const due = toValidDate(ticket.slaResponseDueAt);
  const firstResponse = toValidDate(ticket.firstResponseAt);
  if (firstResponse) {
    return Boolean(due && firstResponse.getTime() > due.getTime());
  }
  if (ticket.slaBreachedAt) return true;
  return Boolean(due && due.getTime() <= now.getTime());
}

// Indique si le SLA de résolution est respecté (OUI/NON dans les extractions).
// Même logique que l'analyse SLA de l'interface :
//   • ticket résolu/fermé : respecté si la résolution (solvedAt, sinon closedAt)
//     est antérieure ou égale à l'échéance de résolution ;
//   • ticket encore actif : respecté tant que l'échéance n'est pas dépassée ;
//   • sans échéance de résolution configurée : aucun dépassement possible → OUI.
function isResolutionSlaRespected(ticket, now = new Date()) {
  if (!ticket) return false;
  const due = toValidDate(ticket.slaResolutionDueAt);
  if (!due) return true;
  const resolvedAt = toValidDate(ticket.solvedAt) || toValidDate(ticket.closedAt);
  if (resolvedAt) return resolvedAt.getTime() <= due.getTime();
  return now.getTime() <= due.getTime();
}

// ── Catégorie / Sous-catégorie dans les extractions ──────────────────────────
// Ticket.category stocke le NOM de la catégorie (feuille), pas sa position dans
// l'arbre : on remonte les parents pour produire deux colonnes exploitables —
// « Catégorie » = racine de premier niveau, « Sous-catégorie » = chemin sous la
// racine (ex. « SOUS CA », ou « parent > enfant » au-delà de deux niveaux).
async function buildCategoryPathResolver() {
  const categories = await prisma.ticketCategory.findMany({ select: { id: true, name: true, parentId: true } });
  const byId = new Map(categories.map((c) => [c.id, c]));
  const byName = new Map(categories.map((c) => [c.name, c]));
  const cache = new Map();

  return function resolve(name) {
    if (!name) {
      return { root: '', sub: '', rootId: null, subId: null, leafId: null, path: [] };
    }
    if (cache.has(name)) return cache.get(name);

    const chain = [];
    const seen = new Set();
    let current = byName.get(name);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      chain.unshift(current);
      current = current.parentId == null ? null : byId.get(Number(current.parentId));
    }
    // Catégorie inconnue (renommée ou supprimée) : on garde le libellé brut en
    // racine, sans identifiants stables (ils n'existent plus).
    const res = chain.length === 0
      ? { root: name, sub: '', rootId: null, subId: null, leafId: null, path: [] }
      : {
          root: chain[0].name,
          sub: chain.slice(1).map((c) => c.name).join(' > '),
          rootId: chain[0].id ?? null,
          // Sous-catégorie de premier niveau sous la racine (stable même si
          // l'arbre comporte plus de deux niveaux ; `path` porte tout le chemin).
          subId: chain.length > 1 ? (chain[1].id ?? null) : null,
          leafId: chain[chain.length - 1].id ?? null,
          path: chain.map((c) => ({ id: c.id ?? null, name: c.name })),
        };
    cache.set(name, res);
    return res;
  };
}

// Ajoute sur chaque ticket la hiérarchie de catégorie (libellés + IDs stables) :
//   categoryRoot / categorySub  → mêmes colonnes que les exports CSV/XLSX
//   categoryRootId / categorySubId / categoryId → identifiants de l'arbre
//   categoryPath → [{ id, name }, …] de la racine vers la feuille
// Idempotent : on ne recharge l'arbre des catégories que si un ticket n'a pas
// encore été traité.
async function decorateCategoryPaths(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  if (tickets.every((t) => t.categoryRoot !== undefined)) return tickets;
  const resolve = await buildCategoryPathResolver();
  for (const t of tickets) {
    const { root, sub, rootId, subId, leafId, path } = resolve(t.category);
    t.categoryRoot = root;
    t.categorySub = sub;
    t.categoryRootId = rootId;
    t.categorySubId = subId;
    t.categoryId = leafId;
    t.categoryPath = path;
  }
  return tickets;
}

// ── Techniciens d'un ticket dans les extractions ─────────────────────────────
// Un ticket peut avoir un porteur principal (assignedTo, FK legacy) ET plusieurs
// co-affectés (assignees, m2m). On fusionne les deux (principal en 1er, dédoublonné
// par id) pour produire des colonnes Technicien 1..N adaptées au lot exporté.
function getTicketTechnicians(t) {
  const list = [];
  const seen = new Set();
  const keysOf = (u) => {
    const keys = [];
    if (u.id != null) keys.push(`id:${u.id}`);
    if (u.email) keys.push(`email:${String(u.email).toLowerCase()}`);
    return keys;
  };
  const add = (u) => {
    const keys = keysOf(u);
    // Dédoublonnage : le porteur principal (assignedTo) est souvent présent
    // dans assignees (rétro-compat m2m) — on compare par id OU email.
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    list.push(u);
    return true;
  };
  if (t.assignedTo) add(t.assignedTo);
  for (const a of t.assignees || []) {
    if (a) add(a);
  }
  return list;
}

function formatTechnician(u) {
  return u?.fullName ? `${u.fullName} (${u.email})` : (u?.email || '');
}

// Nombre max de techniciens sur le lot exporté (1 minimum → colonne simple)
function maxTechnicianCount(tickets) {
  let max = 0;
  for (const t of tickets) max = Math.max(max, getTicketTechnicians(t).length);
  return Math.max(max, 1);
}

// ── Colonnes supplémentaires demandées dans le modal d'export ────────────────
// Elles s'AJOUTENT aux colonnes de base (voir GET /tickets/export) : le jeu de
// colonnes standard ne change pas selon la sélection, seules ces colonnes sont
// ajoutées à la fin. La description du ticket est stockée dans `content`.
function ticketDescriptionText(content) {
  const text = htmlToText(String(content || ''));
  // Une cellule = une ligne : les sauts de ligne du corps HTML sont compactés
  return text.replace(/\s+/g, ' ').trim();
}

// Extrait lisible pour les tableaux : coupe à la fin du dernier mot complet avant
// la limite, plutôt qu'au milieu d'un mot, et signale la troncature par « … ».
const SHORT_DESCRIPTION_MAX_CHARS = 140;

function shortDescriptionText(content, max = SHORT_DESCRIPTION_MAX_CHARS) {
  const text = ticketDescriptionText(content);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,;:.\-]+$/, '')}…`;
}

// ── Colonnes « mails » : 4 derniers messages du ticket ──────────────────────
// Alimentées depuis TicketMessage (fil email entrant/sortant du ticket), du plus
// récent au plus ancien : dernier_mail = dernier message échangé, deuxieme_mail =
// celui d'avant, etc. Les messages sont chargés en une seule requête pour tout le
// lot exporté (voir attachRecentMessages), pas une requête par ticket.
const MAIL_COLUMN_COUNT = 4;
const MAIL_COLUMN_KEYS = ['dernier_mail', 'deuxieme_mail', 'troisieme_mail', 'quatrieme_mail'];
const HISTORY_COLUMN_KEY = 'suivis';

const MAIL_DIRECTION_LABELS = { INBOUND: 'Entrant', OUTBOUND: 'Sortant' };

function formatFrenchDateTime(value) {
  const d = value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Une cellule = une ligne lisible : date · sens · expéditeur · objet · extrait du corps.
function formatMailCell(msg) {
  if (!msg) return '';
  const dateLabel = formatFrenchDateTime(msg.timestamp);
  const direction = MAIL_DIRECTION_LABELS[msg.direction] || msg.direction || '';
  const sender = String(msg.sender || '').trim();
  const subject = String(msg.subject || '').replace(/\s+/g, ' ').trim();
  const excerpt = htmlToText(String(msg.body || '')).replace(/\s+/g, ' ').trim().slice(0, 240);
  return [dateLabel, direction, sender, subject ? `Objet : ${subject}` : '', excerpt]
    .filter(Boolean)
    .join(' · ');
}

const EXTRA_COLUMN_DEFS = {
  description: {
    key: 'description',
    header: 'Description',
    csvHeader: 'description',
    width: 60,
    value: (t) => ticketDescriptionText(t.content),
  },
  description_courte: {
    key: 'description_courte',
    header: 'Description courte',
    csvHeader: 'description_courte',
    width: 50,
    value: (t) => shortDescriptionText(t.content),
  },
  [HISTORY_COLUMN_KEY]: {
    key: HISTORY_COLUMN_KEY,
    header: 'Tous les suivis',
    csvHeader: HISTORY_COLUMN_KEY,
    width: 80,
    wrapText: true,
    value: (t) => (typeof t.suivis === 'string' ? t.suivis : ''),
  },
  ...Object.fromEntries(
    MAIL_COLUMN_KEYS.map((key, index) => [
      key,
      {
        key,
        header: index === 0 ? 'Dernier mail' : index === 1 ? '2ème mail' : index === 2 ? '3ème mail' : '4ème mail',
        csvHeader: key,
        width: 70,
        value: (t) => formatMailCell((Array.isArray(t.recentMessages) ? t.recentMessages : [])[index]),
      },
    ])
  ),
};

// Ordre d'affichage fixe des colonnes supplémentaires, quel que soit l'ordre de
// sélection dans le modal (Description puis les mails du plus récent au plus ancien).
const EXTRA_COLUMN_ORDER = Object.keys(EXTRA_COLUMN_DEFS);

// Dédoublonne, ignore les clés inconnues et respecte l'ordre canonique.
function resolveExtraColumns(extraColumns) {
  const keys = new Set(Array.isArray(extraColumns) ? extraColumns : []);
  return EXTRA_COLUMN_ORDER.filter((key) => keys.has(key)).map((key) => EXTRA_COLUMN_DEFS[key]);
}

function needsRecentMessages(extraColumns) {
  const keys = Array.isArray(extraColumns) ? extraColumns : [];
  return keys.some((k) => MAIL_COLUMN_KEYS.includes(k));
}

function needsExchangeHistory(extraColumns) {
  const keys = Array.isArray(extraColumns) ? extraColumns : [];
  return keys.includes(HISTORY_COLUMN_KEY);
}

// Attache à chaque ticket ses 4 derniers messages email (les plus récents d'abord).
// Une seule requête pour tout le lot : ROW_NUMBER() borne à 4 messages par ticket
// côté base, donc pas de N+1 et pas de rapatriement des fils complets.
async function attachRecentMessages(tickets, limit = MAIL_COLUMN_COUNT) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  const ids = tickets.map((t) => t.id).filter((id) => Number.isFinite(Number(id)));
  if (ids.length === 0) return tickets;

  let rows = [];
  try {
    rows = await prisma.$queryRaw`
      SELECT sub.id, sub."ticketId", sub.direction, sub.sender, sub.subject, sub.body, sub.timestamp
      FROM (
        SELECT id, "ticketId", direction, sender, subject, body, timestamp,
               ROW_NUMBER() OVER (PARTITION BY "ticketId" ORDER BY timestamp DESC, id DESC) AS rn
        FROM "TicketMessage"
        WHERE "ticketId" = ANY(${ids.map(Number)}::int[])
      ) sub
      WHERE sub.rn <= ${Number(limit)}
      ORDER BY sub."ticketId" ASC, sub.rn ASC
    `;
  } catch (err) {
    // Ne jamais faire échouer un export à cause de ces colonnes optionnelles :
    // elles sortent vides et l'erreur reste dans les logs.
    console.error('[ticketReport] Chargement des messages du ticket impossible:', err.message);
    rows = [];
  }

  const byTicket = new Map();
  for (const row of rows) {
    const list = byTicket.get(row.ticketId) || [];
    if (list.length < limit) list.push(row);
    byTicket.set(row.ticketId, list);
  }
  for (const t of tickets) t.recentMessages = byTicket.get(t.id) || [];
  return tickets;
}

// ── Colonne « Tous les suivis » : historique complet des échanges ────────────
// Un suivi = un commentaire (Followup) ou un email du fil (TicketMessage). Les
// deux sources sont fusionnées par date croissante dans une seule cellule, une
// ligne par échange. Le HTML est converti en texte et chaque image intégrée est
// marquée « [image] » (jamais d'URL ni de balise dans l'extraction).
const PRIVATE_FOLLOWUP_ROLES = ['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN'];

function canViewPrivateFollowups(user) {
  return PRIVATE_FOLLOWUP_ROLES.includes(user?.role);
}

function exchangeBodyText(html) {
  return htmlToText(String(html || '')).replace(/\s+/g, ' ').trim();
}

function formatFollowupHistoryEntry(row) {
  const author = row.author?.fullName || row.author?.email || 'Auteur inconnu';
  const flags = [];
  if (row.isPrivate) flags.push('Note interne');
  if (row.mergedFromTicketId) flags.push(`Ticket fusionné #${row.mergedFromTicketId}`);
  const head = `[${formatFrenchDateTime(row.createdAt)}] Commentaire — ${author}${flags.length ? ` (${flags.join(' · ')})` : ''}`;
  const body = exchangeBodyText(row.content);
  return body ? `${head} : ${body}` : head;
}

function formatMessageHistoryEntry(row) {
  const inbound = row.direction === 'INBOUND';
  const recipients = Array.isArray(row.recipients) ? row.recipients.join(', ') : (row.recipients || '');
  const parties = inbound
    ? `De: ${row.sender || '—'}`
    : `À: ${recipients || '—'}`;
  const subject = String(row.subject || '').replace(/\s+/g, ' ').trim();
  const merged = row.mergedFromTicketId ? ` (Ticket fusionné #${row.mergedFromTicketId})` : '';
  const head = `[${formatFrenchDateTime(row.timestamp)}] Email ${inbound ? 'reçu' : 'envoyé'}${merged} — ${parties} · Objet : ${subject || '(sans objet)'}`;
  const body = exchangeBodyText(row.bodyHtml || row.body);
  return body ? `${head} : ${body}` : head;
}

// Charge en deux requêtes (une par source) tout l'historique des tickets du lot.
// `includePrivate` est aligné sur la visibilité de la fiche ticket : les notes
// internes ne sortent jamais pour un demandeur.
async function attachExchangeHistory(tickets, { includePrivate = true } = {}) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  const ids = tickets.map((t) => Number(t?.id)).filter((id) => Number.isFinite(id));
  if (ids.length === 0) return tickets;
  if (tickets.every((t) => t && typeof t.suivis === 'string')) return tickets;

  let followups = [];
  let messages = [];
  try {
    const followupQuery = typeof prisma.followup?.findMany === 'function'
      ? prisma.followup.findMany({
          where: {
            ticketId: { in: ids },
            ...(includePrivate ? {} : { isPrivate: false }),
          },
          select: {
            id: true, ticketId: true, content: true, isPrivate: true,
            mergedFromTicketId: true, createdAt: true,
            author: { select: { fullName: true, email: true } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]);
    const messageQuery = typeof prisma.ticketMessage?.findMany === 'function'
      ? prisma.ticketMessage.findMany({
          where: { ticketId: { in: ids } },
          select: {
            id: true, ticketId: true, direction: true, sender: true, recipients: true,
            subject: true, body: true, bodyHtml: true, timestamp: true,
            mergedFromTicketId: true,
          },
          orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
        })
      : Promise.resolve([]);
    [followups, messages] = await Promise.all([followupQuery, messageQuery]);
  } catch (err) {
    // Colonne d'information : un échec ne doit jamais faire échouer l'export.
    console.error("[ticketReport] Chargement de l'historique des échanges impossible:", err.message);
    followups = [];
    messages = [];
  }

  const byTicket = new Map(ids.map((id) => [id, []]));
  const add = (ticketId, sortAt, sourceOrder, line) => {
    const list = byTicket.get(Number(ticketId));
    if (list) list.push({ sortAt, sourceOrder, line });
  };
  for (const row of followups || []) {
    const at = new Date(row.createdAt).getTime();
    add(row.ticketId, Number.isFinite(at) ? at : 0, 0, formatFollowupHistoryEntry(row));
  }
  for (const row of messages || []) {
    const at = new Date(row.timestamp).getTime();
    add(row.ticketId, Number.isFinite(at) ? at : 0, 1, formatMessageHistoryEntry(row));
  }

  for (const t of tickets) {
    if (!t) continue;
    const list = byTicket.get(Number(t.id)) || [];
    list.sort((a, b) => a.sortAt - b.sortAt || a.sourceOrder - b.sourceOrder);
    t.suivis = list.map((entry) => entry.line).join('\n');
  }
  return tickets;
}

// ── Objet du mail d'origine ─────────────────────────────────────────────────
// Ticket.sourceSubject porte le sujet du mail qui a déclenché la demande (pipeline
// email / n8n). Les tickets antérieurs à l'ajout de ce champ n'ont pas la valeur :
// on la reconstruit alors depuis le PREMIER message entrant du fil email, en une
// seule requête pour tout le lot (pas de N+1).
async function decorateOriginalSubjects(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  const missing = tickets.filter(
    (t) => t && !String(t.sourceSubject || '').trim() && Number.isFinite(Number(t.id)),
  );
  if (missing.length === 0) return tickets;

  const ids = missing.map((t) => Number(t.id));
  let rows = [];
  try {
    rows = await prisma.$queryRaw`
      SELECT DISTINCT ON ("ticketId") "ticketId", "subject"
      FROM "TicketMessage"
      WHERE "ticketId" = ANY(${ids}::int[]) AND "direction" = 'INBOUND'
      ORDER BY "ticketId" ASC, "timestamp" ASC, "id" ASC
    `;
  } catch (err) {
    // Colonne d'information : un échec ne doit jamais faire échouer l'export.
    console.error("[ticketReport] Sujet du mail d'origine introuvable:", err.message);
    rows = [];
  }

  const byTicket = new Map(rows.map((row) => [row.ticketId, row.subject]));
  for (const t of missing) {
    const subject = byTicket.get(Number(t.id));
    if (subject) t.sourceSubject = subject;
  }
  return tickets;
}

// ── Tickets résolus puis rouverts, résolveur, escalades ──────────────────────
// L'historique (réouvertures, acteur de résolution, escalades) est chargé et
// calculé par ticketHistoryService en une seule requête TicketEvent pour tout le
// lot. Cette fonction historique reste le point d'entrée des builders et de la
// route d'export (et renseigne aussi resolvedBy / escalations).
async function attachReopeningInfo(tickets) {
  return attachTicketHistoryInfo(tickets);
}

// ── Rapports d'intervention (colonnes d'export) ──────────────────────────────
// Un « Rapport d'intervention » est un suivi créé via le bouton dédié de la vue
// ticket (marqueur Followup.isInterventionReport) ou, pour les rapports
// antérieurs, un suivi dont le contenu reprend le format Constat/Cause/Action/
// Résultat. On charge les suivis candidats en une requête pour tout le lot.
async function attachInterventionReports(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  if (tickets.every((t) => t && t.hasInterventionReport !== undefined)) return tickets;

  const ids = tickets.map((t) => Number(t?.id)).filter((id) => Number.isFinite(id));
  let rows = [];
  try {
    if (ids.length > 0 && typeof prisma.followup?.findMany === 'function') {
      rows = await prisma.followup.findMany({
        where: {
          ticketId: { in: ids },
          OR: [
            { isInterventionReport: true },
            { content: { contains: 'Constat', mode: 'insensitive' } },
            { content: { contains: 'Cause', mode: 'insensitive' } },
            { content: { contains: 'Action', mode: 'insensitive' } },
            { content: { contains: 'Résultat', mode: 'insensitive' } },
          ],
        },
        orderBy: [{ ticketId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          ticketId: true,
          authorId: true,
          content: true,
          isInterventionReport: true,
          createdAt: true,
          author: { select: { id: true, fullName: true, email: true } },
        },
      });
    }
  } catch (err) {
    // Colonnes d'information : un échec ne doit jamais faire échouer l'export.
    console.error("[ticketReport] Chargement des rapports d'intervention impossible:", err.message);
    rows = [];
  }

  const byTicket = new Map();
  for (const row of rows || []) {
    const isReport = row.isInterventionReport === true || isInterventionReportContent(row.content);
    if (!isReport) continue;
    const key = Number(row.ticketId);
    const list = byTicket.get(key) || [];
    list.push(row);
    byTicket.set(key, list);
  }

  for (const t of tickets) {
    if (!t) continue;
    const list = byTicket.get(Number(t.id)) || [];
    const reports = list.map((row) => {
      const author = row.author || null;
      const label = author?.fullName && author?.email
        ? `${author.fullName} (${author.email})`
        : (author?.fullName || author?.email || 'Auteur inconnu');
      return {
        id: row.id,
        authorId: row.authorId ?? author?.id ?? null,
        authorName: author?.fullName || null,
        authorEmail: author?.email || null,
        authorLabel: label,
        createdAt: row.createdAt || null,
      };
    });
    const authors = [...new Set(reports.map((r) => r.authorLabel).filter(Boolean))];
    t.hasInterventionReport = reports.length > 0;
    t.interventionReportCount = reports.length;
    t.interventionReports = reports;
    t.interventionReportAuthors = authors.join(', ');
    t.interventionReportLastAt = reports.length ? reports[reports.length - 1].createdAt : null;
  }
  return tickets;
}

// ── Génération XLSX (mêmes colonnes que l'export serveur) ────────────────────
async function buildTicketsXlsxBuffer(tickets, { extraColumns = [] } = {}) {
  await decorateCategoryPaths(tickets);
  await decorateOriginalSubjects(tickets);
  await attachReopeningInfo(tickets);
  await attachInterventionReports(tickets);
  const extras = resolveExtraColumns(extraColumns);
  if (extras.some((extra) => extra.key === HISTORY_COLUMN_KEY)) {
    await attachExchangeHistory(tickets);
  }
  const techCount = maxTechnicianCount(tickets);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Tickets');
  sheet.columns = [
    { header: 'ID', key: 'id', width: 8 },
    { header: 'Titre', key: 'title', width: 45 },
    { header: 'Statut', key: 'status', width: 16 },
    { header: 'Priorité', key: 'priority', width: 10 },
    { header: 'Catégorie', key: 'category', width: 22 },
    { header: 'Sous-catégorie', key: 'categorySub', width: 26 },
    { header: 'Type', key: 'type', width: 12 },
    { header: 'Source', key: 'source', width: 12 },
    { header: 'Demandeur', key: 'requester', width: 28 },
    ...Array.from({ length: techCount }, (_, i) => ({
      header: techCount === 1 ? 'Technicien' : `Technicien ${i + 1}`,
      key: `technician${i + 1}`,
      width: 28,
    })),
    { header: 'Équipe', key: 'team', width: 20 },
    { header: 'Lieu', key: 'location', width: 18 },
    { header: 'Créé le', key: 'createdAt', width: 18 },
    { header: 'Approuvé le', key: 'approvedAt', width: 18 },
    { header: 'Attribué le', key: 'assignedAt', width: 18 },
    { header: 'Résolu le', key: 'solvedAt', width: 18 },
    { header: 'Résolu par', key: 'resolvedBy', width: 30 },
    { header: 'Fermé le', key: 'closedAt', width: 18 },
    { header: 'Résolu puis rouvert', key: 'resolvedThenReopened', width: 18 },
    { header: 'Date de réouverture', key: 'reopenedAt', width: 18 },
    { header: 'Nombre de réouvertures', key: 'reopenedCount', width: 14 },
    { header: 'Escaladé', key: 'escalated', width: 10 },
    { header: "Nombre d'escalades", key: 'escalationCount', width: 12 },
    { header: 'Dernière escalade le', key: 'lastEscalatedAt', width: 18 },
    { header: 'Escaladé par', key: 'lastEscalatedBy', width: 28 },
    { header: 'Escalade de', key: 'lastEscalationFrom', width: 34 },
    { header: 'Escalade vers', key: 'lastEscalationTo', width: 34 },
    { header: "Motif d'escalade", key: 'lastEscalationReason', width: 36 },
    { header: 'Historique des escalades', key: 'escalationHistory', width: 70 },
    { header: "Rapport d'intervention", key: 'hasInterventionReport', width: 14 },
    { header: "Rapport d'intervention par", key: 'interventionReportAuthors', width: 30 },
    { header: "Date du rapport d'intervention", key: 'interventionReportLastAt', width: 18 },
    { header: 'SLA réponse due', key: 'slaResponseDueAt', width: 18 },
    { header: 'SLA résolution due', key: 'slaResolutionDueAt', width: 18 },
    { header: 'SLA dépassé le', key: 'slaBreachedAt', width: 18 },
    { header: 'Première réponse', key: 'firstResponseAt', width: 18 },
    { header: 'SLA réponse dépassé', key: 'slaResponseBreached', width: 20 },
    { header: 'SLA résolution respecté', key: 'slaResolutionRespected', width: 22 },
    { header: 'IA', key: 'aiProcessed', width: 6 },
    { header: 'Approbation', key: 'approvalStatus', width: 14 },
    { header: "Objet du mail d'origine", key: 'sourceSubject', width: 50 },
    ...extras.map(({ key, header, width }) => ({ header, key, width })),
  ];
  for (const col of [
    'createdAt', 'approvedAt', 'assignedAt', 'solvedAt', 'closedAt', 'reopenedAt', 'lastEscalatedAt', 'interventionReportLastAt',
    'slaResponseDueAt', 'slaResolutionDueAt', 'slaBreachedAt', 'firstResponseAt',
  ]) {
    sheet.getColumn(col).numFmt = 'dd/mm/yyyy hh:mm';
  }
  for (const extra of extras) {
    if (extra.wrapText) {
      const colIndex = sheet.columns.findIndex((col) => col.key === extra.key);
      if (colIndex >= 0) {
        sheet.getColumn(colIndex + 1).alignment = { wrapText: true, vertical: 'top' };
      }
    }
  }
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: `${sheet.getColumn(sheet.columns.length).letter}1` };

  for (const t of tickets) {
    const techs = getTicketTechnicians(t);
    const row = {
      id: t.id,
      title: t.title,
      status: frLabel(EXPORT_STATUS_LABELS, t.status),
      priority: t.priority,
      category: t.categoryRoot || t.category || '',
      categorySub: t.categorySub || '',
      type: frLabel(EXPORT_TYPE_LABELS, t.type),
      source: frLabel(EXPORT_SOURCE_LABELS, t.source),
      requester: t.requester?.fullName ? `${t.requester.fullName} (${t.requester.email})` : (t.requester?.email || ''),
      team: t.team?.name || '',
      location: t.locationName || '',
      createdAt: t.createdAt,
      approvedAt: t.approvedAt || null,
      assignedAt: t.assignedAt || null,
      solvedAt: t.solvedAt,
      resolvedBy: t.resolvedByLabel || t.resolvedBy?.label || '',
      closedAt: t.closedAt,
      resolvedThenReopened: t.resolvedThenReopened ? 'Oui' : 'Non',
      reopenedAt: t.reopenedAt || null,
      reopenedCount: t.reopenedCount || 0,
      escalated: t.escalated ? 'Oui' : 'Non',
      escalationCount: t.escalationCount || 0,
      lastEscalatedAt: t.lastEscalatedAt || null,
      lastEscalatedBy: t.lastEscalatedBy || '',
      lastEscalationFrom: t.lastEscalationFrom || '',
      lastEscalationTo: t.lastEscalationTo || '',
      lastEscalationReason: t.lastEscalationReason || '',
      escalationHistory: t.escalationHistory || '',
      hasInterventionReport: t.hasInterventionReport ? 'Oui' : 'Non',
      interventionReportAuthors: t.interventionReportAuthors || '',
      interventionReportLastAt: t.interventionReportLastAt || null,
      slaResponseDueAt: t.slaResponseDueAt,
      slaResolutionDueAt: t.slaResolutionDueAt,
      slaBreachedAt: t.slaBreachedAt,
      firstResponseAt: t.firstResponseAt,
      slaResponseBreached: isResponseSlaBreached(t) ? 'OUI' : 'NON',
      slaResolutionRespected: isResolutionSlaRespected(t) ? 'OUI' : 'NON',
      aiProcessed: t.aiProcessed ? 'oui' : 'non',
      approvalStatus: frLabel(EXPORT_APPROVAL_LABELS, t.approvalStatus),
      sourceSubject: t.sourceSubject || '',
    };
    for (let i = 0; i < techCount; i++) {
      row[`technician${i + 1}`] = formatTechnician(techs[i]);
    }
    for (const extra of extras) {
      row[extra.key] = extra.value(t);
    }
    sheet.addRow(row);
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// ── Génération CSV (séparateur « ; », UTF-8 BOM, mêmes colonnes que le XLSX) ─
async function buildTicketsCsv(tickets, { extraColumns = [] } = {}) {
  await decorateCategoryPaths(tickets);
  await decorateOriginalSubjects(tickets);
  await attachReopeningInfo(tickets);
  await attachInterventionReports(tickets);
  const extras = resolveExtraColumns(extraColumns);
  if (extras.some((extra) => extra.key === HISTORY_COLUMN_KEY)) {
    await attachExchangeHistory(tickets);
  }
  const techCount = maxTechnicianCount(tickets);
  const techHeaders = Array.from(
    { length: techCount },
    (_, i) => (techCount === 1 ? 'technicien' : `technicien_${i + 1}`),
  );
  const header = [
    'id', 'titre', 'statut', 'priorite', 'categorie', 'sous_categorie', 'type', 'source',
    'demandeur', ...techHeaders, 'equipe', 'lieu', 'cree_le', 'approuve_le', 'attribue_le', 'resolu_le', 'resolu_par', 'ferme_le',
    'resolu_puis_rouvert', 'date_reouverture', 'nombre_reouvertures',
    'escalade', 'nombre_escalades', 'derniere_escalade_le', 'escalade_par',
    'escalade_de', 'escalade_vers', 'motif_escalade', 'historique_escalades',
    'rapport_intervention', 'rapport_intervention_par', 'date_rapport_intervention',
    'sla_reponse_due', 'sla_resolution_due', 'sla_depasse_le', 'premiere_reponse',
    'sla_reponse_depasse', 'sla_resolution_respecte', 'ia', 'approbation',
    'objet_mail_origine',
    ...extras.map((extra) => extra.csvHeader),
  ];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = tickets.map((t) => {
    const techs = getTicketTechnicians(t);
    const techCells = Array.from({ length: techCount }, (_, i) => cell(formatTechnician(techs[i])));
    return [
      t.id, cell(t.title), frLabel(EXPORT_STATUS_LABELS, t.status), t.priority,
      cell(t.categoryRoot || t.category || ''), cell(t.categorySub || ''),
      frLabel(EXPORT_TYPE_LABELS, t.type), cell(frLabel(EXPORT_SOURCE_LABELS, t.source)),
      t.requester?.fullName ? `${t.requester.fullName} (${t.requester.email})` : (t.requester?.email || ''),
      ...techCells,
      t.team?.name || '',
      t.locationName || '', t.createdAt?.toISOString() || '',
      t.approvedAt ? new Date(t.approvedAt).toISOString() : '',
      t.assignedAt ? new Date(t.assignedAt).toISOString() : '',
      t.solvedAt?.toISOString() || '',
      cell(t.resolvedByLabel || t.resolvedBy?.label || ''),
      t.closedAt?.toISOString() || '', t.resolvedThenReopened ? 'Oui' : 'Non',
      t.reopenedAt?.toISOString() || '', t.reopenedCount || 0,
      t.escalated ? 'Oui' : 'Non', t.escalationCount || 0,
      t.lastEscalatedAt ? new Date(t.lastEscalatedAt).toISOString() : '',
      cell(t.lastEscalatedBy || ''), cell(t.lastEscalationFrom || ''), cell(t.lastEscalationTo || ''),
      cell(t.lastEscalationReason || ''), cell(t.escalationHistory || ''),
      t.hasInterventionReport ? 'Oui' : 'Non', cell(t.interventionReportAuthors || ''),
      t.interventionReportLastAt ? new Date(t.interventionReportLastAt).toISOString() : '',
      t.slaResponseDueAt?.toISOString() || '', t.slaResolutionDueAt?.toISOString() || '',
      t.slaBreachedAt?.toISOString() || '', t.firstResponseAt?.toISOString() || '',
      isResponseSlaBreached(t) ? 'OUI' : 'NON',
      isResolutionSlaRespected(t) ? 'OUI' : 'NON',
      t.aiProcessed ? 'oui' : 'non',
      frLabel(EXPORT_APPROVAL_LABELS, t.approvalStatus),
      cell(t.sourceSubject || ''),
      ...extras.map((extra) => cell(extra.value(t))),
    ];
  });
  return [header.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
}

// ── Envoi HTTP d'une extraction (CSV / XLSX) ─────────────────────────────────
// Réutilisé par les exports des vues Catégories et Lieux : mêmes colonnes que
// GET /tickets/export, y compris Catégorie / Sous-catégorie.
async function sendTicketsExport(res, tickets, { format = 'xlsx', filenamePrefix = 'tickets_export' } = {}) {
  const normalized = format === 'csv' ? 'csv' : 'xlsx';
  const day = new Date().toISOString().slice(0, 10);
  const filename = `${filenamePrefix}_${day}.${normalized}`;
  await decorateCategoryPaths(tickets);

  if (normalized === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send('\uFEFF' + await buildTicketsCsv(tickets));
  }

  const buffer = await buildTicketsXlsxBuffer(tickets);
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(buffer);
}

// ── Aperçu (avant confirmation) : compte les tickets sans rien envoyer ───────
async function previewReport(user, args = {}) {
  const to = await resolveRecipient(user, args);
  const query = await resolveReportQuery(args);
  const tickets = await fetchReportTickets(user, query);
  return {
    count: tickets.length,
    filtersLabel: describeFilters(query),
    to,
    cc: await resolveCcEmails(args, to, user),
    query,
  };
}

// ── Envoi : fetch → XLSX/CSV → email avec pièce jointe ───────────────────────
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const REPORT_MIME = {
  xlsx: XLSX_MIME,
  csv: 'text/csv; charset=utf-8',
};

async function sendTicketReportEmail({ user, args = {}, cc, to, format = 'xlsx', subject: subjectTpl = null, message = null, extraColumns = [] }) {
  // Destinataires : un ou plusieurs. Un email invalide fait échouer l'envoi
  // explicitement (comportement identique à resolveRecipient).
  const rawTo = to !== undefined && to !== null ? to : (args.to !== undefined && args.to !== null ? args.to : user?.email);
  const rawToList = (Array.isArray(rawTo) ? rawTo : [rawTo])
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (rawToList.length === 0) throw new Error('Adresse email du destinataire introuvable');
  const toList = [];
  for (const rawAddr of rawToList) {
    const addr = (await resolveDirectoryEmail(rawAddr, user)).trim().toLowerCase();
    if (!toList.includes(addr)) toList.push(addr);
  }

  const query = await resolveReportQuery(args);
  const normalizedExtras = Array.isArray(extraColumns) ? extraColumns : [];
  const tickets = await fetchReportTickets(user, query, normalizedExtras);
  if (tickets.length === 0) {
    return { count: 0, sent: false, filtersLabel: describeFilters(query), cc: [], to: toList.length === 1 ? toList[0] : toList };
  }

  const account = await getActiveEmailAccount();
  if (!account) throw new Error('Aucun compte email configuré pour l\'envoi (Outlook/M365 ou SMTP)');
  if (!user?.email) throw new Error('Adresse email de l\'expéditeur introuvable');

  // Copie : adresses explicites (param cc) + membres des équipes citées (ccTeams)
  const ccList = (await resolveCcEmails(cc && cc.length > 0 ? { ...args, cc } : args, toList[0], user))
    .filter((addr) => !toList.includes(addr));

  const normalizedFormat = format === 'csv' ? 'csv' : 'xlsx';
  const day = new Date().toISOString().slice(0, 10);
  const filename = `rapport_tickets_${day}.${normalizedFormat}`;
  const filtersLabel = describeFilters(query);

  // Support des variables {count}, {date}, {filters} dans un objet personnalisé.
  const defaultSubject = `Rapport de tickets — ${tickets.length} ticket(s) — ${day}`;
  const subject = String(subjectTpl || defaultSubject)
    .replaceAll('{count}', String(tickets.length))
    .replaceAll('{date}', day)
    .replaceAll('{filters}', filtersLabel);

  let buffer;
  if (normalizedFormat === 'csv') {
    buffer = Buffer.from('\uFEFF' + await buildTicketsCsv(tickets, { extraColumns: normalizedExtras }), 'utf8');
  } else {
    buffer = await buildTicketsXlsxBuffer(tickets, { extraColumns: normalizedExtras });
  }

  const introHtml = message
    ? escapeHtml(message).replace(/\n/g, '<br/>')
    : "Bonjour, voici le rapport de tickets demandé depuis l'assistant IA.";

  const html = buildEmailLayout({
    headerTitle: 'Rapport de tickets',
    headerSubtitle: `${tickets.length} ticket(s) · généré le ${day}`,
    children: `
      <p style="color:#374151;font-size:14px;line-height:1.6;margin:0 0 12px">
        ${introHtml}
      </p>
      <p style="color:#6b7280;font-size:13px;margin:0 0 4px"><strong>Filtres appliqués :</strong></p>
      <p style="color:#374151;font-size:13px;margin:0 0 16px">${escapeHtml(filtersLabel)}</p>
      <p style="color:#6b7280;font-size:13px;margin:0">
        Le fichier <strong>${escapeHtml(filename)}</strong> est en pièce jointe (format ${normalizedFormat.toUpperCase()}).
      </p>`,
  });

  // sendEmail route selon le provider du compte actif (API Graph pour OUTLOOK, SMTP sinon) :
  // partir de sendEmailViaSmtp échouait systématiquement sur un compte Outlook (aucun hôte
  // SMTP → nodemailer retombe sur localhost:587 → ECONNREFUSED).
  const mailTo = toList.length === 1 ? toList[0] : toList;
  await sendEmail({
    to: mailTo,
    cc: ccList,
    subject,
    bodyHtml: html,
    attachments: [{ filename, content: buffer, contentType: REPORT_MIME[normalizedFormat] }],
    saveAsMessage: false,
  });

  console.log(`[ticketReport] Rapport envoyé à ${toList.join(', ')}${ccList.length ? ` (cc: ${ccList.join(', ')})` : ''} — ${tickets.length} ticket(s)`);
  return {
    count: tickets.length,
    sent: true,
    filename,
    subject,
    filtersLabel,
    cc: ccList,
    to: mailTo,
    format: normalizedFormat,
  };
}

module.exports = {
  periodToRange,
  periodLabel,
  resolveReportQuery,
  resolveRecipient,
  normalizeReportStatus,
  resolveCcEmails,
  fetchReportTickets,
  describeFilters,
  buildTicketsXlsxBuffer,
  buildTicketsCsv,
  decorateCategoryPaths,
  attachRecentMessages,
  needsRecentMessages,
  attachExchangeHistory,
  needsExchangeHistory,
  canViewPrivateFollowups,
  ticketDescriptionText,
  shortDescriptionText,
  formatMailCell,
  resolveExtraColumns,
  isResponseSlaBreached,
  isResolutionSlaRespected,
  attachReopeningInfo,
  attachInterventionReports,
  computeReopeningInfo,
  MAIL_COLUMN_KEYS,
  MAIL_COLUMN_COUNT,
  HISTORY_COLUMN_KEY,
  sendTicketsExport,
  TICKET_EXPORT_SELECT: REPORT_SELECT,
  previewReport,
  sendTicketReportEmail,
};
