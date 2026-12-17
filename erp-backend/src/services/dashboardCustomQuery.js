// Requêtes personnalisées du tableau de bord : le widget « Tableau personnalisé »
// laisse l'utilisateur choisir ses colonnes, ses filtres et sa période, puis
// construire des graphiques (regroupement + métrique) à partir de ce même périmètre.
//
// Toute la logique de périmètre est alignée sur /dashboard/stats et la vue tickets :
// corbeille exclue, tickets en attente d'approbation/rejetés exclus, un demandeur
// ne voit que ses propres tickets.

const prisma = require('../prismaClient');
const { isRequesterOnly } = require('./ticketQueryService');

const OPEN_STATUSES = ['NEW', 'OPEN', 'PLANNED', 'PENDING', 'WAITING_FOR_USER'];
const RESOLVED_STATUSES = ['SOLVED', 'CLOSED'];

// Plafond de lignes lues pour calculer les agrégats (graphiques) : au-delà, la
// statistique est signalée comme tronquée plutôt que de charger la table entière.
const STATS_ROW_CAP = 20000;

const STATUS_LABELS = {
  NEW: 'Nouveau',
  OPEN: 'En cours',
  PLANNED: 'Planifié',
  PENDING: 'En attente',
  WAITING_FOR_USER: 'En attente demandeur',
  SOLVED: 'Résolu',
  CLOSED: 'Fermé',
};

const PRIORITY_LABELS = { P1: 'P1 · Critique', P2: 'P2 · Haute', P3: 'P3 · Moyenne', P4: 'P4 · Basse' };

const TYPE_LABELS = { INCIDENT: 'Incident', REQUEST: 'Demande' };

const ORIGIN_LABELS = { MANUAL: 'Manuel', PORTAIL: 'Portail', EMAIL: 'Email', CHATBOT: 'Chatbot' };

const LEVEL_LABELS = {
  VERY_LOW: 'Très basse',
  LOW: 'Basse',
  MEDIUM: 'Moyenne',
  HIGH: 'Haute',
  VERY_HIGH: 'Très haute',
  MAJOR: 'Majeure',
};

const str = (v) => (v == null ? '' : String(v));

const HOUR_MS = 1000 * 60 * 60;

// Date de résolution « réelle » : solvedAt, sinon closedAt.
const resolutionDate = (t) => t.solvedAt || t.closedAt || null;
const round1 = (n) => Math.round(n * 10) / 10;

// ── Définition des colonnes disponibles ────────────────────────────────────
// dbCols : colonnes Prisma à sélectionner ; rels : relations à inclure.
// value  : extraction de la valeur affichée.
const FIELDS = {
  id: {
    label: 'N° ticket', type: 'number', group: 'Identification', groupable: false,
    dbCols: ['id'], value: (t) => t.id,
  },
  title: {
    label: 'Titre', type: 'text', group: 'Identification', groupable: false,
    dbCols: ['title'], value: (t) => t.title,
  },
  status: {
    label: 'Statut', type: 'enum', group: 'Classement', groupable: true,
    dbCols: ['status'], value: (t) => t.status,
    format: (v) => STATUS_LABELS[v] || v,
    options: Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
  },
  priority: {
    label: 'Priorité', type: 'enum', group: 'Classement', groupable: true,
    dbCols: ['priority'], value: (t) => t.priority,
    format: (v) => PRIORITY_LABELS[v] || v,
    options: Object.entries(PRIORITY_LABELS).map(([value, label]) => ({ value, label })),
  },
  type: {
    label: 'Type', type: 'enum', group: 'Classement', groupable: true,
    dbCols: ['type'], value: (t) => t.type,
    format: (v) => TYPE_LABELS[v] || v,
    options: Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label })),
  },
  category: {
    label: 'Catégorie', type: 'text', group: 'Classement', groupable: true,
    dbCols: ['category'], value: (t) => t.category || 'Sans catégorie',
  },
  teamName: {
    label: 'Équipe', type: 'text', group: 'Classement', groupable: true,
    rels: ['team'], value: (t) => t.team?.name || 'Non assignée',
  },
  assignedToName: {
    label: 'Assigné à', type: 'text', group: 'Classement', groupable: true,
    rels: ['assignedTo'], value: (t) => t.assignedTo?.fullName || 'Non assigné',
  },
  requesterName: {
    label: 'Demandeur', type: 'text', group: 'Contexte', groupable: true,
    rels: ['requester'], value: (t) => t.requester?.fullName || '—',
  },
  locationName: {
    label: 'Lieu', type: 'text', group: 'Contexte', groupable: true,
    dbCols: ['locationName'], value: (t) => t.locationName || '—',
  },
  source: {
    label: 'Source', type: 'text', group: 'Contexte', groupable: true,
    dbCols: ['source'], value: (t) => t.source || '—',
  },
  origin: {
    label: 'Origine', type: 'enum', group: 'Contexte', groupable: true,
    dbCols: ['origin'], value: (t) => t.origin || '—',
    format: (v) => ORIGIN_LABELS[v] || v,
    options: Object.entries(ORIGIN_LABELS).map(([value, label]) => ({ value, label })),
  },
  urgency: {
    label: 'Urgence', type: 'enum', group: 'Contexte', groupable: true,
    dbCols: ['urgency'], value: (t) => t.urgency,
    format: (v) => LEVEL_LABELS[v] || v,
    options: Object.entries(LEVEL_LABELS).map(([value, label]) => ({ value, label })),
  },
  impact: {
    label: 'Impact', type: 'enum', group: 'Contexte', groupable: true,
    dbCols: ['impact'], value: (t) => t.impact,
    format: (v) => LEVEL_LABELS[v] || v,
    options: Object.entries(LEVEL_LABELS).map(([value, label]) => ({ value, label })),
  },
  createdAt: {
    label: 'Créé le', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['createdAt'], value: (t) => t.createdAt,
  },
  approvedAt: {
    label: 'Approuvé le', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['approvedAt'], value: (t) => t.approvedAt,
  },
  updatedAt: {
    label: 'Mis à jour le', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['updatedAt'], value: (t) => t.updatedAt,
  },
  solvedAt: {
    label: 'Résolu le', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['solvedAt'], value: (t) => t.solvedAt,
  },
  closedAt: {
    label: 'Clôturé le', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['closedAt'], value: (t) => t.closedAt,
  },
  dueDate: {
    label: 'Échéance', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['dueDate'], value: (t) => t.dueDate,
  },
  firstResponseAt: {
    label: '1re réponse le', type: 'date', group: 'Dates', groupable: true,
    dbCols: ['firstResponseAt'], value: (t) => t.firstResponseAt,
  },
  responseHours: {
    label: 'Temps de 1re réponse (h)', type: 'number', group: 'Performance', groupable: false,
    dbCols: ['createdAt', 'firstResponseAt'], metricable: true,
    value: (t) => (t.firstResponseAt && t.createdAt
      ? round1((new Date(t.firstResponseAt) - new Date(t.createdAt)) / HOUR_MS)
      : null),
  },
  resolutionHours: {
    label: 'Temps de résolution (h)', type: 'number', group: 'Performance', groupable: false,
    dbCols: ['createdAt', 'solvedAt', 'closedAt'], metricable: true,
    value: (t) => {
      const end = resolutionDate(t);
      return end && t.createdAt ? round1((new Date(end) - new Date(t.createdAt)) / HOUR_MS) : null;
    },
  },
  slaBreached: {
    label: 'SLA dépassé', type: 'boolean', group: 'Performance', groupable: true,
    dbCols: ['slaBreachedAt'], value: (t) => Boolean(t.slaBreachedAt),
    format: (v) => (v ? 'Oui' : 'Non'),
  },
  slaResolutionDueAt: {
    label: 'Échéance SLA', type: 'date', group: 'Performance', groupable: true,
    dbCols: ['slaResolutionDueAt'], value: (t) => t.slaResolutionDueAt,
  },
  csatScore: {
    label: 'Satisfaction (CSAT)', type: 'number', group: 'Performance', groupable: true,
    dbCols: ['csatScore'], metricable: true, value: (t) => t.csatScore ?? null,
  },
  escalationLevel: {
    label: 'Niveau d’escalade', type: 'number', group: 'Performance', groupable: true,
    dbCols: ['escalationLevel'], metricable: true, value: (t) => t.escalationLevel ?? 0,
  },
  aiProcessed: {
    label: 'Traité par IA', type: 'boolean', group: 'IA', groupable: true,
    dbCols: ['aiProcessed'], value: (t) => Boolean(t.aiProcessed),
    format: (v) => (v ? 'Oui' : 'Non'),
  },
};

const REL_SELECT = {
  team: { select: { name: true } },
  assignedTo: { select: { fullName: true } },
  requester: { select: { fullName: true } },
};

const FIELD_KEYS = Object.keys(FIELDS);

const DEFAULT_COLUMNS = ['id', 'title', 'priority', 'status', 'teamName', 'assignedToName', 'createdAt'];

// Colonnes triables côté base (le reste — valeurs calculées — est trié sur la page)
const SORTABLE_DB = new Set([
  'id', 'title', 'status', 'priority', 'type', 'category', 'locationName', 'source',
  'origin', 'urgency', 'impact', 'createdAt', 'approvedAt', 'updatedAt', 'solvedAt', 'closedAt',
  'dueDate', 'firstResponseAt', 'slaResolutionDueAt', 'csatScore', 'escalationLevel',
  'aiProcessed',
]);

const REL_SORT = {
  teamName: 'team',
  assignedToName: 'assignedTo',
  requesterName: 'requester',
};

// ── Métadonnées exposées au front ─────────────────────────────────────────
function getFields() {
  return {
    fields: FIELD_KEYS.map((key) => {
      const def = FIELDS[key];
      return {
        key,
        label: def.label,
        type: def.type,
        group: def.group,
        groupable: Boolean(def.groupable),
        metricable: Boolean(def.metricable),
        options: def.options || null,
      };
    }),
    defaultColumns: DEFAULT_COLUMNS,
    statusGroups: {
      open: OPEN_STATUSES,
      closed: RESOLVED_STATUSES,
    },
  };
}

// Valeurs réellement présentes en base pour alimenter les listes de filtres.
// (Les équipes viennent de la table dédiée pour rester exhaustives.)
async function getFilterOptions() {
  const baseWhere = { deletedAt: null };
  const [teams, categories, assignees, sources] = await Promise.all([
    prisma.team.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.ticket.groupBy({ by: ['category'], where: baseWhere, _count: true }),
    prisma.ticket.groupBy({ by: ['assignedToId'], where: baseWhere, _count: true }),
    prisma.ticket.groupBy({ by: ['source'], where: baseWhere, _count: true }),
  ]);

  const assigneeIds = assignees.map((a) => a.assignedToId).filter((id) => id != null);
  const users = assigneeIds.length
    ? await prisma.user.findMany({
      where: { id: { in: assigneeIds } },
      select: { id: true, fullName: true },
      orderBy: { fullName: 'asc' },
    })
    : [];

  return {
    teams,
    categories: categories
      .map((c) => ({ value: c.category || '__none__', label: c.category || 'Sans catégorie', count: c._count }))
      .sort((a, b) => b.count - a.count),
    assignees: users.map((u) => ({ value: u.id, label: u.fullName })),
    sources: sources
      .map((s) => ({ value: s.source || '', label: s.source || '—', count: s._count }))
      .sort((a, b) => b.count - a.count)
      .filter((s) => s.value),
  };
}

// ── Construction du filtre Prisma ─────────────────────────────────────────
function buildWhere(query, user) {
  const filters = query.filters || {};
  const where = { deletedAt: null, approvalStatus: { notIn: ['PENDING', 'REJECTED'] } };

  // Un demandeur ne voit QUE ses tickets (même périmètre que /dashboard/pulse)
  if (isRequesterOnly(user)) {
    where.OR = [
      { requesterId: user.sub },
      { secondaryRequesterId: user.sub },
      { requesterIds: { has: user.sub } },
      { observers: { some: { id: user.sub } } },
    ];
    where.AND = [{ approvalStatus: { notIn: ['PENDING', 'REJECTED'] } }];
  }

  // Période : jours glissants ou dates explicites, sur la date de référence choisie
  const dateField = ['createdAt', 'approvedAt', 'solvedAt', 'closedAt', 'updatedAt'].includes(query.dateField)
    ? query.dateField
    : 'createdAt';
  let since = null;
  let until = null;
  const { startDate, endDate } = query;
  if (startDate || endDate) {
    if (startDate) since = new Date(startDate);
    if (endDate) {
      until = new Date(endDate);
      if (String(endDate).length <= 10) until.setHours(23, 59, 59, 999);
    }
  } else {
    const days = Math.min(Math.max(parseInt(query.days, 10) || 0, 1), 365);
    if (days) {
      since = new Date();
      since.setDate(since.getDate() - days);
      since.setHours(0, 0, 0, 0);
    }
  }
  if (since || until) {
    const range = {};
    if (since) range.gte = since;
    if (until) range.lte = until;
    where[dateField] = range;
    // Les colonnes de résolution/clôture nulles ne matchent jamais : on le dit
    // explicitement pour que `solvedAt >= X` ne renvoie pas les tickets non résolus.
    if (dateField === 'approvedAt' || dateField === 'solvedAt' || dateField === 'closedAt') {
      where[dateField] = { ...range, not: null };
    }
  }

  // Statuts : groupe (ouverts/fermés) ou statuts précis
  if (filters.statusGroup === 'open') where.status = { in: OPEN_STATUSES };
  else if (filters.statusGroup === 'closed') where.status = { in: RESOLVED_STATUSES };
  else if (Array.isArray(filters.status) && filters.status.length) where.status = { in: filters.status };
  else if (typeof filters.status === 'string' && filters.status) where.status = filters.status;

  const enumFilters = ['priority', 'type', 'origin', 'urgency', 'impact', 'source', 'category'];
  for (const key of enumFilters) {
    const value = filters[key];
    // Sentinelle « Sans catégorie » : Ticket.category est nullable
    if (value === '__none__') where[key] = null;
    else if (Array.isArray(value) && value.length) where[key] = { in: value };
    else if (typeof value === 'string' && value) where[key] = value;
  }

  // Équipe / assignation : identifiant précis, ou « non assigné »
  if (filters.teamId === 'none') where.teamId = null;
  else if (Array.isArray(filters.teamId) && filters.teamId.length) where.teamId = { in: filters.teamId.map(Number) };
  else if (filters.teamId != null && filters.teamId !== '') where.teamId = Number(filters.teamId);

  if (filters.assignedToId === 'none') where.assignedToId = null;
  else if (Array.isArray(filters.assignedToId) && filters.assignedToId.length) {
    where.assignedToId = { in: filters.assignedToId.map(Number) };
  } else if (filters.assignedToId != null && filters.assignedToId !== '') {
    where.assignedToId = Number(filters.assignedToId);
  }

  if (filters.slaBreached === 'yes') where.slaBreachedAt = { not: null };
  else if (filters.slaBreached === 'no') where.slaBreachedAt = null;

  if (filters.aiProcessed === 'yes') where.aiProcessed = true;
  else if (filters.aiProcessed === 'no') where.aiProcessed = false;

  if (filters.search && String(filters.search).trim()) {
    const q = String(filters.search).trim();
    where.AND = [
      ...(where.AND || []),
      { OR: [{ title: { contains: q, mode: 'insensitive' } }, { content: { contains: q, mode: 'insensitive' } }] },
    ];
  }

  return where;
}

function buildSelect(keys) {
  const select = {};
  for (const key of keys) {
    const def = FIELDS[key];
    if (!def) continue;
    for (const col of def.dbCols || []) select[col] = true;
    for (const rel of def.rels || []) select[rel] = REL_SELECT[rel];
  }
  return select;
}

// ── Regroupement temporel pour les axes de graphique ──────────────────────
function dateBucketKey(value, bucket) {
  const d = new Date(value);
  if (bucket === 'month') return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  if (bucket === 'week') {
    const monday = new Date(d);
    const dow = monday.getDay() === 0 ? 6 : monday.getDay() - 1;
    monday.setDate(monday.getDate() - dow);
    monday.setHours(0, 0, 0, 0);
    return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dateBucketLabel(key, bucket) {
  if (bucket === 'month') {
    const [y, m] = key.split('-');
    const monthNames = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Jun', 'Jul', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'];
    return `${monthNames[parseInt(m, 10) - 1]} ${y}`;
  }
  const d = new Date(`${key}T00:00:00`);
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

// Regroupe les lignes selon le champ demandé et applique la métrique.
function aggregate(rows, chart) {
  const groupField = FIELDS[chart.groupBy] ? chart.groupBy : null;
  if (!groupField) return { groups: [], groupCount: 0, metricLabel: '' };

  const def = FIELDS[groupField];
  const isDate = def.type === 'date';
  const bucket = ['day', 'week', 'month'].includes(chart.bucket) ? chart.bucket : 'month';
  const metricType = ['count', 'sum', 'avg'].includes(chart.metric) ? chart.metric : 'count';
  const metricField = FIELDS[chart.metricField]?.metricable ? chart.metricField : null;
  const effectiveMetric = metricType === 'count' || !metricField ? 'count' : metricType;

  const map = new Map();
  for (const row of rows) {
    const raw = def.value(row);
    // Les dates vides (ticket non résolu par exemple) sont ignorées du graphique
    if (isDate && (raw == null || raw === '')) continue;

    let key;
    let label;
    if (isDate) {
      key = dateBucketKey(raw, bucket);
      label = dateBucketLabel(key, bucket);
    } else {
      const normalized = raw == null || raw === '' ? '—' : raw;
      key = String(normalized);
      label = def.format ? def.format(normalized) : String(normalized);
    }

    if (!map.has(key)) map.set(key, { key, label, count: 0, sum: 0, valued: 0 });
    const entry = map.get(key);
    entry.count += 1;

    if (effectiveMetric !== 'count') {
      const value = FIELDS[metricField].value(row);
      if (typeof value === 'number' && Number.isFinite(value)) {
        entry.sum += value;
        entry.valued += 1;
      }
    }

    // Libellé le plus lisible pour les dates groupées par mois/semaine
    if (isDate) entry.label = label;
  }

  const metricLabel = effectiveMetric === 'count'
    ? 'Nombre de tickets'
    : `${effectiveMetric === 'sum' ? 'Somme' : 'Moyenne'} — ${FIELDS[metricField].label}`;

  // Une moyenne sans aucune valeur mesurée vaut `null` (pas 0) : un ticket non
  // résolu ne doit pas tirer la moyenne vers le bas.
  const metricValue = (entry) => {
    if (effectiveMetric === 'count') return entry.count;
    if (effectiveMetric === 'sum') return round1(entry.sum);
    return entry.valued ? round1(entry.sum / entry.valued) : null;
  };

  let entries = [...map.values()];

  if (isDate) {
    // Axe temporel : ordre chronologique, jamais tronqué
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return {
      groups: entries.map((e) => ({ key: e.key, label: e.label, count: e.count, value: metricValue(e) })),
      groupCount: entries.length,
      metricLabel,
    };
  }

  // Catégories : top 12 puis « Autres » pour garder un graphique lisible.
  // Les échelles numériques (CSAT, escalade) restent dans l'ordre de la valeur.
  const sortValue = (entry) => (metricValue(entry) == null ? -Infinity : metricValue(entry));
  if (def.type === 'number') entries.sort((a, b) => Number(a.key) - Number(b.key));
  else entries.sort((a, b) => sortValue(b) - sortValue(a) || b.count - a.count);

  const groupCount = entries.length;
  const groups = entries.map((e) => ({ key: e.key, label: e.label, count: e.count, value: metricValue(e) }));
  if (groups.length > 12) {
    // « Autres » agrège les compteurs bruts (somme/moyenne pondérée), pas les valeurs arrondies
    const rest = entries.slice(12);
    const count = rest.reduce((acc, e) => acc + e.count, 0);
    const sum = rest.reduce((acc, e) => acc + e.sum, 0);
    const valued = rest.reduce((acc, e) => acc + e.valued, 0);
    const others = {
      key: '__others__',
      label: 'Autres',
      count,
      value: metricValue({ count, sum, valued }),
    };
    groups.splice(12, groups.length, others);
  }

  return { groups, groupCount, metricLabel };
}

// ── Exécution de la requête complète ──────────────────────────────────────
async function runCustomQuery(query, user) {
  const where = buildWhere(query, user);

  const columns = (Array.isArray(query.columns) ? query.columns : [])
    .filter((key) => FIELDS[key]);
  const finalColumns = columns.length ? columns.slice(0, 30) : DEFAULT_COLUMNS;

  const chart = query.chart || {};
  const chartActive = query.display === 'chart' || Boolean(chart.groupBy);
  const groupBy = chartActive && FIELDS[chart.groupBy] ? chart.groupBy : null;
  const metricField = FIELDS[chart.metricField]?.metricable ? chart.metricField : null;

  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 500);
  const offset = Math.max(parseInt(query.offset, 10) || 0, 0);

  // Tri
  const sortField = FIELDS[query.sort?.field] ? query.sort.field : 'createdAt';
  const sortDir = query.sort?.dir === 'asc' ? 'asc' : 'desc';
  let orderBy;
  if (SORTABLE_DB.has(sortField)) orderBy = { [sortField]: sortDir };
  else if (REL_SORT[sortField]) {
    const relation = REL_SORT[sortField];
    orderBy = relation === 'team'
      ? { team: { name: sortDir } }
      : { [relation]: { fullName: sortDir } };
  } else orderBy = { createdAt: 'desc' };

  // Colonnes à lire : celles du tableau + celles nécessaires au graphique
  const needed = new Set([...finalColumns, 'createdAt', sortField]);
  if (groupBy) needed.add(groupBy);
  if (metricField) needed.add(metricField);

  const [total, rows] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      select: buildSelect([...needed]),
      orderBy,
      skip: offset,
      take: limit,
    }),
  ]);

  // Tri des colonnes calculées (impossible côté SQL) : on trie la page affichée
  if (!SORTABLE_DB.has(sortField) && !REL_SORT[sortField]) {
    const def = FIELDS[sortField];
    if (def) {
      rows.sort((a, b) => {
        const va = def.value(a);
        const vb = def.value(b);
        if (va == null && vb == null) return 0;
        if (va == null) return 1;
        if (vb == null) return -1;
        if (va === vb) return 0;
        return (va > vb ? 1 : -1) * (sortDir === 'asc' ? 1 : -1);
      });
    }
  }

  let stats = { groups: [], groupCount: 0, metricLabel: '', truncated: false };
  if (groupBy) {
    const statsRows = await prisma.ticket.findMany({
      where,
      select: buildSelect([groupBy, metricField].filter(Boolean)),
      take: STATS_ROW_CAP,
    });
    stats = {
      ...aggregate(statsRows, { ...chart, groupBy, metricField }),
      truncated: statsRows.length >= STATS_ROW_CAP,
    };
  }

  return {
    total,
    rows: rows.map((row) => {
      const out = {};
      for (const key of finalColumns) {
        const value = FIELDS[key].value(row);
        out[key] = value instanceof Date ? value.toISOString() : value;
      }
      return out;
    }),
    columns: finalColumns,
    groups: stats.groups,
    groupCount: stats.groupCount,
    metricLabel: stats.metricLabel,
    statsTruncated: stats.truncated,
    period: {
      dateField: query.dateField || 'createdAt',
      days: query.days ? Number(query.days) : null,
      startDate: query.startDate || null,
      endDate: query.endDate || null,
    },
    generatedAt: new Date().toISOString(),
  };
}

module.exports = {
  FIELDS,
  FIELD_KEYS,
  DEFAULT_COLUMNS,
  getFields,
  getFilterOptions,
  runCustomQuery,
};
