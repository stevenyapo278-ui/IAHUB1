import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { markTicketUpdated, markCreationStarted } from '../utils/recentlyUpdatedTickets';
import { celebrate } from '../utils/newYearConfetti';
import {
  Ticket,
  Radio,
  Clock,
  CheckCircle2,
  Lock,
  AlertTriangle,
  Info,
  ArrowDown,
  Table,
  LayoutGrid,
  RefreshCw,
  RotateCcw,
  Download,
  FileSpreadsheet,
  FileCode2,
  Paperclip,
  Plus,
  X,
  Search,
  User,
  Users,
  MapPin,
  Tag,
  Trash2,
  ArchiveRestore,
  Ban,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  ArrowUp,
  KanbanSquare,
  ListChecks,
  Boxes,
  Calendar,
  CheckSquare,
  GripVertical,
  Settings2,
  Eye,
  Copy,
  SlidersHorizontal,
  FolderOpen,
  Presentation,
} from 'lucide-react';
import api from '../api/client';
import ExportModal from '../components/ExportModal';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { hasPermission, canEditTickets } from '../utils/permissions';
import useSystemSettings from '../hooks/useSystemSettings';
import ConfirmDialog from '../components/ConfirmDialog';
import UserAvatar from '../components/UserAvatar';
import PaginationButtons from '../components/PaginationButtons';
import BulkActionsBar from '../components/BulkActionsBar';
import UndoToast from '../components/UndoToast';
import { flattenCategoryTree } from '../utils/categoryTree';
import { stripHtml } from '../utils/sanitize';
import EmptyState from '../components/EmptyState';
import { readPageCache, writePageCache } from '../utils/pageCache';
import { preloadRoute } from '../routes/preload';
import { prefetchTicketDetail } from '../utils/ticketDetailCache';

import KanbanBoard from '../components/KanbanBoard';
import TeamFolderView from '../components/TeamFolderView';
import SearchableSelect from '../components/SearchableSelect';
import TicketFilterModal from '../components/TicketFilterModal';
import TicketStageView from '../components/TicketStageView';
import TicketPreviewDrawer from '../components/TicketPreviewDrawer';
import SearchableMultiSelect from '../components/SearchableMultiSelect';
import RemoteUserSelect from '../components/RemoteUserSelect';
import RemoteUserMultiSelect from '../components/RemoteUserMultiSelect';
import SlaBadge from '../components/SlaBadge';
import ImageAttachmentsEditor from '../components/ImageAttachmentsEditor';
import { clipboardImageFiles, imageItemsFromFiles, revokeImageItems } from '../utils/imageAttachments';
import DataGrid from '../components/DataGrid';
import TicketFilterBar from '../components/TicketFilterBar';
import UserProfileModal from '../components/UserProfileModal';
import LocationInfoModal from '../components/LocationInfoModal';
import {
  STATUS_OPTIONS, MANUAL_STATUS_OPTIONS, STATUS_LABELS, PRIORITY_OPTIONS, TYPE_OPTIONS, SOURCE_OPTIONS, URGENCY_IMPACT_OPTIONS,
  STATUS_CONFIG, ORIGIN_CONFIG, TICKET_SORT_OPTIONS,
} from '../constants/tickets';

// Vue par défaut « à la GLPI » : tous les statuts sont visibles (NEW, OPEN,
// PLANNED, PENDING, SOLVED…) sauf les tickets CLOSE — notamment ceux fermés
// automatiquement après 3 jours. Un statut présent dans l'URL (?status=SOLVED…)
// prime toujours, et « Tous les statuts » dans le panneau restaure la vue complète.
const DEFAULT_STATUS_FILTER = 'NOT_CLOSED';

const EMPTY_FORM = {  title: '',
  content: '',
  openedAt: '',
  dueDate: '',
  type: 'INCIDENT',
  category: '',
  status: 'NEW',
  source: 'Direct',
  urgency: 'MEDIUM',
  impact: 'MEDIUM',
  priority: 'P3',
  externalId: '',
  locationId: '',
  teamId: '',
  assignedToId: '',
  assigneeIds: [],
  requesterId: '',
  secondaryRequesterId: '',
  requesterIds: [],
  observerIds: [],
  assetIds: [],
};

function HighlightText({ text, query }) {
  if (!query || !text) return <>{text}</>;
  const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  const parts = String(text).split(regex);
  return <>{parts.map((part, i) =>
    regex.test(part) ? <mark key={i} className="bg-amber-300/40 text-on-surface rounded-sm px-0.5">{part}</mark> : part
  )}</>;
}

function formatDateShort(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

function formatDateTimeShort(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}-${mm}-${yyyy} ${hh}:${min}`;
}

// ── Priority dot config ──────────────────────────────────────────────────────
const PRIORITY_DOT = {
  P1: { color: 'bg-red-500',    label: 'P1', text: 'text-red-500'    },
  P2: { color: 'bg-orange-400', label: 'P2', text: 'text-orange-400' },
  P3: { color: 'bg-amber-400',  label: 'P3', text: 'text-amber-400'  },
  P4: { color: 'bg-emerald-500',label: 'P4', text: 'text-emerald-500'},
};

function PriorityDot({ priority, showLabel = false }) {
  const conf = PRIORITY_DOT[priority] || PRIORITY_DOT.P4;
  return (
    <span className="inline-flex items-center gap-1.5 shrink-0" title={`Priorité ${conf.label}`}>
      <span className={`w-2 h-2 rounded-full shrink-0 ${conf.color}`} />
      {showLabel && <span className={`text-[11px] font-bold tabular-nums ${conf.text}`}>{conf.label}</span>}
    </span>
  );
}

function StatusPill({ status }) {
  const conf = STATUS_CONFIG[status] || STATUS_CONFIG.NEW;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${conf.bg}`}>
      <conf.Icon className="w-3 h-3 shrink-0" />
      {conf.label}
    </span>
  );
}

function Avatar({ user, name, colorClass = 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/20' }) {
  if (!user && !name) return null;
  return <UserAvatar user={user} name={name} size="sm" colorClass={colorClass} />;
}

// Carte ticket réutilisée par la vue Grille et par la variante mobile de la vue Table
function TicketCard({ t, query, onClick, onDoubleClick, onOpenUser, onOpenLocation, index = 0, flash = false }) {
  const stopCell = (e) => e.stopPropagation();
  return (
    <motion.div
      initial={{ opacity: 0, y: 14, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15, ease: 'easeIn', delay: 0 } }}
      transition={{
        duration: 0.25,
        ease: [0.16, 1, 0.3, 1],
        // Stagger plafonné (12 × 30 ms) : au-delà, pas d'attente — aucune carte
        // ne met plus de 0,33 s à apparaître même avec 100+ résultats.
        delay: Math.min(index, 11) * 0.03,
        layout: { duration: 0.2, ease: 'easeOut', delay: 0 },
      }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onPointerEnter={() => preloadRoute(`/tickets/${t.id}`)}
      className={`rounded-xl border border-border/25 bg-surface hover:border-primary/30 hover:shadow-md hover:-translate-y-0.5 transition-all cursor-pointer group relative overflow-hidden p-4 flex flex-col gap-3 ${flash ? 'ticket-card-flash' : ''}`}>
      <div className={`absolute top-0 left-0 right-0 h-0.5 ${
        t.priority === 'P1' ? 'bg-red-500' : t.priority === 'P2' ? 'bg-orange-400' :
        t.priority === 'P3' ? 'bg-amber-400' : 'bg-emerald-500'
      }`} />
      <div className="flex items-start justify-between gap-2 pt-1">
        <div className="flex items-center gap-1.5">
          <PriorityDot priority={t.priority} />
          <span className="text-[11px] font-mono text-muted-foreground">#{t.id}</span>
        </div>
        <StatusPill status={t.status} />
      </div>
      <div>
        <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors leading-snug line-clamp-2">
          <HighlightText text={t.title} query={query} />
        </p>
        {t.category && (
          <span className="mt-1 inline-block text-[10px] font-medium text-muted-foreground bg-surface-muted px-2 py-0.5 rounded-full">
            {t.category}
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 mt-auto">
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground min-w-0">
          {t.locationName && (t.locationId && onOpenLocation ? (
            <button
              type="button"
              onClick={(e) => { stopCell(e); onOpenLocation({ id: t.locationId, name: t.locationName }); }}
              title="Voir la fiche du lieu"
              className="flex items-center gap-1 min-w-0 cursor-pointer rounded hover:text-amber-600 dark:hover:text-amber-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <MapPin className="w-3 h-3 shrink-0" />
              <span className="truncate max-w-[100px]">{t.locationName}</span>
            </button>
          ) : (
            <><MapPin className="w-3 h-3 shrink-0" /><span className="truncate max-w-[100px]">{t.locationName}</span></>
          ))}
        </div>
        {t.assignedTo ? (
          <div className="flex items-center gap-1.5 min-w-0">
            {t.assignedTo.id && onOpenUser ? (
              <button
                type="button"
                onClick={(e) => { stopCell(e); onOpenUser(t.assignedTo); }}
                title={`Voir le profil de ${t.assignedTo.fullName}`}
                className="flex items-center gap-1.5 min-w-0 cursor-pointer rounded hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <Avatar user={t.assignedTo} name={t.assignedTo.fullName} />
                <span className="text-[11px] font-medium text-foreground truncate max-w-[80px] hover:underline">{t.assignedTo.fullName}</span>
              </button>
            ) : (
              <>
                <Avatar user={t.assignedTo} name={t.assignedTo.fullName} />
                <span className="text-[11px] font-medium text-foreground truncate max-w-[80px]">{t.assignedTo.fullName}</span>
              </>
            )}
          </div>
        ) : (
          <span className="text-[10px] text-muted-foreground/60 italic">Non assigné</span>
        )}
      </div>
    </motion.div>
  );
}

// True sous 640px : la vue Table rend des cartes (AG Grid est illisible en mobile)
function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 640px)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = (e) => setIsMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

// Prépare la fiche ticket dès l'intention de navigation : chunk + données.
function warmTicketLink(ticketId, currentUser) {
  if (!ticketId) return;
  preloadRoute(`/tickets/${ticketId}`);
  prefetchTicketDetail(ticketId, currentUser);
}

// ── AG Grid cell renderers ───────────────────────────────────────────────────
function PriorityRenderer({ data }) {
  if (!data) return null;
  return <PriorityDot priority={data.priority} />;
}

function TicketNumberRenderer({ data, context }) {
  if (!data) return null;
  const { debouncedSearch, filterQs, currentUser } = context || {};
  const colorCls = PRIORITY_DOT[data.priority]?.text || 'text-on-surface-variant';
  const warm = () => warmTicketLink(data.id, currentUser);
  return (
    <Link
      to={`/tickets/${data.id}${filterQs || ''}`}
      onPointerEnter={() => preloadRoute(`/tickets/${data.id}`)}
      onFocus={() => preloadRoute(`/tickets/${data.id}`)}
      onPointerDown={warm}
      onClick={(e) => e.stopPropagation()}
      className={`font-mono text-xs font-extrabold tabular-nums hover:underline ${colorCls}`}
    >
      <HighlightText text={`#${data.id}`} query={debouncedSearch ? debouncedSearch.replace(/^#/, '') : ''} />
    </Link>
  );
}

function TicketInfoRenderer({ data, context }) {
  if (!data) return null;
  const { debouncedSearch, currentUser, filterQs } = context || {};
  const originConf = data.origin ? ORIGIN_CONFIG[data.origin] : null;

  // Badges contextuels technicien : indique pourquoi ce ticket est visible
  const isTech = currentUser?.role === 'TECHNICIAN';
  const isAssigned = isTech && (
    data.assignedToId === currentUser?.id ||
    data.assignees?.some((a) => a.id === currentUser?.id)
  );
  const isTeamTicket = isTech && currentUser?.teamId && data.teamId === currentUser?.teamId;
  const isObserver = isTech && data.observers?.some((o) => o.id === currentUser?.id);

  return (
    <div className="flex flex-col justify-center h-full py-1 min-w-0 w-full overflow-hidden leading-snug">
      {/* Row 1: Title + Badges — le N° vit dans sa propre colonne « N° » */}
      <div className="flex items-center gap-1.5 min-w-0 w-full overflow-hidden">
        <Link
          to={`/tickets/${data.id}${filterQs || ''}`}
          onPointerEnter={() => preloadRoute(`/tickets/${data.id}`)}
          onFocus={() => preloadRoute(`/tickets/${data.id}`)}
          onPointerDown={() => warmTicketLink(data.id, currentUser)}
          onClick={(e) => e.stopPropagation()}
          className="text-xs font-bold text-on-surface hover:text-primary transition-colors truncate min-w-0 flex-1 overflow-hidden"
        >
          <HighlightText text={data.title} query={debouncedSearch} />
        </Link>
        {originConf && (
          <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[9px] font-bold shrink-0 ${originConf.bg}`}>
            <originConf.Icon className="w-2.5 h-2.5" />
            {originConf.label}
          </span>
        )}
        {data.aiProcessed && (
          <span className="px-1.5 py-0.5 rounded-md text-[9px] font-extrabold bg-purple-500/15 text-purple-600 dark:text-purple-400 shrink-0">
            IA
          </span>
        )}
        {data.glpiTicketId && (
          <span className="px-1.5 py-0.5 rounded-md text-[9px] font-semibold bg-surface-container text-on-surface-variant shrink-0">
            GLPI
          </span>
        )}
      </div>
      {/* Row 2: Category · Location */}
      {(data.category || data.locationName) && (
        <div className="flex items-center gap-2 mt-0.5 text-[11px] text-on-surface-variant font-medium min-w-0 w-full overflow-hidden truncate">
          {data.category && <span className="truncate max-w-[140px]">{data.category}</span>}
          {data.locationName && data.locationId && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                context?.openLocationInfo?.({ id: data.locationId, name: data.locationName });
              }}
              title="Voir la fiche du lieu"
              className="flex items-center gap-0.5 truncate max-w-[140px] cursor-pointer rounded hover:text-amber-600 dark:hover:text-amber-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <MapPin className="w-3 h-3 shrink-0 text-amber-500/70" />
              {data.locationName}
            </button>
          )}
          {data.locationName && !data.locationId && (
            <span className="flex items-center gap-0.5 truncate max-w-[140px]">
              <MapPin className="w-3 h-3 shrink-0 text-amber-500/70" />
              {data.locationName}
            </span>
          )}
        </div>
      )}
      {/* Row 3 : Badges contextuels technicien (visibles uniquement pour le rôle TECHNICIAN) */}
      {isTech && (isAssigned || isTeamTicket || isObserver) && (
        <div className="flex items-center gap-1 mt-0.5 flex-wrap">
          {isAssigned && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0">
              <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>
              Assigné
            </span>
          )}
          {isTeamTicket && !isAssigned && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-sky-500/12 text-sky-600 dark:text-sky-400 border border-sky-500/20 shrink-0">
              <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              Mon équipe
            </span>
          )}
          {isObserver && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-violet-500/12 text-violet-600 dark:text-violet-400 border border-violet-500/20 shrink-0">
              <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              Observateur
            </span>
          )}
        </div>
      )}
    </div>
  );
}


function StatusRenderer({ data, context }) {
  if (!data) return null;
  const { canAssign, currentUser, handleQuickStatusChange, STATUS_OPTIONS: opts, STATUS_LABELS: labels } = context || {};
  // Miroir du garde-fou serveur allowTechnicianStatusOnly : un TECHNICIAN ne change
  // que le statut, et uniquement sur un ticket de SON ÉQUIPE encore actif.
  const isTeamTicketForTech = currentUser?.role === 'TECHNICIAN'
    && currentUser?.teamId
    && data.teamId === currentUser?.teamId;
  const isEditable = canAssign || (isTeamTicketForTech && !['SOLVED', 'CLOSED'].includes(data.status));
  if (isEditable) {
    return (
      <div className="flex items-center h-full w-full">
        <select
          value={data.status}
          onChange={(e) => handleQuickStatusChange?.(data.id, e.target.value, e)}
          className="text-[11px] font-semibold px-2 py-1 rounded-lg border border-outline-variant/40 bg-surface text-on-surface cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary/30 transition-all w-full max-w-[125px] truncate"
        >
          {/* Affiche « Fermé » si le ticket l'est déjà — CLOSED n'est jamais un choix
              manuel (MANUAL_STATUS_OPTIONS) : la fermeture passe par le bouton dédié. */}
          {data.status === 'CLOSED' && <option value="CLOSED">Fermé</option>}
          {(opts || STATUS_OPTIONS).map(s => <option key={s} value={s}>{(labels || STATUS_LABELS)[s] || s}</option>)}
        </select>
      </div>
    );
  }
  return <StatusPill status={data.status} />;
}

// Ouvre la fiche profil au clic sur un nom — stopPropagation + élément <button>
// pour que le clic soit ignoré par le handler de sélection/ligne de DataGrid.
function openUserProfileCell(context, user, e) {
  e?.stopPropagation?.();
  if (user?.id) context?.openUserProfile?.(user);
}

function AssigneeRenderer({ data, context }) {
  if (!data) return null;
  const assignees = (data.assignees && data.assignees.length > 0) ? data.assignees : (data.assignedTo ? [data.assignedTo] : []);
  if (assignees.length === 0) return <span className="text-sm text-muted-foreground/60 italic">Non assigné</span>;
  if (assignees.length === 1) {
    const assignee = assignees[0];
    return (
      <div className="flex h-full items-center gap-2.5">
        <button
          type="button"
          onClick={(e) => openUserProfileCell(context, assignee, e)}
          title={`Voir le profil de ${assignee.fullName}`}
          className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <Avatar user={assignee} name={assignee.fullName} />
          <span className="text-sm font-medium text-foreground truncate hover:text-primary hover:underline">
            {assignee.fullName}
          </span>
        </button>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center gap-1.5">
      <div className="flex -space-x-1.5 overflow-hidden">
        {assignees.slice(0, 3).map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={(e) => openUserProfileCell(context, a, e)}
            title={`Voir le profil de ${a.fullName}`}
            className="rounded-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <Avatar user={a} name={a.fullName} />
          </button>
        ))}
      </div>
      <span className="text-xs font-semibold text-foreground truncate">
        {assignees.map((a, i) => (
          <button
            key={a.id}
            type="button"
            onClick={(e) => openUserProfileCell(context, a, e)}
            title={`Voir le profil de ${a.fullName}`}
            className="cursor-pointer hover:text-primary hover:underline rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            {i > 0 && ', '}{a.fullName.split(' ')[0]}
          </button>
        ))}
      </span>
    </div>
  );
}

function RequesterRenderer({ data, context }) {
  if (!data) return null;
  const reqName = data.requester?.fullName || data.sourceName || data.sourceEmail;
  // Afficher les demandeurs depuis requesterIds si disponible, sinon fallback sur secondaryRequester
  const allRequesterIds = data.requesterIds || [];
  const secondaryFromIds = allRequesterIds.length > 1;
  const secondaryName = data.secondaryRequester?.fullName;
  if (!reqName && !secondaryFromIds && !secondaryName) return <span className="text-sm text-muted-foreground/60 italic">—</span>;

  const avatar = (
    <Avatar user={data.requester} name={reqName} colorClass="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20" />
  );
  const nameCls = 'text-sm truncate';

  return (
    <div className="flex h-full items-center gap-2 font-medium text-foreground truncate">
      {data.requester?.id ? (
        <button
          type="button"
          onClick={(e) => openUserProfileCell(context, data.requester, e)}
          title={`Voir le profil de ${reqName}`}
          className="flex items-center gap-2 min-w-0 cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          {avatar}
          <span className={`${nameCls} hover:text-primary hover:underline`}>{reqName}</span>
        </button>
      ) : (
        <>
          {avatar}
          <span className={nameCls}>{reqName}</span>
        </>
      )}
      {secondaryFromIds && (
        <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold truncate" title={`${allRequesterIds.length - 1} autre(s) demandeur(s)`}>
          + {allRequesterIds.length - 1}
        </span>
      )}
      {!secondaryFromIds && secondaryName && (
        data.secondaryRequester?.id ? (
          <button
            type="button"
            onClick={(e) => openUserProfileCell(context, data.secondaryRequester, e)}
            title={`Voir le profil de ${secondaryName}`}
            className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold truncate cursor-pointer rounded hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            + {secondaryName}
          </button>
        ) : (
          <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold truncate" title={`2nd demandeur: ${secondaryName}`}>
            + {secondaryName}
          </span>
        )
      )}
    </div>
  );
}

function LocationRenderer({ data, context }) {
  if (!data) return null;
  if (!data.locationName) return <span className="text-sm text-muted-foreground/60 italic">—</span>;
  // Sans locationId pas de fiche à ouvrir (libellé dénormalisé seul) : nom brut.
  if (!data.locationId) {
    return (
      <div className="flex h-full items-center gap-2">
        <MapPin className="w-3.5 h-3.5 shrink-0 text-amber-500/60" />
        <span className="text-sm font-medium text-foreground truncate">{data.locationName}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        context?.openLocationInfo?.({ id: data.locationId, name: data.locationName });
      }}
      title="Voir la fiche du lieu"
      className="group/loc flex h-full items-center gap-2 w-full min-w-0 text-left cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
    >
      <MapPin className="w-3.5 h-3.5 shrink-0 text-amber-500/60 group-hover/loc:text-amber-500" />
      <span className="text-sm font-medium text-foreground truncate group-hover/loc:text-amber-600 dark:group-hover/loc:text-amber-400 group-hover/loc:underline">
        {data.locationName}
      </span>
    </button>
  );
}

function ObserverRenderer({ data, context }) {
  if (!data) return null;
  const observers = data.observers;
  if (!observers || observers.length === 0) return <span className="text-sm text-muted-foreground/60 italic">—</span>;
  return (
    <div className="flex h-full items-center gap-1.5 flex-wrap">
      {observers.slice(0, 2).map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={(e) => openUserProfileCell(context, o, e)}
          title={`Voir le profil de ${o.fullName}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-purple-500/10 text-purple-600 dark:text-purple-400 text-[10px] font-semibold cursor-pointer hover:bg-purple-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <Eye className="w-3 h-3" />
          {o.fullName}
        </button>
      ))}
      {observers.length > 2 && (
        <span className="text-[10px] text-muted-foreground font-medium">+{observers.length - 2}</span>
      )}
    </div>
  );
}

function DateCellRenderer({ value, titlePrefix }) {
  if (!value) return <span className="text-sm text-muted-foreground/40">—</span>;
  return (
    <span className="text-sm font-medium tabular-nums text-muted-foreground" title={`${titlePrefix} ${new Date(value).toLocaleString('fr-FR')}`}>
      {formatDateShort(value)}
    </span>
  );
}

// ── Ticket preview tooltip (hover sur bouton >) ─────────────────────────────
// Cache partagé entre les instances pour éviter de re-fetch le même ticket
const _previewCache = new Map();

function TicketPreviewTooltip({ ticketId, data, anchorRef }) {
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);

  // Position fixe basée sur le bouton
  useEffect(() => {
    if (!anchorRef?.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    setPos({ x: rect.left, y: rect.top });
  }, [anchorRef]);

  // Fetch lazy des followups + données enrichies
  useEffect(() => {
    if (!ticketId) return;
    if (_previewCache.has(ticketId)) {
      setPreview(_previewCache.get(ticketId));
      return;
    }
    let cancelled = false;
    setLoading(true);
    api.get(`/tickets/${ticketId}/preview`)
      .then((res) => {
        if (cancelled) return;
        _previewCache.set(ticketId, res.data);
        setPreview(res.data);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ticketId]);

  const st = STATUS_CONFIG[data?.status] || STATUS_CONFIG.NEW;
  const pr = PRIORITY_DOT[data?.priority] || PRIORITY_DOT.P4;

  // Calcul SLA restant
  const slaDue = preview?.slaResolutionDueAt;
  const slaBreached = preview?.slaBreachedAt;
  let slaPct = null;
  let slaLabel = null;
  if (slaDue && !slaBreached) {
    // Le SLA court depuis l'approbation (approvedAt), sinon depuis la création
    const slaStart = data?.approvedAt || data?.createdAt;
    const total = new Date(slaDue) - new Date(slaStart);
    const remaining = new Date(slaDue) - new Date();
    slaPct = Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
    const h = Math.floor(remaining / (1000 * 60 * 60));
    const m = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60));
    slaLabel = h > 0 ? `${h}h${m > 0 ? m : ''}` : `${m}min`;
  } else if (slaBreached) {
    slaPct = 0;
    slaLabel = 'Breach';
  }

  return createPortal(
    <div
      className="fixed z-[9999] pointer-events-none"
      style={{ left: pos.x, top: pos.y }}
    >
      <div className="relative -translate-x-full -translate-y-full -mt-1 -ml-2">
        <div className="rounded-xl border border-border/40 bg-surface shadow-2xl p-3 min-w-[280px] max-w-[340px] space-y-2">
          {/* Header : titre + badges */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-foreground leading-tight line-clamp-2">
              {data?.title || `Ticket #${data?.id}`}
            </p>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-bold ${st.bg}`}>
                {st.label}
              </span>
              <span className={`text-[10px] font-bold ${pr.text}`}>{pr.label}</span>
              {data?.category && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[9px] font-medium bg-surface-muted text-muted-foreground">
                  {data.category}
                </span>
              )}
              {data?.isMajorIncident && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400">
                  Majeur
                </span>
              )}
            </div>
          </div>

          {/* SLA jauge */}
          {slaPct !== null && (
            <div className="space-y-0.5">
              <div className="flex items-center justify-between">
                <span className="text-[9px] font-semibold text-muted-foreground">SLA résolution</span>
                <span className={`text-[9px] font-bold ${slaPct === 0 ? 'text-red-500' : slaPct < 25 ? 'text-amber-500' : 'text-emerald-600'}`}>
                  {slaLabel}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-border/40 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${slaPct === 0 ? 'bg-red-500' : slaPct < 25 ? 'bg-amber-400' : 'bg-emerald-500'}`}
                  style={{ width: `${Math.max(slaPct, 2)}%` }}
                />
              </div>
            </div>
          )}

          {/* Personnes */}
          <div className="space-y-1">
            {data?.requester?.fullName && (
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <User className="w-3 h-3 shrink-0" />
                <span className="font-semibold">Demandeur :</span>
                <span className="truncate">{data.requester.fullName}</span>
              </div>
            )}
            {data?.assignedTo?.fullName && (
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <User className="w-3 h-3 shrink-0" />
                <span className="font-semibold">Assigné :</span>
                <span className="truncate">{data.assignedTo.fullName}</span>
              </div>
            )}
            {preview?.team?.name && (
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <Tag className="w-3 h-3 shrink-0" />
                <span className="font-semibold">Équipe :</span>
                <span className="truncate">{preview.team.name}</span>
              </div>
            )}
            {data?.locationName && (
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <MapPin className="w-3 h-3 shrink-0" />
                <span className="truncate">{data.locationName}</span>
              </div>
            )}
          </div>

          {/* Source */}
          {(data?.source || data?.origin || preview?.sourceName) && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {data?.source && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[9px] font-medium bg-surface-muted text-muted-foreground">
                  {data.source}
                </span>
              )}
              {data?.origin && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[9px] font-medium bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400">
                  {data.origin}
                </span>
              )}
              {preview?.sourceName && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[9px] font-medium bg-surface-muted text-muted-foreground truncate max-w-[120px]">
                  {preview.sourceName}
                </span>
              )}
            </div>
          )}

          {/* Résumé IA tronqué */}
          {preview?.aiSummary && (
            <p className="text-[9px] text-muted-foreground leading-relaxed line-clamp-2 italic">
              {preview.aiSummary}
            </p>
          )}

          {/* Dates */}
          <div className="space-y-0.5 text-[9px] text-muted-foreground">
            <p><span className="font-semibold">Créé le :</span> {new Date(data?.createdAt).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
            {data?.solvedAt && (
              <p className="text-emerald-600 dark:text-emerald-400"><span className="font-semibold">Résolu le :</span> {new Date(data.solvedAt).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
            )}
          </div>

          {/* Derniers suivis */}
          {preview?.followups?.length > 0 && (
            <div className="border-t border-border/30 pt-1.5 space-y-1">
              <p className="text-[9px] font-semibold text-muted-foreground uppercase tracking-wide">Activité récente</p>
              {preview.followups.slice(0, 3).map((f) => (
                <div key={f.id} className="flex items-start gap-1.5">
                  <div className="w-1 h-1 rounded-full bg-primary mt-1.5 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-[9px] text-foreground font-medium leading-tight truncate">{f.author?.fullName || 'Anonyme'}</p>
                    <p className="text-[8px] text-muted-foreground line-clamp-1">{stripHtml(f.content)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}

          {loading && !preview && (
            <div className="flex items-center gap-1.5 text-[9px] text-muted-foreground">
              <div className="w-2.5 h-2.5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
              Chargement...
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

function ActionsRenderer({ data, context }) {
  if (!data) return null;
  const { canDelete, askDeleteOne, filterQs, currentUser } = context || {};
  const btnCls = "inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground";
  const [hovered, setHovered] = useState(false);
  const anchorRef = useRef(null);
  return (
    <div className="flex h-full items-center gap-1">
      {canDelete && (
        <button type="button" aria-label="Supprimer" className={btnCls}
          onClick={(e) => { e.stopPropagation(); askDeleteOne?.(data.id); }}>
          <Trash2 className="h-4 w-4" />
        </button>
      )}
      <div
        className="relative"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <Link
          ref={anchorRef}
          to={`/tickets/${data.id}${filterQs || ''}`}
          aria-label="Voir"
          onPointerEnter={() => preloadRoute(`/tickets/${data.id}`)}
          onFocus={() => preloadRoute(`/tickets/${data.id}`)}
          onPointerDown={() => warmTicketLink(data.id, currentUser)}
          className={btnCls}
          onClick={(e) => e.stopPropagation()}
        >
          <ChevronRight className="h-4 w-4" />
        </Link>
        {hovered && (
          <TicketPreviewTooltip ticketId={data.id} data={data} anchorRef={anchorRef} />
        )}
      </div>
    </div>
  );
}

// Transition partagée des vues (corbeille / rejetées / kanban / dossier /
// grille / table) : swap de vue en crossfade court, plus de « flash blanc »
// brutal entre table et grille. Entrée ease-out, sortie ease-in.
const VIEW_TRANSITION = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] } },
  exit: { opacity: 0, y: -6, transition: { duration: 0.13, ease: [0.4, 0, 1, 1] } },
};

function TableSkeleton() {
  return (
    <motion.div {...VIEW_TRANSITION} className="mx-4 sm:mx-6 lg:mx-8 mb-4 rounded-2xl border border-border/30 bg-surface overflow-hidden animate-pulse">
      <table className="w-full text-left">
        <thead>
          <tr className="border-b border-border/20 bg-surface-muted/50">
            {[...Array(7)].map((_, i) => (
              <th key={i} className="px-3 py-2.5">
                <div className="h-2.5 rounded bg-border/20 w-16" />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...Array(12)].map((_, row) => (
            <tr key={row} className="border-b border-border/10">
              <td className="px-3 py-2.5 w-6"><div className="h-2.5 w-2.5 rounded-full bg-border/20" /></td>
              <td className="px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <div className="h-2.5 w-10 rounded bg-border/20" />
                  <div className="h-3 w-28 rounded bg-border/15" />
                </div>
              </td>
              <td className="px-3 py-2.5"><div className="h-5 w-14 rounded-md bg-border/15" /></td>
              <td className="px-3 py-2.5"><div className="flex items-center gap-1.5"><div className="h-5 w-5 rounded-full bg-border/15" /><div className="h-2.5 w-16 rounded bg-border/15" /></div></td>
              <td className="px-3 py-2.5"><div className="flex items-center gap-1.5"><div className="h-5 w-5 rounded-full bg-border/15" /><div className="h-2.5 w-14 rounded bg-border/15" /></div></td>
              <td className="px-3 py-2.5"><div className="h-2.5 w-16 rounded bg-border/15" /></td>
              <td className="px-3 py-2.5"><div className="h-2.5 w-16 rounded bg-border/15" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </motion.div>
  );
}

function ColumnConfigPanel({ columns, onChange, onResetLayout }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all"
        title="Configurer les colonnes"
      >
        <Settings2 className="w-4 h-4" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full pt-1 z-40">
            <div className="rounded-xl border border-border/30 bg-surface shadow-xl p-2 min-w-[200px]">
              <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Colonnes</p>
              {columns.map((col) => (
                <label key={col.key} className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-medium text-foreground hover:bg-surface-muted cursor-pointer transition-colors">
                  <input
                    type="checkbox"
                    checked={col.visible}
                    onChange={() => {
                      const next = columns.map((c) => c.key === col.key ? { ...c, visible: !c.visible } : c);
                      onChange(next);
                      localStorage.setItem('tickets_columns', JSON.stringify(next));
                    }}
                    className="accent-primary w-3.5 h-3.5 rounded"
                  />
                  {col.label}
                </label>
              ))}
              <button
                type="button"
                onClick={() => { onResetLayout?.(); setOpen(false); }}
                className="w-full px-2 pt-2 mt-1 border-t border-border/20 text-left text-[11px] font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                title="Remet les colonnes telles que définies par le code (ordre et largeurs d'origine)"
              >
                Réinitialiser la disposition
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const DEFAULT_COLUMNS = [
  { key: 'numero', label: 'N°', visible: true },
  { key: 'ticket', label: 'Ticket', visible: true },
  { key: 'status', label: 'Statut', visible: true },
  { key: 'assignedTo', label: 'Assigné', visible: true },
  { key: 'requester', label: 'Demandeur', visible: true },
  { key: 'location', label: 'Lieu', visible: true },
  { key: 'observers', label: 'Observateurs', visible: true },
  { key: 'createdAt', label: 'Ouvert', visible: true },
  { key: 'updatedAt', label: 'Modifié', visible: true },
  { key: 'solvedAt', label: 'Résolu', visible: false },
  { key: 'closedAt', label: 'Fermé', visible: false },
  { key: 'description', label: 'Description', visible: false },
  { key: 'dernier_mail', label: 'Dernier mail', visible: false },
  { key: 'deuxieme_mail', label: '2ème mail', visible: false },
  { key: 'troisieme_mail', label: '3ème mail', visible: false },
  { key: 'quatrieme_mail', label: '4ème mail', visible: false },
];

// Champs de tri supportés par GET /tickets (paramètre sortBy) —
// doit rester aligné avec la whitelist du backend (ticket.routes.js).
const SERVER_SORTABLE = new Set(['id', 'createdAt', 'title', 'priority', 'status', 'assignedTo', 'requester', 'updatedAt']);

// ── Tri persisté ─────────────────────────────────────────────────────────────
// Le choix de tri est mémorisé dans le navigateur pour que l'utilisateur le
// retrouve à chaque visite, dans TOUS les modes d'affichage (tableau, grille,
// kanban, équipes, présentation) — pas seulement via les en-têtes du tableau.
const SORT_STORAGE_KEY = 'tickets_sort_state';
const DEFAULT_SORT = { sortBy: 'createdAt', sortOrder: 'asc' };

function loadSavedSort() {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT_STORAGE_KEY) || 'null');
    if (saved && SERVER_SORTABLE.has(saved.sortBy)) {
      return {
        sortBy: saved.sortBy,
        sortOrder: saved.sortOrder === 'desc' ? 'desc' : 'asc',
      };
    }
  } catch {}
  return { ...DEFAULT_SORT };
}

function saveSortState(sortBy, sortOrder) {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify({ sortBy, sortOrder }));
  } catch {} // quota dépassé / mode privé : le tri reste valable pour la session
}

function loadColumnConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem('tickets_columns'));
    if (Array.isArray(saved) && saved.length > 0) {
      const filtered = saved.filter((c) => c.key !== 'priority');
      // Migration : ajoute les colonnes apparues après la première sauvegarde
      // (ex. « N° ») en les insérant à leur position par défaut.
      for (const def of DEFAULT_COLUMNS) {
        if (!filtered.some((c) => c.key === def.key)) {
          filtered.splice(DEFAULT_COLUMNS.indexOf(def), 0, { ...def });
        }
      }
      return filtered;
    }
  } catch {}
  return DEFAULT_COLUMNS.map((c) => ({ ...c }));
}

// ── Disposition des colonnes (ordre + largeur), propre à chaque utilisateur ──
// Sauvegarde de l'état AG Grid (api.getColumnState) : F5, une autre session ou
// un retour sur la liste retrouvent exactement le même agencement.
function columnLayoutKey(userId) {
  return `tickets_column_layout_${userId || 'anon'}`;
}

function loadColumnLayout(userId) {
  try {
    const state = JSON.parse(localStorage.getItem(columnLayoutKey(userId)));
    return Array.isArray(state) && state.length > 0 ? state : null;
  } catch {
    return null;
  }
}

function saveColumnLayout(userId, state) {
  try {
    localStorage.setItem(columnLayoutKey(userId), JSON.stringify(state));
  } catch {} // quota dépassé / mode privé : on ignore, la disposition reste provisoire
}

/**
 * Fusionne la disposition enregistrée (ordre + largeurs + épinglage) dans les
 * colDefs AVANT le montage de la grille.
 *
 * AG Grid peint sa première image avec les largeurs des colDefs : si la
 * restauration attend l'événement onGridReady / applyColumnState, la table
 * s'affiche brièvement avec les largeurs par défaut (colonnes à dimension
 * réduite) puis « saute » vers la disposition enregistrée — un flash visible
 * à chaque affichage de la vue Tickets. En fusionnant dès les colDefs, la
 * première image est déjà la bonne et applyColumnState devient inoffensif.
 */
function mergeSavedColumnLayout(colDefs, saved) {
  if (!Array.isArray(saved) || saved.length === 0) return colDefs;
  const byColId = new Map();
  for (const s of saved) {
    if (s && s.colId && !byColId.has(s.colId)) byColId.set(s.colId, s);
  }

  const merged = colDefs.map((col) => {
    const s = byColId.get(col.colId || col.field);
    if (!s) return col; // colonne apparue depuis la sauvegarde : largeurs par défaut
    const next = { ...col };
    if ('pinned' in s) next.pinned = s.pinned ?? undefined;
    if ('flex' in s) {
      if (s.flex == null) {
        // flex:null = colonne redimensionnée à la main → largeur fixe enregistrée
        delete next.flex;
        if (s.width != null) next.width = s.width;
      } else {
        // Une colonne flex redistribue l'espace restant au premier layout :
        // on ne garde que flex (width serait de toute façon recalculé).
        next.flex = s.flex;
        delete next.width;
      }
    } else if (s.width != null) {
      next.width = s.width;
    }
    return next;
  });

  // Ordre enregistré, groupe par groupe (épinglé gauche / centre / épinglé droite).
  // Les colonnes absentes de la sauvegarde gardent leur position par défaut (fin
  // de leur groupe) — Array.sort est stable.
  const orderIndex = new Map();
  for (const s of saved) {
    if (s && s.colId && !orderIndex.has(s.colId)) orderIndex.set(s.colId, orderIndex.size);
  }
  const bySavedOrder = (a, b) =>
    (orderIndex.get(a.colId || a.field) ?? Number.MAX_SAFE_INTEGER) -
    (orderIndex.get(b.colId || b.field) ?? Number.MAX_SAFE_INTEGER);
  const group = (pinned) => merged.filter((c) => (c.pinned || null) === pinned).sort(bySavedOrder);
  return [...group('left'), ...group(null), ...group('right')];
}

function isDueOverdue(t) {
  if (!t.dueDate) return false;
  if (['SOLVED', 'CLOSED'].includes(t.status)) return false;
  return new Date(t.dueDate) < new Date();
}

function StatPill({ color, count, label, onClick }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold transition-all hover:scale-105 active:scale-95"
      style={{ backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`, color }}
    >
      <span className={`w-1.5 h-1.5 rounded-full`} style={{ backgroundColor: color }} />
      {count} {label}
    </button>
  );
}

function FormField({ label, children, error }) {
  return (
    <div>
      <label className="block text-[11px] font-bold uppercase tracking-wider text-on-surface-variant mb-1.5">{label}</label>
      {children}
      {error && <p className="mt-1 text-[10px] font-semibold text-red-500">{error}</p>}
    </div>
  );
}

const FIELD_CLS = "w-full px-3 py-2 text-sm bg-surface border border-outline-variant/30 rounded-xl text-on-surface placeholder-on-surface-variant/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all";

/* ── Flip Counter (style horloge mécanique) ──────────────────────────────── */
function FlipDigit({ digit }) {
  const [display, setDisplay] = useState(digit);
  const [prevDisplay, setPrevDisplay] = useState(digit);
  const [flipping, setFlipping] = useState(false);
  const prevRef = useRef(digit);

  useEffect(() => {
    if (digit !== prevRef.current) {
      setPrevDisplay(prevRef.current);
      prevRef.current = digit;
      setFlipping(true);
      const t = setTimeout(() => {
        setDisplay(digit);
        setFlipping(false);
      }, 250);
      return () => clearTimeout(t);
    }
  }, [digit]);

  const H = 34;
  const digitStyle = { fontSize: '18px', lineHeight: '1', color: 'var(--color-on-surface, #fff)', fontWeight: 700, fontVariantNumeric: 'tabular-nums', position: 'absolute', left: 0, right: 0, textAlign: 'center', height: `${H}px` };

  return (
    <div className="relative" style={{ width: '26px', height: `${H}px`, borderRadius: '8px', backgroundColor: 'var(--color-surface-container, #1c1b1f)', border: '1px solid var(--color-outline-variant, #444)' }}>
      {/* Static top half */}
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: `${H / 2}px`, overflow: 'hidden', borderRadius: '8px 8px 0 0', zIndex: 10 }}>
        <span style={digitStyle}>{display}</span>
      </div>
      {/* Static bottom half */}
      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: `${H / 2}px`, overflow: 'hidden', borderRadius: '0 0 8px 8px', zIndex: 10 }}>
        <span style={{ ...digitStyle, top: `-${H / 2}px` }}>{display}</span>
      </div>
      {/* Center line */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: '1px', zIndex: 20, backgroundColor: 'var(--color-surface, #000)', opacity: 0.5 }} />

      {/* Animated top flap — old value sliding down */}
      {flipping && (
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: `${H / 2}px`, overflow: 'hidden', borderRadius: '8px 8px 0 0', zIndex: 30, transformOrigin: 'bottom', animation: 'flipSlideDown 0.25s ease-in forwards' }}>
          <span style={digitStyle}>{prevDisplay}</span>
        </div>
      )}
      {/* Animated bottom flap — new value sliding up */}
      {flipping && (
        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: `${H / 2}px`, overflow: 'hidden', borderRadius: '0 0 8px 8px', zIndex: 30, transformOrigin: 'top', transform: `translateY(-${H / 2}px)`, animation: 'flipSlideUp 0.25s ease-out 0.12s forwards' }}>
          <span style={{ ...digitStyle, top: `-${H / 2}px` }}>{digit}</span>
        </div>
      )}
    </div>
  );
}

function FlipCounter({ value }) {
  const formatted = value.toLocaleString('fr-FR');

  return (
    <div className="flex items-center gap-1">
      {formatted.split('').map((ch, i) =>
        ch === '.' || ch === ',' ? (
          <span key={`sep-${i}`} className="text-base font-bold tabular-nums" style={{ color: 'var(--color-on-surface)' }}>.</span>
        ) : (
          <FlipDigit key={`d-${i}`} digit={ch} />
        )
      )}
    </div>
  );
}

// ── Helpers liste ─────────────────────────────────────────────────────────────

// Un filtre peut porter plusieurs valeurs (« NEW,OPEN »), sélectionnées dans la
// modale de filtres avancés. On normalise ici pour l'API, l'URL et les exports.
function serializeFilterValue(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(',');
  return value || '';
}

// Params communs à la liste, au refresh silencieux et à la sélection groupée
function buildListParams({ filters, debouncedSearch, searchField, sortBy, sortOrder, page, pageSize, viewMode }) {
  const loadAll = viewMode === 'kanban' || viewMode === 'folders' || viewMode === 'stage';
  const params = { page: loadAll ? 1 : page, limit: loadAll ? 500 : pageSize, sortBy, sortOrder };
  const status = serializeFilterValue(filters.status);
  const priority = serializeFilterValue(filters.priority);
  const source = serializeFilterValue(filters.source);
  const origin = serializeFilterValue(filters.origin);
  const category = serializeFilterValue(filters.category);
  const teamId = serializeFilterValue(filters.teamId);
  const assignedToId = serializeFilterValue(filters.assignedToId);
  if (status) params.status = status;
  if (priority) params.priority = priority;
  if (source) params.source = source;
  if (origin) params.origin = origin;
  if (category) params.category = category;
  if (teamId) params.teamId = teamId;
  if (assignedToId) params.assignedToId = assignedToId;
  if (filters.mine) params.mine = filters.mine;
  if (filters.aiProcessed) params.aiProcessed = filters.aiProcessed;
  if (filters.approvalStatus) params.approvalStatus = filters.approvalStatus;
  if (filters.closeSuggested) params.closeSuggested = filters.closeSuggested;
  if (filters.dateFrom) params.dateFrom = filters.dateFrom;
  if (filters.dateTo) params.dateTo = filters.dateTo;
  if (filters.slaBreached) params.slaBreached = filters.slaBreached;
  if (debouncedSearch) params.search = debouncedSearch;
  if (searchField) params.field = searchField;
  return params;
}

// Clé de cache de la liste : utilisateur + paramètres exacts de la requête.
function ticketsCacheKey(user, params) {
  return `tickets:${user?.id || 'anon'}:${user?.role || ''}:${new URLSearchParams(params).toString()}`;
}

// Deux réponses identiques → aucun setState : le polling de 15 s ne re-render
// le composant que si quelque chose a réellement changé.
function sameTicketList(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].updatedAt !== b[i].updatedAt || a[i].status !== b[i].status) return false;
  }
  return true;
}

// IDs à faire « clignoter » entre deux listes : tickets déjà affichés dont le
// statut, la priorité ou l'assignation a bougé, + tickets nouveaux arrivés en
// temps réel (socket/polling). Sert au flash visuel (carte + ligne AG Grid).
function findFlashedTicketIds(prevList, nextList) {
  if (!prevList || prevList.length === 0 || !nextList) return [];
  const prevById = new Map(prevList.map((t) => [t.id, t]));
  const changed = [];
  for (const t of nextList) {
    const old = prevById.get(t.id);
    if (!old) {
      // Ticket jamais vu : arrivé par socket/polling (même params → vrai ajout)
      changed.push(t.id);
      continue;
    }
    if (old.status !== t.status
      || old.priority !== t.priority
      || (old.assignedTo?.id ?? null) !== (t.assignedTo?.id ?? null)) {
      changed.push(t.id);
    }
  }
  return changed;
}

export default function Tickets() {
  const { user } = useAuth();
  const { autonomousMode } = useSystemSettings();
  // Plafond par RÔLE : un TECHNICIAN (comme un REQUESTER) consulte les tickets et ajoute des
  // suivis — il ne modifie jamais leurs éléments, quel que soit son groupe de permissions
  // (miroir du garde-fou serveur forbidTechnicianTicketEdits).
  const canEditTicketsRole = canEditTickets(user);
  const canAssign = canEditTicketsRole && (hasPermission(user, 'tickets.assign') || user?.role === 'HOTLINE' || user?.role === 'SUPERADMIN');
  const canApprove = canEditTicketsRole && (hasPermission(user, 'tickets.approve') || user?.role === 'HOTLINE' || user?.role === 'SUPERADMIN');
  const canDelete = canEditTicketsRole && hasPermission(user, 'tickets.delete');
  const canBulkDelete = canEditTicketsRole && hasPermission(user, 'tickets.bulkDelete');
  const canViewTeams = user?.role === 'TECHNICIAN' || canEditTicketsRole;
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  // Le détail d'un ticket est le principal écran suivant : on télécharge son
  // chunk en arrière-plan pendant que l'utilisateur parcourt la liste.
  useEffect(() => {
    let idleId = null;
    let timeoutId = null;
    const run = () => preloadRoute('/tickets/0');
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(run, { timeout: 1800 });
    } else {
      timeoutId = setTimeout(run, 900);
    }
    return () => {
      if (idleId !== null) window.cancelIdleCallback?.(idleId);
      if (timeoutId !== null) clearTimeout(timeoutId);
    };
  }, []);

  const [tickets, setTickets] = useState([]);
  const [serverStats, setServerStats] = useState({ open: 0, pending: 0, solved: 0, closed: 0, resolved: 0, p1: 0, p2: 0, ai: 0, unassigned: 0 });
  const [globalStats, setGlobalStats] = useState({ open: 0, pending: 0, solved: 0, closed: 0, resolved: 0, p1: 0, p2: 0, ai: 0, unassigned: 0, total: 0 });
  const [teams, setTeams] = useState([]);
  const [users, setUsers] = useState([]);
  const [locations, setLocations] = useState([]);

  // Liste déroulante Lieu : nom complet (chemin exact de la base) en libellé,
  // ville/adresse en sous-titre — un lieu ne peut être choisi QUE dans cette liste.
  const locationOptions = useMemo(
    () => locations.map((l) => ({
      value: String(l.id),
      label: l.completename || l.name,
      subLabel: [l.town, l.address].filter(Boolean).join(' — '),
    })),
    [locations]
  );
  const [categories, setCategories] = useState([]);
  const [glpiUsers, setGlpiUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const flatCategories = useMemo(() => flattenCategoryTree(categories), [categories]);
  const categoryOptions = useMemo(
    () => flatCategories.map((c) => ({
      value: c.name,
      label: c.label || c.name,
    })),
    [flatCategories]
  );
  const [templates, setTemplates] = useState([]);
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const templateOptions = useMemo(
    () => templates.map((t) => ({
      value: String(t.id),
      label: t.name,
      subLabel: t.category || undefined,
    })),
    [templates]
  );
  const priorityOptions = useMemo(
    () => PRIORITY_OPTIONS.map((p) => ({
      value: p,
      label: `${p} — ${p === 'P1' ? 'Critique' : p === 'P2' ? 'Haute' : p === 'P3' ? 'Moyenne' : 'Basse'}`,
    })),
    []
  );
  const typeOptions = useMemo(
    () => TYPE_OPTIONS.map((t) => ({ value: t.value, label: t.label })),
    []
  );
  const sourceOptions = useMemo(
    () => SOURCE_OPTIONS.map((s) => ({ value: s, label: s })),
    []
  );

  function extractLocationFromTitle(title) {
    if (!title || typeof title !== 'string') return null;
    const trimmed = title.trim();
    if (/^(re|fw|fwd)\s*:/i.test(trimmed)) return null;

    if (trimmed.includes(':')) {
      const parts = trimmed.split(':');
      const candidate = parts[0].trim();
      const rest = parts.slice(1).join(':').trim();
      if (candidate.length >= 2 && candidate.length <= 35 && rest.length > 0) {
        return candidate;
      }
    }

    const altMatch = trimmed.match(/^([A-Z0-9\s_'-]{2,35}?)\s*(?: - | \/ | \| )\s*(.+)$/i);
    if (altMatch) {
      const candidate = altMatch[1].trim();
      if (candidate.length >= 2 && altMatch[2].trim().length > 0) {
        return candidate;
      }
    }

    return null;
  }

  function findMatchingLocation(locName, locationList = []) {
    if (!locName) return null;
    const lower = locName.toLowerCase().trim();
    const exact = locationList.find(
      (l) => l.name?.toLowerCase().trim() === lower || l.completename?.toLowerCase().trim() === lower
    );
    if (exact) return exact;

    const partial = locationList.find(
      (l) =>
        l.name?.toLowerCase().includes(lower) ||
        l.completename?.toLowerCase().includes(lower)
    );
    return partial || null;
  }
  const [refreshing, setRefreshing] = useState(false);
  const isFirstLoad = useRef(true);
  const cacheAppliedRef = useRef(new Set());

  const { theme } = useTheme();
  const isDark = theme === 'dark';

  const [viewMode, setViewMode] = useState(() => localStorage.getItem('tickets_view_mode') || 'table');
  const isMobile = useIsMobile();
  const [filterPanelOpen, setFilterPanelOpen] = useState(false);
  // Aperçu latéral ouvert par double-clic sur une ligne (voir handleRowPreview)
  const [previewTicket, setPreviewTicket] = useState(null);
  const rowClickTimerRef = useRef(null);
  function clearRowClickTimer() {
    if (rowClickTimerRef.current) {
      clearTimeout(rowClickTimerRef.current);
      rowClickTimerRef.current = null;
    }
  }
  // Purge du timer de navigation différée si le composant est démonté
  useEffect(() => clearRowClickTimer, []);
  const warmTicket = useCallback((ticketId) => {
    if (!ticketId) return;
    preloadRoute(`/tickets/${ticketId}`);
    prefetchTicketDetail(ticketId, user);
  }, [user]);
  // Clic simple : navigation différée (~280 ms) pour laisser la place au
  // double-clic, qui ouvre le volet d'aperçu au lieu de quitter la liste.
  // Le chunk et les données de la fiche sont préchargés immédiatement.
  function handleRowOpen(id) {
    clearRowClickTimer();
    warmTicket(id);
    rowClickTimerRef.current = setTimeout(() => {
      rowClickTimerRef.current = null;
      navigate(`/tickets/${id}${buildFilterQueryString()}`);
    }, 280);
  }
  function handleRowPreview(ticket) {
    clearRowClickTimer();
    if (ticket) setPreviewTicket(ticket);
  }
  const [exportModalOpen, setExportModalOpen] = useState(false);
  // Fiches contextuelles ouvertes depuis les cellules de la grille :
  // clic sur un nom (demandeur / technicien / observateur) ou sur le lieu.
  const [profileUser, setProfileUser] = useState(null);
  const [locationInfo, setLocationInfo] = useState(null);
  const [showTrash, setShowTrash] = useState(false);
  const [trashItems, setTrashItems] = useState([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashTotal, setTrashTotal] = useState(0);

  // ── Vue « Suggestions rejetées » (tickets refusés, clôtures IA refusées,
  //    nouvelles demandes ignorées) — panneau latéral façon corbeille ──
  const [showRejected, setShowRejected] = useState(false);
  const [rejectedLoading, setRejectedLoading] = useState(false);
  const [rejectedData, setRejectedData] = useState({ tickets: [], closures: [], newRequests: [] });
  const [rejectedTab, setRejectedTab] = useState('tickets');

  // Pagination pour la corbeille et les rejetés
  const [trashPage, setTrashPage] = useState(1);
  const [rejectedPage, setRejectedPage] = useState(1);
  const [paginating, setPaginating] = useState(false);
  const [activeTab, setActiveTab] = useState('tickets');
  const [activePage, setActivePage] = useState(1);
  // Vue latérale (corbeille / rejetées) : masque la liste en render (les gardes des
  // callbacks et effets restent calqués sur showTrash, comme avant).
  const isSideView = showTrash || showRejected;
  const rejectedCounts = {
    tickets: rejectedData.tickets.length,
    closures: rejectedData.closures.length,
    newRequests: rejectedData.newRequests.length,
  };
  const rejectedTotal = rejectedCounts.tickets + rejectedCounts.closures + rejectedCounts.newRequests;
  const rejectedItems = rejectedTab === 'tickets'
    ? rejectedData.tickets
    : rejectedTab === 'closures'
      ? rejectedData.closures
      : rejectedData.newRequests;
  const rejectedEmptyLabel = rejectedTab === 'tickets'
    ? 'Aucun ticket rejeté'
    : rejectedTab === 'closures'
      ? 'Aucune clôture suggérée rejetée'
      : 'Aucune suggestion de nouvelle demande ignorée';

  const [sortBy, setSortBy] = useState(() => searchParams.get('sortBy') || loadSavedSort().sortBy);
  const [sortOrder, setSortOrder] = useState(() => searchParams.get('sortOrder') || loadSavedSort().sortOrder);

  // Mémorise le tri : l'utilisateur n'a plus à le refaire à chaque visite.
  useEffect(() => { saveSortState(sortBy, sortOrder); }, [sortBy, sortOrder]);

  const savedViewsKey = user ? `tickets_saved_views_${user.id}` : null;
  const [savedViews, setSavedViews] = useState(() => {
    try { return savedViewsKey ? JSON.parse(localStorage.getItem(savedViewsKey) || '[]') : []; } catch { return []; }
  });

  function persistSavedViews(views) {
    setSavedViews(views);
    if (savedViewsKey) localStorage.setItem(savedViewsKey, JSON.stringify(views));
  }

  // Nommer une vue : modale maison plutôt que window.prompt (natif, hors charte)
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [saveViewName, setSaveViewName] = useState('');

  function saveCurrentView() {
    if (!savedViewsKey) return;
    setSaveViewName('');
    setSaveViewOpen(true);
  }

  function commitSaveView() {
    const name = saveViewName.trim();
    if (!name) return;
    const view = { name, filters: { ...filters }, search: searchQuery, sortBy, sortOrder };
    const existing = savedViews.findIndex((v) => v.name === name);
    const next = existing >= 0 ? savedViews.map((v, i) => (i === existing ? view : v)) : [...savedViews, view];
    persistSavedViews(next);
    setSaveViewOpen(false);
    toast.success(`Vue « ${name} » enregistrée`);
  }

  function restoreView(view) {
    setFilters(view.filters || {});
    setSearchQuery(view.search || '');
    setDebouncedSearch(view.search || '');
    const fallbackSort = loadSavedSort();
    setSortBy(view.sortBy || fallbackSort.sortBy);
    setSortOrder(view.sortOrder || fallbackSort.sortOrder);
    setPage(1);
    toast.success(`Vue « ${view.name} » appliquée`);
  }

  function deleteSavedView(name) {
    persistSavedViews(savedViews.filter((v) => v.name !== name));
    toast.success('Vue supprimée');
  }

  const [filters, setFilters] = useState({
    status: searchParams.get('status') ?? DEFAULT_STATUS_FILTER,
    approvalStatus: searchParams.get('approvalStatus') || '',
    priority: searchParams.get('priority') || '',
    source: searchParams.get('source') || '',
    origin: searchParams.get('origin') || '',
    category: searchParams.get('category') || '',
    teamId: searchParams.get('teamId') || '',
    assignedToId: searchParams.get('assignedToId') || '',
    mine: searchParams.get('mine') || '',
    aiProcessed: searchParams.get('aiProcessed') || '',
    closeSuggested: searchParams.get('closeSuggested') || '',
    dateFrom: searchParams.get('dateFrom') || '',
    dateTo: searchParams.get('dateTo') || '',
    // Drill-down « SLA dépassés » (Pouls système, Évolution tickets) — paramètre backend slaBreached
    slaBreached: searchParams.get('slaBreached') || '',
  });

  const [showForm, setShowForm] = useState(searchParams.get('new') === '1');
  const [form, setForm] = useState(EMPTY_FORM);
  const [attachment, setAttachment] = useState(null);
  const attachmentInputRef = useRef(null);
  const [confirmRemoveAttachment, setConfirmRemoveAttachment] = useState(false);
  const [pastedImages, setPastedImages] = useState([]);
  const [customFieldDefs, setCustomFieldDefs] = useState([]);
  const [customValues, setCustomValues] = useState({});
  const [assetOptions, setAssetOptions] = useState([]);
  const [error, setError] = useState('');

  const availableCreationTeams = useMemo(() => {
    if (!form.observerIds || form.observerIds.length === 0) return teams;
    const obsSet = new Set(form.observerIds.map(Number));
    const matched = teams.filter((t) =>
      t.defaultObservers && t.defaultObservers.some((o) => obsSet.has(Number(o.id)))
    );
    return matched.length > 0 ? matched : teams;
  }, [teams, form.observerIds]);
  const [selectedIds, setSelectedIds] = useState([]);

  const [deleting, setDeleting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [duplicateSearch, setDuplicateSearch] = useState('');
  const [duplicateResults, setDuplicateResults] = useState([]);
  const [page, setPage] = useState(() => {
    const p = searchParams.get('page');
    return p ? parseInt(p, 10) : 1;
  });
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [pageSize, setPageSize] = useState(() => {
    const s = localStorage.getItem('tickets_page_size');
    return s ? parseInt(s, 10) : 50;
  });
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('search') || '');
  const [debouncedSearch, setDebouncedSearch] = useState(() => searchParams.get('search') || '');
  const [searchField, setSearchField] = useState(() => searchParams.get('field') || '');
  const debounceRef = useRef(null);
  const [columns, setColumns] = useState(loadColumnConfig);

  // Change le tri depuis un sélecteur (grille, kanban, équipes, présentation…).
  // Le tri par en-tête du tableau passe aussi par ces setters (handleGridSortChanged).
  function applySort(nextBy, nextOrder) {
    if (!SERVER_SORTABLE.has(nextBy)) return;
    setSortBy(nextBy);
    setSortOrder(nextOrder === 'desc' ? 'desc' : 'asc');
    setPage(1);
  }

  function changeViewMode(mode) {
    // La vue scène masque l'en-tête : on ferme d'abord corbeille / rejetées,
    // sinon leur contenu s'afficherait sans barre de navigation.
    if (mode === 'stage') { setShowTrash(false); setShowRejected(false); }
    setViewMode(mode);
    localStorage.setItem('tickets_view_mode', mode);
  }

  // Construit la query string qui REFLETTE l'état courant (filtres, tri, page, recherche).
  // Servie à la fois pour ÉCRIRE l'URL (effet suivant) et pour DÉTECTER une URL venue de
  // l'extérieur (effet « URL → état ») : si l'URL réelle diffère de ce reflet, c'est un lien.
  function buildUrlFromState() {
    const params = new URLSearchParams();
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (searchField) params.set('field', searchField);
    if (sortBy && sortBy !== 'createdAt') params.set('sortBy', sortBy);
    if (sortOrder && sortOrder !== 'asc') params.set('sortOrder', sortOrder);
    if (page && page !== 1) params.set('page', String(page));
    Object.entries(filters).forEach(([k, v]) => {
      const serialized = serializeFilterValue(v);
      if (serialized) params.set(k, serialized);
    });
    return params;
  }

  // État → URL : miroir en place (replace) pour ne pas polluer l'historique.
  useEffect(() => {
    setSearchParams(buildUrlFromState(), { replace: true });
  }, [debouncedSearch, searchField, sortBy, sortOrder, filters, page]);

  // URL → ÉTAT : les liens externes vers /tickets (?assignedToId=none depuis le Pouls
  // système, ?priority=P1 depuis un widget du tableau de bord…) ne faisaient RIEN quand
  // l'utilisateur était déjà sur /tickets : l'URL changeait, les filtres non, puis l'effet-
  // miroir ci-dessus réécrivait aussitôt l'URL d'origine. On ne réapplique donc QUE si
  // l'URL réelle diffère du reflet de l'état → aucun risque de boucle.
  useEffect(() => {
    if (buildUrlFromState().toString() === searchParams.toString()) return undefined;
    const nextFilters = {
      status: searchParams.get('status') ?? DEFAULT_STATUS_FILTER,
      approvalStatus: searchParams.get('approvalStatus') || '',
      priority: searchParams.get('priority') || '',
      source: searchParams.get('source') || '',
      origin: searchParams.get('origin') || '',
      category: searchParams.get('category') || '',
      teamId: searchParams.get('teamId') || '',
      assignedToId: searchParams.get('assignedToId') || '',
      mine: searchParams.get('mine') || '',
      aiProcessed: searchParams.get('aiProcessed') || '',
      closeSuggested: searchParams.get('closeSuggested') || '',
      dateFrom: searchParams.get('dateFrom') || '',
      dateTo: searchParams.get('dateTo') || '',
      slaBreached: searchParams.get('slaBreached') || '',
    };
    const nextSearch = searchParams.get('search') || '';
    const nextField = searchParams.get('field') || '';
    const savedSort = loadSavedSort();
    const nextSortBy = searchParams.get('sortBy') || savedSort.sortBy;
    const nextSortOrder = searchParams.get('sortOrder') || savedSort.sortOrder;
    const nextPage = parseInt(searchParams.get('page'), 10) || 1;

    // Application DIFFÉRÉE : react-hooks/set-state-in-effect refuse tout setState appelé
    // synchrone­ment dans le corps d'un effet (cf. AuthContext, qui passe par des callbacks).
    const id = setTimeout(() => {
      setFilters((prev) => (Object.keys(nextFilters).some((k) => (prev[k] || '') !== nextFilters[k]) ? nextFilters : prev));
      if (nextSearch !== debouncedSearch) {
        setSearchQuery(nextSearch);
        setDebouncedSearch(nextSearch);
      }
      if (nextField !== searchField) setSearchField(nextField);
      if (nextSortBy !== sortBy) setSortBy(nextSortBy);
      if (nextSortOrder !== sortOrder) setSortOrder(nextSortOrder);
      // filtre externe sans ?page → retour page 1
      if (nextPage !== page) setPage(nextPage);
    }, 0);
    return () => clearTimeout(id);
  }, [searchParams]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setPage(1);
    }, 300);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [searchQuery]);

  const showSelectionColumn = canBulkDelete || canAssign;

  function updateFilter(key, value) {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }

  // Application du brouillon de la modale de filtres avancés : un seul rendu,
  // un seul rechargement de liste (contrairement à un filtrage critère par critère).
  function applyFilters(next) {
    setFilters((prev) => ({ ...prev, ...next }));
    setPage(1);
  }

  // Construit la query string des filtres actifs — utilisée pour naviguer vers un ticket
  // afin que la navigation ‹ › dans la vue détail suive exactement le périmètre de cette liste.
  function buildFilterQueryString() {
    const p = new URLSearchParams();
    if (serializeFilterValue(filters.status)) p.set('status', serializeFilterValue(filters.status));
    if (serializeFilterValue(filters.priority)) p.set('priority', serializeFilterValue(filters.priority));
    if (serializeFilterValue(filters.source)) p.set('source', serializeFilterValue(filters.source));
    if (serializeFilterValue(filters.origin)) p.set('origin', serializeFilterValue(filters.origin));
    if (serializeFilterValue(filters.category)) p.set('category', serializeFilterValue(filters.category));
    if (serializeFilterValue(filters.teamId)) p.set('teamId', serializeFilterValue(filters.teamId));
    if (serializeFilterValue(filters.assignedToId)) p.set('assignedToId', serializeFilterValue(filters.assignedToId));
    if (filters.mine) p.set('mine', filters.mine);
    if (filters.aiProcessed) p.set('aiProcessed', filters.aiProcessed);
    if (filters.approvalStatus) p.set('approvalStatus', filters.approvalStatus);
    if (filters.closeSuggested) p.set('closeSuggested', filters.closeSuggested);
    if (filters.dateFrom) p.set('dateFrom', filters.dateFrom);
    if (filters.dateTo) p.set('dateTo', filters.dateTo);
    if (filters.slaBreached) p.set('slaBreached', filters.slaBreached);
    if (debouncedSearch) p.set('search', debouncedSearch);
    const qs = p.toString();
    return qs ? `?${qs}` : '';
  }

  // ── Visibility set for column config
  const visibleKeys = useMemo(() => {
    const set = new Set(['priority']);
    for (const c of columns) {
      if (c.visible) set.add(c.key);
    }
    return set;
  }, [columns]);

  function clearFilters() {
    setFilters({ status: '', priority: '', source: '', category: '', teamId: '', assignedToId: '', mine: '', aiProcessed: '', approvalStatus: '', closeSuggested: '', dateFrom: '', dateTo: '', slaBreached: '' });
    setSearchQuery('');
    setDebouncedSearch('');
    setSortBy('createdAt');
    setSortOrder('desc');
    setPage(1);
  }

  const loadTrash = useCallback(async function loadTrash() {
    setTrashLoading(true);
    try {
      const { data } = await api.get('/tickets/trash/list', { params: { page: trashPage, limit: 50 } });
      setTrashItems(data.items || []);
      setTrashTotal(data.total || 0);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur chargement corbeille');
    } finally {
      setTrashLoading(false);
    }
  }, [trashPage]);

  function openTrash() {
    setShowRejected(false);
    setShowTrash(true);
    setTrashPage(1);
    loadTrash();
  }

  const loadRejectedSuggestions = useCallback(async function loadRejectedSuggestions() {
    setRejectedLoading(true);
    try {
      const { data } = await api.get('/tickets/rejected-suggestions', { params: { page: rejectedPage, limit: 50 } });
      setRejectedData({
        tickets: data.tickets || [],
        closures: data.closures || [],
        newRequests: data.newRequests || [],
        total: data.total || 0,
      });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur chargement des suggestions rejetées');
    } finally {
      setRejectedLoading(false);
    }
  }, [rejectedPage]);

  function openRejected() {
    setShowTrash(false);
    setShowRejected(true);
    setRejectedPage(1);
    loadRejectedSuggestions();
  }

  async function recoverClosureSuggestion(id) {
    try {
      await api.post(`/tickets/${id}/recover-closure`);
      toast.success(`Suggestion de clôture réactivée sur le ticket #${id}`);
      loadRejectedSuggestions();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la réactivation');
    }
  }

  // Réintégration : le ticket rejeté repart en attente d'approbation et réapparaît dans la liste
  async function reinstateTicket(id) {
    try {
      await api.post(`/tickets/${id}/reinstate`);
      toast.success(`Ticket #${id} réintégré — remis en attente d'approbation`);
      loadRejectedSuggestions();
      loadTickets();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la réintégration');
    }
  }

  async function restoreFromTrash(id) {
    try {
      await api.post(`/tickets/${id}/restore`);
      toast.success(`Ticket #${id} restauré`);
      setTrashItems((prev) => prev.filter((t) => t.id !== id));
      loadTickets();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de la restauration');
    }
  }

  async function permanentDelete(id) {
    setConfirmDelete({ mode: 'permanent', id });
  }

  async function confirmPermanentDeleteAction() {
    if (!confirmDelete || confirmDelete.mode !== 'permanent') return;
    setDeleting(true);
    try {
      await api.delete(`/tickets/${confirmDelete.id}?permanent=true`);
      toast.success(`Ticket #${confirmDelete.id} définitivement supprimé`);
      setTrashItems((prev) => prev.filter((t) => t.id !== confirmDelete.id));
      setConfirmDelete(null);
    } catch (err) {
      const msg = err.response?.data?.error || 'Erreur lors de la suppression définitive';
      setError(msg);
      toast.error(msg);
    } finally {
      setDeleting(false);
    }
  }

  const loadTickets = useCallback(function loadTickets(isManualRefresh = false) {
    if (showTrash) return; // pas de polling pendant la vue corbeille
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const params = buildListParams({ filters, debouncedSearch, searchField, sortBy, sortOrder, page, pageSize, viewMode });
    const cacheKey = ticketsCacheKey(user, params);
    // Cache « stale-while-revalidate » : au premier affichage d'un jeu de
    // filtres dans cette session, on peint immédiatement la dernière liste
    // connue puis le réseau la rafraîchit sans spinner. Les rechargements
    // suivant (après une mutation) gardent l'état courant pour éviter un flash.
    let usedCache = false;
    if (!isManualRefresh && !cacheAppliedRef.current.has(cacheKey)) {
      cacheAppliedRef.current.add(cacheKey);
      const cached = readPageCache(cacheKey);
      if (cached) {
        usedCache = true;
        isFirstLoad.current = false;
        setTickets(cached.items || []);
        setTotalPages(cached.pages ?? 1);
        setTotalCount(cached.total ?? 0);
        if (cached.stats) setServerStats(cached.stats);
        setLoading(false);
      }
    }

    if (isManualRefresh) {
      setRefreshing(true);
    } else if (!usedCache) {
      if (isFirstLoad.current) setLoading(true);
      else setRefreshing(true);
    }
    api.get('/tickets', { params, signal: controller.signal })
      .then(({ data }) => {
        writePageCache(cacheKey, {
          items: data.items,
          pages: data.pages,
          total: data.total,
          stats: data.stats,
        });
        if (usedCache && sameTicketList(ticketsRef.current, data.items)) {
          // Rien n'a changé depuis le cache : pas de re-render inutile.
          setSelectedIds((prev) => (prev.length ? [] : prev));
          setTotalPages(data.pages);
          setTotalCount(data.total);
          if (data.stats) setServerStats(data.stats);
          return;
        }
        setTickets(data.items);
        setTotalPages(data.pages);
        setTotalCount(data.total);
        if (data.stats) setServerStats(data.stats);
        setSelectedIds((prev) => (prev.length ? [] : prev));
        if (isManualRefresh) toast.success('Tickets rafraîchis');
        if (!usedCache && !isFirstLoad.current && tableContainerRef.current) {
          tableContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        }
      })
      .catch((err) => {
        if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
        setError(err.response?.data?.error || 'Erreur de chargement');
      })
      .finally(() => {
        isFirstLoad.current = false;
        setLoading(false);
        setRefreshing(false);
      });
  }, [page, pageSize, sortBy, sortOrder, filters, debouncedSearch, searchField, viewMode, user?.id, user?.role]);

  // Réf de la liste affichée : compare avant de setState pendant le polling
  const ticketsRef = useRef(tickets);
  useEffect(() => { ticketsRef.current = tickets; }, [tickets]);

  // ── Flash « mis à jour » : feedback visuel des changements temps réel ──────
  // Un ticket dont le statut/priorité/assignation change (ou qui apparaît) est
  // mis en avant 1,4 s (anneau sur les cartes, fond sur les lignes AG Grid).
  const [flashIds, setFlashIds] = useState(() => new Set());
  const flashTimersRef = useRef(new Map());
  const flashTickets = useCallback(function flashTickets(ids) {
    if (!ids || ids.length === 0) return;
    // Effets (timers) HORS updater : StrictMode invoque les updaters deux fois.
    const fresh = ids.filter((id) => !flashTimersRef.current.has(id));
    for (const id of fresh) {
      const timer = setTimeout(() => {
        setFlashIds((cur) => { if (!cur.has(id)) return cur; const s = new Set(cur); s.delete(id); return s; });
        flashTimersRef.current.delete(id);
      }, 1400);
      flashTimersRef.current.set(id, timer);
    }
    if (fresh.length === 0) return;
    setFlashIds((prev) => {
      const next = new Set(prev);
      let added = false;
      for (const id of fresh) {
        if (next.has(id)) continue; // déjà en flash → on laisse courir
        next.add(id);
        added = true;
      }
      return added ? next : prev;
    });
  }, []);
  useEffect(() => () => { flashTimersRef.current.forEach((t) => clearTimeout(t)); }, []);

  const refreshTicketsSilently = useCallback(function refreshTicketsSilently() {
    const params = buildListParams({ filters, debouncedSearch, searchField, sortBy, sortOrder, page, pageSize, viewMode });
    const cacheKey = ticketsCacheKey(user, params);
    api.get('/tickets', { params }).then(({ data }) => {
      writePageCache(cacheKey, {
        items: data.items,
        pages: data.pages,
        total: data.total,
        stats: data.stats,
      });
      // Rien n'a bougé depuis le dernier fetch → pas de re-render
      if (sameTicketList(ticketsRef.current, data.items)) return;
      const flashed = findFlashedTicketIds(ticketsRef.current, data.items);
      if (flashed.length > 0) flashTickets(flashed);
      setTickets(data.items);
      setTotalPages(data.pages);
      setTotalCount(data.total);
      if (data.stats) setServerStats(data.stats);
    }).catch(() => {});
  }, [page, pageSize, sortBy, sortOrder, filters, debouncedSearch, searchField, viewMode, user?.id, user?.role]);

  useEffect(() => { loadTickets(); }, [filters, page, pageSize, debouncedSearch, searchField, sortBy, sortOrder, showTrash, viewMode]);

  // ── Stats globales (sans filtres) : toujours fixes ──
  const loadGlobalStats = useCallback(function loadGlobalStats() {
    api.get('/tickets', { params: { page: 1, limit: 1 } })
      .then(({ data }) => {
        if (data.stats) setGlobalStats({ ...data.stats, total: data.total });
      })
      .catch(() => {});
  }, []);

  useEffect(() => { loadGlobalStats(); }, [loadGlobalStats]);
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') loadGlobalStats();
    }, 30000);
    return () => clearInterval(id);
  }, [loadGlobalStats]);

  useEffect(() => {
    if (showTrash) return undefined; // fige le polling pendant la corbeille
    const intervalId = setInterval(() => {
      if (document.visibilityState === 'visible') refreshTicketsSilently();
    }, 15000);
    return () => clearInterval(intervalId);
  }, [refreshTicketsSilently, showTrash]);

  // ── Temps réel : re-fetch immédiat quand le serveur signale un changement ──
  // (ticket créé / mis à jour / assigné vu par SocketContext → CustomEvent)
  useEffect(() => {
    if (showTrash) return undefined;
    let debounceTimer = null;
    const onTicketsChanged = () => {
      if (document.visibilityState !== 'visible') return;
      // Debounce : les événements arrivent en rafale (création + assignation + mise à jour)
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => refreshTicketsSilently(), 700);
    };
    window.addEventListener('tickets:changed', onTicketsChanged);
    return () => {
      window.removeEventListener('tickets:changed', onTicketsChanged);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [refreshTicketsSilently, showTrash]);

  // ── Mémorisation du ticket ouvert : revenir à la fiche après un « retour » ──
  // Seul le bouton « retour » du navigateur (popstate) déclenche la redirection :
  // un clic délibéré sur le menu « Tickets » (sidebar) ou un rechargement ne doit
  // PAS renvoyer vers l'ancien ticket.
  useEffect(() => {
    const onPopState = () => {
      const pathname = window.location.pathname;
      // Ne rien faire si on est déjà sur une fiche ticket
      if (/^\/tickets\/\d+/.test(pathname)) return;

      const lastTicket = sessionStorage.getItem('iahub_last_opened_ticket');
      if (!lastTicket) return;

      warmTicket(lastTicket);
      navigate(`/tickets/${lastTicket}${buildFilterQueryString()}`, { replace: true });
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [navigate, buildFilterQueryString, warmTicket]);

  // ── Compteurs des chips de filtre (« P1 (12) ») ─────────────────────────────
  const [facetsData, setFacetsData] = useState(null);
  const facets = showTrash ? null : facetsData; // null en corbeille, sans setState dans l'effet
  useEffect(() => {
    if (showTrash) return undefined;
    let cancelled = false;
    const params = buildListParams({ filters, debouncedSearch, searchField, sortBy, sortOrder, page: 1, pageSize: 1, viewMode });
    api.get('/tickets/facets', { params })
      .then(({ data }) => { if (!cancelled) setFacetsData(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [filters, debouncedSearch, searchField, sortBy, sortOrder, viewMode, showTrash]);

  const tableContainerRef = useRef(null);
  const abortRef = useRef(null);
  const searchInputRef = useRef(null);

  // ── Navigation clavier dans la table (↑↓ + Enter, / pour chercher) ──────────
  // Curseur identifié par id d'affiché : aucun effet de reset nécessaire quand la liste change
  const [kbCursorId, setKbCursorId] = useState(null);
  const kbCursor = kbCursorId == null ? -1 : tickets.findIndex((t) => t.id === kbCursorId);
  const gridApiRef = useRef(null);

  const kbRowClass = useCallback((params) => {
    const classes = [];
    if (params.data?.id === kbCursorId) classes.push('kb-cursor-row');
    if (params.data?.id != null && flashIds.has(params.data.id)) classes.push('ticket-flash-row');
    return classes;
  }, [kbCursorId, flashIds]);
  // Flash + curseur clavier : AG Grid n'évalue getRowClass qu'au rendu des lignes → on force
  useEffect(() => { gridApiRef.current?.redrawRows(); }, [kbCursorId, flashIds]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); searchInputRef.current?.focus(); return; }
      const tag = e.target?.tagName;
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable;
      if (inField) return;
      if (e.key === '/') { e.preventDefault(); searchInputRef.current?.focus(); return; }
      if (showTrash) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!tickets.length) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const base = kbCursor >= 0 ? kbCursor : (delta > 0 ? -1 : 0);
        const next = Math.min(Math.max(base + delta, 0), tickets.length - 1);
        setKbCursorId(tickets[next].id);
        gridApiRef.current?.ensureIndexVisible(next);
        return;
      }
      if (e.key === 'Enter' && kbCursor >= 0 && tickets[kbCursor]) {
        e.preventDefault();
        warmTicket(tickets[kbCursor].id);
        navigate(`/tickets/${tickets[kbCursor].id}${buildFilterQueryString()}`);
        return;
      }
      if (e.key === 'Escape') setKbCursorId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tickets, kbCursor, showTrash, warmTicket]);

  function toggleSelect(id) {
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }
  function toggleSelectAll() {
    setSelectedIds((ids) => (ids.length === tickets.length ? [] : tickets.map((t) => t.id)));
  }

  // Sélectionner TOUS les tickets du filtre courant (toutes pages confondues),
  // pas seulement ceux de la page affichée — bouton proposé par DataGrid.
  const selectingAllRef = useRef(false);
  async function handleSelectAllFiltered() {
    if (selectingAllRef.current) return;
    selectingAllRef.current = true;
    try {
      const ids = [];
      let pageNum = 1;
      let pages = 1;
      do {
        const params = buildListParams({ filters, debouncedSearch, searchField, sortBy, sortOrder, page: pageNum, pageSize: 500, viewMode });
        const { data } = await api.get('/tickets', { params });
        for (const t of data.items || []) ids.push(t.id);
        pages = data.pages || 1;
        pageNum += 1;
      } while (pageNum <= pages && pageNum <= 20); // garde-fou : 10 000 tickets
      setSelectedIds(ids);
      toast.success(`${ids.length} ticket${ids.length > 1 ? 's' : ''} sélectionné${ids.length > 1 ? 's' : ''}`);
    } catch {
      toast.error('Impossible de sélectionner les tickets filtrés');
    } finally {
      selectingAllRef.current = false;
    }
  }

  const [bulkChanges, setBulkChanges] = useState({ status: '', priority: '', assignedToId: '' });
  const [bulkUpdating, setBulkUpdating] = useState(false);

  async function handleBulkUpdate() {
    const payload = { ids: selectedIds };
    if (bulkChanges.status) payload.status = bulkChanges.status;
    if (bulkChanges.priority) payload.priority = bulkChanges.priority;
    if (bulkChanges.assignedToId) payload.assignedToId = Number(bulkChanges.assignedToId);
    if (Object.keys(payload).length === 1) return toast.error('Choisissez une modification à appliquer');
    selectedIds.forEach((id) => markTicketUpdated(id));
    setBulkUpdating(true);
    try {
      const { data } = await api.post('/tickets/bulk-update', payload);
      toast.success(`${data.updatedCount}/${data.total} ticket(s) mis à jour`);
      if (data.failures?.length > 0) toast.error(`${data.failures.length} ticket(s) en échec`);
      setBulkChanges({ status: '', priority: '', assignedToId: '' });
      setSelectedIds([]);
      loadTickets();
    } catch (err) {
      toast.error(err.response?.data?.error || "Échec de l'opération groupée");
    } finally {
      setBulkUpdating(false);
    }
  }

  async function exportAll({ format: fmt = 'csv', scope = 'filtered', columns = [] } = {}) {
    const params = {};
    if (scope === 'filtered') {
      for (const key of ['status', 'priority', 'category', 'teamId', 'assignedToId', 'mine', 'approvalStatus', 'source', 'origin', 'aiProcessed', 'closeSuggested', 'dateFrom', 'dateTo']) {
        const v = serializeFilterValue(filters[key]);
        if (v !== undefined && v !== '' && v !== null) params[key] = v;
      }
      if (debouncedSearch) params.search = debouncedSearch;
    }
    params.sortBy = sortBy; params.sortOrder = sortOrder; params.format = fmt;
    if (columns.length > 0) params.columns = columns.join(',');
    try {
      const res = await api.get('/tickets/export', { params, responseType: 'blob' });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tickets_export_${new Date().toISOString().slice(0, 10)}.${fmt}`;
      document.body.appendChild(a); a.click(); a.remove();
      window.URL.revokeObjectURL(url);
      toast.success(`Export ${fmt.toUpperCase()} généré`);
    } catch {
      toast.error("Échec de l'export");
    }
  }

  const handleQuickStatusChange = useCallback(async (ticketId, newStatus, e) => {
    if (e) e.stopPropagation();
    markTicketUpdated(ticketId);
    try {
      await api.patch(`/tickets/${ticketId}`, { status: newStatus });
      toast.success(`Statut : ${STATUS_LABELS[newStatus] || newStatus}`);
      if (newStatus === 'SOLVED' || newStatus === 'CLOSED') celebrate(e);
      refreshTicketsSilently();
    } catch (err) {
      if (err.response?.data?.code === 'ACCOUNT_PROVISIONING_REQUIRED') {
        toast.error('Ouvrez la fiche du ticket et déclarez les opérations sur comptes applicatifs (création ou droits) avant de le résoudre.');
        return;
      }
      toast.error(err.response?.data?.error || 'Échec mise à jour statut');
    }
  }, []);

  const [confirmDelete, setConfirmDelete] = useState(null);
  const [pendingBulkUndo, setPendingBulkUndo] = useState(null); // { ids: [], count: N }
  const askDeleteOne = useCallback((id) => { setConfirmDelete({ mode: 'one', id }); }, []);
  function askDeleteSelected() { if (selectedIds.length > 0) setConfirmDelete({ mode: 'bulk' }); }

  async function confirmDeleteAction() {
    if (!confirmDelete) return;
    setDeleting(true); setError('');
    try {
      if (confirmDelete.mode === 'one') {
        await api.delete(`/tickets/${confirmDelete.id}`);
        toast.success('Ticket supprimé');
        loadTickets();
      } else {
        const idsToDelete = [...selectedIds];
        const { data } = await api.post('/tickets/bulk-delete', { ids: idsToDelete });
        const count = data?.deleted ?? idsToDelete.length;
        toast.success(`${count} ticket(s) supprimé(s)`);
        setSelectedIds([]);
        setBulkChanges({ status: '', priority: '', assignedToId: '' });
        loadTickets();
        setPendingBulkUndo({ ids: idsToDelete, count });
      }
      setConfirmDelete(null);
    } catch (err) {
      const msg = err.response?.data?.error || 'Erreur lors de la suppression';
      setError(msg);
      toast.error(msg);
    } finally {
      setDeleting(false);
    }
  }

  async function handleUndoBulkDelete() {
    if (!pendingBulkUndo) return;
    try {
      await api.post('/tickets/bulk-restore', { ids: pendingBulkUndo.ids });
      toast.success(`${pendingBulkUndo.count} ticket(s) restauré(s)`);
      loadTickets();
    } catch {
      toast.error('Erreur lors de la restauration');
    }
  }

  useEffect(() => {
    api.get('/locations').then(({ data }) => setLocations(data)).catch(() => {});
    api.get('/categories').then(({ data }) => setCategories(Array.isArray(data) ? data : data.categories || [])).catch((err) => {
      console.error('Erreur chargement catégories:', err);
      toast.error('Erreur lors du chargement des catégories');
    });
    api.get('/glpi/users').then(({ data }) => setGlpiUsers(data)).catch(() => {});
    api.get('/ticket-templates').then(({ data }) => setTemplates(data)).catch(() => {});
    api.get('/assets', { params: { pageSize: 200 } })
      .then(({ data }) => {
        const list = Array.isArray(data) ? data : (data.assets || []);
        setAssetOptions(list.map((a) => ({ id: a.id, label: a.name, subLabel: [a.serialNumber, a.inventoryNumber, a.model].filter(Boolean).join(' — ') || undefined })));
      }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!canViewTeams) return;
    api.get('/teams').then(({ data }) => setTeams(data)).catch(() => {});
    if (canAssign) {
      api.get('/users').then(({ data }) => setUsers(Array.isArray(data) ? data : (data.users || []))).catch(() => {});
    }
  }, [canViewTeams, canAssign]);

  useEffect(() => {
    const cat = flatCategories.find((c) => c.name === form.category);
    const params = cat ? { categoryId: cat.id } : {};
    api.get('/custom-fields', { params })
      .then(({ data }) => {
        const active = (data || []).filter((f) => f.isActive);
        setCustomFieldDefs(active);
        setCustomValues((prev) => {
          const ids = new Set(active.map((f) => String(f.id)));
          const next = {};
          for (const [k, v] of Object.entries(prev)) if (ids.has(k)) next[k] = v;
          return next;
        });
      }).catch(() => setCustomFieldDefs([]));
  }, [form.category]);

  // Images de la description : collage (Ctrl+V), fichier ou glisser-déposer
  function addFormImages(files) {
    const items = imageItemsFromFiles(files, 'ticket');
    if (items.length === 0) return;
    setPastedImages((prev) => [...prev, ...items]);
    toast.success(
      items.length > 1
        ? `${items.length} images ajoutées — elles partiront avec le ticket`
        : 'Image ajoutée — elle partira avec le ticket',
    );
  }

  function handlePaste(e) {
    const files = clipboardImageFiles(e);
    if (files.length === 0) return;
    e.preventDefault();
    addFormImages(files);
  }

  async function searchTicketsForDuplicate(query) {
    setDuplicateSearch(query);
    if (query.length < 1) { setDuplicateResults([]); return; }
    try {
      const { data } = await api.get(`/tickets?search=${encodeURIComponent(query)}&limit=8&status=NOT_CLOSED`);
      setDuplicateResults(data.items || []);
    } catch { setDuplicateResults([]); }
  }

  async function handleDuplicateFromTicket(ticketId) {
    setDuplicating(true);
    try {
      const { data: src } = await api.get(`/tickets/${ticketId}`);
      setForm({
        ...EMPTY_FORM,
        title: src.title || '',
        content: src.content || '',
        type: src.type || 'INCIDENT',
        category: src.category || '',
        source: src.source || 'Direct',
        priority: src.priority || 'P3',
        urgency: src.urgency || 'MEDIUM',
        impact: src.impact || 'MEDIUM',
        locationId: src.locationId ? String(src.locationId) : '',
        teamId: src.teamId ? String(src.teamId) : '',
        assignedToId: src.assignedToId ? String(src.assignedToId) : '',
        assigneeIds: (src.assignees || []).map((a) => a.id),
        requesterIds: (src.requesterIds || []),
        observerIds: (src.observers || []).map((o) => o.id),
        assetIds: (src.assets || []).map((a) => a.id),
        dueDate: src.dueDate ? src.dueDate.slice(0, 10) : '',
      });
      setDuplicateResults([]);
      setDuplicateSearch('');
      toast.info(`Ticket #${src.id} dupliqué — modifiez les champs nécessaires`);
    } catch (err) {
      toast.error('Impossible de charger le ticket source');
    } finally {
      setDuplicating(false);
    }
  }

  async function handleCreate(e) {
    e.preventDefault(); setError(''); setCreating(true);
    try {
      let finalLocationId = form.locationId;

      // Détection & suggestion automatique de lieu si aucun lieu n'a été choisi dans la liste déroulante
      if (!finalLocationId && form.title) {
        const candidateLocName = extractLocationFromTitle(form.title);
        if (candidateLocName) {
          const matched = findMatchingLocation(candidateLocName, locations);
          if (matched) {
            finalLocationId = String(matched.id);
            toast.info(`Lieu "${matched.name}" détecté depuis le titre et associé au ticket.`);
          } else {
            // Création automatique du nouveau lieu (ex: "DSI")
            try {
              const { data: newLoc } = await api.post('/locations', { name: candidateLocName });
              finalLocationId = String(newLoc.id);
              toast.success(`Nouveau lieu "${newLoc.name}" créé et associé au ticket.`);
              api.get('/locations').then(({ data }) => setLocations(data)).catch(() => {});
            } catch (err) {
              console.warn('[Tickets] Impossible de créer le lieu automatiquement:', err.message);
            }
          }
        }
      }

      const payload = new FormData();
      Object.entries({ ...form, locationId: finalLocationId }).forEach(([key, value]) => {
        if (key === 'assigneeIds') { if (value && value.length > 0) payload.append('assigneeIds', JSON.stringify(value)); return; }
        if (key === 'observerIds') { if (value.length > 0) payload.append('observerIds', JSON.stringify(value)); return; }
        if (key === 'assetIds') { if (value.length > 0) payload.append('assetIds', JSON.stringify(value)); return; }
        if (key === 'requesterIds') { if (value && value.length > 0) payload.append('requesterIds', JSON.stringify(value)); return; }
        if (value !== '' && value !== undefined && value !== null) payload.append(key, value);
      });

      if (pastedImages.length > 0) {
        let content = form.content || '';
        pastedImages.forEach((img, idx) => {
          payload.append('images', img.file);
          content += `\n\n<!--IMAGE_${idx}-->`;
        });
        payload.set('content', content);
      }

      if (Object.keys(customValues).length > 0) payload.append('customFields', JSON.stringify(customValues));
      if (attachment) payload.append('attachment', attachment);
      markCreationStarted();
      await api.post('/tickets', payload, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast.success('Ticket créé');
      revokeImageItems(pastedImages);
      setPastedImages([]);
      setForm(EMPTY_FORM); setCustomValues({}); setAttachment(null); setShowForm(false); setSearchParams({});
      loadTickets();
    } catch (err) {
      setError(err.response?.data?.error || 'Erreur lors de la création');
    } finally {
      setCreating(false);
    }
  }

  function toggleForm() {
    if (showForm) {
      revokeImageItems(pastedImages);
      setPastedImages([]);
      setAttachment(null);
      setConfirmRemoveAttachment(false);
      if (attachmentInputRef.current) attachmentInputRef.current.value = '';
    }
    setShowForm((v) => !v);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (next.get('new') === '1') next.delete('new'); else next.set('new', '1');
      return next;
    });
  }

  function applyTemplate(templateId) {
    setSelectedTemplate(templateId);
    if (!templateId) return;
    const t = templates.find((x) => String(x.id) === String(templateId));
    if (!t) return;
    setForm((prev) => ({
      ...prev,
      title: (t.title || prev.title).toLocaleUpperCase('fr-FR'),
      content: t.content || prev.content,
      priority: t.priority || prev.priority,
      category: t.category || prev.category,
      type: t.type || prev.type,
      source: t.source || prev.source,
      urgency: t.urgency || prev.urgency,
      impact: t.impact || prev.impact,
      locationId: t.locationId || prev.locationId,
      teamId: t.teamId || prev.teamId,
      assignedToId: t.assignedToId || prev.assignedToId,
      dueDate: t.dueDate || prev.dueDate,
    }));
    toast.success(`Modèle « ${t.name} » appliqué`);
  }

  useEffect(() => {
    if (!showForm) return;
    const onKey = (e) => { if (e.key === 'Escape') toggleForm(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showForm]);

  const activeFilterCount = [
    filters.status, filters.priority, filters.source, filters.category,
    filters.teamId, filters.assignedToId, filters.mine, filters.aiProcessed,
    filters.approvalStatus, filters.closeSuggested, filters.dateFrom, filters.dateTo,
    filters.slaBreached, filters.origin,
  ].map(serializeFilterValue).filter(Boolean).length;

  // ── AG Grid column definitions (Katalyst pinned style) ─────────────────────
  // Disposition enregistrée (ordre + largeurs) — relue quand « Réinitialiser la
  // disposition » vide le localStorage, pour que les colDefs repartent des
  // largeurs d'origine définies dans le code.
  const [columnLayoutRevision, setColumnLayoutRevision] = useState(0);
  const savedColumnLayout = useMemo(
    () => loadColumnLayout(user?.id),
    [user?.id, columnLayoutRevision]
  );

  // Query string des filtres actifs, partagé aux renderers AG Grid : tous les points
  // d'entrée vers la fiche doivent transmettre les filtres pour la navigation ‹ ›.
  const filterQs = useMemo(() => buildFilterQueryString(), [filters, debouncedSearch]);

  const agGridContext = useMemo(() => ({
    debouncedSearch,
    filterQs,
    currentUser: user ? { id: user.id, role: user.role, teamId: user.teamId } : null,
    canAssign,
    canDelete,
    handleQuickStatusChange,
    askDeleteOne,
    navigate,
    STATUS_OPTIONS: MANUAL_STATUS_OPTIONS,
    STATUS_LABELS,
    // Clic dans une cellule (nom / lieu) → fiche contextuelle (modal)
    openUserProfile: setProfileUser,
    openLocationInfo: setLocationInfo,
  }), [debouncedSearch, filterQs, user, canAssign, canDelete, handleQuickStatusChange, askDeleteOne, navigate, setProfileUser, setLocationInfo]);

  const gridColumnDefs = useMemo(() => {
    const cols = [];

    if (showSelectionColumn) {
      cols.push({
        colId: 'selection',
        headerCheckboxSelection: true,
        checkboxSelection: true,
        width: 48,
        pinned: 'left',
        suppressMenu: true,
        resizable: false,
        sortable: false,
        filter: false,
        suppressMovable: true,
      });
    }

    if (visibleKeys.has('numero')) {
      cols.push({
        field: 'id',
        headerName: 'N°',
        width: 78,
        pinned: 'left',
        cellRenderer: TicketNumberRenderer,
      });
    }

    if (visibleKeys.has('ticket')) {
      cols.push({
        field: 'title',
        headerName: 'TICKET',
        flex: 2,
        minWidth: 280,
        cellRenderer: TicketInfoRenderer,
        valueFormatter: (p) => p.data?.title || '',
      });
    }

    if (visibleKeys.has('status')) {
      cols.push({
        field: 'status',
        headerName: 'STATUT',
        width: 160,
        cellRenderer: StatusRenderer,
      });
    }

    if (visibleKeys.has('assignedTo')) {
      cols.push({
        field: 'assignedTo',
        headerName: 'ASSIGNÉ',
        width: 180,
        cellRenderer: AssigneeRenderer,
        valueGetter: (p) => (p.data?.assignees && p.data.assignees.length > 0) ? p.data.assignees.map((a) => a.fullName).join(', ') : (p.data?.assignedTo?.fullName || ''),
      });
    }

    if (visibleKeys.has('requester')) {
      cols.push({
        field: 'requester',
        headerName: 'DEMANDEUR',
        width: 180,
        cellRenderer: RequesterRenderer,
        valueGetter: (p) => p.data?.requester?.fullName || p.data?.sourceName || '',
      });
    }

    if (visibleKeys.has('location')) {
      cols.push({
        field: 'location',
        headerName: 'LIEU',
        width: 160,
        cellRenderer: LocationRenderer,
        valueGetter: (p) => p.data?.locationName || '',
        sortable: false, // pas de tri serveur sur locationName
      });
    }

    if (visibleKeys.has('observers')) {
      cols.push({
        field: 'observers',
        headerName: 'OBSERVATEURS',
        width: 200,
        cellRenderer: ObserverRenderer,
        valueGetter: (p) => (p.data?.observers || []).map((o) => o.fullName).join(', '),
        sortable: true,
        comparator: (a, b) => (a || '').localeCompare(b || '', 'fr', { sensitivity: 'base' }),
      });
    }

    if (visibleKeys.has('createdAt')) {
      cols.push({
        field: 'createdAt',
        headerName: 'OUVERT',
        width: 120,
        valueFormatter: (p) => formatDateTimeShort(p.value),
      });
    }

    if (visibleKeys.has('updatedAt')) {
      cols.push({
        field: 'updatedAt',
        headerName: 'MODIFIÉ',
        width: 120,
        valueFormatter: (p) => formatDateTimeShort(p.value),
      });
    }

    if (visibleKeys.has('solvedAt')) {
      cols.push({
        field: 'solvedAt',
        headerName: 'RÉSOLU',
        width: 120,
        valueFormatter: (p) => formatDateTimeShort(p.value),
      });
    }

    if (visibleKeys.has('closedAt')) {
      cols.push({
        field: 'closedAt',
        headerName: 'Fermé',
        width: 120,
        valueFormatter: (p) => formatDateTimeShort(p.value),
      });
    }

    // Actions column — pinned right (always visible)
    cols.push({
      colId: 'actions',
      headerName: '',
      width: 80,
      pinned: 'right',
      cellRenderer: ActionsRenderer,
      sortable: false,
      filter: false,
      suppressMenu: true,
      resizable: false,
      suppressMovable: true,
    });

    // Réflète le tri serveur sur les en-têtes : AG Grid v36 n'a plus d'option
    // `sortModel` — l'état initial de tri passe par colDef.sort.
    const serverSort = SERVER_SORTABLE.has(sortBy) ? (sortOrder === 'asc' ? 'asc' : 'desc') : null;
    for (const col of cols) {
      col.sort = (col.field === sortBy && serverSort) ? serverSort : undefined;
    }

    // Disposition enregistrée fusionnée DANS les colDefs : AG Grid peint la
    // première image avec ces largeurs — sans ça, la table apparaît brièvement
    // avec les colonnes à dimension réduite (largeurs par défaut) puis « saute »
    // vers la disposition enregistrée au moment où applyColumnState s'exécute.
    return mergeSavedColumnLayout(cols, savedColumnLayout);
  }, [visibleKeys, showSelectionColumn, setSortBy, setSortOrder, sortBy, sortOrder, savedColumnLayout]);

  // Tri par en-tête → tri SERVEUR (clé 'id' supportée par l'API, ex. colonne « N° »).
  // Sans ça, un clic d'en-tête ne trierait que la page courante et serait écrasé
  // par le refresh silencieux toutes les 15 s.
  const handleGridSortChanged = useCallback((event) => {
    const cols = event.api?.getColumnState?.() || [];
    const sorted = cols.find((c) => c.sort);
    // AG Grid v36 : ColumnState.sort vaut 'asc' | 'desc' (plus 'ascending'/'descending')
    const dir = sorted?.sort === 'asc' || sorted?.sort === 'desc' ? sorted.sort : null;
    if (dir && SERVER_SORTABLE.has(sorted.colId)) {
      setSortBy(sorted.colId);
      setSortOrder(dir);
    } else {
      // Tri effacé (3e clic) ou colonne non triable côté serveur → tri par défaut
      setSortBy('createdAt');
      setSortOrder('desc');
    }
    setPage(1);
  }, [setSortBy, setSortOrder]);

  // ── Disposition des colonnes (ordre + largeur), persistée par utilisateur ──
  // AG Grid repart des largeurs des colDefs dès que les définitions changent
  // (ajout du tri, colonne masquée/réaffichée) : on réapplique la disposition
  // enregistrée à chaque nouveau jeu de colonnes, et à la mise en place du grid.
  const columnLayoutTimer = useRef(null);
  // Vrai pendant un apply/reset : AG Grid redéclenche columnMoved/columnResized
  // sur ces opérations — il ne faut pas réécrire la sauvegarde qu'on applique.
  const applyingLayoutRef = useRef(false);

  const writeColumnLayout = useCallback((api) => {
    if (!api || applyingLayoutRef.current) return;
    // Uniquement largeur/ordre/pinning : le tri vit dans l'URL (sortBy/sortOrder)
    const state = (api.getColumnState?.() || [])
      .filter((c) => c?.colId)
      .map(({ colId, width, flex, pinned }) => ({ colId, width, flex, pinned }));
    if (state.length) saveColumnLayout(user?.id, state);
  }, [user?.id]);

  const persistColumnLayout = useCallback((api) => {
    if (!api || applyingLayoutRef.current) return;
    clearTimeout(columnLayoutTimer.current);
    // Anti-rafale : un drag de redimensionnement émet beaucoup d'événements
    columnLayoutTimer.current = setTimeout(() => writeColumnLayout(api), 400);
  }, [writeColumnLayout]);

  const applyColumnLayout = useCallback((api) => {
    const saved = loadColumnLayout(user?.id);
    if (!api || !saved) return;
    // Une modification en attente (déplacement de colonne, puis tri) est écrite
    // AVANT la réapplication : sinon elle serait écrasée par l'état enregistré.
    if (columnLayoutTimer.current) {
      clearTimeout(columnLayoutTimer.current);
      columnLayoutTimer.current = null;
      writeColumnLayout(api);
    }
    // Colonnes retirées depuis la sauvegarde (config qui a évolué) : ignorées
    const available = new Set((api.getColumns?.() || []).map((c) => c.getColId()));
    const state = saved.filter((s) => s && available.has(s.colId));
    if (state.length === 0) return;
    applyingLayoutRef.current = true;
    try {
      api.applyColumnState({ state, applyOrder: true });
    } finally {
      // Les événements AG Grid sont dispatchés pendant l'apply (synchrone) :
      // verrou relâché ensuite, puis on fige l'état complet (une colonne
      // réaffichée depuis le panneau n'était pas encore dans la sauvegarde).
      setTimeout(() => {
        applyingLayoutRef.current = false;
        writeColumnLayout(api);
      }, 0);
    }
  }, [user?.id, writeColumnLayout]);

  const handleGridReady = useCallback((event) => {
    gridApiRef.current = event.api;
    applyColumnLayout(event.api);
  }, [applyColumnLayout]);

  const handleColumnStateChanged = useCallback((event) => {
    persistColumnLayout(event.api);
  }, [persistColumnLayout]);

  // Recolle la disposition à chaque nouveau jeu de colonnes (visibilité, tri…)
  useEffect(() => {
    const api = gridApiRef.current;
    if (api) applyColumnLayout(api);
  }, [gridColumnDefs, applyColumnLayout]);

  // Après « Réinitialiser la disposition », les colDefs repartent des largeurs
  // du code. AG Grid ne relit PAS les largeurs des colDefs sur des colonnes déjà
  // créées (ni via resetColumnState) : on réapplique explicitement l'état par
  // défaut, une seule fois, dans le rendu qui suit le vidage du localStorage.
  const lastResetRevisionRef = useRef(0);
  useEffect(() => {
    if (columnLayoutRevision === lastResetRevisionRef.current) return;
    lastResetRevisionRef.current = columnLayoutRevision;
    const api = gridApiRef.current;
    if (!api) return;
    applyingLayoutRef.current = true;
    try {
      api.applyColumnState({
        state: gridColumnDefs.map((col) => ({
          colId: col.colId || col.field,
          width: col.width,
          flex: col.flex ?? null,
          pinned: col.pinned ?? null,
        })),
        applyOrder: true,
      });
    } finally {
      setTimeout(() => { applyingLayoutRef.current = false; }, 0);
    }
  }, [columnLayoutRevision, gridColumnDefs]);

  // Une écriture programmée après démontage n'a plus rien à écrire
  useEffect(() => () => clearTimeout(columnLayoutTimer.current), []);

  function resetColumnLayout() {
    try { localStorage.removeItem(columnLayoutKey(user?.id)); } catch {}
    // Les colDefs fusionnées repartent des largeurs du code, puis l'API de la
    // grille est resynchronisée dans l'effet lié à columnLayoutRevision.
    setColumnLayoutRevision((v) => v + 1);
    toast.success('Disposition des colonnes réinitialisée');
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full w-full min-w-0 gap-0">

      {/* ── COMPACT HEADER ──────────────────────────────────────────────────── */}
      <div className={`flex items-center gap-3 px-4 sm:px-6 py-3 border-b border-border/20 bg-surface shrink-0 ${viewMode === 'stage' ? 'hidden' : ''}`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <Ticket className="w-4.5 h-4.5 text-primary shrink-0" />
          <h1 className="text-[15px] font-black tracking-tight text-foreground whitespace-nowrap">Tickets</h1>
          {totalCount > 0 && (
            <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md bg-surface-muted text-[10px] font-bold text-muted-foreground tabular-nums">
              {totalCount}
            </span>
          )}
        </div>

        <span className="hidden sm:flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          Live
        </span>

        <div className="flex-1" />

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setExportModalOpen(true)}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all"
            title="Exporter"
          >
            <FileSpreadsheet className="w-4 h-4" />
          </button>

          <button onClick={() => loadTickets(true)} disabled={refreshing}
            className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all disabled:opacity-40" title="Rafraîchir">
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          <div className="flex items-center p-0.5 rounded-lg border border-border/30 bg-surface-muted gap-0.5">
          {[
            { mode: 'table', Icon: Table, label: 'Tableau' },
            { mode: 'grid', Icon: LayoutGrid, label: 'Grille' },
            { mode: 'kanban', Icon: KanbanSquare, label: 'Kanban' },
            { mode: 'folders', Icon: FolderOpen, label: 'Équipes' },
            { mode: 'stage', Icon: Presentation, label: 'Présentation' },
          ].map(({ mode, Icon, label }) => (
              <button key={mode} onClick={() => changeViewMode(mode)} title={label}
                className={`p-1.5 rounded-md transition-all ${viewMode === mode ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                <Icon className="w-3.5 h-3.5" />
              </button>
            ))}
          </div>

          {canBulkDelete && (
            <button onClick={openTrash}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                showTrash ? 'bg-amber-500/10 text-amber-600 border-amber-500/30' : 'border-border/30 text-muted-foreground hover:text-foreground hover:bg-surface-muted'
              }`} title="Corbeille — tickets supprimés (restaurables)">
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Corbeille</span>
            </button>
          )}

          {canApprove && (
            <button onClick={openRejected}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                showRejected ? 'bg-red-500/10 text-red-600 border-red-500/30' : 'border-border/30 text-muted-foreground hover:text-foreground hover:bg-surface-muted'
              }`} title="Suggestions rejetées — tickets refusés, clôtures IA refusées, nouvelles demandes ignorées">
              <Ban className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Rejetées</span>
              {rejectedTotal > 0 && (
                <span className="min-w-4 h-4 px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[9px] font-black tabular-nums">
                  {rejectedTotal}
                </span>
              )}
            </button>
          )}

          {viewMode === 'table' && !isSideView && (
            <ColumnConfigPanel columns={columns} onChange={setColumns} onResetLayout={resetColumnLayout} />
          )}

          <button onClick={() => setFilterPanelOpen(true)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
              activeFilterCount > 0
                ? 'bg-primary/10 text-primary border-primary/30'
                : 'border-border/30 text-muted-foreground hover:text-foreground hover:bg-surface-muted'
            }`}>
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Filtres</span>
            {activeFilterCount > 0 && (
              <span className="min-w-4 h-4 px-1 flex items-center justify-center rounded-full bg-primary text-primary-foreground text-[9px] font-bold tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </button>

          <button onClick={toggleForm}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity shadow-sm">
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Nouveau</span>
          </button>
        </div>
      </div>

      {/* ── STATS BAR ──────────────────────────────────────────────────────── */}
      <div className={`grid grid-cols-2 sm:grid-cols-4 gap-3 px-4 sm:px-6 py-3 shrink-0 ${viewMode === 'stage' ? 'hidden' : ''}`}>
        {[
          { label: 'Total', value: globalStats.total, filterVal: '', color: 'text-on-surface', borderActive: 'border-on-surface/40' },
          { label: 'Ouverts', value: (globalStats.open || 0) + (globalStats.pending || 0), filterVal: 'OPEN_GROUP', color: 'text-amber-600 dark:text-amber-400', borderActive: 'border-amber-500/60' },
          { label: 'Résolus', value: globalStats.solved ?? 0, filterVal: 'SOLVED', color: 'text-emerald-600 dark:text-emerald-400', borderActive: 'border-emerald-500/60' },
          { label: 'Fermés', value: globalStats.closed ?? 0, filterVal: 'CLOSED', color: 'text-slate-600 dark:text-slate-400', borderActive: 'border-slate-500/60' },
        ].map((s) => {
          const isActive = s.filterVal !== '' && (
            filters.status === s.filterVal ||
            (s.filterVal === 'OPEN_GROUP' && filters.status === 'PENDING_GROUP')
          );
          return (
            <button
              key={s.label}
              type="button"
              onClick={() => updateFilter('status', isActive ? '' : s.filterVal)}
              className={`bg-surface-container rounded-xl p-3 text-center transition-all cursor-pointer hover:bg-surface-container-high border-2 ${
                isActive ? `${s.borderActive} shadow-xs` : 'border-transparent'
              }`}
            >
              <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-on-surface-variant font-medium">{s.label}</p>
            </button>
          );
        })}
      </div>

      {/* ── FILTER BAR ─────────────────────────────────────────────────────── */}
      <div className={viewMode === 'stage' ? 'hidden' : ''}>
      <TicketFilterBar
        filters={filters}
        onUpdate={updateFilter}
        onClear={clearFilters}
        onOpenDrawer={() => setFilterPanelOpen(true)}
        activeFilterCount={activeFilterCount}
        teams={teams}
        users={users}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onClearSearch={() => { setSearchQuery(''); setDebouncedSearch(''); setSearchField(''); setPage(1); }}
        searchField={searchField}
        onSearchFieldChange={(f) => { setSearchField(f); setPage(1); }}
        searchInputRef={searchInputRef}
        sortBy={sortBy}
        sortOrder={sortOrder}
        onSortChange={applySort}
        sortOptions={TICKET_SORT_OPTIONS}
        currentUser={user ? { id: user.id, role: user.role, teamId: user.teamId } : null}
        facets={facets}
        onSelectTicket={(id) => { warmTicket(id); navigate(`/tickets/${id}`); }}
      />
      </div>

      {/* ── MAIN CONTENT ────────────────────────────────────────────────────── */}
      <div ref={tableContainerRef} className="flex-1 min-h-0 relative flex flex-col">
        {error && (
          <div className="mx-4 sm:mx-6 lg:mx-8 mt-3 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-500" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError('')} className="p-1 hover:bg-red-500/20 rounded cursor-pointer"><X className="w-3.5 h-3.5" /></button>
          </div>
        )}

        {refreshing && !loading && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold bg-surface border border-border/30 shadow-md text-muted-foreground">
              <RefreshCw className="w-3 h-3 animate-spin" /> Mise à jour...
            </div>
          </div>
        )}

        <AnimatePresence mode="wait" initial={false}>
        {loading && (viewMode !== 'stage' || tickets.length === 0) ? (
          <TableSkeleton key="skeleton" />
        ) : showTrash ? (
          /* ── CORBEILLE (soft delete + rollback) ── */
          <motion.div key="trash" {...VIEW_TRANSITION} className="flex-1 min-h-0 flex flex-col gap-3 px-4 sm:px-6 lg:px-8 py-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <h3 className="text-sm font-bold text-on-surface flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-amber-500" />
                Corbeille — {trashPage} / {Math.ceil(trashTotal / 50)} page(s), {trashTotal} ticket(s) supprimé(s)
              </h3>
              <button onClick={() => setShowTrash(false)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-border/30 text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all">
                <X className="w-3.5 h-3.5" /> Fermer
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground -mt-1">
              Les tickets ici ne sont plus visibles dans les vues principales et exclus des exports/statistiques. Restaurez-les ou supprimez-les définitivement.
            </p>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher dans la corbeille..."
                  className="flex-1 min-w-0 rounded-lg border border-border/40 bg-background pl-8 pr-3 py-1.5 text-sm text-on-surface placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    aria-label="Effacer la recherche"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button onClick={() => setTrashPage((p) => Math.max(1, p - 1))}
                disabled={trashPage <= 1}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border/30 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                <ChevronLeft className="w-3.5 h-3.5" /> Précédent
              </button>
              <span className="text-xs text-muted-foreground">
                Page {trashPage} sur {Math.ceil(trashTotal / 50)} · {trashItems.length} affichés
              </span>
              <button onClick={() => setTrashPage((p) => p + 1)}
                disabled={trashPage >= Math.ceil(trashTotal / 50)}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border/30 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                Suivant <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {trashLoading ? (
              <div className="flex items-center justify-center py-10 text-muted-foreground text-xs gap-2">
                <RefreshCw className="w-4 h-4 animate-spin" /> Chargement...
              </div>
            ) : trashItems.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-muted-foreground/50 text-sm italic">La corbeille est vide</div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {trashItems.map((t) => (
                  <div key={t.id} className="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-border/20 bg-surface hover:border-border/40 transition-all">
                    <span className="text-xs font-mono font-bold text-muted-foreground w-12 shrink-0">#{t.id}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-on-surface truncate">{t.title}</p>
                      <p className="text-[10px] text-muted-foreground">
                        Supprimé {t.deletedAt ? new Date(t.deletedAt).toLocaleString('fr-FR') : ''}
                        {t.deletedBy?.fullName ? ` par ${t.deletedBy.fullName}` : ''}
                        {t.requester ? ` · demandeur ${t.requester.fullName}` : ''}
                      </p>
                    </div>
                    <button onClick={() => restoreFromTrash(t.id)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-bold hover:bg-emerald-500/20 transition-colors cursor-pointer">
                      <ArchiveRestore className="w-3.5 h-3.5" /> Restaurer
                    </button>
                    <button onClick={() => permanentDelete(t.id)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 text-red-500 text-xs font-semibold hover:bg-red-500/10 transition-colors cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5" /> Définitif
                    </button>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        ) : showRejected ? (
          /* ── SUGGESTIONS REJETÉES (décisions négatives de la Hotline) ── */
          <motion.div key="rejected" {...VIEW_TRANSITION} className="flex-1 min-h-0 flex flex-col gap-3 px-4 sm:px-6 lg:px-8 py-3">
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher dans les rejetés..."
                  className="flex-1 min-w-0 rounded-lg border border-border/40 bg-background pl-8 pr-3 py-1.5 text-sm text-on-surface placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    aria-label="Effacer la recherche"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <h3 className="text-sm font-bold text-on-surface flex items-center gap-2">
                <Ban className="w-4 h-4 text-red-500" />
                Suggestions rejetées — Page {rejectedPage} · {rejectedTotal} élément(s)
              </h3>
              <button onClick={() => setShowRejected(false)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-border/30 text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all">
                <X className="w-3.5 h-3.5" /> Fermer
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground -mt-1">
              Tickets refusés par la Hotline, clôtures suggérées par l'IA puis refusées et suggestions de nouvelles demandes ignorées.
            </p>

            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { key: 'tickets', label: 'Tickets rejetés', count: rejectedCounts.tickets, Icon: Ban },
                { key: 'closures', label: 'Clôtures IA', count: rejectedCounts.closures, Icon: CheckCircle2 },
                { key: 'newRequests', label: 'Nouvelles demandes', count: rejectedCounts.newRequests, Icon: Ticket },
              ].map(({ key, label, count, Icon }) => (
                <button key={key} onClick={() => setRejectedTab(key)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                    rejectedTab === key
                      ? 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/40'
                      : 'border-border/30 text-muted-foreground hover:text-foreground hover:bg-surface-muted'
                  }`}>
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{label}</span>
                  <span className="sm:hidden">{label.split(' ')[0]}</span>
                  <span className="min-w-4 h-4 px-1 flex items-center justify-center rounded-full bg-surface-muted text-[9px] font-black tabular-nums">{count}</span>
                </button>
              ))}
            </div>

              <div className="flex items-center gap-2">
                <button onClick={() => setRejectedPage((p) => Math.max(1, p - 1))}
                  disabled={rejectedPage <= 1}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border/30 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                    <ChevronLeft className="w-3.5 h-3.5" /> Précédent
                </button>
                <span className="text-xs text-muted-foreground">
                  Page {rejectedPage} · {rejectedTotal} éléments au total
                </span>
                <button onClick={() => setRejectedPage((p) => p + 1)}
                  disabled={rejectedPage >= Math.ceil(rejectedTotal / 50)}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border/30 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                    Suivant <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            {rejectedLoading ? (
              <div className="flex items-center justify-center py-10 text-muted-foreground text-xs gap-2">
                <RefreshCw className="w-4 h-4 animate-spin" /> Chargement...
              </div>
            ) : rejectedItems.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-muted-foreground/50 text-sm italic">{rejectedEmptyLabel}</div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {rejectedItems.map((item) => {
                  const id = item.id ?? item.ticketId;
                  const isClosure = rejectedTab === 'closures';
                  const isNewRequest = rejectedTab === 'newRequests';
                  const when = isNewRequest ? item.dismissedAt : (isClosure ? item.rejectedAt : item.approvedAt);
                  const reason = item.rejectionReason
                    || (isNewRequest ? item.summary : null)
                    || null;
                  return (
                    <div key={id} className="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-border/20 bg-surface hover:border-border/40 transition-all">
                      <span className="text-xs font-mono font-bold text-muted-foreground w-12 shrink-0">#{id}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-on-surface truncate">{item.title}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {isNewRequest ? 'Ignorée' : 'Rejetée'} {when ? new Date(when).toLocaleString('fr-FR') : ''}
                          {isNewRequest && item.dismissedBy ? ` par ${item.dismissedBy}` : ''}
                          {!isNewRequest && item.requester ? ` · demandeur ${item.requester.fullName}` : ''}
                          {isNewRequest && item.sender ? ` · expéditeur ${item.sender}` : ''}
                          {!isNewRequest && item.status ? ` · ${item.status}` : ''}
                        </p>
                        {reason && (
                          <p className="text-[10px] text-muted-foreground/80 truncate" title={reason}>Motif : {reason}</p>
                        )}
                      </div>
                      {!isClosure && !isNewRequest && canApprove && (
                        <button onClick={() => reinstateTicket(id)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-bold hover:bg-emerald-500/20 transition-colors cursor-pointer">
                          <RotateCcw className="w-3.5 h-3.5" /> Réintégrer
                        </button>
                      )}
                      {isClosure && item.canRecover && (
                        <button onClick={() => recoverClosureSuggestion(id)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 text-xs font-bold hover:bg-cyan-500/20 transition-colors cursor-pointer">
                          <RefreshCw className="w-3.5 h-3.5" /> Réactiver
                        </button>
                      )}
                      <button onClick={() => { setShowRejected(false); warmTicket(id); navigate(`/tickets/${id}`); }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border/30 text-muted-foreground text-xs font-semibold hover:text-foreground hover:bg-surface-muted transition-colors cursor-pointer">
                        <Eye className="w-3.5 h-3.5" /> Ouvrir
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </motion.div>
        ) : viewMode === 'stage' ? (
          /* ── VUE SCÈNE — présentation plein écran, un ticket à la fois ── */
          <motion.div key="stage" {...VIEW_TRANSITION} className="flex-1 min-h-0 overflow-hidden">
            <TicketStageView
              tickets={tickets}
              filterQs={filterQs}
              sortBy={sortBy}
              sortOrder={sortOrder}
              onSortChange={applySort}
              onOpen={(id) => { warmTicket(id); navigate(`/tickets/${id}${filterQs}`); }}
              onExit={() => changeViewMode('table')}
            />
          </motion.div>
        ) : viewMode === 'kanban' ? (
          <motion.div key="kanban" {...VIEW_TRANSITION} className="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
            <KanbanBoard
              tickets={tickets} canAssign={canAssign}
              onStatusChange={(ticket, newStatus) => handleQuickStatusChange(ticket.id, newStatus)}
              filterQs={filterQs}
            />
          </motion.div>
        ) : viewMode === 'folders' ? (
          <motion.div key="folders" {...VIEW_TRANSITION} className="flex-1 min-h-0 overflow-auto">
            <TeamFolderView tickets={tickets} teams={teams} filterQs={filterQs} />
          </motion.div>
        ) : viewMode === 'grid' ? (
          /* ── GRID VIEW ── */
          <motion.div key="grid" {...VIEW_TRANSITION} className="p-4 sm:p-6 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            <AnimatePresence mode="popLayout">
              {tickets.map((t, i) => (
                <TicketCard key={t.id} t={t} query={debouncedSearch} index={i} flash={flashIds.has(t.id)}
                  onClick={() => handleRowOpen(t.id)}
                  onDoubleClick={() => handleRowPreview(t)}
                  onOpenUser={setProfileUser}
                  onOpenLocation={setLocationInfo} />
              ))}
            </AnimatePresence>
            {tickets.length === 0 && (
              <div className="col-span-full py-16">
                <EmptyState icon="tickets" title="Aucun ticket trouvé" description="Modifie les filtres ou crée un nouveau ticket." />
              </div>
            )}
          </motion.div>
        ) : viewMode === 'table' && isMobile ? (
          /* ── TABLE VIEW — variante mobile : AG Grid est illisible sous 640px ── */
          <motion.div key="table-cards" {...VIEW_TRANSITION} className="p-4 space-y-3 overflow-auto">
            {tickets.map((t, i) => (
              <TicketCard key={t.id} t={t} query={debouncedSearch} index={i} flash={flashIds.has(t.id)}
                onClick={() => handleRowOpen(t.id)}
                onDoubleClick={() => handleRowPreview(t)}
                onOpenUser={setProfileUser}
                onOpenLocation={setLocationInfo} />
            ))}
            {tickets.length === 0 && (
              <EmptyState icon="tickets" title="Aucun ticket trouvé" description="Modifie les filtres ou crée un nouveau ticket." />
            )}
          </motion.div>
        ) : (
          /* ── TABLE VIEW (AG Grid with pinned columns — Katalyst style) ── */
          <motion.div key="table" {...VIEW_TRANSITION} className="flex-1 min-h-0 mx-4 sm:mx-6 lg:mx-8 mt-3.5 mb-4 flex flex-col">
            <div className="flex-1 min-h-0 rounded-2xl border border-outline-variant/30 bg-surface-container-lowest overflow-hidden flex flex-col">
              <DataGrid
                columns={gridColumnDefs}
                rowData={tickets}
                context={agGridContext}
                rowSelection={showSelectionColumn ? 'multiple' : undefined}
                selectedIds={selectedIds}
                onSelectionChange={setSelectedIds}
                pagination={false}
                loading={false}
                headerHeight={44}
                rowHeight={60}
                suppressRowClickSelection={!!showSelectionColumn}
                onRowClick={(data) => handleRowOpen(data.id)}
                noRowsText="Aucun ticket trouvé"
                totalFilteredCount={showSelectionColumn ? totalCount : undefined}
                onSelectAllFiltered={handleSelectAllFiltered}
                extraGridOptions={{
                  onSortChanged: handleGridSortChanged,
                  onGridReady: handleGridReady,
                  onColumnResized: handleColumnStateChanged,
                  onColumnMoved: handleColumnStateChanged,
                  getRowClass: kbRowClass,
                  // Double-clic → volet d'aperçu (garde identique à DataGrid.onRowClicked)
                  onRowDoubleClicked: (e) => {
                    const target = e.event?.target;
                    if (target instanceof Element
                      && target.closest('button, a, input, select, textarea, label, [role="button"], [role="tab"], [role="checkbox"]')) return;
                    if (e.data) handleRowPreview(e.data);
                  },
                }}
                className="rounded-2xl overflow-hidden flex-1"
              />
            </div>
          </motion.div>
        )}
        </AnimatePresence>
      </div>

      {/* ── BULK ACTIONS BAR ──────────────────────────────────────────────── */}
      <div className="fixed bottom-4 sm:bottom-6 inset-x-0 z-50 flex justify-center px-3 pointer-events-none">
        <AnimatePresence>
          {selectedIds.length > 0 && (
            <BulkActionsBar count={selectedIds.length} filteredCount={totalCount} onClear={() => { setSelectedIds([]); setBulkChanges({ status: '', priority: '', assignedToId: '' }); }}>
              {canAssign && (
                <>
                  <select value={bulkChanges.status} onChange={(e) => setBulkChanges((b) => ({ ...b, status: e.target.value }))}
                    className="text-xs font-semibold px-2 py-1.5 rounded-lg border border-border/40 bg-background text-foreground cursor-pointer focus:outline-none">
                    <option value="">Statut…</option>
                    {MANUAL_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                  </select>
                  <select value={bulkChanges.priority} onChange={(e) => setBulkChanges((b) => ({ ...b, priority: e.target.value }))}
                    className="text-xs font-semibold px-2 py-1.5 rounded-lg border border-border/40 bg-background text-foreground cursor-pointer focus:outline-none">
                    <option value="">Priorité…</option>
                    {PRIORITY_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                  <select value={bulkChanges.assignedToId} onChange={(e) => setBulkChanges((b) => ({ ...b, assignedToId: e.target.value }))}
                    className="text-xs font-semibold px-2 py-1.5 rounded-lg border border-border/40 bg-background text-foreground cursor-pointer focus:outline-none max-w-[120px]">
                    <option value="">Assigner…</option>
                    <option value="none">Non assigné</option>
                    {users.filter((u) => u.isActive && u.role !== 'REQUESTER').map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
                  </select>
                  <button onClick={handleBulkUpdate} disabled={bulkUpdating}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity disabled:opacity-50">
                    <CheckSquare className="w-3.5 h-3.5" />
                    {bulkUpdating ? 'Application…' : 'Appliquer'}
                  </button>
                </>
              )}
              {canBulkDelete && (
                <button onClick={askDeleteSelected} disabled={deleting}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 text-red-500 text-xs font-semibold hover:bg-red-500/10 transition-colors disabled:opacity-50">
                  <Trash2 className="w-3.5 h-3.5" />
                  Supprimer
                </button>
              )}
            </BulkActionsBar>
          )}
        </AnimatePresence>
      </div>

      {/* ── UNDO TOAST (après suppression bulk) ──────────────────────────── */}
      {pendingBulkUndo && (
        <UndoToast message={`${pendingBulkUndo.count} ticket${pendingBulkUndo.count > 1 ? 's' : ''} supprimé${pendingBulkUndo.count > 1 ? 's' : ''}`} onUndo={handleUndoBulkDelete} />
      )}

      {/* ── PAGINATION ───────────────────────────────────────────────────────── */}
      {!['kanban', 'folders', 'stage'].includes(viewMode) && (
      <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 sm:px-6 py-3 border-t border-border/20 bg-surface shrink-0">
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
          <span className="font-medium tabular-nums">
            {totalCount > 0
              ? `${Math.min((page - 1) * pageSize + 1, totalCount)}–${Math.min(page * pageSize, totalCount)} sur ${totalCount.toLocaleString('fr-FR')}`
              : '0 résultat'}
          </span>
          <div className="w-px h-3.5 bg-border/40" />
          <select value={pageSize}
            onChange={(e) => { const v = Number(e.target.value); setPageSize(v); localStorage.setItem('tickets_page_size', String(v)); setPage(1); }}
            className="text-[11px] font-semibold px-2 py-1 rounded-lg border border-border/40 bg-background text-foreground cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary/20 transition-all">
            {[25, 50, 100, 200].map((n) => <option key={n} value={n}>{n}/page</option>)}
          </select>
        </div>

        {/* Nombre de résultats au centre — Flip Counter */}
        <div className="flex items-center gap-2">
          <FlipCounter value={totalCount} />
          <span className="text-sm font-bold tabular-nums" style={{ color: 'var(--color-on-surface)' }}>
            ticket{totalCount > 1 ? 's' : ''}
          </span>
        </div>

        <PaginationButtons page={page} totalPages={Math.max(totalPages, 1)} onPageChange={setPage} />
      </div>
      )}

      {/* ── MODALE DE FILTRES AVANCÉS ────────────────────────────────────────── */}
      <TicketFilterModal
        key="tickets-filter-modal"
        open={filterPanelOpen}
        onClose={() => setFilterPanelOpen(false)}
        activeFilterCount={activeFilterCount}
        filters={filters} onApply={applyFilters} onClear={clearFilters}
        teams={teams} users={users} flatCategories={flatCategories}
        savedViews={savedViews} onSaveView={saveCurrentView}
        onRestoreView={restoreView} onDeleteSavedView={deleteSavedView}
      />

      {/* ── DRAWER D'APERÇU TICKET (double-clic) ────────────────────────────── */}
      <TicketPreviewDrawer
        key="tickets-preview-drawer"
        open={!!previewTicket}
        ticket={previewTicket}
        filterQs={filterQs}
        onClose={() => setPreviewTicket(null)}
      />

      {/* ── SAVE VIEW MODAL (nommage) ─────────────────────────────────────────── */}
      {createPortal(
        <AnimatePresence>
          {saveViewOpen && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                onClick={() => setSaveViewOpen(false)} className="fixed inset-0 bg-black/60 backdrop-blur-sm cursor-pointer" />
              <motion.div
                initial={{ opacity: 0, scale: 0.97, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 12 }} transition={{ type: 'spring', duration: 0.3, bounce: 0.1 }}
                role="dialog" aria-modal="true" aria-label="Enregistrer la vue"
                className="relative w-full max-w-sm rounded-2xl border border-border/40 bg-surface p-5 shadow-2xl z-10"
              >
                <div className="flex items-center gap-2.5 mb-4">
                  <div className="p-1.5 bg-primary/10 rounded-lg">
                    <ListChecks className="w-4 h-4 text-primary" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-foreground">Enregistrer la vue</h3>
                    <p className="text-[11px] text-muted-foreground">Filtres, recherche et tri seront restaurés tels quels.</p>
                  </div>
                </div>
                <input
                  autoFocus
                  type="text"
                  value={saveViewName}
                  onChange={(e) => setSaveViewName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') commitSaveView(); if (e.key === 'Escape') setSaveViewOpen(false); }}
                  placeholder="Nom de la vue (ex. « P1 du matin »)"
                  className="w-full px-3 py-2 text-sm bg-surface border border-outline-variant/40 rounded-xl text-on-surface placeholder-on-surface-variant/40 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                />
                <div className="flex justify-end gap-2 mt-4">
                  <button onClick={() => setSaveViewOpen(false)}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold text-muted-foreground hover:bg-surface-muted transition-colors">
                    Annuler
                  </button>
                  <button onClick={commitSaveView} disabled={!saveViewName.trim()}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:opacity-90 transition-opacity disabled:opacity-40">
                    Enregistrer
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* ── CREATE TICKET MODAL ──────────────────────────────────────────────── */}
      {createPortal(
        <AnimatePresence>
          {showForm && (
            <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                onClick={toggleForm} className="fixed inset-0 bg-black/60 backdrop-blur-sm cursor-pointer" />
              <motion.div initial={{ opacity: 0, scale: 0.97, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 12 }} transition={{ type: 'spring', duration: 0.3, bounce: 0.1 }}
                className={`relative max-w-3xl w-full rounded-2xl border p-6 sm:p-7 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col z-10 ${
                  isDark ? 'bg-surface border-border/40 text-foreground' : 'bg-white border-slate-200 text-slate-900'
                }`}>
                <div className="flex items-center justify-between pb-4 border-b border-border/20 mb-5 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="p-1.5 bg-primary/10 rounded-lg">
                      <Plus className="w-4 h-4 text-primary" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-foreground">Nouveau ticket d'assistance</h3>
                      <p className="text-[11px] text-muted-foreground">Remplissez les informations ci-dessous.</p>
                    </div>
                  </div>
                  <button type="button" onClick={toggleForm}
                    className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-all">
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <form onSubmit={handleCreate} className="flex-1 overflow-y-auto space-y-4 pr-1">
                  {error && (
                    <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 text-xs font-semibold flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span className="flex-1">{error}</span>
                      <button type="button" onClick={() => setError('')} className="p-0.5 hover:bg-red-500/20 rounded"><X className="w-3 h-3" /></button>
                    </div>
                  )}

                  {templates.length > 0 && (
                    <FormField label="Modèle (pré-remplissage)">
                      <SearchableSelect
                        options={templateOptions}
                        value={selectedTemplate}
                        onChange={(val) => applyTemplate(val)}
                        placeholder="— Aucun modèle —"
                        searchPlaceholder="Rechercher un modèle..."
                        ariaLabel="Modèle de ticket"
                      />
                    </FormField>
                  )}

                  {/* Dupliquer à partir d'un ticket existant */}
                  <div className="rounded-xl border border-dashed border-outline-variant/50 bg-surface-container-low/30 p-3 space-y-2">
                    <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
                      <Copy className="w-3.5 h-3.5 text-primary" />
                      Dupliquer à partir d'un ticket
                    </div>
                    <div className="relative">
                      <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-outline" />
                      <input
                        type="text"
                        value={duplicateSearch}
                        onChange={(e) => searchTicketsForDuplicate(e.target.value)}
                        placeholder="N° ou titre du ticket à dupliquer..."
                        className="w-full pl-9 pr-3 py-2 rounded-xl border border-outline-variant bg-surface text-on-surface text-xs focus:ring-2 focus:ring-primary/20 focus:border-primary focus:outline-none"
                      />
                    </div>
                    {duplicateResults.length > 0 && (
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {duplicateResults.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => handleDuplicateFromTicket(t.id)}
                            disabled={duplicating}
                            className="w-full text-left p-2 rounded-lg hover:bg-surface-container-low transition-colors flex items-center gap-2"
                          >
                            <span className="text-[10px] font-bold text-primary">#{t.id}</span>
                            <span className="text-xs text-on-surface truncate flex-1">{t.title}</span>
                            <span className="text-[9px] text-on-surface-variant shrink-0">{t.status}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <FormField label="Titre *">
                    <input type="text" required value={form.title}
                      // Majuscules appliquées visuellement (classe `uppercase`) et côté
                      // API à la création — ne pas transformer ici, sinon le curseur
                      // saute en fin de texte à chaque lettre saisie.
                      onChange={(e) => setForm({ ...form, title: e.target.value })}
                      placeholder="ex: MARCORY : PROBLÈME D'IMPRESSION..." className={`${FIELD_CLS} uppercase`} />
                  </FormField>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FormField label="Catégorie">
                      <SearchableSelect
                        options={categoryOptions}
                        value={form.category}
                        onChange={(val) => setForm({ ...form, category: val })}
                        placeholder="Sélectionner une catégorie"
                        searchPlaceholder="Rechercher une catégorie..."
                        ariaLabel="Catégorie"
                      />
                    </FormField>
                    <FormField label="Priorité">
                      <SearchableSelect
                        options={priorityOptions}
                        value={form.priority}
                        onChange={(val) => setForm({ ...form, priority: val })}
                        placeholder="Sélectionner une priorité"
                        searchPlaceholder="Rechercher une priorité..."
                        ariaLabel="Priorité"
                      />
                    </FormField>
                  </div>

                  {customFieldDefs.length > 0 && (
                    <div className="rounded-xl border border-dashed border-primary/25 bg-primary/5 p-4 space-y-3">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-primary flex items-center gap-1.5">
                        <ListChecks className="w-3.5 h-3.5" /> Informations complémentaires
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {customFieldDefs.map((f) => {
                          const key = String(f.id);
                          const set = (v) => setCustomValues((prev) => ({ ...prev, [key]: v }));
                          return (
                            <div key={f.id} className={f.type === 'TEXTAREA' ? 'sm:col-span-2' : ''}>
                              <FormField label={<>{f.label} {f.required && <span className="text-red-500">*</span>}</>}>
                                {f.type === 'TEXT' && <input type="text" value={customValues[key] || ''} onChange={(e) => set(e.target.value)} className={FIELD_CLS} />}
                                {f.type === 'TEXTAREA' && <textarea rows={3} value={customValues[key] || ''} onChange={(e) => set(e.target.value)} className={`${FIELD_CLS} resize-none`} />}
                                {f.type === 'NUMBER' && <input type="number" value={customValues[key] || ''} onChange={(e) => set(e.target.value)} className={FIELD_CLS} />}
                                {f.type === 'DATE' && <input type="date" value={customValues[key] || ''} onChange={(e) => set(e.target.value)} className={FIELD_CLS} />}
                                {f.type === 'CHECKBOX' && (
                                  <label className="flex items-center gap-2 cursor-pointer">
                                    <input type="checkbox" checked={!!customValues[key]} onChange={(e) => set(e.target.checked ? 'true' : '')} className="accent-primary w-4 h-4" />
                                    <span className="text-sm text-foreground">{customValues[key] === 'true' ? 'Oui' : 'Non'}</span>
                                  </label>
                                )}
                                {f.type === 'SELECT' && (
                                  <select value={customValues[key] || ''} onChange={(e) => set(e.target.value)} className={`${FIELD_CLS} cursor-pointer`}>
                                    <option value="">— Sélectionner —</option>
                                    {(f.options || []).map((o) => {
                                      const v = typeof o === 'string' ? o : o.value;
                                      const l = typeof o === 'string' ? o : o.label;
                                      return <option key={v} value={v}>{l}</option>;
                                    })}
                                  </select>
                                )}
                              </FormField>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FormField label="Type de demande">
                      <SearchableSelect
                        options={typeOptions}
                        value={form.type}
                        onChange={(val) => setForm({ ...form, type: val })}
                        placeholder="Sélectionner un type"
                        searchPlaceholder="Rechercher un type..."
                        ariaLabel="Type de demande"
                      />
                    </FormField>
                    <FormField label="Source de la demande">
                      <SearchableSelect
                        options={sourceOptions}
                        value={form.source}
                        onChange={(val) => setForm({ ...form, source: val })}
                        placeholder="Sélectionner une source"
                        searchPlaceholder="Rechercher une source..."
                        ariaLabel="Source de la demande"
                      />
                    </FormField>
                    <FormField label="Lieu / Emplacement">
                      <SearchableSelect options={locationOptions} value={form.locationId}
                        onChange={(val) => setForm({ ...form, locationId: val })}
                        ariaLabel="Lieu du ticket"
                        disabled={locationOptions.length === 0}
                        placeholder={locationOptions.length === 0 ? 'Aucun lieu disponible' : 'Rechercher un lieu...'}
                        searchPlaceholder="Rechercher un lieu..." />
                    </FormField>
                    {canAssign && (
                      <FormField label="Équipe assignée">
                        <SearchableSelect
                          ariaLabel="Équipe assignée"
                          options={availableCreationTeams.map((t) => ({
                            value: String(t.id),
                            label: t.name,
                            subLabel: t.defaultObservers?.length ? `${t.defaultObservers.length} observateur(s) par défaut` : undefined,
                          }))}
                          value={form.teamId ? String(form.teamId) : ''}
                          onChange={(val) => {
                            const selectedTeam = teams.find((t) => String(t.id) === val);
                            const teamObserverIds = (selectedTeam?.defaultObservers || []).map((o) => o.id);
                            setForm({ ...form, teamId: val, assignedToId: '', observerIds: teamObserverIds });
                          }}
                          disabled={availableCreationTeams.length === 0}
                          placeholder={availableCreationTeams.length === 0 ? 'Aucune équipe disponible' : 'Rechercher une équipe...'}
                          searchPlaceholder="Rechercher une équipe..." />
                      </FormField>
                    )}
                    {canAssign && (
                      <FormField label="Assigné à">
                        <RemoteUserMultiSelect
                          value={form.assigneeIds || (form.assignedToId ? [Number(form.assignedToId)] : [])}
                          onChange={(vals, selectedUsers) => {
                            const firstUser = selectedUsers && selectedUsers[0];
                            const autoTeamId = firstUser ? (firstUser.teamId || firstUser.team?.id) : null;
                            setForm((prev) => ({
                              ...prev,
                              assigneeIds: vals,
                              assignedToId: vals[0] ? String(vals[0]) : '',
                              ...(autoTeamId ? { teamId: String(autoTeamId) } : {}),
                            }));
                          }}
                          teamId={form.teamId || null}
                          onlyStaff={true}
                          placeholder="Rechercher des techniciens..."
                        />
                      </FormField>
                    )}
                  </div>

                  <FormField label="Demandeurs">
                    <RemoteUserMultiSelect
                      value={form.requesterIds || []}
                      onChange={(vals) => setForm({ ...form, requesterIds: vals, requesterId: vals[0] ? String(vals[0]) : '', secondaryRequesterId: vals[1] ? String(vals[1]) : '' })}
                      glpiUsers={glpiUsers}
                      placeholder="Rechercher des demandeurs..."
                    />
                  </FormField>

                  <FormField label="Observateurs">
                    <RemoteUserMultiSelect value={form.observerIds} onChange={(vals) => setForm({ ...form, observerIds: vals })}
                      users={users} glpiUsers={glpiUsers} placeholder="Rechercher un observateur..." />
                  </FormField>

                  {assetOptions.length > 0 && (
                    <FormField label="Assets liés">
                      <SearchableMultiSelect options={assetOptions} value={form.assetIds}
                        onChange={(vals) => setForm({ ...form, assetIds: vals })}
                        valueKey="id" subLabelKey="subLabel"
                        placeholder="Rechercher un asset..." />
                    </FormField>
                  )}

                  <FormField label="Description">
                    <textarea rows={4} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })}
                      onPaste={handlePaste}
                      placeholder="Décrivez le problème (collez des images directement avec Ctrl+V)..." className={`${FIELD_CLS} resize-none`} />
                    <div className="mt-2">
                      <ImageAttachmentsEditor
                        items={pastedImages}
                        onChange={setPastedImages}
                        onFiles={addFormImages}
                      />
                    </div>
                  </FormField>

                  <FormField label="Pièce jointe">
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        // Miroir de la limite multer côté serveur (200 Mo)
                        if (f && f.size > 200 * 1024 * 1024) {
                          toast.error(`« ${f.name} » dépasse la taille maximale de 200 Mo`);
                          e.target.value = '';
                          return;
                        }
                        setAttachment(f);
                      }}
                    />
                    {attachment ? (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-primary/30 bg-primary/5 text-xs font-semibold text-primary">
                        <Paperclip className="w-3.5 h-3.5 shrink-0" />
                        <span className="flex-1 truncate min-w-0" title={attachment.name}>{attachment.name}</span>
                        <button
                          type="button"
                          aria-label="Retirer la pièce jointe"
                          onClick={() => setConfirmRemoveAttachment(true)}
                          className="p-1 rounded-lg hover:bg-primary/15 text-primary/70 hover:text-primary transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => attachmentInputRef.current?.click()}
                        className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-dashed border-outline-variant/60 text-sm text-on-surface-variant hover:border-primary/50 hover:text-primary transition-all cursor-pointer"
                      >
                        <Paperclip className="w-3.5 h-3.5" />
                        Joindre un fichier (optionnel)
                      </button>
                    )}
                  </FormField>

                  <div className="flex items-center justify-end gap-3 pt-4 border-t border-border/20">
                    <button type="button" onClick={toggleForm}
                      className="px-4 py-2 rounded-xl text-xs font-semibold text-muted-foreground hover:bg-surface-muted transition-colors">
                      Annuler
                    </button>
                    <button type="submit" disabled={creating}
                      className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity disabled:opacity-50 shadow-sm">
                      {creating ? 'Création…' : 'Créer le ticket'}
                    </button>
                  </div>
                </form>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* ── EXPORT MODAL ────────────────────────────────────────────────────── */}
      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        onExport={exportAll}
        filters={filters}
        searchQuery={debouncedSearch}
        totalFiltered={totalCount}
      />

      {/* ── FICHES CONTEXTUELLES (clic sur un nom ou sur le lieu) ─────────── */}
      <UserProfileModal user={profileUser} onClose={() => setProfileUser(null)} />
      <LocationInfoModal location={locationInfo} onClose={() => setLocationInfo(null)} />

      {/* ── CONFIRM REMOVE ATTACHMENT ───────────────────────────────────────── */}
      <ConfirmDialog
        open={confirmRemoveAttachment}
        title="Retirer la pièce jointe ?"
        message={attachment
          ? `Le fichier « ${attachment.name} » ne sera pas joint au ticket. Vous pourrez en sélectionner un autre.`
          : 'Le fichier ne sera pas joint au ticket.'}
        confirmLabel="Retirer"
        danger
        onConfirm={() => {
          setAttachment(null);
          if (attachmentInputRef.current) attachmentInputRef.current.value = '';
          setConfirmRemoveAttachment(false);
        }}
        onCancel={() => setConfirmRemoveAttachment(false)}
      />

      {/* ── CONFIRM DELETE ───────────────────────────────────────────────────── */}
      {confirmDelete && (
        <ConfirmDialog
          open={!!confirmDelete}
          title={
            confirmDelete.mode === 'one' ? 'Mettre ce ticket à la corbeille ?' :
            confirmDelete.mode === 'permanent' ? `Supprimer définitivement le ticket #${confirmDelete.id} ?` :
            `Mettre ${selectedIds.length} ticket(s) à la corbeille ?`
          }
          message={
            confirmDelete.mode === 'permanent'
              ? 'Cette action est IRRÉVERSIBLE. Le ticket et toutes ses données (suivis, pièces jointes, liens) seront détruits.'
              : 'Le ticket sera déplacé dans la corbeille — vous pourrez le restaurer à tout moment.'
          }
          confirmLabel="Supprimer"
          onConfirm={confirmDelete.mode === 'permanent' ? confirmPermanentDeleteAction : confirmDeleteAction}
          onCancel={() => { setConfirmDelete(null); setError(''); }}
          loading={deleting}
          error={error || null}
          danger
        />
      )}
    </div>
  );
}
