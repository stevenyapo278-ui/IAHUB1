// Utilitaires partagés pour les tâches planifiées d'export de tickets
// (volet d'export de la vue Tickets).

export const TIMEZONES = [
  'Africa/Abidjan',
  'Africa/Dakar',
  'Africa/Douala',
  'Africa/Lagos',
  'Africa/Casablanca',
  'Europe/Paris',
  'UTC',
];

export const WEEKDAYS = [
  { value: 1, label: 'Lundi' },
  { value: 2, label: 'Mardi' },
  { value: 3, label: 'Mercredi' },
  { value: 4, label: 'Jeudi' },
  { value: 5, label: 'Vendredi' },
  { value: 6, label: 'Samedi' },
  { value: 0, label: 'Dimanche' },
];

export const RECURRENCE_OPTIONS = [
  { value: 'INTERVAL', label: 'Toutes les X minutes' },
  { value: 'DAILY', label: 'Chaque jour' },
  { value: 'WEEKLY', label: 'Chaque semaine' },
  { value: 'MONTHLY', label: 'Chaque mois' },
];

// Périodes dynamiques : les bornes sont recalculées côté serveur au moment
// de chaque exécution (voir periodToRange dans ticketReportService.js).
export const DYNAMIC_PERIOD_OPTIONS = [
  { value: 'today', label: "Aujourd'hui" },
  { value: 'yesterday', label: 'Hier' },
  { value: '7d', label: '7 derniers jours' },
  { value: '30d', label: '30 derniers jours' },
  { value: '90d', label: '90 derniers jours' },
  { value: 'this_week', label: 'Semaine en cours (lun → dim)' },
  { value: 'last_week', label: 'Semaine précédente' },
  { value: 'this_month', label: 'Mois en cours' },
  { value: 'last_month', label: 'Mois précédent' },
];

export const DYNAMIC_PERIOD_VALUES = DYNAMIC_PERIOD_OPTIONS.map((o) => o.value);

// Colonnes supplémentaires reconnues par le générateur XLSX/CSV côté serveur.
export const EXTRA_COLUMN_KEYS = [
  'description',
  'description_courte',
  'suivis',
  'dernier_mail',
  'deuxieme_mail',
  'troisieme_mail',
  'quatrieme_mail',
];

export const STATUS_LABELS = {
  NOT_CLOSED: 'Non clôturés',
  OPEN_GROUP: 'Ouverts (actifs)',
  PENDING_GROUP: 'En attente',
  CLOSED_GROUP: 'Clôturés / résolus',
  SOLVED_GROUP: 'Résolu',
  NEW: 'Nouveau',
  OPEN: 'En cours',
  PLANNED: 'Planifié',
  PENDING: 'En attente',
  WAITING_FOR_USER: 'En attente demandeur',
  SOLVED: 'Résolu',
  CLOSED: 'Fermé',
};

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function serializeFilterValue(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(',');
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return value === undefined || value === null ? '' : String(value);
}

export function formatDateTime(iso, timezone) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(date);
  } catch {
    return date.toLocaleString('fr-FR');
  }
}

export function formatRelative(iso) {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(diff)) return null;
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60000);
  if (minutes < 1) return diff >= 0 ? 'dans un instant' : 'à l\'instant';
  if (minutes < 60) return diff >= 0 ? `dans ${minutes} min` : `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return diff >= 0 ? `dans ${hours} h` : `il y a ${hours} h`;
  const days = Math.round(hours / 24);
  return diff >= 0 ? `dans ${days} j` : `il y a ${days} j`;
}

export function describeSchedule(task) {
  if (!task) return '';
  if (task.scheduleType === 'ONCE') {
    return `Une seule fois · ${formatDateTime(task.runAt, task.timezone)}`;
  }
  switch (task.recurrence) {
    case 'INTERVAL': {
      const m = Number(task.intervalMinutes) || 0;
      if (m >= 1440 && m % 1440 === 0) return `Toutes les ${m / 1440} jour${m > 1440 ? 's' : ''}`;
      if (m >= 60 && m % 60 === 0) return `Toutes les ${m / 60} heure${m > 60 ? 's' : ''}`;
      return `Toutes les ${m} minute${m > 1 ? 's' : ''}`;
    }
    case 'DAILY':
      return `Chaque jour à ${task.timeOfDay}`;
    case 'WEEKLY': {
      const day = WEEKDAYS.find((d) => Number(d.value) === Number(task.dayOfWeek))?.label || '—';
      return `Chaque ${day.toLowerCase()} à ${task.timeOfDay}`;
    }
    case 'MONTHLY':
      return `Le ${task.dayOfMonth} de chaque mois à ${task.timeOfDay}`;
    default:
      return 'Planification personnalisée';
  }
}

// Résumé lisible des filtres enregistrés dans une tâche (puces affichées dans le volet).
export function describeTaskFilters(config = {}) {
  const chips = [];
  if (config.scope === 'all') {
    chips.push('Tous les tickets (sans filtre)');
  }
  if (config.dateFrom || config.dateTo) {
    if (config.dateFrom && config.dateTo) chips.push(`Du ${config.dateFrom} au ${config.dateTo}`);
    else if (config.dateFrom) chips.push(`Depuis le ${config.dateFrom}`);
    else chips.push(`Jusqu'au ${config.dateTo}`);
  } else if (config.period) {
    const map = {
      today: "Aujourd'hui", yesterday: 'Hier', '7d': '7 derniers jours',
      '30d': '30 derniers jours', '90d': '90 derniers jours',
      this_week: 'Cette semaine', last_week: 'La semaine dernière',
      this_month: 'Ce mois-ci', last_month: 'Le mois dernier',
    };
    chips.push(map[config.period] || config.period);
  }
  if (config.status) {
    const label = String(config.status).split(',').map((s) => STATUS_LABELS[s] || s).join(', ');
    chips.push(`Statut : ${label}`);
  }
  if (config.priority) chips.push(`Priorité : ${config.priority}`);
  if (config.category) chips.push(`Catégorie : ${config.category}`);
  if (config.team) chips.push(`Équipe : ${config.team}`);
  if (config.teamId) chips.push(`Équipe #${config.teamId}`);
  if (config.assignedToId) chips.push(`Assigné : ${config.assignedToId}`);
  if (config.source) chips.push(`Source : ${config.source}`);
  if (config.origin) chips.push(`Origine : ${config.origin}`);
  if (config.approvalStatus) chips.push(`Approbation : ${config.approvalStatus}`);
  if (config.aiProcessed) chips.push(`Traité IA : ${config.aiProcessed}`);
  if (config.closeSuggested) chips.push(`Fermeture suggérée : ${config.closeSuggested}`);
  if (config.slaBreached) chips.push(`SLA dépassé : ${config.slaBreached}`);
  if (config.mine) chips.push('Mes tickets');
  if (config.search) chips.push(`Recherche : « ${config.search} »`);
  if (Array.isArray(config.columns) && config.columns.length > 0) {
    chips.push(`${config.columns.length} colonne${config.columns.length > 1 ? 's' : ''} supplémentaire${config.columns.length > 1 ? 's' : ''}`);
  }
  return chips;
}

// Construit la configuration d'extraction à partir de l'état courant du volet d'export.
export function buildConfigFromExport({ format, scope, selectedCols, filters = {}, searchQuery = '' }) {
  const filtered = scope !== 'all';
  const colList = Array.isArray(selectedCols) ? selectedCols : [...(selectedCols || [])];
  const columns = colList.filter((c) => EXTRA_COLUMN_KEYS.includes(c));
  const val = (key) => {
    if (!filtered) return null;
    const v = serializeFilterValue(filters[key]).trim();
    return v || null;
  };
  const dateFrom = val('dateFrom');
  const dateTo = val('dateTo');
  return {
    format: format === 'csv' ? 'csv' : 'xlsx',
    scope: filtered ? 'filtered' : 'all',
    columns,
    recipients: [],
    cc: [],
    period: dateFrom || dateTo ? 'custom' : null,
    dateFrom,
    dateTo,
    status: val('status'),
    priority: val('priority'),
    category: val('category'),
    team: null,
    teamId: val('teamId'),
    assignedToId: val('assignedToId'),
    source: val('source'),
    origin: val('origin'),
    approvalStatus: val('approvalStatus'),
    aiProcessed: val('aiProcessed'),
    closeSuggested: val('closeSuggested'),
    slaBreached: val('slaBreached'),
    mine: val('mine'),
    search: filtered ? (String(searchQuery || '').trim() || null) : null,
    subject: null,
    message: null,
  };
}

// Applique le mode de période choisi dans le formulaire à la configuration
// d'extraction : 'view' conserve les dates de la vue, 'none' retire toute borne,
// une valeur dynamique (7d, this_week…) écrase les dates fixes.
export function applyDateMode(config = {}, dateMode) {
  if (!dateMode || dateMode === 'view') return config;
  if (dateMode === 'none') {
    return { ...config, period: null, dateFrom: null, dateTo: null };
  }
  if (DYNAMIC_PERIOD_VALUES.includes(dateMode)) {
    return { ...config, period: dateMode, dateFrom: null, dateTo: null };
  }
  return config;
}

export function defaultDateMode(baseConfig = {}) {
  return baseConfig.dateFrom || baseConfig.dateTo ? 'view' : 'none';
}

export function emptyScheduleForm(format = 'xlsx', baseConfig = {}) {
  return {
    name: '',
    isActive: true,
    scheduleType: 'RECURRING',
    recurrence: 'WEEKLY',
    runAt: '',
    timeOfDay: '08:00',
    dayOfWeek: 1,
    dayOfMonth: 1,
    intervalMinutes: 60,
    timezone: 'Africa/Abidjan',
    recipients: [],
    cc: [],
    format: format === 'csv' ? 'csv' : 'xlsx',
    subject: '',
    message: '',
    dateMode: defaultDateMode(baseConfig),
  };
}

function toLocalDateTimeInput(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function scheduleFormFromTask(task) {
  const config = task?.config || {};
  let dateMode = 'none';
  if (config.period && DYNAMIC_PERIOD_VALUES.includes(String(config.period))) {
    dateMode = String(config.period);
  } else if (config.dateFrom || config.dateTo) {
    dateMode = 'view';
  }
  return {
    name: task?.name || '',
    isActive: task?.isActive !== false,
    scheduleType: task?.scheduleType === 'ONCE' ? 'ONCE' : 'RECURRING',
    recurrence: task?.recurrence || 'WEEKLY',
    runAt: task?.runAt ? toLocalDateTimeInput(task.runAt) : '',
    timeOfDay: task?.timeOfDay || '08:00',
    dayOfWeek: task?.dayOfWeek ?? 1,
    dayOfMonth: task?.dayOfMonth ?? 1,
    intervalMinutes: task?.intervalMinutes ?? 60,
    timezone: task?.timezone || 'Africa/Abidjan',
    recipients: Array.isArray(config.recipients) ? config.recipients : [],
    cc: Array.isArray(config.cc) ? config.cc : [],
    format: config.format === 'csv' ? 'csv' : 'xlsx',
    subject: config.subject || '',
    message: config.message || '',
    dateMode,
  };
}

// Assemble le payload API (création / modification) à partir du formulaire et de la
// configuration d'extraction de base (filtres, périmètre, colonnes).
export function buildTaskPayload(form, baseConfig = {}) {
  const config = {
    ...applyDateMode(baseConfig, form.dateMode),
    format: form.format === 'csv' ? 'csv' : 'xlsx',
    recipients: form.recipients,
    cc: form.cc,
    subject: form.subject?.trim() || null,
    message: form.message?.trim() || null,
  };
  const payload = {
    name: form.name.trim(),
    isActive: form.isActive,
    scheduleType: form.scheduleType,
    timezone: form.timezone,
    config,
  };
  if (form.scheduleType === 'ONCE') {
    payload.runAt = form.runAt ? new Date(form.runAt).toISOString() : null;
    return payload;
  }
  payload.recurrence = form.recurrence;
  if (form.recurrence === 'INTERVAL') {
    payload.intervalMinutes = Number(form.intervalMinutes);
  } else {
    payload.timeOfDay = form.timeOfDay;
    if (form.recurrence === 'WEEKLY') payload.dayOfWeek = Number(form.dayOfWeek);
    if (form.recurrence === 'MONTHLY') payload.dayOfMonth = Number(form.dayOfMonth);
  }
  return payload;
}
