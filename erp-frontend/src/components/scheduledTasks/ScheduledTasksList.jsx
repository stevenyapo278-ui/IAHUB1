import { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import api from '../../api/client';
import Toggle from '../Toggle';
import ConfirmDialog from '../ConfirmDialog';
import {
  formatDateTime,
  formatRelative,
  describeSchedule,
  describeTaskFilters,
} from './helpers';

function StatusBadge({ status }) {
  const map = {
    success: { label: 'Succès', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20', icon: 'check_circle' },
    skipped: { label: 'Aucun ticket', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20', icon: 'info' },
    error: { label: 'Erreur', cls: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20', icon: 'error' },
  };
  const cfg = map[status] || { label: 'Jamais exécutée', cls: 'bg-surface-container text-muted-foreground border-border/50', icon: 'schedule' };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${cfg.cls}`}>
      <span className="material-symbols-outlined text-[12px] leading-none">{cfg.icon}</span>
      {cfg.label}
    </span>
  );
}

export default function ScheduledTasksList({ tasks = [], loading = false, onReload, onEdit, onNew }) {
  const [busyId, setBusyId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [historyId, setHistoryId] = useState(null);
  const [runs, setRuns] = useState([]);
  const [runsLoading, setRunsLoading] = useState(false);

  const stats = useMemo(() => {
    const active = tasks.filter((t) => t.isActive).length;
    const upcoming = tasks
      .filter((t) => t.isActive && t.nextRunAt)
      .sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt))[0] || null;
    const failed = tasks.filter((t) => t.lastStatus === 'error').length;
    return { total: tasks.length, active, upcoming, failed };
  }, [tasks]);

  async function handleToggle(task, nextValue) {
    setBusyId(task.id);
    try {
      await api.patch(`/scheduled-tasks/${task.id}/toggle`, { isActive: nextValue });
      toast.success(nextValue ? 'Tâche réactivée' : 'Tâche mise en pause');
      await onReload();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la mise à jour');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunNow(task) {
    setBusyId(task.id);
    try {
      const { data } = await api.post(`/scheduled-tasks/${task.id}/run`);
      if (data.status === 'success') {
        toast.success(data.message || `Extraction envoyée (${data.ticketCount || 0} ticket(s))`);
      } else if (data.status === 'skipped') {
        toast.info(data.message || 'Aucun ticket correspondant aux filtres');
      } else {
        toast.error(data.message || 'Échec de l\'exécution');
      }
      await onReload();
      if (historyId === task.id) await loadRuns(task.id);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de l\'exécution');
    } finally {
      setBusyId(null);
    }
  }

  async function loadRuns(taskId) {
    setRunsLoading(true);
    try {
      const { data } = await api.get(`/scheduled-tasks/${taskId}/runs?limit=20`);
      setRuns(Array.isArray(data) ? data : []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Impossible de charger l\'historique');
    } finally {
      setRunsLoading(false);
    }
  }

  async function toggleHistory(task) {
    if (historyId === task.id) {
      setHistoryId(null);
      setRuns([]);
      return;
    }
    setHistoryId(task.id);
    setRuns([]);
    await loadRuns(task.id);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/scheduled-tasks/${deleteTarget.id}`);
      toast.success('Tâche supprimée');
      if (historyId === deleteTarget.id) setHistoryId(null);
      setDeleteTarget(null);
      await onReload();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la suppression');
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span>
        Chargement des tâches planifiées…
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Indicateurs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-border/50 bg-surface-container-low/50 p-4">
          <p className="text-2xl font-extrabold leading-none tabular-nums text-foreground">{stats.total}</p>
          <p className="text-[11px] font-semibold text-muted-foreground mt-1.5">Tâches configurées</p>
        </div>
        <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4">
          <p className="text-2xl font-extrabold leading-none tabular-nums text-emerald-600 dark:text-emerald-400">{stats.active}</p>
          <p className="text-[11px] font-semibold text-emerald-700/80 dark:text-emerald-400/80 mt-1.5">Actives</p>
        </div>
        <div className="rounded-2xl border border-primary/20 bg-primary/5 p-4 min-w-0">
          <p className="text-sm font-bold text-primary truncate">
            {stats.upcoming ? formatDateTime(stats.upcoming.nextRunAt, stats.upcoming.timezone) : 'Aucune'}
          </p>
          <p className="text-[11px] font-semibold text-muted-foreground mt-1.5 truncate">
            {stats.upcoming ? `Prochain envoi · ${stats.upcoming.name}` : 'Prochaine exécution'}
          </p>
        </div>
        <div className={`rounded-2xl border p-4 ${stats.failed > 0 ? 'border-red-500/25 bg-red-500/5' : 'border-border/50 bg-surface-container-low/50'}`}>
          <p className={`text-2xl font-extrabold leading-none tabular-nums ${stats.failed > 0 ? 'text-red-600 dark:text-red-400' : 'text-foreground'}`}>
            {stats.failed}
          </p>
          <p className="text-[11px] font-semibold text-muted-foreground mt-1.5">En erreur au dernier envoi</p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-foreground">Tâches planifiées</h3>
          <p className="text-[11px] text-muted-foreground">
            Envois automatiques d'extractions de tickets · historique conservé 90 jours
          </p>
        </div>
        <button
          type="button"
          onClick={onNew}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer"
        >
          <span className="material-symbols-outlined text-[17px]">add</span>
          Nouvelle tâche
        </button>
      </div>

      {tasks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border/60 bg-surface-container-low/40 p-10 text-center">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-3">
            <span className="material-symbols-outlined text-2xl">event_repeat</span>
          </div>
          <p className="text-sm font-bold text-foreground">Aucune tâche planifiée</p>
          <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
            Programmez l'envoi de l'export de tickets affiché (filtres, colonnes et format)
            à vos destinataires, une fois ou de façon récurrente.
          </p>
          <button
            type="button"
            onClick={onNew}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold mt-4 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[17px]">add</span>
            Programmer un envoi
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <AnimatePresence initial={false}>
            {tasks.map((task) => {
              const chips = describeTaskFilters(task.config);
              const busy = busyId === task.id;
              const historyOpen = historyId === task.id;
              return (
                <motion.div
                  key={task.id}
                  layout
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0 }}
                  className={`rounded-2xl border p-4 transition-colors ${
                    task.isActive ? 'border-border/50 bg-surface-container-low/40' : 'border-border/30 bg-surface opacity-75'
                  }`}
                >
                  <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className={`p-2 rounded-xl border shrink-0 ${
                        task.isActive
                          ? 'bg-primary/10 border-primary/20 text-primary'
                          : 'bg-surface-container border-border/50 text-muted-foreground'
                      }`}>
                        <span className="material-symbols-outlined text-xl">forward_to_inbox</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-bold text-foreground truncate">{task.name}</h4>
                          <span className="px-2 py-0.5 rounded-full bg-surface-container border border-border/40 text-[10px] font-bold text-muted-foreground uppercase tracking-wide">
                            {String(task.config?.format || 'xlsx').toUpperCase()}
                          </span>
                          <StatusBadge status={task.lastStatus} />
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <span className="material-symbols-outlined text-[14px]">schedule</span>
                            {describeSchedule(task)}
                            {task.scheduleType === 'RECURRING' && task.timezone ? ` (${task.timezone})` : ''}
                          </span>
                          {task.isActive && task.nextRunAt && (
                            <span className="inline-flex items-center gap-1 text-primary font-semibold">
                              <span className="material-symbols-outlined text-[14px]">notifications_active</span>
                              Prochain envoi : {formatDateTime(task.nextRunAt, task.timezone)}
                              <span className="text-muted-foreground font-normal">({formatRelative(task.nextRunAt)})</span>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <span className="text-[11px] text-muted-foreground">À :</span>
                          {(task.config?.recipients || []).map((email) => (
                            <span key={email} className="px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 text-[11px] font-medium">
                              {email}
                            </span>
                          ))}
                          {(task.config?.cc || []).length > 0 && (
                            <span className="text-[11px] text-muted-foreground">· CC : {(task.config.cc || []).join(', ')}</span>
                          )}
                        </div>

                        {chips.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            <span className="material-symbols-outlined text-[14px] text-muted-foreground">filter_alt</span>
                            {chips.map((chip) => (
                              <span key={chip} className="px-2 py-0.5 rounded-lg bg-surface border border-border/40 text-[11px] text-muted-foreground">
                                {chip}
                              </span>
                            ))}
                          </div>
                        )}

                        {task.lastRunAt && (
                          <p className="text-[11px] text-muted-foreground mt-2">
                            Dernière exécution : {formatDateTime(task.lastRunAt, task.timezone)}
                            {typeof task.runCount === 'number' ? ` · ${task.runCount} exécution${task.runCount > 1 ? 's' : ''}` : ''}
                            {task.lastError ? ` · ${task.lastError}` : ''}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 xl:shrink-0">
                      <Toggle
                        checked={!!task.isActive}
                        onChange={(v) => handleToggle(task, v)}
                        disabled={busy}
                        label={task.isActive ? 'Mettre en pause' : 'Réactiver'}
                      />
                      <button
                        type="button"
                        onClick={() => handleRunNow(task)}
                        disabled={busy}
                        title="Exécuter et envoyer maintenant"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border/60 bg-surface text-xs font-semibold text-foreground hover:bg-surface-container-low transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        <span className={`material-symbols-outlined text-[16px] ${busy ? 'animate-spin' : ''}`}>
                          {busy ? 'progress_activity' : 'send'}
                        </span>
                        Envoyer
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleHistory(task)}
                        title="Historique des exécutions"
                        className={`p-2 rounded-xl border transition-colors cursor-pointer ${
                          historyOpen
                            ? 'border-primary/40 bg-primary/10 text-primary'
                            : 'border-border/60 bg-surface text-muted-foreground hover:text-foreground hover:bg-surface-container-low'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[17px]">history</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onEdit(task)}
                        title="Modifier"
                        className="p-2 rounded-xl border border-border/60 bg-surface text-muted-foreground hover:text-foreground hover:bg-surface-container-low transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[17px]">edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(task)}
                        title="Supprimer"
                        className="p-2 rounded-xl border border-border/60 bg-surface text-muted-foreground hover:text-red-500 hover:border-red-500/30 hover:bg-red-500/5 transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[17px]">delete</span>
                      </button>
                    </div>
                  </div>

                  <AnimatePresence initial={false}>
                    {historyOpen && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        className="overflow-hidden"
                      >
                        <div className="mt-3 pt-3 border-t border-border/40 space-y-2">
                          {runsLoading && (
                            <p className="text-xs text-muted-foreground flex items-center gap-2">
                              <span className="material-symbols-outlined animate-spin text-[15px]">progress_activity</span>
                              Chargement de l'historique…
                            </p>
                          )}
                          {!runsLoading && runs.length === 0 && (
                            <p className="text-xs text-muted-foreground">Aucune exécution enregistrée pour le moment.</p>
                          )}
                          {!runsLoading && runs.map((run) => (
                            <div key={run.id} className="flex items-start justify-between gap-3 p-2.5 rounded-xl border border-border/40 bg-surface">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <StatusBadge status={run.status} />
                                  <span className="text-xs font-semibold text-foreground">
                                    {formatDateTime(run.startedAt, task.timezone)}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground">
                                    {run.triggeredBy === 'MANUAL' ? 'Manuel' : 'Planifié'}
                                  </span>
                                  {run.ticketCount != null && (
                                    <span className="text-[11px] text-muted-foreground">· {run.ticketCount} ticket(s)</span>
                                  )}
                                </div>
                                {run.message && (
                                  <p className="text-[11px] text-muted-foreground mt-1 break-words">{run.message}</p>
                                )}
                              </div>
                              <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                                {run.finishedAt ? formatRelative(run.finishedAt) : 'en cours'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title="Supprimer la tâche planifiée"
        message={deleteTarget ? `La tâche « ${deleteTarget.name} » et tout son historique d'exécution seront définitivement supprimés.` : ''}
        confirmLabel="Supprimer"
        danger
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}
      />
    </div>
  );
}
