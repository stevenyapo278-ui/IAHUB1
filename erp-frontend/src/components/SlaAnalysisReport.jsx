import { useMemo, useState } from 'react';
import {
  AlertTriangle, ThumbsUp, ThumbsDown, Target, FileSpreadsheet, FileDown,
  Search, X, Clock, CheckCircle2, Timer, UserX, Users, Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { fmtDateTime } from '../utils/formatDate';

const STATUS_LABELS = {
  NEW: 'Nouveau',
  OPEN: 'Ouvert',
  PLANNED: 'Planifié',
  PENDING: 'En attente',
  WAITING_FOR_USER: 'Attente demandeur',
  SOLVED: 'Résolu',
  CLOSED: 'Fermé',
  REOPENED: 'Réouvert',
};

const slaLabel = (value) => {
  if (value === true) return { text: 'Respecté', cls: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400' };
  if (value === false) return { text: 'Dépassé', cls: 'bg-red-500/15 border-red-500/30 text-red-600 dark:text-red-400' };
  return { text: 'En cours', cls: 'bg-surface-container-high border-outline-variant/40 text-on-surface-variant' };
};

function SlaBadge({ value }) {
  const s = slaLabel(value);
  return <span className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold whitespace-nowrap ${s.cls}`}>{s.text}</span>;
}

function MetricCard({ label, value, icon: Icon, color, sub }) {
  return (
    <div className="rounded-xl border border-outline-variant/30 bg-surface-container-lowest p-3.5">
      <div className="flex items-center gap-2 mb-1.5">
        <Icon className={`w-3.5 h-3.5 ${color}`} />
        <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wide">{label}</span>
      </div>
      <p className="text-lg font-bold text-on-surface tabular-nums leading-tight">{value}</p>
      {sub && <p className="text-[11px] text-on-surface-variant/70 mt-0.5">{sub}</p>}
    </div>
  );
}

function ListBlock({ icon: Icon, iconCls, title, items, empty }) {
  return (
    <div className="rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-3.5">
      <div className="flex items-center gap-2 mb-2">
        <Icon className={`w-4 h-4 ${iconCls}`} />
        <h4 className="text-xs font-bold text-on-surface">{title}</h4>
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-on-surface-variant/70">{empty}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item, i) => (
            <li key={i} className="flex gap-2 text-xs text-on-surface-variant leading-snug">
              <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${iconCls.replace('text-', 'bg-')}`} />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Rendu d'une analyse SLA figée : lecture IA, métriques clés, évaluation des membres,
 * chronologie des tickets et exports (XLSX multi-onglets / CSV des tickets).
 */
const fmtH = (h) => (h == null ? '—' : `${h.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} h`);

export default function SlaAnalysisReport({ analysis }) {
  const [search, setSearch] = useState('');
  const [exporting, setExporting] = useState(null);

  const metrics = analysis?.metrics || {};
  const ai = analysis?.ai || null;
  const tickets = analysis?.tickets || [];

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tickets;
    return tickets.filter((t) => (
      String(t.id).includes(q)
      || (t.title || '').toLowerCase().includes(q)
      || (t.assignedToName || '').toLowerCase().includes(q)
      || (STATUS_LABELS[t.status] || t.status || '').toLowerCase().includes(q)
      || (t.priority || '').toLowerCase().includes(q)
    ));
  }, [tickets, search]);

  const ticketRows = () => {
    const header = [
      'Ticket', 'Titre', 'Statut', 'Priorité', 'Technicien',
      'Créé le', 'Validé le', 'Assigné le', 'Pris en charge le', 'Résolu le',
      'Délai validation (h)', 'Délai assignation (h)', 'Délai prise en charge (h)',
      'Délai résolution (h)', 'SLA prise en charge', 'SLA résolution', 'Temps saisi (min)',
    ];
    const rows = filteredTickets.map((t) => [
      `#${t.id}`, t.title || '', STATUS_LABELS[t.status] || t.status || '', t.priority || '',
      t.assignedToName || 'Non assigné',
      fmtDateTime(t.createdAt), fmtDateTime(t.validationAt), fmtDateTime(t.assignmentAt),
      fmtDateTime(t.takeoverAt), fmtDateTime(t.resolvedAt),
      t.delays?.validationHours ?? '', t.delays?.assignmentHours ?? '', t.delays?.takeoverHours ?? '',
      t.delays?.resolutionHours ?? '',
      slaLabel(t.sla?.responseRespected).text, slaLabel(t.sla?.resolutionRespected).text,
      t.loggedMinutes ?? 0,
    ]);
    return [header, ...rows];
  };

  const summaryRows = () => ([
    ['Analyse SLA — équipe', analysis?.team?.name || ''],
    ['Période', `${fmtDateTime(analysis?.period?.since)} → ${fmtDateTime(analysis?.period?.until)}`],
    ['Analysée le', fmtDateTime(analysis?.createdAt)],
    ['Lancée par', analysis?.createdBy?.fullName || '—'],
    ['Score global IA', ai?.scoreGlobal ?? ''],
    ['Niveau', ai?.niveau || ''],
    ['Synthèse', ai?.resume || ''],
    [],
    ['Indicateur', 'Valeur'],
    ['Tickets analysés', metrics.total ?? 0],
    ['Résolus', metrics.resolved ?? 0],
    ['Ouverts', metrics.open ?? 0],
    ['Jamais assignés', metrics.notAssigned ?? 0],
    ['Jamais pris en charge', metrics.notTakenOver ?? 0],
    ['Validation moyenne (h)', metrics.avgValidationHours ?? ''],
    ['Assignation moyenne (h)', metrics.avgAssignmentHours ?? ''],
    ['Prise en charge moyenne (h)', metrics.avgTakeoverHours ?? ''],
    ['Résolution moyenne (h)', metrics.avgResolutionHours ?? ''],
    ['SLA prise en charge respecté (%)', metrics.responseSlaPct ?? ''],
    ['SLA résolution respecté (%)', metrics.resolutionSlaPct ?? ''],
    [],
    ['Points forts'],
    ...(ai?.pointsForts?.length ? ai.pointsForts.map((p) => [p]) : [['—']]),
    [],
    ['Points faibles'],
    ...(ai?.pointsFaibles?.length ? ai.pointsFaibles.map((p) => [p]) : [['—']]),
    [],
    ['Recommandations'],
    ...(ai?.recommandations?.length
      ? ai.recommandations.map((r) => [`[${r.priorite}] ${r.action}`, r.impact])
      : [['—']]),
    [],
    ['Alertes'],
    ...(ai?.alertes?.length
      ? ai.alertes.map((a) => [a.ticketId ? `#${a.ticketId}` : '', a.message])
      : [['—']]),
    [],
    ['Évaluation des membres'],
    ...(ai?.evaluationMembres?.length
      ? ai.evaluationMembres.map((m) => [m.membre, m.note ?? '', m.commentaire])
      : [['—']]),
  ]);

  const metricsRows = () => ([
    ['Indicateur', 'Valeur'],
    ['Tickets analysés', metrics.total ?? 0],
    ['Assignés', metrics.assigned ?? 0],
    ['Pris en charge', metrics.takeoverCount ?? 0],
    ['Non assignés', metrics.notAssigned ?? 0],
    ['Jamais pris en charge', metrics.notTakenOver ?? 0],
    ['Validation moyenne (h)', metrics.avgValidationHours ?? ''],
    ['Validation médiane (h)', metrics.medianValidationHours ?? ''],
    ['Assignation moyenne (h)', metrics.avgAssignmentHours ?? ''],
    ['Prise en charge moyenne (h)', metrics.avgTakeoverHours ?? ''],
    ['Prise en charge médiane (h)', metrics.medianTakeoverHours ?? ''],
    ['Résolution moyenne (h)', metrics.avgResolutionHours ?? ''],
    ['Résolution médiane (h)', metrics.medianResolutionHours ?? ''],
    ['SLA prise en charge respecté', `${metrics.responseSlaRespected ?? 0}/${metrics.responseSlaTotal ?? 0} (${metrics.responseSlaPct ?? '—'} %)`],
    ['SLA résolution respecté', `${metrics.resolutionSlaRespected ?? 0}/${metrics.resolutionSlaTotal ?? 0} (${metrics.resolutionSlaPct ?? '—'} %)`],
    ['Dépassements SLA', metrics.breached ?? 0],
    ['Temps saisi (min)', metrics.loggedMinutes ?? 0],
    [],
    ['Par priorité', 'Tickets', 'Résolus', 'Prise en charge (h)', 'Résolution (h)', 'Réponse en retard', 'Résolution en retard', 'Jamais pris en charge'],
    ...Object.entries(metrics.byPriority || {}).map(([p, m]) => [
      p, m.total, m.resolved, m.avgTakeoverHours ?? '', m.avgResolutionHours ?? '', m.responseLate, m.resolutionLate, m.notTakenOver,
    ]),
    [],
    ['Par membre', 'Tickets', 'Résolus', 'Prise en charge (h)', 'Résolution (h)', 'Réponse en retard', 'Résolution en retard', 'SLA réponse (%)', 'SLA résolution (%)'],
    ...(metrics.byMember || []).map((m) => [
      m.memberName, m.tickets, m.resolved, m.avgTakeoverHours ?? '', m.avgResolutionHours ?? '',
      m.responseLate, m.resolutionLate, m.responseCompliancePct ?? '', m.resolutionCompliancePct ?? '',
    ]),
  ]);

  async function exportAnalysis(format) {
    if (!analysis) return;
    setExporting(format);
    try {
      const baseName = `analyse-sla_${(analysis.team?.name || 'equipe').replace(/[^\w-]+/g, '-')}_${new Date(analysis.createdAt || Date.now()).toISOString().slice(0, 10)}`;
      if (format === 'xlsx') {
        const XLSX = await import('xlsx');
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows()), 'Synthèse IA');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(metricsRows()), 'Métriques');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ticketRows()), 'Tickets');
        XLSX.writeFile(wb, `${baseName}.xlsx`);
      } else {
        const aoa = ticketRows();
        const csv = aoa.map((r) => r.map((v) => {
          const s = String(v ?? '');
          return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        }).join(';')).join('\n');
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}-tickets.csv`;
        a.click();
        URL.revokeObjectURL(url);
      }
      toast.success(`Export ${format.toUpperCase()} généré`);
    } catch {
      toast.error('Échec de l\'export');
    } finally {
      setExporting(null);
    }
  }

  return (
    <div className="space-y-4">
      {/* Bandeau IA */}
      <div className="rounded-xl border border-violet-500/25 bg-violet-500/5 p-4">
        {ai?.available ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center justify-center w-14 h-14 rounded-full border-4 border-violet-500/40 bg-surface-container-lowest shrink-0">
                <span className="text-lg font-bold text-violet-600 dark:text-violet-300 tabular-nums">{ai.scoreGlobal ?? '—'}</span>
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-violet-600 dark:text-violet-300">{ai.niveau || 'Évaluation IA'}</p>
                <p className="text-sm text-on-surface leading-snug">{ai.resume || 'Analyse disponible.'}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              <ListBlock icon={ThumbsUp} iconCls="text-emerald-500" title="Points forts" items={ai.pointsForts || []} empty="Aucun point fort identifié." />
              <ListBlock icon={ThumbsDown} iconCls="text-red-500" title="Points faibles" items={ai.pointsFaibles || []} empty="Aucun point faible identifié." />
              <div className="rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-3.5">
                <div className="flex items-center gap-2 mb-2">
                  <Target className="w-4 h-4 text-violet-500" />
                  <h4 className="text-xs font-bold text-on-surface">Recommandations</h4>
                </div>
                {(ai.recommandations || []).length === 0 ? (
                  <p className="text-xs text-on-surface-variant/70">Aucune recommandation.</p>
                ) : (
                  <ul className="space-y-2">
                    {ai.recommandations.map((r, i) => (
                      <li key={i} className="text-xs text-on-surface-variant leading-snug">
                        <span className={`inline-flex mr-1.5 px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                          r.priorite === 'HAUTE'
                            ? 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'
                            : r.priorite === 'BASSE'
                              ? 'border-outline-variant/40 bg-surface-container text-on-surface-variant'
                              : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                        }`}>{r.priorite}</span>
                        <span className="font-semibold text-on-surface">{r.action}</span>
                        {r.impact ? <span className="block mt-0.5 text-on-surface-variant/80">→ {r.impact}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {(ai.alertes || []).length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
                <div className="flex items-center gap-2 mb-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                  <h4 className="text-xs font-bold text-on-surface">Alertes</h4>
                </div>
                <ul className="space-y-1">
                  {ai.alertes.map((a, i) => (
                    <li key={i} className="text-xs text-on-surface-variant">
                      {a.ticketId ? <span className="font-bold text-on-surface">#{a.ticketId}</span> : null} {a.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-start gap-2 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Lecture IA indisponible ({ai?.error || 'fournisseur IA non configuré'}). Les mesures SLA réelles ci-dessous restent exploitables.
            </span>
          </div>
        )}
      </div>

      {/* Métriques clés */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
        <MetricCard label="Tickets" value={metrics.total ?? 0} sub={`${metrics.open ?? 0} ouverts`} icon={FileSpreadsheet} color="text-violet-500" />
        <MetricCard label="Pris en charge" value={metrics.takeoverCount ?? 0} sub={`${metrics.notTakenOver ?? 0} jamais pris`} icon={UserX} color="text-blue-500" />
        <MetricCard label="Prise en charge moy." value={fmtH(metrics.avgTakeoverHours)} sub={`médiane ${fmtH(metrics.medianTakeoverHours)}`} icon={Timer} color="text-amber-500" />
        <MetricCard label="Résolution moy." value={fmtH(metrics.avgResolutionHours)} sub={`${metrics.resolved ?? 0} résolus`} icon={Clock} color="text-teal-500" />
        <MetricCard label="SLA prise en charge" value={metrics.responseSlaPct == null ? '—' : `${metrics.responseSlaPct} %`} sub={`${metrics.responseSlaRespected ?? 0}/${metrics.responseSlaTotal ?? 0}`} icon={CheckCircle2} color="text-emerald-500" />
        <MetricCard label="SLA résolution" value={metrics.resolutionSlaPct == null ? '—' : `${metrics.resolutionSlaPct} %`} sub={`${metrics.resolutionSlaRespected ?? 0}/${metrics.resolutionSlaTotal ?? 0}`} icon={CheckCircle2} color="text-purple-500" />
      </div>

      {/* Évaluation par membre */}
      {(ai?.evaluationMembres || []).length > 0 && (
        <div className="rounded-xl border border-outline-variant/25 bg-surface-container-lowest p-3.5">
          <div className="flex items-center gap-2 mb-2">
            <Users className="w-4 h-4 text-blue-500" />
            <h4 className="text-xs font-bold text-on-surface">Évaluation des membres</h4>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {ai.evaluationMembres.map((m, i) => (
              <div key={i} className="rounded-lg border border-outline-variant/20 bg-surface-container-low/40 px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-on-surface truncate">{m.membre}</span>
                  <span className={`text-xs font-bold tabular-nums ${m.note >= 80 ? 'text-emerald-500' : m.note >= 60 ? 'text-amber-500' : 'text-red-500'}`}>
                    {m.note ?? '—'}/100
                  </span>
                </div>
                {m.commentaire && <p className="text-[11px] text-on-surface-variant mt-0.5 leading-snug">{m.commentaire}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tableau des tickets analysés */}
      <div className="rounded-xl border border-outline-variant/30 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-outline-variant/20">
          <div>
            <h4 className="text-xs font-bold text-on-surface">Tickets concernés par l'analyse</h4>
            <p className="text-[11px] text-on-surface-variant">
              {filteredTickets.length}{search.trim() ? `/${tickets.length}` : ''} ticket(s) · période {fmtDateTime(analysis?.period?.since)} → {fmtDateTime(analysis?.period?.until)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Ticket, technicien…"
                className="w-48 pl-8 pr-7 py-1.5 rounded-xl border border-outline-variant/30 bg-surface-container text-xs text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/40 transition-all"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface cursor-pointer"
                  aria-label="Effacer la recherche"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              onClick={() => exportAnalysis('xlsx')}
              disabled={exporting != null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 transition-colors disabled:opacity-50 cursor-pointer"
              title="Exporter la synthèse IA, les métriques et le tableau des tickets"
            >
              {exporting === 'xlsx' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
              XLSX
            </button>
            <button
              onClick={() => exportAnalysis('csv')}
              disabled={exporting != null}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-outline-variant/40 bg-surface-container text-xs font-bold text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-50 cursor-pointer"
              title="Exporter le tableau des tickets"
            >
              {exporting === 'csv' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />}
              CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-surface-container-low/60">
              <tr className="text-left text-on-surface-variant">
                {['Ticket', 'Statut', 'Priorité', 'Technicien', 'Créé le', 'Validé le', 'Assigné le', 'Pris en charge le', 'Résolu le', 'Prise en charge', 'SLA réponse', 'SLA résolution'].map((h) => (
                  <th key={h} className="px-3 py-2 font-bold whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredTickets.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-3 py-6 text-center text-on-surface-variant/70">
                    Aucun ticket sur la période pour cette équipe.
                  </td>
                </tr>
              ) : filteredTickets.map((t) => (
                <tr key={t.id} className="border-t border-outline-variant/15 hover:bg-surface-container-low/40">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span className="font-bold text-on-surface">#{t.id}</span>
                    <span className="block max-w-[260px] truncate text-on-surface-variant" title={t.title}>{t.title}</span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-on-surface-variant">{STATUS_LABELS[t.status] || t.status}</td>
                  <td className="px-3 py-2 whitespace-nowrap font-bold text-on-surface">{t.priority}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-on-surface-variant">{t.assignedToName || <span className="text-red-500 font-semibold">Non assigné</span>}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums text-on-surface-variant">{fmtDateTime(t.createdAt)}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums text-on-surface-variant">{fmtDateTime(t.validationAt)}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums text-on-surface-variant">{fmtDateTime(t.assignmentAt)}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums text-on-surface-variant">{fmtDateTime(t.takeoverAt)}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums text-on-surface-variant">{fmtDateTime(t.resolvedAt)}</td>
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums font-semibold text-on-surface">{fmtH(t.delays?.takeoverHours)}</td>
                  <td className="px-3 py-2 whitespace-nowrap"><SlaBadge value={t.sla?.responseRespected} /></td>
                  <td className="px-3 py-2 whitespace-nowrap"><SlaBadge value={t.sla?.resolutionRespected} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
