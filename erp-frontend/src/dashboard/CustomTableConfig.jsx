import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowDown, ArrowUp, Check, X, RotateCcw } from 'lucide-react';
import {
  DEFAULT_TABLE_CONFIG,
  PERIOD_OPTIONS,
  DATE_FIELD_OPTIONS,
  useCustomTableFields,
  useCustomTableOptions,
} from './useCustomTable';

function Label({ children }) {
  return (
    <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
      {children}
    </span>
  );
}

function Select({ value, onChange, children, className = '' }) {
  return (
    <select
      value={value}
      onChange={onChange}
      className={`w-full px-2.5 py-2 rounded-lg border border-outline-variant/50 bg-surface text-xs font-medium text-on-surface outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary/50 ${className}`}
    >
      {children}
    </select>
  );
}

/**
 * Configuration du widget « Tableau personnalisé » : colonnes, période, filtres,
 * puis mode d'affichage (tableau ou graphique construit sur le même périmètre).
 */
export default function CustomTableConfig({ open, config, inheritPeriod, onClose, onApply }) {
  const { fields } = useCustomTableFields();
  const { options } = useCustomTableOptions(open);
  const [draft, setDraft] = useState(config || DEFAULT_TABLE_CONFIG);

  // Repart de la config enregistrée à chaque ouverture
  useEffect(() => {
    if (open) setDraft(JSON.parse(JSON.stringify(config || DEFAULT_TABLE_CONFIG)));
  }, [open, config]);

  const fieldByKey = useMemo(
    () => Object.fromEntries(fields.map((f) => [f.key, f])),
    [fields],
  );

  const grouped = useMemo(() => {
    const groups = [];
    for (const field of fields) {
      const found = groups.find((g) => g.name === field.group);
      if (found) found.items.push(field);
      else groups.push({ name: field.group, items: [field] });
    }
    return groups;
  }, [fields]);

  const groupableFields = useMemo(() => fields.filter((f) => f.groupable), [fields]);
  const metricFields = useMemo(() => fields.filter((f) => f.metricable), [fields]);

  const filters = draft.filters || {};
  const period = draft.period || 'inherit';
  const chart = draft.chart || DEFAULT_TABLE_CONFIG.chart;
  const groupByField = fieldByKey[chart.groupBy];

  const setFilter = (key, value) => {
    setDraft((prev) => {
      const next = { ...(prev.filters || {}) };
      if (value === '' || value == null) delete next[key];
      else next[key] = value;
      return { ...prev, filters: next };
    });
  };

  const toggleColumn = (key) => {
    setDraft((prev) => {
      const has = prev.columns.includes(key);
      const columns = has ? prev.columns.filter((c) => c !== key) : [...prev.columns, key];
      // Une colonne au minimum, sinon le tableau n'a plus de sens
      if (!columns.length) return prev;
      return { ...prev, columns };
    });
  };

  const moveColumn = (key, direction) => {
    setDraft((prev) => {
      const index = prev.columns.indexOf(key);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= prev.columns.length) return prev;
      const columns = [...prev.columns];
      [columns[index], columns[target]] = [columns[target], columns[index]];
      return { ...prev, columns };
    });
  };

  const reset = () => setDraft({ ...DEFAULT_TABLE_CONFIG, filters: {}, chart: { ...DEFAULT_TABLE_CONFIG.chart } });

  if (!open) return null;

  return createPortal(
    <AnimatePresence>
      <div className="fixed inset-0 z-[9998] flex items-center justify-center p-3 sm:p-6">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 bg-black/60 backdrop-blur-sm"
        />

        <motion.div
          initial={{ opacity: 0, scale: 0.97, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.97, y: 12 }}
          transition={{ type: 'spring', duration: 0.3, bounce: 0.12 }}
          className="relative w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-outline-variant/60 bg-surface-container-lowest shadow-2xl"
        >
          {/* En-tête */}
          <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-outline-variant/40 shrink-0">
            <div>
              <h3 className="text-sm font-bold text-on-surface">Configurer le tableau</h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Choisissez les colonnes, la période et les filtres. Le graphique se construit sur ce même périmètre.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-on-surface hover:bg-surface-container-high transition-colors"
              title="Fermer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
            {/* Période */}
            <section>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-primary mb-2">Période</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label>Période analysée</Label>
                  <Select value={period} onChange={(e) => setDraft((p) => ({ ...p, period: e.target.value }))}>
                    {PERIOD_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                  {period === 'inherit' && (
                    <p className="text-[10px] text-muted-foreground mt-1">
                      Suit le sélecteur de période de la barre d'outils.
                    </p>
                  )}
                </div>
                <div>
                  <Label>Date prise en compte</Label>
                  <Select
                    value={draft.dateField || 'createdAt'}
                    onChange={(e) => setDraft((p) => ({ ...p, dateField: e.target.value }))}
                  >
                    {DATE_FIELD_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>
                {period === 'custom' && (
                  <>
                    <div>
                      <Label>Du</Label>
                      <input
                        type="date"
                        value={draft.startDate || ''}
                        onChange={(e) => setDraft((p) => ({ ...p, startDate: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-outline-variant/50 bg-surface text-xs text-on-surface outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    </div>
                    <div>
                      <Label>Au</Label>
                      <input
                        type="date"
                        value={draft.endDate || ''}
                        onChange={(e) => setDraft((p) => ({ ...p, endDate: e.target.value }))}
                        className="w-full px-2.5 py-2 rounded-lg border border-outline-variant/50 bg-surface text-xs text-on-surface outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* Filtres */}
            <section>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-primary mb-2">Filtres</h4>
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <Label>Statut</Label>
                  <Select
                    value={filters.statusGroup ? `group:${filters.statusGroup}` : (filters.status || '')}
                    onChange={(e) => {
                      const value = e.target.value;
                      setDraft((prev) => {
                        const next = { ...(prev.filters || {}) };
                        delete next.statusGroup;
                        delete next.status;
                        if (value.startsWith('group:')) next.statusGroup = value.slice(6);
                        else if (value) next.status = value;
                        return { ...prev, filters: next };
                      });
                    }}
                  >
                    <option value="">Tous les statuts</option>
                    <option value="group:open">Tous les ouverts</option>
                    <option value="group:closed">Tous les fermés (résolus + clos)</option>
                    {(fieldByKey.status?.options || []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Priorité</Label>
                  <Select value={filters.priority || ''} onChange={(e) => setFilter('priority', e.target.value)}>
                    <option value="">Toutes</option>
                    {(fieldByKey.priority?.options || []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Catégorie</Label>
                  <Select value={filters.category || ''} onChange={(e) => setFilter('category', e.target.value)}>
                    <option value="">Toutes</option>
                    {(options?.categories || []).map((c) => (
                      <option key={c.value || '__none__'} value={c.value}>{c.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Équipe</Label>
                  <Select value={filters.teamId ?? ''} onChange={(e) => setFilter('teamId', e.target.value)}>
                    <option value="">Toutes</option>
                    <option value="none">Non assignée</option>
                    {(options?.teams || []).map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Assigné à</Label>
                  <Select value={filters.assignedToId ?? ''} onChange={(e) => setFilter('assignedToId', e.target.value)}>
                    <option value="">Tous</option>
                    <option value="none">Non assigné</option>
                    {(options?.assignees || []).map((u) => (
                      <option key={u.value} value={u.value}>{u.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Type</Label>
                  <Select value={filters.type || ''} onChange={(e) => setFilter('type', e.target.value)}>
                    <option value="">Tous</option>
                    {(fieldByKey.type?.options || []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Source</Label>
                  <Select value={filters.source || ''} onChange={(e) => setFilter('source', e.target.value)}>
                    <option value="">Toutes</option>
                    {(options?.sources || []).map((s) => (
                      <option key={s.value} value={s.value}>{s.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Origine</Label>
                  <Select value={filters.origin || ''} onChange={(e) => setFilter('origin', e.target.value)}>
                    <option value="">Toutes</option>
                    {(fieldByKey.origin?.options || []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Urgence</Label>
                  <Select value={filters.urgency || ''} onChange={(e) => setFilter('urgency', e.target.value)}>
                    <option value="">Toutes</option>
                    {(fieldByKey.urgency?.options || []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>Impact</Label>
                  <Select value={filters.impact || ''} onChange={(e) => setFilter('impact', e.target.value)}>
                    <option value="">Tous</option>
                    {(fieldByKey.impact?.options || []).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </Select>
                </div>

                <div>
                  <Label>SLA</Label>
                  <Select value={filters.slaBreached || ''} onChange={(e) => setFilter('slaBreached', e.target.value)}>
                    <option value="">Tous</option>
                    <option value="yes">Dépassé</option>
                    <option value="no">Respecté</option>
                  </Select>
                </div>

                <div>
                  <Label>Traité par IA</Label>
                  <Select value={filters.aiProcessed || ''} onChange={(e) => setFilter('aiProcessed', e.target.value)}>
                    <option value="">Tous</option>
                    <option value="yes">Oui</option>
                    <option value="no">Non</option>
                  </Select>
                </div>

                <div className="col-span-2 lg:col-span-3">
                  <Label>Recherche (titre ou description)</Label>
                  <input
                    type="text"
                    value={filters.search || ''}
                    onChange={(e) => setFilter('search', e.target.value)}
                    placeholder="Mot-clé…"
                    className="w-full px-2.5 py-2 rounded-lg border border-outline-variant/50 bg-surface text-xs text-on-surface placeholder:text-muted-foreground/60 outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>
            </section>

            {/* Colonnes */}
            <section>
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-primary">
                  Colonnes ({draft.columns.length})
                </h4>
                <span className="text-[10px] text-muted-foreground">Cochez, puis ordonnez avec les flèches</span>
              </div>

              {/* Ordre des colonnes sélectionnées */}
              <div className="flex flex-wrap gap-1.5 mb-3 p-2 rounded-xl border border-outline-variant/40 bg-surface-container-low/50">
                {draft.columns.map((key, index) => (
                  <span
                    key={key}
                    className="inline-flex items-center gap-1 pl-2 pr-1 py-1 rounded-lg bg-primary/10 text-primary text-[10px] font-bold"
                  >
                    {fieldByKey[key]?.label || key}
                    <button
                      type="button"
                      onClick={() => moveColumn(key, -1)}
                      disabled={index === 0}
                      className="p-0.5 rounded hover:bg-primary/20 disabled:opacity-30"
                      title="Monter"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveColumn(key, 1)}
                      disabled={index === draft.columns.length - 1}
                      className="p-0.5 rounded hover:bg-primary/20 disabled:opacity-30"
                      title="Descendre"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleColumn(key)}
                      disabled={draft.columns.length === 1}
                      className="p-0.5 rounded hover:bg-primary/20 disabled:opacity-30"
                      title="Retirer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {grouped.map((group) => (
                  <div key={group.name}>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                      {group.name}
                    </p>
                    <div className="space-y-1">
                      {group.items.map((field) => {
                        const checked = draft.columns.includes(field.key);
                        return (
                          <button
                            key={field.key}
                            type="button"
                            onClick={() => toggleColumn(field.key)}
                            className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-xs transition-colors ${
                              checked
                                ? 'bg-primary/10 text-primary font-semibold'
                                : 'text-on-surface-variant hover:bg-surface-container-high'
                            }`}
                          >
                            <span
                              className={`w-4 h-4 shrink-0 rounded border flex items-center justify-center ${
                                checked ? 'bg-primary border-primary text-on-primary' : 'border-outline-variant'
                              }`}
                            >
                              {checked && <Check className="w-3 h-3" />}
                            </span>
                            <span className="truncate">{field.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Affichage */}
            <section>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-primary mb-2">Affichage</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label>Mode</Label>
                  <div className="flex rounded-xl border border-outline-variant/50 overflow-hidden">
                    {[
                      { value: 'table', label: 'Tableau' },
                      { value: 'chart', label: 'Graphique' },
                    ].map((mode) => (
                      <button
                        key={mode.value}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, display: mode.value }))}
                        className={`flex-1 px-3 py-2 text-xs font-bold transition-colors ${
                          (draft.display || 'table') === mode.value
                            ? 'bg-primary text-on-primary'
                            : 'bg-surface text-on-surface-variant hover:bg-surface-container-high'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>

                {draft.display === 'chart' && (
                  <>
                    <div>
                      <Label>Type de graphique</Label>
                      <Select
                        value={chart.type || 'bar'}
                        onChange={(e) => setDraft((p) => ({ ...p, chart: { ...p.chart, type: e.target.value } }))}
                      >
                        <option value="bar">Barres</option>
                        <option value="line">Courbe</option>
                        <option value="pie">Camembert</option>
                      </Select>
                    </div>
                    <div>
                      <Label>Regrouper par</Label>
                      <Select
                        value={chart.groupBy || ''}
                        onChange={(e) => setDraft((p) => ({ ...p, chart: { ...p.chart, groupBy: e.target.value } }))}
                      >
                        {groupableFields.map((f) => (
                          <option key={f.key} value={f.key}>{f.label}</option>
                        ))}
                      </Select>
                    </div>
                    <div>
                      <Label>Métrique</Label>
                      <Select
                        value={chart.metric || 'count'}
                        onChange={(e) => setDraft((p) => ({
                          ...p,
                          chart: {
                            ...p.chart,
                            metric: e.target.value,
                            // Une somme/moyenne a besoin d'une colonne mesurée
                            metricField: p.chart.metricField || metricFields[0]?.key || '',
                          },
                        }))}
                      >
                        <option value="count">Nombre de tickets</option>
                        <option value="sum">Somme d'une colonne</option>
                        <option value="avg">Moyenne d'une colonne</option>
                      </Select>
                    </div>
                    {chart.metric !== 'count' && (
                      <div>
                        <Label>Colonne mesurée</Label>
                        <Select
                          value={chart.metricField || metricFields[0]?.key || ''}
                          onChange={(e) => setDraft((p) => ({ ...p, chart: { ...p.chart, metricField: e.target.value } }))}
                        >
                          {metricFields.map((f) => (
                            <option key={f.key} value={f.key}>{f.label}</option>
                          ))}
                        </Select>
                      </div>
                    )}
                    {groupByField?.type === 'date' && (
                      <div>
                        <Label>Granularité</Label>
                        <Select
                          value={chart.bucket || 'month'}
                          onChange={(e) => setDraft((p) => ({ ...p, chart: { ...p.chart, bucket: e.target.value } }))}
                        >
                          <option value="day">Jour</option>
                          <option value="week">Semaine</option>
                          <option value="month">Mois</option>
                        </Select>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            {inheritPeriod && (
              <p className="text-[10px] text-muted-foreground">
                Période du tableau de bord actif : {PERIOD_OPTIONS.find((o) => o.value === inheritPeriod)?.label || inheritPeriod}.
              </p>
            )}
          </div>

          {/* Pied */}
          <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-outline-variant/40 shrink-0">
            <button
              type="button"
              onClick={reset}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-outline-variant/40 text-[11px] font-semibold text-on-surface-variant hover:bg-surface-container-high transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Réinitialiser
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-outline-variant text-xs font-semibold text-on-surface hover:bg-surface-container-high transition-colors"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={() => onApply(draft)}
                className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold shadow-sm shadow-primary/20 hover:shadow-md transition-all"
              >
                Appliquer
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body,
  );
}
