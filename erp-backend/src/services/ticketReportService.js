const ExcelJS = require('exceljs');
const prisma = require('../prismaClient');
const { buildTicketWhereClause } = require('./ticketQueryService');
const { sendEmail, getActiveEmailAccount, buildEmailLayout } = require('./emailSender');
const { htmlToText } = require('../utils/htmlToText');

// Colonnes du rapport — identiques à GET /tickets/export (même perimetre, même rendu).
const REPORT_SELECT = {
  id: true, title: true, status: true, priority: true, category: true, type: true,
  source: true, sourceSubject: true, requesterId: true, assignedToId: true, teamId: true,
  locationName: true,
  createdAt: true, solvedAt: true, closedAt: true,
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
// period: today | yesterday | 7d | 30d | 90d | this_month | last_month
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
async function resolveCcEmails(args = {}, recipientEmail = null) {
  const emails = [];
  const push = (e) => {
    const v = String(e || '').trim().toLowerCase();
    if (/^\S+@\S+\.\S+$/.test(v)) emails.push(v);
  };

  (Array.isArray(args.cc) ? args.cc : [args.cc]).forEach(push);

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
// à quelqu'un d'autre (« envoie-le à steven.yapo@prosuma.ci »).
const EMAIL_RE = /^\S+@\S+\.\S+$/;

function resolveRecipient(user, args = {}, explicitTo = null) {
  const raw = explicitTo || args.to;
  if (!raw) return user?.email || null;
  const value = String(raw).trim();
  if (!EMAIL_RE.test(value)) {
    const err = new Error(`Adresse email du destinataire invalide : « ${value} »`);
    err.code = 'INVALID_RECIPIENT';
    throw err;
  }
  return value;
}

// ── Récupération des tickets (même périmètre RBAC que GET /export) ───────────
async function fetchReportTickets(user, query) {
  const where = buildTicketWhereClause(user, query);
  return prisma.ticket.findMany({
    where,
    take: 10000,
    orderBy: { createdAt: 'desc' },
    select: REPORT_SELECT,
  });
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
    if (!name) return { root: '', sub: '' };
    if (cache.has(name)) return cache.get(name);

    const chain = [];
    const seen = new Set();
    let current = byName.get(name);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      chain.unshift(current);
      current = current.parentId == null ? null : byId.get(Number(current.parentId));
    }
    // Catégorie inconnue (renommée ou supprimée) : on garde le libellé brut en racine
    const res = chain.length === 0
      ? { root: name, sub: '' }
      : { root: chain[0].name, sub: chain.slice(1).map((c) => c.name).join(' > ') };
    cache.set(name, res);
    return res;
  };
}

// Ajoute t.categoryRoot / t.categorySub sur chaque ticket. Idempotent : on ne
// recharge l'arbre des catégories que si un ticket n'a pas encore été traité.
async function decorateCategoryPaths(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  if (tickets.every((t) => t.categoryRoot !== undefined)) return tickets;
  const resolve = await buildCategoryPathResolver();
  for (const t of tickets) {
    const { root, sub } = resolve(t.category);
    t.categoryRoot = root;
    t.categorySub = sub;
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

// ── Tickets résolus puis rouverts (colonnes d'export) ────────────────────────
// « Résolu puis rouvert » = le ticket a été passé en SOLVED/CLOSED puis rouvert au
// moins une fois. On reconstruit l'historique depuis TicketEvent (une seule requête
// pour tout le lot) : STATUS_CHANGED / STATUS_UPDATED (from/to), CLOSURE_VALIDATED,
// CLOSED_AUTO, REOPENED et REPLY_ON_CLOSED_REOPENED. Les événements REOPENED émis
// sur un ticket jamais résolu (ex. relance sur WAITING_FOR_USER) ne comptent pas.
// Repli pour les anciens tickets sans événements : un ticket non clôturé qui garde
// un solvedAt a forcément été rouvert après résolution.
const RESOLVED_TICKET_STATUSES = new Set(['SOLVED', 'CLOSED']);
const REOPEN_EVENT_TYPES = [
  'STATUS_CHANGED', 'STATUS_UPDATED', 'REOPENED',
  'REPLY_ON_CLOSED_REOPENED', 'CLOSURE_VALIDATED', 'CLOSED_AUTO',
];

function isResolvedStatus(status) {
  return typeof status === 'string' && RESOLVED_TICKET_STATUSES.has(status);
}

function computeReopeningInfo(ticket, events) {
  let wasResolved = false;
  let count = 0;
  let firstAt = null;
  let lastReopenedFromSolvedAt = null;

  for (const ev of Array.isArray(events) ? events : []) {
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    const at = ev.createdAt ? new Date(ev.createdAt) : null;
    const markReopened = () => {
      count += 1;
      if (!firstAt && at) firstAt = at;
      if (ticket?.solvedAt && at && at >= new Date(ticket.solvedAt)) lastReopenedFromSolvedAt = at;
      wasResolved = false;
    };

    if (ev.type === 'STATUS_CHANGED' || ev.type === 'STATUS_UPDATED') {
      const from = p.from ?? p.oldStatus ?? null;
      const to = p.to ?? p.newStatus ?? null;
      if (isResolvedStatus(to)) {
        wasResolved = true;
      } else if (to && (wasResolved || isResolvedStatus(from))) {
        markReopened();
      }
    } else if (ev.type === 'CLOSURE_VALIDATED' || ev.type === 'CLOSED_AUTO') {
      wasResolved = true;
    } else if (ev.type === 'REPLY_ON_CLOSED_REOPENED') {
      if (wasResolved || isResolvedStatus(p.originalStatus) || Boolean(ticket?.solvedAt)) {
        markReopened();
      }
    } else if (ev.type === 'REOPENED') {
      if (wasResolved || Boolean(ticket?.solvedAt)) {
        markReopened();
      }
    }
  }

  // Repli : ancien ticket rouvert sans historique exploitable (ex. events purgés)
  if (count === 0 && ticket?.solvedAt && !isResolvedStatus(ticket.status)) {
    count = 1;
    firstAt = lastReopenedFromSolvedAt || null;
  }

  return {
    resolvedThenReopened: count > 0,
    reopenedAt: firstAt,
    reopenedCount: count,
  };
}

// Attache resolvedThenReopened / reopenedAt / reopenedCount à chaque ticket.
async function attachReopeningInfo(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) return tickets;
  const ids = tickets.map((t) => Number(t.id)).filter((id) => Number.isFinite(id));
  const eventsByTicket = new Map();

  if (ids.length > 0) {
    try {
      const events = await prisma.ticketEvent.findMany({
        where: { ticketId: { in: ids }, type: { in: REOPEN_EVENT_TYPES } },
        orderBy: [{ ticketId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { ticketId: true, type: true, payload: true, createdAt: true },
      });
      for (const ev of events) {
        const list = eventsByTicket.get(ev.ticketId) || [];
        list.push(ev);
        eventsByTicket.set(ev.ticketId, list);
      }
    } catch (err) {
      // Colonnes d'information : un échec ne doit jamais faire échouer l'export.
      console.error("[ticketReport] Chargement de l'historique de réouverture impossible:", err.message);
    }
  }

  for (const t of tickets) {
    const info = computeReopeningInfo(t, eventsByTicket.get(Number(t.id)) || []);
    t.resolvedThenReopened = info.resolvedThenReopened;
    t.reopenedAt = info.reopenedAt;
    t.reopenedCount = info.reopenedCount;
  }
  return tickets;
}

// ── Génération XLSX (mêmes colonnes que l'export serveur) ────────────────────
async function buildTicketsXlsxBuffer(tickets, { extraColumns = [] } = {}) {
  await decorateCategoryPaths(tickets);
  await decorateOriginalSubjects(tickets);
  await attachReopeningInfo(tickets);
  const extras = resolveExtraColumns(extraColumns);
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
    { header: 'Résolu le', key: 'solvedAt', width: 18 },
    { header: 'Fermé le', key: 'closedAt', width: 18 },
    { header: 'Résolu puis rouvert', key: 'resolvedThenReopened', width: 18 },
    { header: 'Date de réouverture', key: 'reopenedAt', width: 18 },
    { header: 'Nombre de réouvertures', key: 'reopenedCount', width: 14 },
    { header: 'SLA réponse due', key: 'slaResponseDueAt', width: 18 },
    { header: 'SLA résolution due', key: 'slaResolutionDueAt', width: 18 },
    { header: 'SLA dépassé le', key: 'slaBreachedAt', width: 18 },
    { header: 'Première réponse', key: 'firstResponseAt', width: 18 },
    { header: 'IA', key: 'aiProcessed', width: 6 },
    { header: 'Approbation', key: 'approvalStatus', width: 14 },
    { header: "Objet du mail d'origine", key: 'sourceSubject', width: 50 },
    ...extras.map(({ key, header, width }) => ({ header, key, width })),
  ];
  for (const col of ['createdAt', 'solvedAt', 'closedAt', 'reopenedAt', 'slaResponseDueAt', 'slaResolutionDueAt', 'slaBreachedAt', 'firstResponseAt']) {
    sheet.getColumn(col).numFmt = 'dd/mm/yyyy hh:mm';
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
      solvedAt: t.solvedAt,
      closedAt: t.closedAt,
      resolvedThenReopened: t.resolvedThenReopened ? 'Oui' : 'Non',
      reopenedAt: t.reopenedAt || null,
      reopenedCount: t.reopenedCount || 0,
      slaResponseDueAt: t.slaResponseDueAt,
      slaResolutionDueAt: t.slaResolutionDueAt,
      slaBreachedAt: t.slaBreachedAt,
      firstResponseAt: t.firstResponseAt,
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
  const extras = resolveExtraColumns(extraColumns);
  const techCount = maxTechnicianCount(tickets);
  const techHeaders = Array.from(
    { length: techCount },
    (_, i) => (techCount === 1 ? 'technicien' : `technicien_${i + 1}`),
  );
  const header = [
    'id', 'titre', 'statut', 'priorite', 'categorie', 'sous_categorie', 'type', 'source',
    'demandeur', ...techHeaders, 'equipe', 'lieu', 'cree_le', 'resolu_le', 'ferme_le',
    'resolu_puis_rouvert', 'date_reouverture', 'nombre_reouvertures',
    'sla_reponse_due', 'sla_resolution_due', 'sla_depasse_le', 'premiere_reponse', 'ia', 'approbation',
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
      t.locationName || '', t.createdAt?.toISOString() || '', t.solvedAt?.toISOString() || '',
      t.closedAt?.toISOString() || '', t.resolvedThenReopened ? 'Oui' : 'Non',
      t.reopenedAt?.toISOString() || '', t.reopenedCount || 0,
      t.slaResponseDueAt?.toISOString() || '', t.slaResolutionDueAt?.toISOString() || '',
      t.slaBreachedAt?.toISOString() || '', t.firstResponseAt?.toISOString() || '', t.aiProcessed ? 'oui' : 'non',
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
  const to = resolveRecipient(user, args);
  const query = await resolveReportQuery(args);
  const tickets = await fetchReportTickets(user, query);
  return {
    count: tickets.length,
    filtersLabel: describeFilters(query),
    to,
    cc: await resolveCcEmails(args, to),
    query,
  };
}

// ── Envoi : fetch → XLSX → email avec pièce jointe ───────────────────────────
async function sendTicketReportEmail({ user, args = {}, cc, to }) {
  const recipient = resolveRecipient(user, args, to);
  if (!recipient) throw new Error('Adresse email du destinataire introuvable');

  const query = await resolveReportQuery(args);
  const tickets = await fetchReportTickets(user, query);
  if (tickets.length === 0) {
    return { count: 0, sent: false, filtersLabel: describeFilters(query), cc: [], to: recipient };
  }

  const account = await getActiveEmailAccount();
  if (!account) throw new Error('Aucun compte email configuré pour l\'envoi (Outlook/M365 ou SMTP)');
  if (!user?.email) throw new Error('Adresse email de l\'expéditeur introuvable');

  // Copie : adresses explicites (param cc) + membres des équipes citées (ccTeams)
  const ccList = await resolveCcEmails(cc && cc.length > 0 ? { ...args, cc } : args, recipient);

  const day = new Date().toISOString().slice(0, 10);
  const filename = `rapport_tickets_${day}.xlsx`;
  const buffer = await buildTicketsXlsxBuffer(tickets);
  const filtersLabel = describeFilters(query);
  const subject = `Rapport de tickets — ${tickets.length} ticket(s) — ${day}`;

  const html = buildEmailLayout({
    headerTitle: 'Rapport de tickets',
    headerSubtitle: `${tickets.length} ticket(s) · généré le ${day}`,
    children: `
      <p style="color:#374151;font-size:14px;line-height:1.6;margin:0 0 12px">
        Bonjour, voici le rapport de tickets demandé depuis l'assistant IA.
      </p>
      <p style="color:#6b7280;font-size:13px;margin:0 0 4px"><strong>Filtres appliqués :</strong></p>
      <p style="color:#374151;font-size:13px;margin:0 0 16px">${filtersLabel}</p>
      <p style="color:#6b7280;font-size:13px;margin:0">
        Le fichier <strong>${filename}</strong> est en pièce jointe (format XLSX).
      </p>`,
  });

  // sendEmail route selon le provider du compte actif (API Graph pour OUTLOOK, SMTP sinon) :
  // partir de sendEmailViaSmtp échouait systématiquement sur un compte Outlook (aucun hôte
  // SMTP → nodemailer retombe sur localhost:587 → ECONNREFUSED).
  await sendEmail({
    to: recipient,
    cc: ccList,
    subject,
    bodyHtml: html,
    attachments: [{ filename, content: buffer, contentType: XLSX_MIME }],
    saveAsMessage: false,
  });

  console.log(`[ticketReport] Rapport envoyé à ${recipient}${ccList.length ? ` (cc: ${ccList.join(', ')})` : ''} — ${tickets.length} ticket(s)`);
  return { count: tickets.length, sent: true, filename, subject, filtersLabel, cc: ccList, to: recipient };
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
  attachReopeningInfo,
  computeReopeningInfo,
  MAIL_COLUMN_KEYS,
  MAIL_COLUMN_COUNT,
  sendTicketsExport,
  TICKET_EXPORT_SELECT: REPORT_SELECT,
  previewReport,
  sendTicketReportEmail,
};
