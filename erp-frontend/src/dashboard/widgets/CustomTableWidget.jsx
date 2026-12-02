import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  ArrowDown, ArrowUp, ArrowUpDown, BarChart3, ChevronLeft, ChevronRight,
  Download, Settings2, Table2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_TABLE_CONFIG,
  buildQuery,
  fetchCustomTable,
  formatCell,
  periodLabel,
  resolvePeriod,
  useCustomTable,
  useCustomTableFields,
} from '../useCustomTable';
import CustomTableConfig from '../CustomTableConfig';

const PAGE_SIZE = 100;
const EXPORT_CHUNK = 500;
const EXPORT_MAX_ROWS = 20000;
const CHART_COLORS = ['#6366f1', '#3b82f6', '#f97316', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4', '#eab308', '#ef4444', '#14b8a6', '#a855f7', '#64748b'];

function ChartTooltip({ active, payload, label, isPie }) {
  if (!active || !payload?.length) return null;
  const item = payload[0];
  return (
    <div
      className="px-3 py-2 rounded-xl shadow-xl text-xs border border-outline-variant/40"
      style={{ backgroundColor: 'var(--color-surface-container-lowest)', color: 'var(--color-on-surface)' }}
    >
      <p className="font-semibold mb-1 text-on-surface-variant text-[11px]">
        {isPie ? item.name : label}
      </p>
      <p className="font-bold" style={{ color: item.color || item.payload?.fill }}>
        {typeof item.value === 'number'
          ? item.value.toLocaleString('fr-FR', { maximumFractionDigits: 1 })
          : item.value}
      </p>
    </div>
  );
}

function toCsv(columns, rows, fieldByKey) {
  const escape = (value) => {
    const text = value == null ? '' : String(value);
    return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = columns.map((key) => escape(fieldByKey[key]?.label || key)).join(';');
  const lines = rows.map((row) => columns.map((key) => escape(formatCell(row[key], fieldByKey[key]))).join(';'));
  return [header, ...lines].join('\n');
}

/**
 * Tableau personnalisé : colonnes, filtres et période choisis par l'utilisateur,
 * avec bascule tableau / graphique construit sur exactement le même périmètre.
 */
export default function CustomTableWidget({ widget, allData }) {
  const { fields } = useCustomTableFields();
  const [configOpen, setConfigOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [exporting, setExporting] = useState(false);

  const stored = widget.config || {};
  const config = useMemo(() => ({
    ...DEFAULT_TABLE_CONFIG,
    ...stored,
    columns: Array.isArray(stored.columns) && stored.columns.length ? stored.columns : DEFAULT_TABLE_CONFIG.columns,
    filters: stored.filters || {},
    sort: { ...DEFAULT_TABLE_CONFIG.sort, ...(stored.sort || {}) },
    chart: { ...DEFAULT_TABLE_CONFIG.chart, ...(stored.chart || {}) },
  }), [stored]);

  const inheritPeriod = allData?.period;
  const { result, error, isLoading } = useCustomTable(config, inheritPeriod, offset);

  const fieldByKey = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, f])), [fields]);
  const columns = result?.columns || config.columns;
  const rows = result?.rows || [];
  const total = result?.total ?? 0;
  const display = config.display || 'table';

  // Nouveau périmètre (filtres, période, tri, colonnes) → retour à la première page
  const queryKey = useMemo(
    () => JSON.stringify(buildQuery(config, inheritPeriod)),
    [config, inheritPeriod],
  );
  useEffect(() => {
    setOffset(0);
  }, [queryKey]);

  const persist = useCallback(
    (nextConfig) => allData?.onConfigChange?.(widget, nextConfig),
    [allData, widget],
  );

  const toggleSort = (key) => {
    const current = config.sort || DEFAULT_TABLE_CONFIG.sort;
    const dir = current.field === key && current.dir === 'desc' ? 'asc' : 'desc';
    persist({ ...config, sort: { field: key, dir } });
  };

  const handleApply = (draft) => {
    persist(draft);
    setConfigOpen(false);
  };

  // Export de TOUT le périmètre filtré (pas seulement la page affichée) :
  // les équipes doivent pouvoir sortir leurs stats complètes.
  const handleExport = async () => {
    if (!rows.length || exporting) return;
    const limit = Math.min(total, EXPORT_MAX_ROWS);
    const baseQuery = buildQuery(config, inheritPeriod);
    setExporting(true);
    try {
      const all = [];
      for (let off = 0; off < limit; off += EXPORT_CHUNK) {
        const page = await fetchCustomTable({
          ...baseQuery,
          offset: off,
          limit: Math.min(EXPORT_CHUNK, limit - off),
        });
        const chunk = page?.rows || [];
        all.push(...chunk);
        if (chunk.length < EXPORT_CHUNK) break;
      }
      const csv = '\uFEFF' + toCsv(columns, all, fieldByKey);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tableau-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(
        total > EXPORT_MAX_ROWS
          ? `Export limité aux ${EXPORT_MAX_ROWS.toLocaleString('fr-FR')} premiers tickets sur ${total.toLocaleString('fr-FR')} — affinez les filtres.`
          : `${all.length.toLocaleString('fr-FR')} ligne${all.length > 1 ? 's' : ''} exportée${all.length > 1 ? 's' : ''}.`,
      );
    } catch {
      toast.error("Échec de l'export CSV");
    } finally {
      setExporting(false);
    }
  };

  const chartGroups = result?.groups || [];
  // Une moyenne peut être vide (aucun ticket mesuré) : on l'annonce plutôt que d'afficher un graphe vide
  const hasChartValues = chartGroups.some((g) => g.value != null);
  const sort = config.sort || DEFAULT_TABLE_CONFIG.sort;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Barre d'outils du widget */}
      <div className="flex items-center justify-between gap-2 mb-1.5 shrink-0 flex-wrap">
        <span className="text-[10px] text-muted-foreground truncate">
          {periodLabel(config, inheritPeriod)} · {total.toLocaleString('fr-FR')} ticket{total > 1 ? 's' : ''}
        </span>
        <div className="flex items-center gap-1">
          <div className="flex rounded-lg border border-outline-variant/40 overflow-hidden">
            <button
              type="button"
              onClick={() => persist({ ...config, display: 'table' })}
              title="Afficher le tableau"
              className={`p-1.5 transition-colors ${display === 'table' ? 'bg-primary text-on-primary' : 'bg-surface-container text-muted-foreground hover:bg-surface-container-high'}`}
            >
              <Table2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => persist({ ...config, display: 'chart' })}
              title="Afficher le graphique"
              className={`p-1.5 transition-colors ${display === 'chart' ? 'bg-primary text-on-primary' : 'bg-surface-container text-muted-foreground hover:bg-surface-container-high'}`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={handleExport}
            disabled={!rows.length || exporting}
            title="Exporter tout le tableau filtré (CSV)"
            className="p-1.5 rounded-lg border border-outline-variant/40 bg-surface-container text-muted-foreground hover:text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setConfigOpen(true)}
            title="Choisir les colonnes, filtres et graphique"
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-primary/10 text-primary text-[10px] font-bold hover:bg-primary/20 transition-colors"
          >
            <Settings2 className="w-3.5 h-3.5" />
            Configurer
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {error ? (
          <p className="h-full flex items-center justify-center text-xs text-red-500 font-semibold">
            Erreur de chargement du tableau
          </p>
        ) : isLoading && !result ? (
          <div className="h-full flex items-center justify-center text-xs text-muted-foreground animate-pulse">
            Chargement…
          </div>
        ) : display === 'chart' ? (
          !chartGroups.length ? (
            <p className="h-full flex items-center justify-center text-xs text-muted-foreground italic">
              Aucune donnée sur cette période
            </p>
          ) : !hasChartValues ? (
            <p className="h-full flex items-center justify-center text-xs text-muted-foreground italic text-center px-4">
              Aucune valeur mesurée sur cette période : {result?.metricLabel || 'cette métrique'}.
            </p>
          ) : (
            <div className="h-full flex flex-col min-h-0">
              <p className="text-[10px] text-muted-foreground mb-1 shrink-0">{result?.metricLabel}</p>
              <div className="flex-1 min-h-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
                  {config.chart.type === 'pie' ? (
                    <PieChart>
                      <Tooltip content={<ChartTooltip isPie />} />
                      <Pie data={chartGroups} dataKey="value" nameKey="label" innerRadius="40%" outerRadius="75%" paddingAngle={1}>
                        {chartGroups.map((g, i) => (
                          <Cell key={g.key || i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                        ))}
                      </Pie>
                    </PieChart>
                  ) : config.chart.type === 'line' ? (
                    <LineChart data={chartGroups} margin={{ top: 4, right: 8, left: -18, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-outline-variant)" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--color-on-surface-variant)' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                      <YAxis tick={{ fontSize: 10, fill: 'var(--color-on-surface-variant)' }} axisLine={false} tickLine={false} allowDecimals={config.chart.metric !== 'count'} width={44} />
                      <Tooltip content={<ChartTooltip />} />
                      <Line type="monotone" dataKey="value" connectNulls={false} stroke="var(--skin-primary, #6366f1)" strokeWidth={2} dot={{ r: 2 }} />
                    </LineChart>
                  ) : (
                    <BarChart data={chartGroups} margin={{ top: 4, right: 8, left: -18, bottom: 0 }} barCategoryGap="20%">
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-outline-variant)" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--color-on-surface-variant)' }} axisLine={false} tickLine={false} interval={0} angle={chartGroups.length > 8 ? -30 : 0} textAnchor={chartGroups.length > 8 ? 'end' : 'middle'} height={chartGroups.length > 8 ? 50 : 24} />
                      <YAxis tick={{ fontSize: 10, fill: 'var(--color-on-surface-variant)' }} axisLine={false} tickLine={false} allowDecimals={config.chart.metric !== 'count'} width={44} />
                      <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--color-surface-container)' }} />
                      <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                        {chartGroups.map((g, i) => (
                          <Cell key={g.key || i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  )}
                </ResponsiveContainer>
              </div>
              {result?.statsTruncated && (
                <p className="text-[9px] text-amber-600 dark:text-amber-400 shrink-0 mt-1">
                  Graphique calculé sur les 20 000 premiers tickets — affinez les filtres pour un total exact.
                </p>
              )}
            </div>
          )
        ) : !rows.length ? (
          <p className="h-full flex items-center justify-center text-xs text-muted-foreground italic">
            Aucun ticket ne correspond aux filtres
          </p>
        ) : (
          <div className="h-full flex flex-col min-h-0">
            <div className="flex-1 min-h-0 overflow-auto">
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-surface-container-lowest">
                  <tr className="border-b border-outline-variant/30">
                    {columns.map((key) => {
                      const field = fieldByKey[key];
                      const isSorted = sort.field === key;
                      return (
                        <th
                          key={key}
                          onClick={() => toggleSort(key)}
                          className="px-2.5 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-on-surface-variant whitespace-nowrap cursor-pointer hover:text-on-surface select-none"
                          title="Trier sur cette colonne"
                        >
                          <span className="inline-flex items-center gap-1">
                            {field?.label || key}
                            {isSorted
                              ? (sort.dir === 'asc' ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)
                              : <ArrowUpDown className="w-3 h-3 opacity-25" />}
                          </span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr
                      key={row.id ?? `${offset}-${index}`}
                      className="border-b border-outline-variant/10 last:border-0 hover:bg-primary/[0.04] transition-colors"
                    >
                      {columns.map((key) => {
                        const field = fieldByKey[key];
                        const text = formatCell(row[key], field);
                        return (
                          <td
                            key={key}
                            title={field?.type === 'text' ? text : undefined}
                            className={`px-2.5 py-2 ${field?.type === 'number' ? 'text-right tabular-nums' : 'text-left'} ${
                              key === 'title' ? 'font-semibold text-on-surface max-w-[280px] truncate' : 'text-on-surface-variant'
                            }`}
                          >
                            {text}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between gap-2 pt-1.5 shrink-0">
              <span className="text-[10px] text-muted-foreground">
                {pageStart}–{pageEnd} sur {total.toLocaleString('fr-FR')}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  disabled={offset === 0}
                  className="p-1 rounded-md border border-outline-variant/40 text-on-surface-variant hover:bg-surface-container-high disabled:opacity-30"
                  title="Page précédente"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  disabled={offset + PAGE_SIZE >= total}
                  className="p-1 rounded-md border border-outline-variant/40 text-on-surface-variant hover:bg-surface-container-high disabled:opacity-30"
                  title="Page suivante"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <CustomTableConfig
        open={configOpen}
        config={config}
        inheritPeriod={resolvePeriod({ period: 'inherit' }, inheritPeriod)}
        onClose={() => setConfigOpen(false)}
        onApply={handleApply}
      />
    </div>
  );
}
