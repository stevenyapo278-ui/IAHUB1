import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import api from '../../api/client';
import Toggle from '../../components/Toggle';
import ConfirmDialog from '../../components/ConfirmDialog';
import { SectionModal, inputClass, itemVariants } from './SettingsComponents';

// ── Tâches planifiées (Paramètres > Tâches planifiées) ───────────────────────
// Envoi automatique d'extractions de tickets par email : récurrent (intervalle,
// quotidien, hebdomadaire, mensuel) ou ponctuel, avec historique d'exécution et
// bouton « Exécuter maintenant ». Le scheduler backend vérifie nextRunAt toutes
// les 30 secondes ; chaque tâche est calculée dans son fuseau horaire.

const TIMEZONES = [
  'Africa/Abidjan',
  'Africa/Dakar',
  'Africa/Douala',
  'Africa/Lagos',
  'Africa/Casablanca',
  'Europe/Paris',
  'UTC',
];

const WEEKDAYS = [
  { value: 1, label: 'Lundi' },
  { value: 2, label: 'Mardi' },
  { value: 3, label: 'Mercredi' },
  { value: 4, label: 'Jeudi' },
  { value: 5, label: 'Vendredi' },
  { value: 6, label: 'Samedi' },
  { value: 0, label: 'Dimanche' },
];

const PERIODS = [
  { value: 'today', label: "Aujourd'hui" },
  { value: 'yesterday', label: 'Hier' },
  { value: '7d', label: '7 derniers jours' },
  { value: '30d', label: '30 derniers jours' },
  { value: '90d', label: '90 derniers jours' },
  { value: 'this_month', label: 'Ce mois-ci' },
  { value: 'last_month', label: 'Le mois dernier' },
  { value: 'custom', label: 'Période personnalisée' },
];

const STATUS_OPTIONS = [
  { value: '', label: 'Tous les statuts' },
  { value: 'OPEN_GROUP', label: 'Ouverts (actifs)' },
  { value: 'PENDING_GROUP', label: 'En attente' },
  { value: 'CLOSED_GROUP', label: 'Clôturés / résolus' },
  { value: 'NOT_CLOSED', label: 'Tous sauf clôturés' },
  { value: 'SOLVED', label: 'Résolu' },
  { value: 'CLOSED', label: 'Fermé' },
  { value: 'NEW', label: 'Nouveau' },
  { value: 'OPEN', label: 'En cours' },
  { value: 'PLANNED', label: 'Planifié' },
  { value: 'PENDING', label: 'En attente' },
  { value: 'WAITING_FOR_USER', label: 'En attente demandeur' },
];

const PRIORITY_OPTIONS = [
  { value: '', label: 'Toutes les priorités' },
  { value: 'P1', label: 'P1 — Critique' },
  { value: 'P2', label: 'P2 — Haute' },
  { value: 'P3', label: 'P3 — Normale' },
  { value: 'P4', label: 'P4 — Basse' },
];

const RECURRENCE_OPTIONS = [
  { value: 'INTERVAL', label: 'Toutes les X minutes' },
  { value: 'DAILY', label: 'Chaque jour' },
  { value: 'WEEKLY', label: 'Chaque semaine' },
  { value: 'MONTHLY', label: 'Chaque mois' },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatDateTime(iso, timezone) {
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

function formatRelative(iso) {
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

function describeSchedule(task) {
  if (!task) return '';
  if (task.scheduleType === 'ONCE') {
    return `Une seule fois · ${formatDateTime(task.runAt)}`;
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

function describeFilters(config) {
  if (!config) return [];
  const chips = [];
  if (config.period && config.period !== 'custom') {
    chips.push(PERIODS.find((p) => p.value === config.period)?.label || config.period);
  } else if (config.dateFrom || config.dateTo) {
    chips.push(`Du ${config.dateFrom || '…'} au ${config.dateTo || '…'}`);
  }
  if (config.status) chips.push(STATUS_OPTIONS.find((s) => s.value === config.status)?.label || config.status);
  if (config.priority) chips.push(config.priority);
  if (config.category) chips.push(`Catégorie : ${config.category}`);
  if (config.team) chips.push(`Équipe : ${config.team}`);
  if (config.search) chips.push(`« ${config.search} »`);
  return chips;
}

function buildEmptyForm() {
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
    config: {
      format: 'xlsx',
      recipients: [],
      cc: [],
      period: '7d',
      dateFrom: '',
      dateTo: '',
      status: '',
      priority: '',
      category: '',
      team: '',
      search: '',
      subject: '',
      message: '',
    },
  };
}

function formFromTask(task) {
  const config = task.config || {};
  return {
    name: task.name || '',
    isActive: task.isActive !== false,
    scheduleType: task.scheduleType === 'ONCE' ? 'ONCE' : 'RECURRING',
    recurrence: task.recurrence || 'WEEKLY',
    runAt: task.runAt ? toLocalDateTimeInput(task.runAt) : '',
    timeOfDay: task.timeOfDay || '08:00',
    dayOfWeek: task.dayOfWeek ?? 1,
    dayOfMonth: task.dayOfMonth ?? 1,
    intervalMinutes: task.intervalMinutes ?? 60,
    timezone: task.timezone || 'Africa/Abidjan',
    config: {
      format: config.format || 'xlsx',
      recipients: Array.isArray(config.recipients) ? config.recipients : [],
      cc: Array.isArray(config.cc) ? config.cc : [],
      period: config.period || (config.dateFrom || config.dateTo ? 'custom' : '7d'),
      dateFrom: config.dateFrom || '',
      dateTo: config.dateTo || '',
      status: config.status || '',
      priority: config.priority || '',
      category: config.category || '',
      team: config.team || '',
      search: config.search || '',
      subject: config.subject || '',
      message: config.message || '',
    },
  };
}

function toLocalDateTimeInput(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function payloadFromForm(form) {
  const base = {
    name: form.name.trim(),
    isActive: form.isActive,
    scheduleType: form.scheduleType,
    timezone: form.timezone,
    config: {
      format: form.config.format,
      recipients: form.config.recipients,
      cc: form.config.cc,
      period: form.config.period,
      dateFrom: form.config.period === 'custom' ? form.config.dateFrom || null : null,
      dateTo: form.config.period === 'custom' ? form.config.dateTo || null : null,
      status: form.config.status || null,
      priority: form.config.priority || null,
      category: form.config.category.trim() || null,
      team: form.config.team.trim() || null,
      search: form.config.search.trim() || null,
      subject: form.config.subject.trim() || null,
      message: form.config.message.trim() || null,
    },
  };
  if (form.scheduleType === 'ONCE') {
    base.runAt = form.runAt ? new Date(form.runAt).toISOString() : null;
    return base;
  }
  base.recurrence = form.recurrence;
  if (form.recurrence === 'INTERVAL') {
    base.intervalMinutes = Number(form.intervalMinutes);
  } else {
    base.timeOfDay = form.timeOfDay;
    if (form.recurrence === 'WEEKLY') base.dayOfWeek = Number(form.dayOfWeek);
    if (form.recurrence === 'MONTHLY') base.dayOfMonth = Number(form.dayOfMonth);
  }
  return base;
}

// Champ d'adresses email sous forme de puces (Entrée, virgule ou point-virgule pour ajouter).
function EmailTagInput({ value, onChange, placeholder, disabled }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  function commit(raw) {
    const parts = String(raw || '')
      .split(/[\s,;]+/)
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    const invalid = parts.filter((addr) => !EMAIL_RE.test(addr));
    if (invalid.length > 0) {
      setError(`Adresse invalide : ${invalid.join(', ')}`);
      return;
    }
    setError('');
    onChange([...new Set([...(value || []), ...parts])]);
    setDraft('');
  }

  return (
    <div className="space-y-1">
      <div
        className={`flex flex-wrap items-center gap-1.5 min-h-[42px] px-2.5 py-1.5 rounded-xl bg-surface border border-outline-variant/60 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 transition-all ${
          disabled ? 'opacity-60' : ''
        }`}
      >
        {(value || []).map((email) => (
          <span
            key={email}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 text-xs font-medium"
          >
            {email}
            {!disabled && (
              <button
                type="button"
                aria-label={`Retirer ${email}`}
                onClick={() => onChange(value.filter((e) => e !== email))}
                className="hover:text-primary/70 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[13px] leading-none">close</span>
              </button>
            )}
          </span>
        ))}
        <input
          type="text"
          value={draft}
          disabled={disabled}
          placeholder={(value || []).length === 0 ? placeholder : 'Ajouter…'}
          onChange={(e) => { setDraft(e.target.value); if (error) setError(''); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
              e.preventDefault();
              commit(draft);
            } else if (e.key === 'Backspace' && !draft && (value || []).length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => { if (draft.trim()) commit(draft); }}
          className="flex-1 min-w-[160px] bg-transparent outline-none text-sm text-on-surface placeholder:text-on-surface-variant/50"
        />
      </div>
      {error && <p className="text-[11px] text-red-500">{error}</p>}
    </div>
  );
}

function Field({ label, hint, children, className = '' }) {
  return (
    <div className={`space-y-1 ${className}`}>
      <span className="block text-xs font-semibold text-on-surface">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-on-surface-variant leading-relaxed">{hint}</span>}
    </div>
  );
}

function StatusBadge({ status }) {
  const map = {
    success: { label: 'Succès', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20', icon: 'check_circle' },
    skipped: { label: 'Aucun ticket', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20', icon: 'info' },
    error: { label: 'Erreur', cls: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20', icon: 'error' },
  };
  const cfg = map[status] || { label: 'Jamais exécutée', cls: 'bg-surface-container text-on-surface-variant border-outline-variant/40', icon: 'schedule' };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-bold ${cfg.cls}`}>
      <span className="material-symbols-outlined text-[13px] leading-none">{cfg.icon}</span>
      {cfg.label}
    </span>
  );
}

export default function ScheduledTasksTab() {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(buildEmptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [preview, setPreview] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [historyTask, setHistoryTask] = useState(null);
  const [runs, setRuns] = useState([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const previewTimer = useRef(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/scheduled-tasks');
      setTasks(Array.isArray(data) ? data : []);
      setError('');
    } catch (err) {
      setError(err.response?.data?.error || 'Impossible de charger les tâches planifiées');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Aperçu des prochaines occurrences (debounce) quand la planification change.
  useEffect(() => {
    if (!modalOpen) return undefined;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(async () => {
      try {
        const payload = payloadFromForm(form);
        if (!payload.runAt && payload.scheduleType === 'ONCE') { setPreview([]); return; }
        if (payload.scheduleType === 'RECURRING' && payload.recurrence === 'INTERVAL' && !(payload.intervalMinutes >= 1)) {
          setPreview([]);
          return;
        }
        const safePayload = {
          ...payload,
          name: payload.name || 'Aperçu',
          config: {
            ...payload.config,
            recipients: payload.config.recipients.length > 0 ? payload.config.recipients : ['apercu@example.com'],
          },
        };
        const { data } = await api.post('/scheduled-tasks/preview', safePayload);
        setPreview(Array.isArray(data?.upcomingRuns) ? data.upcomingRuns : []);
      } catch {
        setPreview([]);
      }
    }, 350);
    return () => {
      if (previewTimer.current) clearTimeout(previewTimer.current);
    };
  }, [modalOpen, form]);

  function openCreate() {
    setEditing(null);
    setForm(buildEmptyForm());
    setFormError('');
    setPreview([]);
    setModalOpen(true);
  }

  function openEdit(task) {
    setEditing(task);
    setForm(formFromTask(task));
    setFormError('');
    setPreview([]);
    setModalOpen(true);
  }

  function updateForm(patch) {
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function updateConfig(patch) {
    setForm((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
  }

  async function handleSave() {
    setFormError('');
    const payload = payloadFromForm(form);
    if (!payload.name) { setFormError('Le nom de la tâche est requis'); return; }
    if (payload.config.recipients.length === 0) {
      setFormError('Ajoutez au moins un destinataire email');
      return;
    }
    if (payload.scheduleType === 'ONCE' && !payload.runAt) {
      setFormError('Choisissez la date et l\'heure d\'exécution');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await api.put(`/scheduled-tasks/${editing.id}`, payload);
        toast.success('Tâche planifiée mise à jour');
      } else {
        await api.post('/scheduled-tasks', payload);
        toast.success('Tâche planifiée créée');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Erreur lors de l\'enregistrement');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(task, nextValue) {
    setBusyId(task.id);
    try {
      const { data } = await api.patch(`/scheduled-tasks/${task.id}/toggle`, { isActive: nextValue });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, ...data } : t)));
      toast.success(nextValue ? 'Tâche réactivée' : 'Tâche désactivée');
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
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de l\'exécution');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/scheduled-tasks/${deleteTarget.id}`);
      toast.success('Tâche supprimée');
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la suppression');
    } finally {
      setDeleting(false);
    }
  }

  async function openHistory(task) {
    setHistoryTask(task);
    setRuns([]);
    setRunsLoading(true);
    try {
      const { data } = await api.get(`/scheduled-tasks/${task.id}/runs?limit=30`);
      setRuns(Array.isArray(data) ? data : []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Impossible de charger l\'historique');
    } finally {
      setRunsLoading(false);
    }
  }

  const stats = useMemo(() => {
    const active = tasks.filter((t) => t.isActive).length;
    const upcoming = tasks
      .filter((t) => t.isActive && t.nextRunAt)
      .sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt))[0] || null;
    const failed = tasks.filter((t) => t.lastStatus === 'error').length;
    return { total: tasks.length, active, upcoming, failed };
  }, [tasks]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-on-surface-variant">
        <span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span>
        Chargement des tâches planifiées…
      </div>
    );
  }

  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={{ visible: { transition: { staggerChildren: 0.04 } } }}
      className="space-y-lg"
    >
      {error && (
        <div className="p-md rounded-xl border border-red-500/20 bg-red-500/5 text-red-500 text-sm">{error}</div>
      )}

      {/* ── En-tête & indicateurs ─────────────────────────────────────────── */}
      <motion.div
        variants={itemVariants}
        className="rounded-2xl border border-outline-variant/30 bg-gradient-to-br from-primary/10 via-surface to-surface-container-low p-lg"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-xl bg-primary/15 border border-primary/25 text-primary shrink-0">
              <span className="material-symbols-outlined text-xl">send_time_extension</span>
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-on-surface">Envois automatiques d'extractions</h3>
              <p className="text-xs text-on-surface-variant mt-1 leading-relaxed max-w-2xl">
                Programmez l'envoi d'un export de tickets (XLSX ou CSV) à une ou plusieurs adresses,
                à une date précise ou de façon récurrente. Le fichier est généré au moment de
                l'exécution avec les filtres choisis.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openCreate}
            className="btn-primary flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold whitespace-nowrap cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
            Nouvelle tâche
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-lg">
          <div className="rounded-xl border border-outline-variant/30 bg-surface/70 p-3">
            <p className="text-[22px] font-extrabold leading-none tabular-nums text-on-surface">{stats.total}</p>
            <p className="text-[11px] font-semibold text-on-surface-variant mt-1">Tâches configurées</p>
          </div>
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3">
            <p className="text-[22px] font-extrabold leading-none tabular-nums text-emerald-600 dark:text-emerald-400">{stats.active}</p>
            <p className="text-[11px] font-semibold text-emerald-700/80 dark:text-emerald-400/80 mt-1">Actives</p>
          </div>
          <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 min-w-0">
            <p className="text-[13px] font-bold text-primary truncate">
              {stats.upcoming ? formatDateTime(stats.upcoming.nextRunAt, stats.upcoming.timezone) : 'Aucune'}
            </p>
            <p className="text-[11px] font-semibold text-on-surface-variant mt-1 truncate">
              {stats.upcoming ? `Prochain envoi · ${stats.upcoming.name}` : 'Prochaine exécution'}
            </p>
          </div>
          <div className={`rounded-xl border p-3 ${stats.failed > 0 ? 'border-red-500/25 bg-red-500/5' : 'border-outline-variant/30 bg-surface/70'}`}>
            <p className={`text-[22px] font-extrabold leading-none tabular-nums ${stats.failed > 0 ? 'text-red-600 dark:text-red-400' : 'text-on-surface'}`}>{stats.failed}</p>
            <p className="text-[11px] font-semibold text-on-surface-variant mt-1">En erreur au dernier envoi</p>
          </div>
        </div>
      </motion.div>

      {/* ── Liste des tâches ──────────────────────────────────────────────── */}
      {tasks.length === 0 ? (
        <motion.div
          variants={itemVariants}
          className="rounded-2xl border border-dashed border-outline-variant/50 bg-surface-container-low/40 p-10 text-center"
        >
          <div className="mx-auto w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-3">
            <span className="material-symbols-outlined text-2xl">event_repeat</span>
          </div>
          <p className="text-sm font-bold text-on-surface">Aucune tâche planifiée</p>
          <p className="text-xs text-on-surface-variant mt-1 max-w-md mx-auto">
            Créez votre première tâche pour recevoir par email la liste des tickets, par exemple
            chaque lundi matin ou tous les jours à 18:00.
          </p>
          <button
            type="button"
            onClick={openCreate}
            className="btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold mt-4 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
            Créer une tâche
          </button>
        </motion.div>
      ) : (
        <div className="space-y-3">
          <AnimatePresence initial={false}>
            {tasks.map((task) => {
              const chips = describeFilters(task.config);
              const busy = busyId === task.id;
              return (
                <motion.div
                  key={task.id}
                  variants={itemVariants}
                  layout
                  exit={{ opacity: 0, height: 0, marginBottom: 0 }}
                  className={`bento-card p-lg border transition-colors ${
                    task.isActive ? 'border-outline-variant/30' : 'border-outline-variant/20 opacity-75'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className={`p-2 rounded-xl border shrink-0 ${
                        task.isActive
                          ? 'bg-primary/10 border-primary/20 text-primary'
                          : 'bg-surface-container border-outline-variant/40 text-on-surface-variant'
                      }`}>
                        <span className="material-symbols-outlined text-xl">mail</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-bold text-on-surface truncate">{task.name}</h4>
                          <span className="px-2 py-0.5 rounded-full bg-surface-container border border-outline-variant/40 text-[10px] font-bold text-on-surface-variant uppercase tracking-wide">
                            Extraction de tickets · {String(task.config?.format || 'xlsx').toUpperCase()}
                          </span>
                          <StatusBadge status={task.lastStatus} />
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-on-surface-variant">
                          <span className="inline-flex items-center gap-1">
                            <span className="material-symbols-outlined text-[14px]">schedule</span>
                            {describeSchedule(task)}
                            {task.scheduleType === 'RECURRING' && task.timezone ? ` (${task.timezone})` : ''}
                          </span>
                          {task.isActive && task.nextRunAt && (
                            <span className="inline-flex items-center gap-1 text-primary font-semibold">
                              <span className="material-symbols-outlined text-[14px]">notifications_active</span>
                              Prochain envoi : {formatDateTime(task.nextRunAt, task.timezone)}
                              <span className="text-on-surface-variant font-normal">({formatRelative(task.nextRunAt)})</span>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <span className="text-[11px] text-on-surface-variant">À :</span>
                          {(task.config?.recipients || []).map((email) => (
                            <span key={email} className="px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 text-[11px] font-medium">
                              {email}
                            </span>
                          ))}
                          {(task.config?.cc || []).length > 0 && (
                            <span className="text-[11px] text-on-surface-variant">· CC : {(task.config.cc || []).join(', ')}</span>
                          )}
                        </div>

                        {chips.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            <span className="material-symbols-outlined text-[14px] text-on-surface-variant">filter_alt</span>
                            {chips.map((chip) => (
                              <span key={chip} className="px-2 py-0.5 rounded-lg bg-surface-container border border-outline-variant/30 text-[11px] text-on-surface-variant">
                                {chip}
                              </span>
                            ))}
                          </div>
                        )}

                        {task.lastRunAt && (
                          <p className="text-[11px] text-on-surface-variant mt-2">
                            Dernière exécution : {formatDateTime(task.lastRunAt, task.timezone)}
                            {typeof task.runCount === 'number' ? ` · ${task.runCount} exécution${task.runCount > 1 ? 's' : ''}` : ''}
                            {task.lastError ? ` · ${task.lastError}` : ''}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                      <div className="flex items-center gap-2 mr-1">
                        <Toggle
                          checked={!!task.isActive}
                          onChange={(v) => handleToggle(task, v)}
                          disabled={busy}
                          label={task.isActive ? 'Désactiver la tâche' : 'Activer la tâche'}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRunNow(task)}
                        disabled={busy}
                        title="Exécuter et envoyer maintenant"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-outline-variant bg-surface text-xs font-semibold text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        <span className={`material-symbols-outlined text-[16px] ${busy ? 'animate-spin' : ''}`}>
                          {busy ? 'progress_activity' : 'send'}
                        </span>
                        Envoyer maintenant
                      </button>
                      <button
                        type="button"
                        onClick={() => openHistory(task)}
                        title="Historique des exécutions"
                        className="p-2 rounded-xl border border-outline-variant bg-surface text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[17px]">history</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(task)}
                        title="Modifier"
                        className="p-2 rounded-xl border border-outline-variant bg-surface text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[17px]">edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(task)}
                        title="Supprimer"
                        className="p-2 rounded-xl border border-outline-variant bg-surface text-on-surface-variant hover:text-red-500 hover:border-red-500/30 hover:bg-red-500/5 transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[17px]">delete</span>
                      </button>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      {/* ── Modale de création / édition ──────────────────────────────────── */}
      <SectionModal
        open={modalOpen}
        onClose={() => { if (!saving) setModalOpen(false); }}
        title={editing ? 'Modifier la tâche planifiée' : 'Nouvelle tâche planifiée'}
        description="Extraction de tickets envoyée par email, à une date précise ou de façon récurrente."
        icon="event_repeat"
      >
        <motion.div variants={itemVariants} className="space-y-lg">
          {formError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold flex items-start gap-2">
              <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
              <span>{formError}</span>
            </div>
          )}

          {/* Identité */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Field label="Nom de la tâche" className="md:col-span-2">
              <input
                type="text"
                value={form.name}
                onChange={(e) => updateForm({ name: e.target.value })}
                placeholder="Ex. Récap hebdomadaire des tickets ouverts"
                maxLength={200}
                className={`${inputClass} w-full`}
              />
            </Field>
            <div className="space-y-1">
              <span className="text-xs font-semibold text-on-surface">Statut</span>
              <div className="flex items-center gap-3 h-[42px] px-3 rounded-xl bg-surface border border-outline-variant/60">
                <Toggle
                  checked={form.isActive}
                  onChange={(v) => updateForm({ isActive: v })}
                  label="Tâche active"
                />
                <span className="text-xs font-medium text-on-surface-variant">
                  {form.isActive ? 'Active' : 'Désactivée'}
                </span>
              </div>
            </div>
          </div>

          {/* Planification */}
          <div className="rounded-2xl border border-outline-variant/30 bg-surface-container-low/40 p-lg space-y-md">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-lg">schedule</span>
              <h4 className="text-sm font-bold text-on-surface">Planification</h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => updateForm({ scheduleType: 'RECURRING' })}
                className={`flex items-center gap-3 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  form.scheduleType === 'RECURRING'
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
                    : 'border-outline-variant/50 bg-surface hover:border-outline-variant'
                }`}
              >
                <span className={`material-symbols-outlined text-xl ${form.scheduleType === 'RECURRING' ? 'text-primary' : 'text-on-surface-variant'}`}>event_repeat</span>
                <span>
                  <span className="block text-xs font-bold text-on-surface">Récurrente</span>
                  <span className="block text-[11px] text-on-surface-variant">Toutes les X minutes, chaque jour, semaine ou mois</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => updateForm({ scheduleType: 'ONCE' })}
                className={`flex items-center gap-3 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  form.scheduleType === 'ONCE'
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
                    : 'border-outline-variant/50 bg-surface hover:border-outline-variant'
                }`}
              >
                <span className={`material-symbols-outlined text-xl ${form.scheduleType === 'ONCE' ? 'text-primary' : 'text-on-surface-variant'}`}>event</span>
                <span>
                  <span className="block text-xs font-bold text-on-surface">Ponctuelle</span>
                  <span className="block text-[11px] text-on-surface-variant">Une seule fois à une date et une heure précises</span>
                </span>
              </button>
            </div>

            {form.scheduleType === 'ONCE' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field
                  label="Date et heure d'exécution"
                  hint="Heure locale de votre navigateur. La tâche se désactive automatiquement après l'envoi."
                >
                  <input
                    type="datetime-local"
                    value={form.runAt}
                    onChange={(e) => updateForm({ runAt: e.target.value })}
                    className={`${inputClass} w-full`}
                  />
                </Field>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <Field label="Récurrence">
                    <select
                      value={form.recurrence}
                      onChange={(e) => updateForm({ recurrence: e.target.value })}
                      className={`${inputClass} w-full`}
                    >
                      {RECURRENCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </Field>

                  {form.recurrence === 'INTERVAL' && (
                    <Field label="Intervalle (minutes)" hint="Minimum 1 minute.">
                      <input
                        type="number"
                        min={1}
                        max={525600}
                        value={form.intervalMinutes}
                        onChange={(e) => updateForm({ intervalMinutes: Math.max(1, Number(e.target.value) || 1) })}
                        className={`${inputClass} w-full`}
                      />
                    </Field>
                  )}

                  {form.recurrence !== 'INTERVAL' && (
                    <Field label="Heure d'envoi">
                      <input
                        type="time"
                        value={form.timeOfDay}
                        onChange={(e) => updateForm({ timeOfDay: e.target.value })}
                        className={`${inputClass} w-full`}
                      />
                    </Field>
                  )}

                  {form.recurrence === 'WEEKLY' && (
                    <Field label="Jour de la semaine">
                      <select
                        value={form.dayOfWeek}
                        onChange={(e) => updateForm({ dayOfWeek: Number(e.target.value) })}
                        className={`${inputClass} w-full`}
                      >
                        {WEEKDAYS.map((d) => (
                          <option key={d.value} value={d.value}>{d.label}</option>
                        ))}
                      </select>
                    </Field>
                  )}

                  {form.recurrence === 'MONTHLY' && (
                    <Field label="Jour du mois" hint="Si le mois est plus court, le dernier jour est utilisé.">
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={form.dayOfMonth}
                        onChange={(e) => updateForm({ dayOfMonth: Math.max(1, Math.min(31, Number(e.target.value) || 1)) })}
                        className={`${inputClass} w-full`}
                      />
                    </Field>
                  )}

                  <Field label="Fuseau horaire">
                    <select
                      value={form.timezone}
                      onChange={(e) => updateForm({ timezone: e.target.value })}
                      className={`${inputClass} w-full`}
                    >
                      {[...new Set([form.timezone, ...TIMEZONES])].filter(Boolean).map((tz) => (
                        <option key={tz} value={tz}>{tz}</option>
                      ))}
                    </select>
                  </Field>
                </div>

                {preview.length > 0 && (
                  <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
                    <p className="text-[11px] font-bold text-primary uppercase tracking-wide mb-1.5">Prochaines exécutions</p>
                    <div className="flex flex-wrap gap-1.5">
                      {preview.slice(0, 5).map((iso) => (
                        <span key={iso} className="px-2 py-1 rounded-lg bg-surface border border-outline-variant/30 text-[11px] font-medium text-on-surface">
                          {formatDateTime(iso, form.timezone)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Destinataires */}
          <div className="rounded-2xl border border-outline-variant/30 bg-surface-container-low/40 p-lg space-y-md">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-lg">forward_to_inbox</span>
              <h4 className="text-sm font-bold text-on-surface">Destinataires & format</h4>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Field label="Destinataires (obligatoire)" hint="Ils recevront l'email avec l'extraction en pièce jointe.">
                <EmailTagInput
                  value={form.config.recipients}
                  onChange={(v) => updateConfig({ recipients: v })}
                  placeholder="prenom.nom@entreprise.ci"
                  disabled={saving}
                />
              </Field>
              <Field label="Copie (CC)" hint="Optionnel. Les destinataires principaux sont automatiquement exclus du CC.">
                <EmailTagInput
                  value={form.config.cc}
                  onChange={(v) => updateConfig({ cc: v })}
                  placeholder="adresses en copie…"
                  disabled={saving}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="Format du fichier">
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { value: 'xlsx', label: 'Excel', icon: 'table_view' },
                    { value: 'csv', label: 'CSV', icon: 'description' },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => updateConfig({ format: opt.value })}
                      className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                        form.config.format === opt.value
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-outline-variant/50 bg-surface text-on-surface-variant hover:border-outline-variant'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]">{opt.icon}</span>
                      {opt.label}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Objet de l'email" hint="Variables : {count}, {date}, {filters}">
                <input
                  type="text"
                  value={form.config.subject}
                  onChange={(e) => updateConfig({ subject: e.target.value })}
                  placeholder="Rapport de tickets — {count} ticket(s) — {date}"
                  maxLength={200}
                  className={`${inputClass} w-full`}
                />
              </Field>
              <Field label="Message d'accompagnement">
                <textarea
                  value={form.config.message}
                  onChange={(e) => updateConfig({ message: e.target.value })}
                  rows={3}
                  placeholder="Bonjour, voici l'extraction des tickets demandée."
                  maxLength={2000}
                  className={`${inputClass} w-full resize-none`}
                />
              </Field>
            </div>
          </div>

          {/* Filtres */}
          <div className="rounded-2xl border border-outline-variant/30 bg-surface-container-low/40 p-lg space-y-md">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-lg">filter_alt</span>
              <h4 className="text-sm font-bold text-on-surface">Filtres des tickets à extraire</h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <Field label="Période">
                <select
                  value={form.config.period}
                  onChange={(e) => updateConfig({ period: e.target.value })}
                  className={`${inputClass} w-full`}
                >
                  {PERIODS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </Field>
              {form.config.period === 'custom' && (
                <>
                  <Field label="Date de début">
                    <input
                      type="date"
                      value={form.config.dateFrom}
                      onChange={(e) => updateConfig({ dateFrom: e.target.value })}
                      className={`${inputClass} w-full`}
                    />
                  </Field>
                  <Field label="Date de fin">
                    <input
                      type="date"
                      value={form.config.dateTo}
                      onChange={(e) => updateConfig({ dateTo: e.target.value })}
                      className={`${inputClass} w-full`}
                    />
                  </Field>
                </>
              )}
              <Field label="Statut">
                <select
                  value={form.config.status}
                  onChange={(e) => updateConfig({ status: e.target.value })}
                  className={`${inputClass} w-full`}
                >
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Priorité">
                <select
                  value={form.config.priority}
                  onChange={(e) => updateConfig({ priority: e.target.value })}
                  className={`${inputClass} w-full`}
                >
                  {PRIORITY_OPTIONS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Catégorie">
                <input
                  type="text"
                  value={form.config.category}
                  onChange={(e) => updateConfig({ category: e.target.value })}
                  placeholder="Ex. Matériel"
                  maxLength={200}
                  className={`${inputClass} w-full`}
                />
              </Field>
              <Field label="Équipe" hint="Nom exact ou partiel de l'équipe.">
                <input
                  type="text"
                  value={form.config.team}
                  onChange={(e) => updateConfig({ team: e.target.value })}
                  placeholder="Ex. Système"
                  maxLength={200}
                  className={`${inputClass} w-full`}
                />
              </Field>
              <Field label="Mot-clé">
                <input
                  type="text"
                  value={form.config.search}
                  onChange={(e) => updateConfig({ search: e.target.value })}
                  placeholder="Recherche dans titre / contenu"
                  maxLength={200}
                  className={`${inputClass} w-full`}
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              disabled={saving}
              className="px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface text-sm font-semibold hover:bg-surface-container-low transition-colors disabled:opacity-50 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn-primary inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold disabled:opacity-50 cursor-pointer"
            >
              <span className={`material-symbols-outlined text-[18px] ${saving ? 'animate-spin' : ''}`}>
                {saving ? 'progress_activity' : 'save'}
              </span>
              {editing ? 'Enregistrer les modifications' : 'Créer la tâche'}
            </button>
          </div>
        </motion.div>
      </SectionModal>

      {/* ── Modale d'historique ──────────────────────────────────────────── */}
      <SectionModal
        open={!!historyTask}
        onClose={() => setHistoryTask(null)}
        title={historyTask ? `Historique — ${historyTask.name}` : 'Historique'}
        description="Les 30 dernières exécutions de cette tâche (conservées 90 jours)."
        icon="history"
      >
        <div className="space-y-2">
          {runsLoading && (
            <p className="text-sm text-on-surface-variant flex items-center gap-2">
              <span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span>
              Chargement de l'historique…
            </p>
          )}
          {!runsLoading && runs.length === 0 && (
            <p className="text-sm text-on-surface-variant text-center py-8">Aucune exécution enregistrée pour le moment.</p>
          )}
          {!runsLoading && runs.map((run) => (
            <div key={run.id} className="flex items-start justify-between gap-3 p-3 rounded-xl border border-outline-variant/30 bg-surface">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={run.status === 'RUNNING' ? 'success' : run.status} />
                  <span className="text-xs font-semibold text-on-surface">{formatDateTime(run.startedAt, historyTask?.timezone)}</span>
                  <span className="text-[11px] text-on-surface-variant">
                    {run.triggeredBy === 'MANUAL' ? 'Manuel' : 'Planifié'}
                  </span>
                  {run.ticketCount != null && (
                    <span className="text-[11px] text-on-surface-variant">· {run.ticketCount} ticket(s)</span>
                  )}
                </div>
                {run.message && (
                  <p className="text-xs text-on-surface-variant mt-1 break-words">{run.message}</p>
                )}
              </div>
              <span className="text-[11px] text-on-surface-variant whitespace-nowrap">
                {run.finishedAt ? formatRelative(run.finishedAt) : 'en cours'}
              </span>
            </div>
          ))}
        </div>
      </SectionModal>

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
    </motion.div>
  );
}
