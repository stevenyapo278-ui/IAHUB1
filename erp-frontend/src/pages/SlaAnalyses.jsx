import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  BrainCircuit, Loader2, Sparkles, Trash2, History, Users, CalendarRange,
  RefreshCw, FileSearch, AlertTriangle,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import PageShell from '../components/PageShell';
import SearchableSelect from '../components/SearchableSelect';
import DateRangePicker from '../components/ui/date-range-picker';
import SlaAnalysisReport from '../components/SlaAnalysisReport';
import { fmtDateTime } from '../utils/formatDate';

const PERIODS = ['7 Jours', '1 Mois', '3 Mois', '6 Mois'];
const PERIOD_DAYS = { '7 Jours': 7, '1 Mois': 30, '3 Mois': 90, '6 Mois': 180 };

const ROLE_STYLES = {
  SUPERADMIN: 'Super admin',
  ADMIN: 'Admin',
  HOTLINE: 'Hotline',
  TECHNICIAN: 'Technicien',
};

const toLocalDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const scoreCls = (score) => (score == null
  ? 'border-outline-variant/40 bg-surface-container text-on-surface-variant'
  : score >= 80
    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
    : score >= 60
      ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
      : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400');

export default function SlaAnalyses() {
  const { user } = useAuth();
  const isTechnicianOnly = user?.role === 'TECHNICIAN';

  const [activePeriod, setActivePeriod] = useState('1 Mois');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [selectedTechId, setSelectedTechId] = useState('');
  const [teams, setTeams] = useState([]);
  const [technicians, setTechnicians] = useState([]);

  const [launching, setLaunching] = useState(false);
  const [result, setResult] = useState(null);
  const [resultLoading, setResultLoading] = useState(false);
  const [error, setError] = useState(null);

  const [history, setHistory] = useState([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const hasCustomDates = dateFrom && dateTo;
  const teamId = isTechnicianOnly ? (user?.teamId || '') : selectedTeamId;

  useEffect(() => {
    if (isTechnicianOnly) return;
    api.get('/teams').then((res) => {
      const list = Array.isArray(res.data) ? res.data : res.data?.teams || [];
      setTeams(list);
    }).catch(() => {});
    api.get('/users', { params: { onlyStaff: 'true', isActive: 'true', limit: 200 } }).then((res) => {
      const list = Array.isArray(res.data) ? res.data : res.data?.users || [];
      setTechnicians(list);
    }).catch(() => {});
  }, [isTechnicianOnly]);

  const loadHistory = useCallback(async (teamFilter, { silent = false } = {}) => {
    if (!silent) setHistoryLoading(true);
    try {
      const res = await api.get('/dashboard/technician-sla-analyses', {
        params: { limit: 50, ...(teamFilter ? { teamId: teamFilter } : {}) },
      });
      setHistory(res.data?.items || []);
      setHistoryTotal(res.data?.total || 0);
    } catch {
      setHistory([]);
      setHistoryTotal(0);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // Chargement initial + rechargement au changement d'équipe. `silent` évite un setState
  // synchrone dans l'effet (liste actuelle conservée jusqu'à la réponse).
  useEffect(() => {
    const timer = setTimeout(() => loadHistory(selectedTeamId || undefined, { silent: true }), 0);
    return () => clearTimeout(timer);
  }, [loadHistory, selectedTeamId]);

  const periodParams = useMemo(() => {
    const params = {};
    if (hasCustomDates) {
      params.startDate = dateFrom;
      params.endDate = dateTo;
    } else {
      const days = PERIOD_DAYS[activePeriod] || 30;
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - days);
      params.startDate = toLocalDate(start);
      params.endDate = toLocalDate(end);
    }
    if (!isTechnicianOnly && selectedTechId) params.assignedToId = selectedTechId;
    return params;
  }, [hasCustomDates, dateFrom, dateTo, activePeriod, selectedTechId, isTechnicianOnly]);

  const periodLabel = useMemo(() => {
    if (!result?.period) return null;
    return `${fmtDateTime(result.period.since)} → ${fmtDateTime(result.period.until)}`;
  }, [result]);

  function handlePeriodChange(p) {
    setActivePeriod(p);
    setDateFrom('');
    setDateTo('');
  }

  async function launchAnalysis() {
    if (!teamId) {
      toast.error('Sélectionnez d\'abord une équipe');
      return;
    }
    setLaunching(true);
    setError(null);
    try {
      const res = await api.post('/dashboard/technician-sla-analyses', { ...periodParams, teamId });
      const analysis = {
        ...res.data,
        createdBy: res.data.createdBy || { id: user?.id, fullName: user?.fullName },
      };
      setResult(analysis);
      setSelectedAnalysisId(analysis.id || null);
      const t = analysis?.metrics?.total || 0;
      toast.success(`Analyse terminée : ${t} ticket${t > 1 ? 's' : ''} étudié${t > 1 ? 's' : ''}`);
      loadHistory(selectedTeamId || undefined);
    } catch (err) {
      const msg = err.response?.data?.error || 'Échec de l\'analyse SLA';
      setError(msg);
      toast.error(msg);
    } finally {
      setLaunching(false);
    }
  }

  async function openAnalysis(id) {
    if (id === selectedAnalysisId && result) return;
    setSelectedAnalysisId(id);
    setResultLoading(true);
    setError(null);
    try {
      const res = await api.get(`/dashboard/technician-sla-analyses/${id}`);
      setResult(res.data);
    } catch (err) {
      const msg = err.response?.data?.error || 'Analyse introuvable';
      setError(msg);
      setResult(null);
      toast.error(msg);
    } finally {
      setResultLoading(false);
    }
  }

  async function deleteAnalysis(id) {
    if (!window.confirm('Supprimer définitivement cette analyse de l\'historique ?')) return;
    setDeletingId(id);
    try {
      await api.delete(`/dashboard/technician-sla-analyses/${id}`);
      setHistory((prev) => prev.filter((h) => h.id !== id));
      setHistoryTotal((n) => Math.max(0, n - 1));
      if (selectedAnalysisId === id) {
        setSelectedAnalysisId(null);
        setResult(null);
      }
      toast.success('Analyse supprimée');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Suppression impossible');
    } finally {
      setDeletingId(null);
    }
  }

  const teamOptions = useMemo(() => [
    { label: 'Toutes les équipes', value: '' },
    ...teams.map((t) => ({ label: t.name, value: t.id })),
  ], [teams]);

  const techOptions = useMemo(() => [
    { label: 'Tout le personnel', value: '' },
    ...technicians.map((t) => ({
      label: t.fullName,
      value: t.id,
      sub: [ROLE_STYLES[t.role] || t.role, t.email].filter(Boolean).join(' · '),
    })),
  ], [technicians]);

  return (
    <PageShell
      icon={BrainCircuit}
      iconColor="text-violet-500"
      title="Analyses SLA"
      subtitle="Lancez une analyse SLA réelle des tickets d'une équipe sur une période, consultez l'historique et exportez les résultats."
      actions={
        <button
          onClick={() => loadHistory(selectedTeamId || undefined)}
          disabled={historyLoading}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-outline-variant/40 bg-surface-container text-xs font-bold text-on-surface hover:bg-surface-container-high transition-colors disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
          Actualiser
        </button>
      }
    >
      {/* ── Filtres et lancement ─────────────────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="rounded-2xl border border-outline-variant/20 bg-surface-container-low/40 p-3 sm:p-4 mb-4"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-surface-container border border-outline-variant/30">
            {PERIODS.map((p) => (
              <button
                key={p}
                onClick={() => handlePeriodChange(p)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                  activePeriod === p && !hasCustomDates
                    ? 'bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white shadow-md'
                    : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="w-px h-6 bg-outline-variant/30 shrink-0" />

          <DateRangePicker
            value={{
              from: dateFrom ? new Date(dateFrom) : null,
              to: dateTo ? new Date(dateTo) : null,
            }}
            onChange={({ from, to }) => {
              setDateFrom(from ? toLocalDate(from) : '');
              setDateTo(to ? toLocalDate(to) : '');
              setActivePeriod('');
            }}
            presets={false}
          />

          {!isTechnicianOnly && (
            <>
              <div className="w-px h-6 bg-outline-variant/30 shrink-0" />
              <div className="min-w-[200px]">
                <SearchableSelect
                  options={teamOptions}
                  value={selectedTeamId}
                  onChange={(v) => setSelectedTeamId(v)}
                  placeholder="Équipe à analyser"
                  searchPlaceholder="Rechercher une équipe…"
                  className="text-xs"
                />
              </div>
              <div className="min-w-[220px]">
                <SearchableSelect
                  options={techOptions}
                  value={selectedTechId}
                  onChange={(v) => setSelectedTechId(v)}
                  placeholder="Tout le personnel"
                  searchPlaceholder="Rechercher un membre…"
                  subLabelKey="sub"
                  className="text-xs"
                />
              </div>
            </>
          )}

          <div className="flex items-center gap-2 ml-auto">
            <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-outline-variant/30 bg-surface-container text-[11px] font-semibold text-on-surface-variant">
              <CalendarRange className="w-3.5 h-3.5" />
              {hasCustomDates ? `${dateFrom} → ${dateTo}` : activePeriod || 'Période personnalisée'}
            </span>
            <button
              onClick={launchAnalysis}
              disabled={launching || !teamId}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white text-xs font-bold shadow-md hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              title={!teamId ? 'Sélectionnez une équipe' : 'Lancer l\'analyse IA'}
            >
              {launching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              {launching ? 'Analyse en cours…' : 'Lancer l\'analyse IA'}
            </button>
          </div>
        </div>
        {!teamId && (
          <p className="mt-2 text-[11px] text-on-surface-variant flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
            {isTechnicianOnly
              ? 'Aucune équipe n\'est associée à votre compte : contactez un administrateur.'
              : 'Choisissez une équipe : l\'analyse mesure les tickets qu\'elle a traités sur la période sélectionnée.'}
          </p>
        )}
      </motion.div>

      <div className="grid grid-cols-1 xl:grid-cols-[340px,1fr] gap-4">
        {/* ── Historique ─────────────────────────────────────────────────── */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.05 }}
          className="rounded-2xl border border-outline-variant/30 bg-surface-container-lowest shadow-sm overflow-hidden flex flex-col"
        >
          <div className="flex items-center gap-2 px-4 py-3 border-b border-outline-variant/20">
            <History className="w-4 h-4 text-violet-500" />
            <h2 className="text-sm font-bold text-on-surface">Historique</h2>
            <span className="ml-auto inline-flex items-center px-2 py-0.5 rounded-md border border-outline-variant/30 bg-surface-container text-[10px] font-bold text-on-surface-variant">
              {historyTotal}
            </span>
          </div>

          <div className="p-2 xl:max-h-[70vh] overflow-y-auto">
            {historyLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-on-surface-variant">
                <Loader2 className="w-4 h-4 animate-spin" />
                Chargement…
              </div>
            ) : history.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 py-8 text-center text-xs text-on-surface-variant/70 px-3">
                <FileSearch className="w-6 h-6" />
                Aucune analyse enregistrée{selectedTeamId ? ' pour cette équipe' : ''}.
              </div>
            ) : (
              <ul className="space-y-1">
                {history.map((h) => (
                  <li key={h.id}>
                    <div
                      className={`group rounded-xl border transition-colors ${
                        selectedAnalysisId === h.id
                          ? 'border-violet-500/50 bg-violet-500/5'
                          : 'border-transparent hover:border-outline-variant/30 hover:bg-surface-container-low/50'
                      }`}
                    >
                      <button
                        onClick={() => openAnalysis(h.id)}
                        className="w-full text-left px-3 py-2.5 cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-on-surface truncate">{h.teamName}</span>
                          <span className={`ml-auto inline-flex px-1.5 py-0.5 rounded border text-[10px] font-bold tabular-nums shrink-0 ${scoreCls(h.score)}`}>
                            {h.score ?? '—'}
                          </span>
                        </div>
                        <p className="text-[11px] text-on-surface-variant mt-0.5">
                          {fmtDateTime(h.periodStart)} → {fmtDateTime(h.periodEnd)}
                        </p>
                        <div className="flex items-center gap-2 mt-1 text-[10px] text-on-surface-variant/70">
                          <span>{h.ticketCount} ticket{h.ticketCount > 1 ? 's' : ''}</span>
                          <span>·</span>
                          <span>{h.createdBy?.fullName || '—'}</span>
                          <span>·</span>
                          <span>{fmtDateTime(h.createdAt)}</span>
                          {!h.aiAvailable && (
                            <span className="ml-auto text-amber-500 font-semibold">sans IA</span>
                          )}
                        </div>
                      </button>
                      <div className="flex justify-end px-2 pb-1.5 -mt-1">
                        <button
                          onClick={() => deleteAnalysis(h.id)}
                          disabled={deletingId === h.id}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold text-red-500/80 hover:text-red-500 hover:bg-red-500/10 transition-colors disabled:opacity-40 cursor-pointer"
                          title="Supprimer cette analyse"
                        >
                          {deletingId === h.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                          Supprimer
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </motion.div>

        {/* ── Résultat de l'analyse ─────────────────────────────────────── */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.1 }}
          className="rounded-2xl border border-outline-variant/30 bg-surface-container-lowest shadow-sm p-4 min-w-0"
        >
          {launching && (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <Loader2 className="w-7 h-7 animate-spin text-violet-500" />
              <p className="text-sm font-semibold text-on-surface">L'IA analyse les tickets de l'équipe…</p>
              <p className="text-xs text-on-surface-variant">Reconstruction des chronologies et évaluation des délais (peut prendre 30 s).</p>
            </div>
          )}

          {!launching && error && (
            <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {error}
            </div>
          )}

          {!launching && !error && resultLoading && (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-on-surface-variant">
              <Loader2 className="w-5 h-5 animate-spin text-violet-500" />
              Chargement de l'analyse…
            </div>
          )}

          {!launching && !error && !resultLoading && !result && (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center px-4">
              <div className="p-3 rounded-2xl bg-violet-500/10">
                <BrainCircuit className="w-7 h-7 text-violet-500" />
              </div>
              <p className="text-sm font-semibold text-on-surface">Aucune analyse affichée</p>
              <p className="text-xs text-on-surface-variant max-w-md">
                Sélectionnez une équipe et une période puis lancez l'analyse, ou ouvrez une analyse dans l'historique.
                Chaque ticket est daté heure par heure : création, validation, assignation, prise en charge et résolution.
              </p>
            </div>
          )}

          {!launching && !resultLoading && result && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-outline-variant/20">
                <div className="p-2 rounded-xl bg-violet-500/10">
                  <Users className="w-4 h-4 text-violet-500" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-on-surface">
                    {result.team?.name || 'Équipe'}
                    {result.assignedToId ? <span className="ml-2 text-[11px] font-semibold text-on-surface-variant">· analyse ciblée</span> : null}
                  </h2>
                  <p className="text-[11px] text-on-surface-variant">
                    {periodLabel}
                    {result.createdAt ? ` · analysée le ${fmtDateTime(result.createdAt)}` : ''}
                    {result.createdBy?.fullName ? ` par ${result.createdBy.fullName}` : ''}
                  </p>
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <span className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${result.ai?.available ? 'border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-300' : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'}`}>
                    {result.ai?.available ? 'Analyse IA' : 'Sans IA'}
                  </span>
                  {selectedAnalysisId && (
                    <button
                      onClick={() => deleteAnalysis(selectedAnalysisId)}
                      disabled={deletingId === selectedAnalysisId}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-500/30 bg-red-500/10 text-[11px] font-bold text-red-600 dark:text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-40 cursor-pointer"
                    >
                      {deletingId === selectedAnalysisId ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                      Supprimer
                    </button>
                  )}
                </div>
              </div>

              <SlaAnalysisReport analysis={result} />
            </div>
          )}
        </motion.div>
      </div>
    </PageShell>
  );
}
