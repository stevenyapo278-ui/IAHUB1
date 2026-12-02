import useSWR from 'swr';
import api from '../api/client';

// Hooks du widget « Tableau personnalisé » : métadonnées des colonnes, valeurs de
// filtres présentes en base, et exécution de la requête (lignes + agrégats graphique).

const fetcher = (url) => api.get(url).then(({ data }) => data);

export const PERIOD_DAYS = { '7d': 7, '30d': 30, '90d': 90, '180d': 180 };

export const PERIOD_OPTIONS = [
  { value: 'inherit', label: 'Période du tableau de bord' },
  { value: '7d', label: '7 derniers jours' },
  { value: '30d', label: '30 derniers jours' },
  { value: '90d', label: '3 derniers mois' },
  { value: '180d', label: '6 derniers mois' },
  { value: 'custom', label: 'Période personnalisée' },
];

export const DATE_FIELD_OPTIONS = [
  { value: 'createdAt', label: 'Date de création' },
  { value: 'solvedAt', label: 'Date de résolution' },
  { value: 'closedAt', label: 'Date de clôture' },
  { value: 'updatedAt', label: 'Dernière mise à jour' },
];

export const DEFAULT_TABLE_CONFIG = {
  columns: ['id', 'title', 'priority', 'status', 'teamName', 'assignedToName', 'createdAt'],
  period: 'inherit',
  startDate: '',
  endDate: '',
  dateField: 'createdAt',
  filters: {},
  display: 'table',
  chart: { type: 'bar', groupBy: 'priority', metric: 'count', metricField: '', bucket: 'month' },
  sort: { field: 'createdAt', dir: 'desc' },
  limit: 100,
};

export function useCustomTableFields() {
  const { data, isLoading, error } = useSWR('/dashboard/custom-table/fields', fetcher, {
    revalidateOnFocus: false,
    dedupingInterval: 300000,
  });
  return {
    fields: data?.fields || [],
    defaultColumns: data?.defaultColumns || DEFAULT_TABLE_CONFIG.columns,
    isLoading,
    error,
  };
}

export function useCustomTableOptions(enabled = true) {
  const { data, isLoading } = useSWR(enabled ? '/dashboard/custom-table/options' : null, fetcher, {
    revalidateOnFocus: false,
    dedupingInterval: 300000,
  });
  return { options: data || null, isLoading };
}

// Période effective : la config du widget prime, sinon celle du tableau de bord
export function resolvePeriod(config, inheritPeriod) {
  return config?.period && config.period !== 'inherit'
    ? config.period
    : (inheritPeriod || '30d');
}

export function periodLabel(config, inheritPeriod) {
  const period = resolvePeriod(config, inheritPeriod);
  if (period === 'custom') {
    if (config?.startDate && config?.endDate) {
      return `du ${new Date(config.startDate).toLocaleDateString('fr-FR')} au ${new Date(config.endDate).toLocaleDateString('fr-FR')}`;
    }
    return 'période personnalisée';
  }
  return PERIOD_OPTIONS.find((o) => o.value === period)?.label || 'toutes périodes';
}

// Corps envoyé à POST /dashboard/custom-table
export function buildQuery(config, inheritPeriod) {
  const period = resolvePeriod(config, inheritPeriod);
  const query = {
    columns: config.columns,
    dateField: config.dateField || 'createdAt',
    filters: config.filters || {},
    display: config.display || 'table',
    chart: config.chart,
    sort: config.sort,
    limit: config.limit || 100,
  };
  if (period === 'custom') {
    query.startDate = config.startDate || undefined;
    query.endDate = config.endDate || undefined;
  } else {
    query.days = PERIOD_DAYS[period] || 30;
  }
  return query;
}

export function useCustomTable(config, inheritPeriod, offset = 0) {
  const base = config ? buildQuery(config, inheritPeriod) : null;
  const query = base ? { ...base, offset } : null;
  const key = query ? ['dashboard/custom-table', JSON.stringify(query)] : null;

  const { data, error, isLoading, mutate } = useSWR(
    key,
    () => api.post('/dashboard/custom-table', query).then(({ data: payload }) => payload),
    { keepPreviousData: true, refreshInterval: 60000 },
  );

  return { result: data || null, error, isLoading, mutate };
}

// Récupération ponctuelle d'une page (export CSV, hors cache SWR)
export function fetchCustomTable(query) {
  return api.post('/dashboard/custom-table', query).then(({ data }) => data);
}

// Affichage d'une cellule selon le type de colonne
export function formatCell(value, field) {
  if (field?.type === 'boolean') return value ? 'Oui' : 'Non';
  if (value == null || value === '') return '—';
  if (field?.type === 'date') {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  if (field?.type === 'number') {
    if (typeof value !== 'number') return String(value);
    return Number.isInteger(value) ? String(value) : value.toFixed(1).replace('.', ',');
  }
  if (field?.type === 'enum') {
    return field.options?.find((o) => o.value === value)?.label || String(value);
  }
  return String(value);
}
