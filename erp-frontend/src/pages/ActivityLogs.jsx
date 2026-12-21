import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/client';
import exportFile from '../utils/exportFile';
import { useTheme } from '../context/ThemeContext';
import { FIELD_LABELS, formatLogValue } from '../utils/logFields';
import { useFilterParam, useFilterParams } from '../hooks/useFilterParam';
import PageShell from '../components/PageShell';
import Pagination from '../components/Pagination';
import DateRangePicker from '../components/ui/date-range-picker';
import {
  Activity, Search, Filter, Calendar, RefreshCw, ChevronDown,
  Sparkles, Mail, Send, CheckCircle2, AlertTriangle, XCircle, Clock,
  FileText, ArrowUpRight, Bot, X, User, Download
} from 'lucide-react';

const EVENT_META = {
  CREATED:                      { icon: Activity,         color: 'text-blue-600 dark:text-blue-400',   bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Ticket créé' },
  STATUS_CHANGED:               { icon: RefreshCw,        color: 'text-purple-600 dark:text-purple-400', bg: 'bg-purple-500/10', border: 'border-purple-500/20', label: 'Statut changé' },
  PRIORITY_CHANGED:             { icon: AlertTriangle,    color: 'text-amber-600 dark:text-amber-400',  bg: 'bg-amber-500/10',  border: 'border-amber-500/20',  label: 'Priorité changée' },
  ASSIGNED:                     { icon: User,             color: 'text-indigo-600 dark:text-indigo-400', bg: 'bg-indigo-500/10', border: 'border-indigo-500/20', label: 'Assigné' },
  EMAIL_RECEIVED:               { icon: Mail,             color: 'text-orange-600 dark:text-orange-400', bg: 'bg-orange-500/10', border: 'border-orange-500/20', label: 'Email reçu' },
  EMAIL_SENT:                   { icon: Send,             color: 'text-emerald-600 dark:text-emerald-400',bg: 'bg-emerald-500/10',border: 'border-emerald-500/20',label: 'Email envoyé' },
  FOLLOWUP_ADDED:               { icon: FileText,         color: 'text-teal-600 dark:text-teal-400',   bg: 'bg-teal-500/10',   border: 'border-teal-500/20',   label: 'Suivi ajouté' },
  AI_ANALYZED:                  { icon: Sparkles,         color: 'text-purple-600 dark:text-purple-400', bg: 'bg-purple-500/10', border: 'border-purple-500/20', label: 'IA - Analyse' },
  AI_DRAFT_GENERATED:           { icon: Bot,              color: 'text-cyan-600 dark:text-cyan-400',   bg: 'bg-cyan-500/10',   border: 'border-cyan-500/20',   label: 'IA - Brouillon généré' },
  AI_FOLLOWUP_DRAFT_GENERATED:  { icon: Bot,              color: 'text-sky-600 dark:text-sky-400',    bg: 'bg-sky-500/10',    border: 'border-sky-500/20',    label: 'IA - Brouillon suivi' },
  AI_CONVERSATION_ESCALATED:    { icon: AlertTriangle,    color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'IA - Escalade conversation' },
  KNOWLEDGE_CREATED:            { icon: FileText,         color: 'text-lime-600 dark:text-lime-400',   bg: 'bg-lime-500/10',   border: 'border-lime-500/20',   label: 'Article créé' },
  REOPENED:                     { icon: RefreshCw,        color: 'text-amber-600 dark:text-amber-400',  bg: 'bg-amber-500/10',  border: 'border-amber-500/20',  label: 'Réouvert' },
  ESCALATED:                    { icon: AlertTriangle,    color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Escalade' },
  REMINDER_SENT:                { icon: Clock,            color: 'text-yellow-600 dark:text-yellow-400', bg: 'bg-yellow-500/10', border: 'border-yellow-500/20', label: 'Relance envoyée' },
  CLOSED_AUTO:                  { icon: CheckCircle2,     color: 'text-slate-600 dark:text-zinc-400',   bg: 'bg-slate-500/10',   border: 'border-slate-500/20',   label: 'Fermeture auto' },
  GLPI_SYNC_FAILED:             { icon: XCircle,          color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Sync échouée' },
  APPROVED:                     { icon: CheckCircle2,     color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10', border: 'border-emerald-500/20', label: 'Approuvé' },
  REJECTED:                     { icon: XCircle,          color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Rejeté' },
  NEEDS_HUMAN_REVIEW:           { icon: AlertTriangle,    color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500/10',  border: 'border-amber-500/20',  label: 'Revue humaine nécessaire' },
  MAJOR_INCIDENT_PROMOTED:      { icon: AlertTriangle,    color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Incident majeur promu' },
  SPLIT_NEW_ISSUE:              { icon: ArrowUpRight,     color: 'text-blue-600 dark:text-blue-400',  bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Scission nouveau ticket' },
  CREATED_FROM_SPLIT:           { icon: Activity,         color: 'text-blue-600 dark:text-blue-400',  bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Créé depuis scission' },
  AI_AUTO_REPLY_IGNORED:        { icon: Bot,              color: 'text-slate-600 dark:text-zinc-400', bg: 'bg-slate-500/10',  border: 'border-slate-500/20',  label: 'IA - Reply ignoré' },
  AI_LOW_CONFIDENCE_CLOSE_SKIPPED: { icon: Bot,           color: 'text-yellow-600 dark:text-yellow-400', bg: 'bg-yellow-500/10', border: 'border-yellow-500/20', label: 'IA - Fermeture skip (conf faible)' },
  AI_LIFETIME_EXCEEDED:         { icon: Bot,              color: 'text-orange-600 dark:text-orange-400', bg: 'bg-orange-500/10', border: 'border-orange-500/20', label: 'IA - Durée de vie dépassée' },
  AI_SPLIT_LIMIT_REACHED:       { icon: Bot,              color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'IA - Limite scissions atteinte' },
  REPLY_ON_CLOSED_SUGGESTED:    { icon: Mail,             color: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/10', border: 'border-violet-500/20', label: 'Réponse suggérée (ticket fermé)' },
  REPLY_ON_CLOSED_REOPENED:     { icon: RefreshCw,        color: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/10', border: 'border-violet-500/20', label: 'Ticket fermé rouvert suite à une réponse' },
  REPLY_ON_CLOSED_NEW_TICKET:   { icon: FileText,         color: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/10', border: 'border-violet-500/20', label: 'Nouvelle demande créée (ticket fermé)' },
  REPLY_ON_CLOSED_DISMISSED:    { icon: XCircle,          color: 'text-slate-600 dark:text-zinc-400',  bg: 'bg-slate-500/10',  border: 'border-slate-500/20', label: 'Suggestion ignorée (ticket fermé)' },
  NEW_TICKET_SUGGESTED:         { icon: Sparkles,         color: 'text-indigo-600 dark:text-indigo-400', bg: 'bg-indigo-500/10', border: 'border-indigo-500/20', label: 'Nouvelle demande détectée' },
  NEW_TICKET_SUGGESTED_CREATED: { icon: FileText,         color: 'text-indigo-600 dark:text-indigo-400', bg: 'bg-indigo-500/10', border: 'border-indigo-500/20', label: 'Ticket créé depuis la suggestion' },
  NEW_TICKET_SUGGESTED_DISMISSED: { icon: XCircle,        color: 'text-slate-600 dark:text-zinc-400',  bg: 'bg-slate-500/10',  border: 'border-slate-500/20', label: 'Suggestion de nouvelle demande ignorée' },
  TICKET_UPDATED:                { icon: FileText,         color: 'text-blue-600 dark:text-blue-400',  bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Ticket modifié' },
  TEAM_CHANGED:                  { icon: User,             color: 'text-indigo-600 dark:text-indigo-400', bg: 'bg-indigo-500/10', border: 'border-indigo-500/20', label: 'Équipe changée' },
  CREATED_FROM_CLOSED_TICKET:    { icon: FileText,         color: 'text-blue-600 dark:text-blue-400',   bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Nouvelle demande issue d’un ticket fermé' },
  NEW_REQUEST_CREATED:           { icon: FileText,         color: 'text-blue-600 dark:text-blue-400',   bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Nouvelle demande créée depuis ce fil' },
  CREATED_FROM_SIMILAR_INCIDENT: { icon: FileText,         color: 'text-blue-600 dark:text-blue-400',   bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Nouvelle demande liée à un incident similaire' },
  SIMILAR_REQUEST_NEW_TICKET:    { icon: FileText,         color: 'text-blue-600 dark:text-blue-400',   bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Nouvelle demande créée depuis cet incident' },
  FOLLOWUP_EDITED:               { icon: FileText,         color: 'text-teal-600 dark:text-teal-400',   bg: 'bg-teal-500/10',   border: 'border-teal-500/20',   label: 'Suivi modifié' },
  FOLLOWUP_DELETED:              { icon: XCircle,          color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Suivi supprimé' },
  FOLLOWUP_MADE_PRIVATE:         { icon: FileText,         color: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/10', border: 'border-violet-500/20', label: 'Suivi rendu privé' },
  FOLLOWUP_MADE_PUBLIC:          { icon: FileText,         color: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/10', border: 'border-violet-500/20', label: 'Suivi rendu public' },
  DUE_DATE_UPDATED:              { icon: Clock,            color: 'text-amber-600 dark:text-amber-400',  bg: 'bg-amber-500/10',  border: 'border-amber-500/20',  label: 'Échéance modifiée' },
  DUE_DATE_BREACHED:             { icon: AlertTriangle,    color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Échéance dépassée' },
  DELETED:                       { icon: XCircle,          color: 'text-red-600 dark:text-red-400',    bg: 'bg-red-500/10',    border: 'border-red-500/20',    label: 'Ticket supprimé' },
  RESTORED:                      { icon: CheckCircle2,     color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10', border: 'border-emerald-500/20', label: 'Ticket restauré' },
  MERGED_INTO:                   { icon: ArrowUpRight,     color: 'text-blue-600 dark:text-blue-400',  bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Ticket fusionné' },
  MERGED_FROM:                   { icon: ArrowUpRight,     color: 'text-blue-600 dark:text-blue-400',  bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Fusionné vers' },
  LINKED:                        { icon: ArrowUpRight,     color: 'text-blue-600 dark:text-blue-400',  bg: 'bg-blue-500/10',   border: 'border-blue-500/20',   label: 'Lié' },
  UNLINKED:                      { icon: XCircle,          color: 'text-slate-600 dark:text-zinc-400',  bg: 'bg-slate-500/10',  border: 'border-slate-500/20',  label: 'Lien retiré' },
};

// Libellés des champs + formatage des valeurs : utils/logFields.js (partagé
// avec ActivityStream et AuditLogs).

const TYPE_OPTIONS = Object.keys(EVENT_META);

// Familles d'événements pour le filtre par catégorie
const CATEGORY_OPTIONS = [
  { value: 'TICKETS', label: '🎫 Tickets (cycle de vie)' },
  { value: 'EMAILS', label: '📧 Emails' },
  { value: 'IA', label: '🤖 Intelligence artificielle' },
  { value: 'RELANCES', label: '⏰ Relances, escalades & SLA' },
  { value: 'GLPI', label: '🔄 Synchronisations' },
  { value: 'CONNAISSANCES', label: '📚 Base de connaissances' },
];

// Périodes rapides (jours en arrière)
const QUICK_RANGES = [
  { value: '1', label: '24h' },
  { value: '7', label: '7 jours' },
  { value: '30', label: '30 jours' },
  { value: '90', label: '90 jours' },
];

// Calcule startDate depuis une période rapide
function rangeToStartDate(days) {
  const d = new Date();
  d.setDate(d.getDate() - Number(days));
  return d.toISOString().slice(0, 10);
}

export default function ActivityLogs({ embedded = false } = {}) {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const [events, setEvents] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 50, total: 0, totalPages: 0 });
  const [loading, setLoading] = useState(false);
  const [typeFilter, setTypeFilter] = useFilterParam('type');
  const [categoryFilter, setCategoryFilter] = useFilterParam('category');
  const [ticketIdFilter, setTicketIdFilter] = useFilterParam('ticketId');
  const [actorFilter, setActorFilter] = useFilterParam('actor');
  const [searchFilter, setSearchFilter] = useFilterParam('search');
  const [startDate, setStartDate] = useFilterParam('startDate');
  const [endDate, setEndDate] = useFilterParam('endDate');
  const [orderFilter, setOrderFilter] = useFilterParam('order', 'desc');
  const [pageSize, setPageSize] = useFilterParam('pageSize', '50');
  // Mise à jour groupée : une seule navigation URL pour plusieurs filtres (voir useFilterParams)
  const updateFilters = useFilterParams({ order: 'desc', pageSize: '50' });
  const [quickRange, setQuickRange] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [showFilters, setShowFilters] = useState(false);
  const [actors, setActors] = useState([]);
  const [showExport, setShowExport] = useState(false);
  const [exporting, setExporting] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();

  // Recherche live avec debounce : met à jour l'URL (donc le filtre réel) 300 ms après la
  // dernière frappe, pour éviter de recharger la liste à chaque touche. Le ref local garde
  // le curseur réactif dès la première frappe (le state global n'arrive qu'après debounce).
  const [searchInput, setSearchInput] = useState(searchFilter);
  const searchDebounceRef = useRef(null);
  const searchInputRef = useRef(null);

  // Synchronise le champ local si le filtre est changé depuis ailleurs (reset, filtres avancés)
  useEffect(() => { setSearchInput(searchFilter); }, [searchFilter]);

  function handleSearchInput(value) {
    setSearchInput(value);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => setSearchFilter(value), 300);
  }

  function clearSearch() {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setSearchInput('');
    setSearchFilter('');
    searchInputRef.current?.focus();
  }

  // Raccourci clavier « / » pour focus la recherche, Escape pour vider
  useEffect(() => {
    function onKey(e) {
      const target = e.target;
      const isTyping = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
      if (e.key === '/' && !isTyping) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && target === searchInputRef.current) {
        clearSearch();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Acteurs distincts (backend) → liste déroulante du filtre « Acteur »
  useEffect(() => {
    api.get('/logs/actors')
      .then(({ data }) => setActors(data.actors || []))
      .catch(() => {});
  }, []);

  // Filtres actifs — partagés entre la liste et l'export (mêmes critères à l'écran et au téléchargement)
  function buildFilterParams() {
    const params = {};
    if (typeFilter) params.type = typeFilter;
    if (categoryFilter) params.category = categoryFilter;
    if (ticketIdFilter) params.ticketId = ticketIdFilter;
    if (actorFilter) params.actor = actorFilter;
    if (searchFilter) params.search = searchFilter;
    if (startDate) params.startDate = startDate;
    if (endDate) params.endDate = endDate;
    return params;
  }

  function load(page = 1) {
    setLoading(true);
    const pageSizeNum = parseInt(pageSize, 10) || 50;
    const params = { page, pageSize: pageSizeNum, order: orderFilter, ...buildFilterParams() };

    api.get('/logs', { params })
      .then(({ data }) => {
        setEvents(data.events);
        setPagination(data.pagination);
      })
      .catch((err) => toast.error(err.response?.data?.error || 'Erreur de chargement'))
      .finally(() => setLoading(false));
  }

  async function exportLogs(format) {
    setExporting(format);
    try {
      await exportFile({
        url: '/logs/export',
        params: { format, order: orderFilter, ...buildFilterParams() },
        fallbackName: `journal_activite_${new Date().toISOString().slice(0, 10)}.${format}`,
      });
      toast.success(`Export ${format.toUpperCase()} généré`);
    } catch {
      toast.error("Échec de l'export");
    } finally {
      setExporting(null);
    }
  }

  useEffect(() => { load(); }, [typeFilter, categoryFilter, ticketIdFilter, actorFilter, searchFilter, startDate, endDate, orderFilter, pageSize]);

  function applyFilters() { load(1); }

  function resetFilters() {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setSearchInput('');
    setQuickRange('');
    updateFilters({
      type: '', category: '', ticketId: '', actor: '',
      search: '', startDate: '', endDate: '',
      order: 'desc', pageSize: '50',
    });
  }

  function applyQuickRange(days) {
    setQuickRange(days);
    updateFilters({
      startDate: days ? rangeToStartDate(days) : '',
      endDate: '',
    });
  }

  function formatDate(iso) {
    const d = new Date(iso);
    return d.toLocaleDateString('fr-FR', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  }

  function relativeTime(iso) {
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'à l\'instant';
    if (mins < 60) return `il y a ${mins} min`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `il y a ${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `il y a ${days}j`;
    return formatDate(iso);
  }

  const hasActiveFilters = typeFilter || categoryFilter || ticketIdFilter || actorFilter || searchFilter || startDate || endDate || orderFilter === 'asc';
  const hasSearchText = searchInput.length > 0;

  const view = (
    <PageShell
      hideHeader={embedded}
      fill={embedded}
      icon={Activity}
      iconColor="text-blue-400"
      title="Journal d'activité"
      subtitle={`${pagination.total} événement${pagination.total !== 1 ? 's' : ''} enregistrés`}
      actions={
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowFilters(!showFilters)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
              showFilters || hasActiveFilters
                ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
                : 'btn-secondary'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>Filtres</span>
            {hasActiveFilters && (
              <span className="w-2 h-2 rounded-full bg-blue-500 dark:bg-blue-400 animate-pulse" />
            )}
          </button>
        </div>
      }
    >

      {/* ── Advanced Filters Strip ───────────────────────────────────────────── */}
      {/* Barre outils toujours visible (page autonome ET hub embarqué) : la recherche est
          l'action principale de cette vue, elle ne doit pas dépendre du mode d'affichage.
          Live + debounce : plus besoin d'appuyer sur Entrée pour lancer la recherche. */}
      <div className={`flex items-center gap-2 mb-3 flex-wrap px-4 sm:px-6 lg:px-8 ${embedded ? 'pt-4' : 'pt-1'}`}>
        <div className="relative flex-1 min-w-[220px] max-w-xl">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant/50" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Rechercher un événement (titre, n° ticket, acteur, type)...   [/]"
            value={searchInput}
            onChange={(e) => handleSearchInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applyFilters(); }}
            className="input-katalyst pl-8 pr-20 py-2 text-xs w-full"
          />
          {hasSearchText && (
            <button
              onClick={clearSearch}
              title="Effacer la recherche (Échap)"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-on-surface-variant/60 hover:text-on-surface hover:bg-surface-container-high/60 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          {!hasSearchText && (
            <kbd className="absolute right-2.5 top-1/2 -translate-y-1/2 hidden sm:inline-block px-1.5 py-0.5 rounded-md border border-outline-variant/40 bg-surface-container-high/40 text-[10px] font-mono text-on-surface-variant/50 pointer-events-none">
              /
            </kbd>
          )}
        </div>
        {/* Période toujours visible : raccourcis + plage de dates (pattern TicketFilterBar) */}
        <div className="flex items-center gap-1 flex-wrap">
          {QUICK_RANGES.map(({ value, label }) => (
            <button
              key={value}
              onClick={() => applyQuickRange(quickRange === value ? '' : value)}
              className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                quickRange === value
                  ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30'
                  : 'border-outline-variant/30 text-on-surface-variant hover:text-on-surface hover:border-outline-variant/50'
              }`}
            >
              {label}
            </button>
          ))}
          <DateRangePicker
            value={{
              from: startDate ? new Date(startDate) : null,
              to: endDate ? new Date(endDate) : null,
            }}
            onChange={({ from, to }) => {
              setStartDate(from ? from.toISOString().slice(0, 10) : '');
              setEndDate(to ? to.toISOString().slice(0, 10) : '');
              setQuickRange('');
            }}
            presets={false}
          />
        </div>
        <button
          onClick={() => setShowFilters(!showFilters)}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
            showFilters || hasActiveFilters
              ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
              : 'btn-secondary'
          }`}
        >
          <Filter className="w-3.5 h-3.5" />
          <span>Filtres</span>
          {hasActiveFilters && (
            <span className="w-2 h-2 rounded-full bg-blue-500 dark:bg-blue-400 animate-pulse" />
          )}
        </button>
        {/* Export des résultats filtrés (CSV / XLSX) */}
        <div className="relative">
          <button
            onClick={() => setShowExport((v) => !v)}
            disabled={!!exporting}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-outline-variant/30 text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:border-outline-variant/50 transition-all cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Export…' : 'Export'}
          </button>
          {showExport && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setShowExport(false)} />
              <div className="absolute right-0 mt-1 z-30 min-w-[150px] rounded-xl border border-outline-variant/30 bg-surface shadow-lg overflow-hidden">
                <button
                  onClick={() => { setShowExport(false); exportLogs('csv'); }}
                  className="w-full text-left px-3 py-2 text-xs font-semibold hover:bg-surface-container-high transition-colors"
                >
                  CSV
                </button>
                <button
                  onClick={() => { setShowExport(false); exportLogs('xlsx'); }}
                  className="w-full text-left px-3 py-2 text-xs font-semibold hover:bg-surface-container-high transition-colors"
                >
                  Excel (.xlsx)
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      <AnimatePresence>
        {showFilters && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low/40 mb-4 shrink-0"
          >
            <div className="px-4 py-3 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                {/* Ligne 1 : catégorie + type précis */}
                <label className="field-label">
                  <span>Catégorie</span>
                  <select
                    value={categoryFilter}
                    onChange={(e) => updateFilters({ category: e.target.value, type: '' })}
                    className="input-katalyst"
                  >
                    <option value="">Toutes catégories</option>
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </label>

                <label className="field-label">
                  <span>Type d'événement</span>
                  <select
                    value={typeFilter}
                    onChange={(e) => updateFilters({ type: e.target.value, category: '' })}
                    className="input-katalyst"
                  >
                    <option value="">Tous les types</option>
                    {TYPE_OPTIONS.map((t) => (
                      <option key={t} value={t}>{EVENT_META[t]?.label || t}</option>
                    ))}
                  </select>
                </label>

                <label className="field-label">
                  <span>N° de ticket</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={ticketIdFilter}
                    onChange={(e) => setTicketIdFilter(e.target.value.replace(/\D/g, ''))}
                    placeholder="ex : 42"
                    className="input-katalyst"
                  />
                </label>

                <label className="field-label">
                  <span>Acteur</span>
                  <select
                    value={actorFilter}
                    onChange={(e) => setActorFilter(e.target.value)}
                    className="input-katalyst"
                  >
                    <option value="">Tous les acteurs</option>
                    {Array.from(new Set([actorFilter, ...actors.map((a) => a.actor)].filter(Boolean))).map((a) => (
                      <option key={a} value={a}>{a}</option>
                    ))}
                  </select>
                </label>

                <label className="field-label">
                  <span>Ordre</span>
                  <select
                    value={orderFilter}
                    onChange={(e) => setOrderFilter(e.target.value)}
                    className="input-katalyst"
                  >
                    <option value="desc">Plus récents d'abord</option>
                    <option value="asc">Plus anciens d'abord</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-outline-variant/15">
                <button
                  onClick={resetFilters}
                  className="text-xs font-medium text-on-surface-variant hover:text-on-surface underline underline-offset-2"
                >
                  Réinitialiser les filtres
                </button>
                <button onClick={applyFilters} className="btn-primary" style={{ padding: '0.375rem 0.875rem' }}>
                  Appliquer
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Main Stream List ──────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 flex flex-col px-4 sm:px-6 lg:px-8 py-6">
        <div className="rounded-2xl border border-outline-variant/30 overflow-hidden bg-surface-container-lowest flex flex-col flex-1 min-h-0 min-w-0">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-outline-variant/20 bg-surface-container-low/40">
            <span className="text-[11px] font-bold text-on-surface-variant uppercase tracking-wider">
              Flux d'événements ({pagination.total})
            </span>
            <div className="flex items-center gap-2">
              <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${orderFilter === 'asc' ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'text-on-surface-variant'}`}>
                {orderFilter === 'asc' ? '↑ Anciens d\'abord' : '↓ Récents d\'abord'}
              </span>
            </div>
          </div>

          {/* Rows Stream — défilement interne : la pagination reste fixée en bas comme dans la vue Tickets */}
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3 text-on-surface-variant">
              <RefreshCw className="w-6 h-6 text-blue-600 dark:text-blue-400 animate-spin" />
              <p className="text-xs italic">Chargement du journal...</p>
            </div>
          ) : events.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3 text-on-surface-variant">
              <Activity className="w-10 h-10 text-outline/30" />
              <p className="text-sm italic">Aucun événement trouvé.</p>
            </div>
          ) : (
            <div className="divide-y divide-outline-variant/10 overflow-y-auto flex-1 min-h-0">
              {events.map((event) => {
                const meta = EVENT_META[event.type] || { icon: Activity, color: 'text-slate-600 dark:text-zinc-400', bg: 'bg-slate-500/10', border: 'border-slate-500/20', label: event.type };
                const IconComponent = meta.icon;
                const isExpanded = expandedId === event.id;

                return (
                  <div key={event.id} className="group">
                    <div
                      onClick={() => setExpandedId(isExpanded ? null : event.id)}
                      className={`flex items-center gap-3 px-4 py-3.5 hover:bg-surface-container-low/50 transition-colors cursor-pointer ${
                        isExpanded ? 'bg-surface-container-low/40' : ''
                      }`}
                    >
                      {/* Event Icon */}
                      <div className={`w-8 h-8 rounded-xl border shrink-0 flex items-center justify-center ${meta.bg} ${meta.border} ${meta.color}`}>
                        <IconComponent className="w-4 h-4" />
                      </div>

                      {/* Info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap mb-0.5">
                          <span className="text-xs font-bold text-on-surface">{meta.label}</span>
                          {event.type.startsWith('AI_') && (
                            <span className="px-1.5 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 text-[9px] font-bold border border-purple-500/20">
                              IA Gemini
                            </span>
                          )}
                          {event.type === 'GLPI_SYNC_FAILED' && (
                            <span className="px-1.5 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 text-[9px] font-bold border border-red-500/20">
                              Erreur Sync
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-on-surface-variant flex items-center gap-2 flex-wrap font-medium">
                          <span className="font-semibold text-on-surface">{event.actor}</span>
                          <span>·</span>
                          <span>{relativeTime(event.createdAt)}</span>
                          {event.ticketId && (
                            <>
                              <span>·</span>
                              <Link
                                to={`/tickets/${event.ticketId}`}
                                onClick={(e) => e.stopPropagation()}
                                className="text-primary hover:underline font-bold inline-flex items-center gap-0.5"
                              >
                                <ArrowUpRight className="w-3 h-3" />
                                Ticket #{event.ticketId}
                              </Link>
                            </>
                          )}
                        </div>
                      </div>

                      <ChevronDown className={`w-4 h-4 text-on-surface-variant transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} />
                    </div>

                    {/* Expanded payload */}
                    <AnimatePresence>
                      {isExpanded && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          className="overflow-hidden bg-surface-container-low/30 border-t border-outline-variant/10 px-4 py-3 pl-14"
                        >
                          <div className="text-xs space-y-2">
                            <div className="flex flex-wrap gap-4 text-[11px] text-on-surface-variant font-medium">
                              <div><strong className="text-on-surface">Date exacte :</strong> {formatDate(event.createdAt)}</div>
                              {event.glpiTicketId && <div><strong className="text-on-surface">Ticket Externe :</strong> #{event.glpiTicketId}</div>}
                            </div>

                            {/* Changements détaillés (Ticket modifié) : champ, avant, après */}
                            {Array.isArray(event.payload?.changes) && event.payload.changes.length > 0 && (
                              <div>
                                <span className="text-[10px] font-bold text-on-surface-variant uppercase tracking-wider block mb-1">
                                  Changements ({event.payload.changes.length})
                                  {event.payload.via === 'bulk' && (
                                    <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 normal-case">
                                      Action groupée
                                    </span>
                                  )}
                                </span>
                                <div className="rounded-xl border border-outline-variant/20 overflow-hidden">
                                  {event.payload.changes.map((c, i) => (
                                    <div key={`${event.id}-chg-${i}`} className="flex items-start gap-2 px-3 py-1.5 text-[11px] odd:bg-surface-container-low/40">
                                      <span className="font-bold text-on-surface min-w-[130px]">{FIELD_LABELS[c.field] || c.field}</span>
                                      <span className="text-red-600 dark:text-red-400 line-through break-all">{formatLogValue(c.fromLabel ?? c.from)}</span>
                                      <span className="text-on-surface-variant shrink-0">→</span>
                                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold break-all">{formatLogValue(c.toLabel ?? c.to)}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {event.payload && (
                              <div>
                                <span className="text-[10px] font-bold text-on-surface-variant uppercase tracking-wider block mb-1">Payload JSON</span>
                                <pre className={`p-3 rounded-xl border text-[11px] font-mono overflow-x-auto max-h-60 overflow-y-auto ${
                                  isDark ? 'bg-space-900 border-space-700 text-purple-200' : 'bg-slate-900 text-slate-100 border-slate-800'
                                }`}>
                                  {JSON.stringify(event.payload, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination — fixe en bas du conteneur (même disposition que le tableau des tickets) */}
          {pagination.total > 0 && (
            <Pagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              total={pagination.total}
              label="événements"
              onPageChange={(p) => load(p)}
              pageSize={parseInt(pageSize, 10) || 50}
              onPageSizeChange={(s) => setPageSize(String(s))}
              className="shrink-0"
            />
          )}
        </div>
      </div>
    </PageShell>
  );

  // Mode embarqué (hub Journal & Audit) : la page fournit déjà le padding et l'en-tête
  if (embedded) {
    return <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">{view}</div>;
  }
  return view;
}
