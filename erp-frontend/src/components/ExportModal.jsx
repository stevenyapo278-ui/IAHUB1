import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import {
  X, FileSpreadsheet, FileCode2, FileText, Download,
  Check, Filter, Columns3, SlidersHorizontal,
  CalendarClock, ListChecks, Send, Mail,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import { hasPermission } from '../utils/permissions';
import ExportScheduleTab from './scheduledTasks/ExportScheduleTab';
import ScheduledTasksList from './scheduledTasks/ScheduledTasksList';
import {
  buildConfigFromExport,
  buildTaskPayload,
  defaultDateMode,
  emptyScheduleForm,
  scheduleFormFromTask,
  DYNAMIC_PERIOD_VALUES,
} from './scheduledTasks/helpers';

const FORMATS = [
  { id: 'xlsx', label: 'Excel', ext: '.xlsx', icon: FileSpreadsheet, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10', ring: 'ring-emerald-500/40', desc: 'Tableur complet', tile: 'from-emerald-500/10 to-transparent' },
  { id: 'csv', label: 'CSV', ext: '.csv', icon: FileSpreadsheet, color: 'text-teal-600 dark:text-teal-400', bg: 'bg-teal-500/10', ring: 'ring-teal-500/40', desc: 'Séparateur point-virgule', tile: 'from-teal-500/10 to-transparent' },
  { id: 'json', label: 'JSON', ext: '.json', icon: FileCode2, color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-500/10', ring: 'ring-blue-500/40', desc: 'Données brutes structurées', tile: 'from-blue-500/10 to-transparent' },
  { id: 'pdf', label: 'PDF', ext: '.pdf', icon: FileText, color: 'text-rose-600 dark:text-rose-400', bg: 'bg-rose-500/10', ring: 'ring-rose-500/40', desc: 'Rapport formaté', tile: 'from-rose-500/10 to-transparent' },
];

const ALL_COLUMNS = [
  { key: 'numero', label: 'N° ticket' },
  { key: 'title', label: 'Titre' },
  { key: 'status', label: 'Statut' },
  { key: 'priority', label: 'Priorité' },
  { key: 'category', label: 'Catégorie' },
  { key: 'assignedTo', label: 'Assigné à' },
  { key: 'team', label: 'Équipe' },
  { key: 'requester', label: 'Demandeur' },
  { key: 'location', label: 'Lieu' },
  { key: 'observers', label: 'Observateurs' },
  { key: 'source', label: 'Source' },
  { key: 'createdAt', label: 'Date ouverture' },
  { key: 'updatedAt', label: 'Dernière MAJ' },
  { key: 'solvedAt', label: 'Date résolution' },
  { key: 'closedAt', label: 'Date fermeture' },
  { key: 'description', label: 'Description' },
  { key: 'description_courte', label: 'Description courte' },
  { key: 'suivis', label: 'Tous les suivis (échanges)' },
  { key: 'dernier_mail', label: 'Dernier mail' },
  { key: 'deuxieme_mail', label: '2ème mail' },
  { key: 'troisieme_mail', label: '3ème mail' },
  { key: 'quatrieme_mail', label: '4ème mail' },
];

const FILTER_LABELS = {
  status: 'Statut',
  priority: 'Priorité',
  category: 'Catégorie',
  teamId: 'Équipe',
  assignedToId: 'Assigné à',
  source: 'Source',
  origin: 'Origine',
  approvalStatus: 'Approbation IA',
  aiProcessed: 'Traité par IA',
  closeSuggested: 'Fermeture suggérée',
  mine: 'Mes tickets',
  dateFrom: 'Date début',
  dateTo: 'Date fin',
};

const DEFAULT_COLUMNS = [
  'numero', 'title', 'status', 'priority', 'assignedTo', 'requester',
  'createdAt', 'updatedAt', 'description', 'description_courte',
];

export default function ExportModal({ open, onClose, onExport, filters = {}, searchQuery = '', totalFiltered = 0 }) {
  const { user } = useAuth();
  const canSchedule = hasPermission(user, 'automation.manage') || hasPermission(user, 'tickets.manage');

  const [format, setFormat] = useState('xlsx');
  const [scope, setScope] = useState('filtered'); // 'filtered' | 'all'
  const [selectedCols, setSelectedCols] = useState(() => new Set(DEFAULT_COLUMNS));
  const [exporting, setExporting] = useState(false);
  const [activeTab, setActiveTab] = useState('export'); // 'export' | 'schedule' | 'tasks'

  // ── Tâches planifiées (onglets « Programmer » et « Tâches planifiées ») ──
  const [tasks, setTasks] = useState([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [scheduleForm, setScheduleForm] = useState(() => emptyScheduleForm('xlsx'));
  const [schedulePreview, setSchedulePreview] = useState([]);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const scheduleDateModeTouchedRef = useRef(false);

  const activeFilters = useMemo(() => {
    const entries = [];
    for (const [key, label] of Object.entries(FILTER_LABELS)) {
      const v = filters[key];
      if (v !== undefined && v !== '' && v !== null) {
        entries.push({ key, label, value: Array.isArray(v) ? v.join(', ') : String(v) });
      }
    }
    if (searchQuery) entries.push({ key: 'search', label: 'Recherche', value: `"${searchQuery}"` });
    return entries;
  }, [filters, searchQuery]);

  const hasActiveFilters = activeFilters.length > 0;

  const loadTasks = useCallback(async () => {
    if (!canSchedule) return;
    setTasksLoading(true);
    try {
      const { data } = await api.get('/scheduled-tasks');
      setTasks(Array.isArray(data) ? data : []);
    } catch {
      // silencieux : l'onglet affichera une liste vide
    } finally {
      setTasksLoading(false);
    }
  }, [canSchedule]);

  // La configuration d'extraction de la vue Tickets courante, puis celle d'une tâche
  // en édition (filtres figés enregistrés dans la tâche).
  const viewConfig = useMemo(() => buildConfigFromExport({
    format,
    scope,
    selectedCols,
    filters,
    searchQuery,
  }), [format, scope, selectedCols, filters, searchQuery]);
  const baseConfig = useMemo(
    () => (editingTask ? (editingTask.config || {}) : viewConfig),
    [editingTask, viewConfig]
  );

  // Réinitialise l'onglet à chaque ouverture et charge les tâches.
  useEffect(() => {
    if (!open) return;
    setActiveTab('export');
    setEditingTask(null);
    setScheduleForm(emptyScheduleForm('xlsx'));
    scheduleDateModeTouchedRef.current = false;
    setScheduleError('');
    setSchedulePreview([]);
    if (canSchedule) loadTasks();
  }, [open, canSchedule, loadTasks]);

  // Aperçu des prochaines exécutions (debounce) quand le formulaire de planification change.
  useEffect(() => {
    if (!open || activeTab !== 'schedule' || !canSchedule) return undefined;
    const timer = setTimeout(async () => {
      try {
        const payload = buildTaskPayload(scheduleForm, baseConfig);
        if (payload.scheduleType === 'ONCE' && !payload.runAt) { setSchedulePreview([]); return; }
        if (payload.scheduleType === 'RECURRING' && payload.recurrence === 'INTERVAL' && !(payload.intervalMinutes >= 1)) {
          setSchedulePreview([]);
          return;
        }
        const safePayload = {
          ...payload,
          name: payload.name || 'Aperçu',
          config: {
            ...payload.config,
            recipients: payload.config.recipients?.length > 0 ? payload.config.recipients : ['apercu@example.com'],
          },
        };
        const { data } = await api.post('/scheduled-tasks/preview', safePayload);
        setSchedulePreview(Array.isArray(data?.upcomingRuns) ? data.upcomingRuns : []);
      } catch {
        setSchedulePreview([]);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [open, activeTab, canSchedule, scheduleForm, baseConfig]);

  function toggleCol(key) {
    setSelectedCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAllCols() {
    if (selectedCols.size === ALL_COLUMNS.length) setSelectedCols(new Set());
    else setSelectedCols(new Set(ALL_COLUMNS.map((c) => c.key)));
  }

  async function handleExport() {
    setExporting(true);
    try {
      await onExport({ format, scope, columns: [...selectedCols] });
      onClose();
    } finally {
      setExporting(false);
    }
  }

  function handleTabChange(next) {
    if (next === 'schedule' && !editingTask) {
      // Aligne le format et la période sur la vue courante, sauf si une période
      // dynamique a déjà été choisie par l'utilisateur.
      setScheduleForm((prev) => ({
        ...prev,
        format: format === 'csv' ? 'csv' : 'xlsx',
        dateMode: !scheduleDateModeTouchedRef.current
          && !DYNAMIC_PERIOD_VALUES.includes(prev.dateMode)
          ? defaultDateMode(baseConfig)
          : prev.dateMode,
      }));
    }
    setScheduleError('');
    setActiveTab(next);
  }

  function handleNewTask() {
    setEditingTask(null);
    scheduleDateModeTouchedRef.current = false;
    setScheduleForm(emptyScheduleForm(format === 'csv' ? 'csv' : 'xlsx', viewConfig));
    setScheduleError('');
    setSchedulePreview([]);
    setActiveTab('schedule');
  }

  function handleEditTask(task) {
    setEditingTask(task);
    scheduleDateModeTouchedRef.current = true;
    setScheduleForm(scheduleFormFromTask(task));
    setScheduleError('');
    setSchedulePreview([]);
    setActiveTab('schedule');
  }

  function handleCancelEdit() {
    setEditingTask(null);
    scheduleDateModeTouchedRef.current = false;
    setScheduleForm(emptyScheduleForm(format === 'csv' ? 'csv' : 'xlsx', viewConfig));
    setScheduleError('');
    setSchedulePreview([]);
  }

  async function handleSaveSchedule() {
    setScheduleError('');
    const payload = buildTaskPayload(scheduleForm, baseConfig);
    if (!payload.name) { setScheduleError('Donnez un nom à la tâche pour la retrouver facilement.'); return; }
    if (!Array.isArray(payload.config.recipients) || payload.config.recipients.length === 0) {
      setScheduleError('Ajoutez au moins un destinataire email.'); return;
    }
    if (payload.scheduleType === 'ONCE' && !payload.runAt) {
      setScheduleError('Choisissez la date et l\'heure d\'exécution.'); return;
    }
    setScheduleSaving(true);
    try {
      if (editingTask) {
        await api.put(`/scheduled-tasks/${editingTask.id}`, payload);
        toast.success('Tâche planifiée mise à jour');
      } else {
        await api.post('/scheduled-tasks', payload);
        toast.success('Envoi programmé');
      }
      setEditingTask(null);
      setScheduleForm(emptyScheduleForm(format === 'csv' ? 'csv' : 'xlsx'));
      await loadTasks();
      setActiveTab('tasks');
    } catch (err) {
      setScheduleError(err.response?.data?.error || 'Erreur lors de l\'enregistrement de la tâche');
    } finally {
      setScheduleSaving(false);
    }
  }

  const currentFormat = FORMATS.find((f) => f.id === format);
  const visibleTabs = [
    { id: 'export', label: 'Exporter maintenant', icon: Download },
    ...(canSchedule ? [
      { id: 'schedule', label: editingTask ? 'Modifier l\'envoi' : 'Programmer un envoi', icon: CalendarClock },
      { id: 'tasks', label: 'Tâches planifiées', icon: ListChecks, count: tasks.length },
    ] : []),
  ];

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-5">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={exporting || scheduleSaving ? undefined : onClose}
            className="fixed inset-0 bg-black/65 backdrop-blur-sm"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 20 }}
            transition={{ type: 'spring', duration: 0.4, bounce: 0.12 }}
            className="relative bg-surface rounded-3xl shadow-2xl border border-border/50 w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden"
          >
            {/* ── En-tête ─────────────────────────────────────────────────── */}
            <div className="relative border-b border-border/50 shrink-0 overflow-hidden">
              <div className="pointer-events-none absolute -top-24 -right-16 w-72 h-72 rounded-full bg-primary/10 blur-3xl" />
              <div className="pointer-events-none absolute -bottom-24 left-1/3 w-56 h-56 rounded-full bg-blue-500/5 blur-3xl" />

              <div className="relative flex items-start justify-between gap-4 px-6 sm:px-8 pt-6 pb-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
                    <Download className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">Exporter les tickets</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {totalFiltered.toLocaleString('fr-FR')} ticket{totalFiltered > 1 ? 's' : ''} dans la sélection
                      <span className="mx-1.5 opacity-40">·</span>
                      Téléchargez ou programmez l'envoi par email
                    </p>
                  </div>
                </div>
                <button
                  onClick={onClose}
                  disabled={exporting || scheduleSaving}
                  aria-label="Fermer"
                  className="w-9 h-9 rounded-xl flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container-low transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <X className="w-4.5 h-4.5" />
                </button>
              </div>

              {/* Onglets */}
              <div className="relative px-6 sm:px-8 pb-4">
                <div className="inline-flex items-center gap-1 p-1 rounded-2xl bg-surface-container border border-border/50 max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {visibleTabs.map((tab) => {
                    const active = activeTab === tab.id;
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => handleTabChange(tab.id)}
                        disabled={exporting || scheduleSaving}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                          active
                            ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/20'
                            : 'text-muted-foreground hover:text-foreground hover:bg-surface-container-low'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        {tab.label}
                        {typeof tab.count === 'number' && (
                          <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                            active ? 'bg-white/20 text-primary-foreground' : 'bg-surface-container-low text-muted-foreground'
                          }`}>
                            {tab.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* ── Corps ───────────────────────────────────────────────────── */}
            <div className="flex-1 overflow-y-auto px-6 sm:px-8 py-6">
              {activeTab === 'export' && (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="grid grid-cols-1 lg:grid-cols-12 gap-6"
                >
                  {/* Colonne gauche : format, périmètre, filtres */}
                  <div className="lg:col-span-7 space-y-6">
                    <section>
                      <div className="flex items-center gap-2 mb-3">
                        <span className="material-symbols-outlined text-primary text-[18px]">description</span>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Format du fichier</h3>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        {FORMATS.map((f) => {
                          const active = format === f.id;
                          return (
                            <motion.button
                              key={f.id}
                              type="button"
                              whileHover={{ y: -2 }}
                              whileTap={{ scale: 0.98 }}
                              onClick={() => setFormat(f.id)}
                              className={`relative flex flex-col items-start gap-2 p-3.5 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                                active
                                  ? `border-transparent bg-gradient-to-br ${f.tile} ${f.bg} ring-2 ${f.ring} shadow-sm`
                                  : 'border-border/40 bg-surface-container-low/50 hover:border-border hover:bg-surface-container-low'
                              }`}
                            >
                              {active && (
                                <span className="absolute top-2 right-2 w-4.5 h-4.5 rounded-full bg-primary text-primary-foreground flex items-center justify-center">
                                  <Check className="w-2.5 h-2.5" strokeWidth={3.5} />
                                </span>
                              )}
                              <span className={`w-9 h-9 rounded-xl flex items-center justify-center ${active ? f.bg : 'bg-surface-container'} ${active ? f.color : 'text-muted-foreground'}`}>
                                <f.icon className="w-4.5 h-4.5" />
                              </span>
                              <span className="min-w-0">
                                <span className={`block text-xs font-bold ${active ? 'text-foreground' : 'text-muted-foreground'}`}>
                                  {f.label}
                                  <span className="ml-1 text-[10px] font-medium opacity-60">{f.ext}</span>
                                </span>
                                <span className="block text-[10px] text-muted-foreground/80 mt-0.5 leading-snug">{f.desc}</span>
                              </span>
                            </motion.button>
                          );
                        })}
                      </div>
                    </section>

                    <section>
                      <div className="flex items-center gap-2 mb-3">
                        <span className="material-symbols-outlined text-primary text-[18px]">filter_alt</span>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Données à exporter</h3>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => setScope('filtered')}
                          className={`flex items-center gap-3 p-4 rounded-2xl border-2 transition-all text-left cursor-pointer ${
                            scope === 'filtered'
                              ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20'
                              : 'border-border/40 bg-surface-container-low/50 hover:border-border'
                          }`}
                        >
                          <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                            scope === 'filtered' ? 'bg-primary/10 text-primary' : 'bg-surface-container text-muted-foreground'
                          }`}>
                            <SlidersHorizontal className="w-4.5 h-4.5" />
                          </span>
                          <span className="min-w-0">
                            <span className={`block text-xs font-bold ${scope === 'filtered' ? 'text-foreground' : 'text-muted-foreground'}`}>
                              Filtres actuels
                            </span>
                            <span className="block text-[11px] text-muted-foreground mt-0.5">
                              {totalFiltered.toLocaleString('fr-FR')} ticket{totalFiltered > 1 ? 's' : ''} correspondant{totalFiltered > 1 ? 's' : ''}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setScope('all')}
                          className={`flex items-center gap-3 p-4 rounded-2xl border-2 transition-all text-left cursor-pointer ${
                            scope === 'all'
                              ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20'
                              : 'border-border/40 bg-surface-container-low/50 hover:border-border'
                          }`}
                        >
                          <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                            scope === 'all' ? 'bg-primary/10 text-primary' : 'bg-surface-container text-muted-foreground'
                          }`}>
                            <Download className="w-4.5 h-4.5" />
                          </span>
                          <span className="min-w-0">
                            <span className={`block text-xs font-bold ${scope === 'all' ? 'text-foreground' : 'text-muted-foreground'}`}>
                              Tout exporter
                            </span>
                            <span className="block text-[11px] text-muted-foreground mt-0.5">
                              Ignore les filtres de la vue
                            </span>
                          </span>
                        </button>
                      </div>
                    </section>

                    {scope === 'filtered' && hasActiveFilters && (
                      <section className="rounded-2xl border border-border/50 bg-surface-container-low/40 p-4">
                        <div className="flex items-center gap-2 mb-2.5">
                          <Filter className="w-3.5 h-3.5 text-primary" />
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Filtres actifs ({activeFilters.length})
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {activeFilters.map((f) => (
                            <span
                              key={f.key}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20 text-[11px] font-semibold"
                            >
                              <span className="opacity-70">{f.label} :</span>
                              {f.value}
                            </span>
                          ))}
                        </div>
                      </section>
                    )}

                    <section className="flex items-start gap-3 p-4 rounded-2xl border border-primary/20 bg-primary/5">
                      <span className="material-symbols-outlined text-primary text-[20px] shrink-0">lightbulb</span>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Besoin de recevoir ce fichier régulièrement ? Ouvrez l'onglet
                        <strong className="text-foreground"> Programmer un envoi</strong> pour envoyer
                        cette extraction (mêmes filtres, mêmes colonnes, même format) par email, une fois
                        ou à intervalle régulier.
                      </p>
                    </section>
                  </div>

                  {/* Colonne droite : colonnes à inclure */}
                  <div className="lg:col-span-5">
                    <div className="rounded-2xl border border-border/50 bg-surface-container-low/40 p-5 h-full flex flex-col">
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <div className="flex items-center gap-2">
                          <Columns3 className="w-4 h-4 text-primary" />
                          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                            Colonnes à inclure
                          </h3>
                          <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-bold tabular-nums">
                            {selectedCols.size}/{ALL_COLUMNS.length}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={toggleAllCols}
                          className="text-[11px] text-primary hover:text-primary/80 font-semibold cursor-pointer"
                        >
                          {selectedCols.size === ALL_COLUMNS.length ? 'Tout désélectionner' : 'Tout sélectionner'}
                        </button>
                      </div>

                      <p className="text-[11px] text-muted-foreground/80 leading-relaxed mb-3">
                        Les colonnes standard (titre, statut, priorité, dates, approbation, attribution,
                        résolution, escalades, rapport d'intervention, SLA…) sont toujours incluses.
                        Cochez ci-dessous les colonnes supplémentaires à ajouter en fin de fichier.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 flex-1 content-start">
                        {ALL_COLUMNS.map((col) => {
                          const active = selectedCols.has(col.key);
                          return (
                            <button
                              key={col.key}
                              type="button"
                              onClick={() => toggleCol(col.key)}
                              className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                                active
                                  ? 'border-primary/30 bg-primary/5 text-foreground'
                                  : 'border-transparent text-muted-foreground hover:bg-surface-container-low hover:text-foreground'
                              }`}
                            >
                              <span className={`w-4.5 h-4.5 rounded-md flex items-center justify-center border shrink-0 transition-all ${
                                active ? 'bg-primary border-primary text-primary-foreground' : 'border-border/60 bg-surface'
                              }`}>
                                {active && <Check className="w-2.5 h-2.5" strokeWidth={3.5} />}
                              </span>
                              <span className="text-xs font-medium truncate">{col.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}

              {activeTab === 'schedule' && canSchedule && (
                <div className="space-y-4">
                  {scheduleError && (
                    <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold flex items-start gap-2">
                      <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
                      <span>{scheduleError}</span>
                    </div>
                  )}
                  <ExportScheduleTab
                    form={scheduleForm}
                    setForm={setScheduleForm}
                    preview={schedulePreview}
                    baseConfig={baseConfig}
                    editingTask={editingTask}
                    onCancelEdit={handleCancelEdit}
                    onOpenTasks={() => setActiveTab('tasks')}
                    taskCount={tasks.length}
                    onDateModeChange={() => { scheduleDateModeTouchedRef.current = true; }}
                  />
                </div>
              )}

              {activeTab === 'tasks' && canSchedule && (
                <ScheduledTasksList
                  tasks={tasks}
                  loading={tasksLoading}
                  onReload={loadTasks}
                  onEdit={handleEditTask}
                  onNew={handleNewTask}
                />
              )}
            </div>

            {/* ── Pied de page ────────────────────────────────────────────── */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 px-6 sm:px-8 py-4 border-t border-border/50 bg-surface-container-low/40 shrink-0">
              {activeTab === 'export' && (
                <>
                  <div className="text-[11px] text-muted-foreground">
                    <span className="font-semibold text-foreground">
                      {currentFormat?.label} ({currentFormat?.ext})
                    </span>
                    <span className="mx-1.5 opacity-40">·</span>
                    {scope === 'all' ? 'Tous les tickets visibles' : `${totalFiltered.toLocaleString('fr-FR')} ticket${totalFiltered > 1 ? 's' : ''}`}
                    <span className="mx-1.5 opacity-40">·</span>
                    {selectedCols.size} colonne{selectedCols.size > 1 ? 's' : ''}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      disabled={exporting}
                      className="px-4 py-2.5 rounded-xl border border-border/60 bg-surface text-foreground text-xs font-semibold hover:bg-surface-container-low transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      Annuler
                    </button>
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.02 }}
                      whileTap={{ scale: 0.98 }}
                      onClick={handleExport}
                      disabled={exporting || selectedCols.size === 0}
                      className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold shadow-sm shadow-primary/20 hover:shadow-md transition-all disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                    >
                      {exporting ? (
                        <>
                          <span className="w-3.5 h-3.5 border-2 border-primary-foreground/30 border-t-primary-foreground rounded-full animate-spin" />
                          Génération...
                        </>
                      ) : (
                        <>
                          <Download className="w-3.5 h-3.5" />
                          Exporter ({currentFormat?.ext})
                        </>
                      )}
                    </motion.button>
                  </div>
                </>
              )}

              {activeTab === 'schedule' && (
                <>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    <Mail className="w-3.5 h-3.5 text-primary" />
                    {editingTask
                      ? `Modification de « ${editingTask.name} »`
                      : 'Nouvel envoi automatique par email'}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      disabled={scheduleSaving}
                      className="px-4 py-2.5 rounded-xl border border-border/60 bg-surface text-foreground text-xs font-semibold hover:bg-surface-container-low transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveSchedule}
                      disabled={scheduleSaving}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold shadow-sm shadow-primary/20 hover:opacity-95 transition-all disabled:opacity-50 cursor-pointer"
                    >
                      {scheduleSaving ? (
                        <span className="w-3.5 h-3.5 border-2 border-primary-foreground/30 border-t-primary-foreground rounded-full animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      {editingTask ? 'Enregistrer les modifications' : 'Programmer l\'envoi'}
                    </button>
                  </div>
                </>
              )}

              {activeTab === 'tasks' && (
                <>
                  <div className="text-[11px] text-muted-foreground">
                    Les envois planifiés s'exécutent en arrière-plan, même volet fermé.
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 transition-all cursor-pointer"
                    >
                      Fermer
                    </button>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
