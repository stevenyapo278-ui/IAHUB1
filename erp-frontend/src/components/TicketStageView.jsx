/**
 * TicketStageView — « Vue Scène » : présentation plein écran des tickets ouverts.
 *
 * Pensée pour la revue d'équipe (écran partagé, vidéoprojecteur, TV de service) :
 * un ticket à la fois, en grand, avec sa description, son contexte et le fil des
 * emails échangés. On avance au clavier (← →), à la molette/au swipe, ou en
 * défilement automatique.
 *
 * Choix d'UX (issus des guides carrousel NN/g + Setproduct 2026) :
 *  - contrôles toujours visibles et larges, jamais uniquement au survol ;
 *  - position explicite (« 3 / 12 ») + barre de progression + rail de vignettes ;
 *  - pas de boucle surprenante : le défilement auto s'arrête au dernier ticket ;
 *  - clavier complet (←/→, J/K, Home/End, F, A, Échap) et focus visible ;
 *  - `prefers-reduced-motion` respecté (fondu au lieu du glissement).
 *
 * Thème : la scène suit le thème de l'application (clair ou sombre) — les classes
 * sont écrites « light-first » avec des variantes `dark:`. Un bouton dans l'en-tête
 * permet de basculer le thème sans quitter la présentation (pratique en projection :
 * salle éclairée = clair, salle sombre = sombre). Les styles inline des emails sont
 * neutralisés par `sanitizeHtml`, qui tient compte du mode courant.
 *
 * Données :
 *  - la liste filtrée arrive déjà chargée (jusqu'à 500 tickets) → navigation instantanée ;
 *  - la fiche complète (messages + bodyHtml) est chargée à la demande via
 *    `GET /tickets/:id` puis mise en cache, avec préchargement des voisins.
 *  - la répartition par équipe est calculée côté client sur le périmètre filtré
 *    (aucun appel réseau) et affichée dans le panneau latéral, en onglet.
 *
 * Props :
 *   tickets  : array — tickets filtrés (scalaires + relations de la liste)
 *   filterQs : string — query string des filtres, propagée vers la fiche complète
 *   onOpen   : (id) => void — ouvrir la fiche complète
 *   onExit   : () => void — quitter la scène (retour au tableau)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowLeft, ArrowRight, ArrowUpDown, CalendarDays, ChartPie, Check, ChevronLeft, ChevronRight, Clock,
  ExternalLink, FileText, Inbox, Mail, MapPin, Maximize2, Minimize2, Moon,
  Paperclip, Pause, Play, Presentation, Sparkles, Sun, Tag, User, Users, X,
} from 'lucide-react';
import api from '../api/client';
import { sanitizeHtml } from '../utils/sanitize';
import { useTheme } from '../context/ThemeContext';
import { TICKET_SORT_OPTIONS } from '../constants/tickets';

// ── Palettes de la scène (light-first + variantes dark:) ────────────────────
const STAGE_STATUS = {
  NEW: {
    label: 'Nouveau',
    cls: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-300/25 dark:bg-sky-400/15 dark:text-sky-200',
    dot: 'bg-sky-500 dark:bg-sky-400',
  },
  OPEN: {
    label: 'En cours',
    cls: 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-300/25 dark:bg-indigo-400/15 dark:text-indigo-200',
    dot: 'bg-indigo-500 dark:bg-indigo-400',
  },
  PLANNED: {
    label: 'Planifié',
    cls: 'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-300/25 dark:bg-violet-400/15 dark:text-violet-200',
    dot: 'bg-violet-500 dark:bg-violet-400',
  },
  PENDING: {
    label: 'En attente',
    cls: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-300/30 dark:bg-amber-400/15 dark:text-amber-200',
    dot: 'bg-amber-500 dark:bg-amber-400',
  },
  WAITING_FOR_USER: {
    label: 'Attente demandeur',
    cls: 'border-cyan-200 bg-cyan-50 text-cyan-700 dark:border-cyan-300/25 dark:bg-cyan-400/15 dark:text-cyan-200',
    dot: 'bg-cyan-500 dark:bg-cyan-400',
  },
  SOLVED: {
    label: 'Résolu',
    cls: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-300/25 dark:bg-emerald-400/15 dark:text-emerald-200',
    dot: 'bg-emerald-500 dark:bg-emerald-400',
  },
  CLOSED: {
    label: 'Fermé',
    cls: 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-300/25 dark:bg-slate-400/15 dark:text-slate-300',
    dot: 'bg-slate-400',
  },
};

const STAGE_PRIORITY = {
  P1: {
    label: 'P1 · Critique',
    cls: 'border-red-200 bg-red-50 text-red-700 dark:border-red-400/40 dark:bg-red-500/20 dark:text-red-200',
    dot: 'bg-red-500',
  },
  P2: {
    label: 'P2 · Haute',
    cls: 'border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-400/40 dark:bg-orange-500/20 dark:text-orange-200',
    dot: 'bg-orange-500',
  },
  P3: {
    label: 'P3 · Moyenne',
    cls: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-300/35 dark:bg-amber-400/15 dark:text-amber-200',
    dot: 'bg-amber-500',
  },
  P4: {
    label: 'P4 · Basse',
    cls: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-300/25 dark:bg-sky-400/10 dark:text-sky-200',
    dot: 'bg-sky-500',
  },
};

const AUTOPLAY_MS = 15000;

// ── Petits utilitaires ───────────────────────────────────────────────────────
function initialsOf(name, fallback = '?') {
  const base = String(name || '').trim();
  if (!base) return fallback;
  return base.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
}

function formatTime(value) {
  if (!value) return '';
  try {
    const d = new Date(value);
    const today = new Date();
    const sameDay = d.toDateString() === today.toDateString();
    return sameDay
      ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
  } catch { return ''; }
}

function formatFullDate(value) {
  if (!value) return '';
  try {
    return new Date(value).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
  } catch { return ''; }
}

function timeAgo(value) {
  if (!value) return '';
  const diff = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(diff)) return '';
  const min = Math.round(diff / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'hier' : `il y a ${d} j`;
}

function slaState(ticket) {
  if (!ticket?.slaResolutionDueAt) return null;
  if (['SOLVED', 'CLOSED'].includes(ticket.status)) return null;
  const due = new Date(ticket.slaResolutionDueAt).getTime();
  if (!Number.isFinite(due)) return null;
  const diff = due - Date.now();
  const abs = Math.abs(diff);
  const hours = Math.max(1, Math.round(abs / 3600000));
  const label = hours >= 48 ? `${Math.round(hours / 24)} j` : `${hours} h`;
  return diff < 0
    ? {
      cls: 'border-red-200 bg-red-50 text-red-700 dark:border-red-400/40 dark:bg-red-500/20 dark:text-red-200',
      label: `SLA dépassé · ${label}`,
      pulse: true,
    }
    : {
      cls: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-300/25 dark:bg-emerald-400/10 dark:text-emerald-200',
      label: `SLA · ${label}`,
    };
}

// Les emails transportent l'historique cité des échanges précédents : en
// présentation il noie le message utile. On coupe au premier marqueur connu.
const QUOTE_MARKERS = [
  /-{2,}\s*Message d['’]origine/i,
  /-{2,}\s*Original Message/i,
  /-{2,}\s*Message transféré/i,
  /_{20,}/,
  /\bDe\s*:\s[^\n]{3,140}\n\s*Envoyé\s*:/i,
  /\bFrom\s*:\s[^\n]{3,140}\n\s*Sent\s*:/i,
  // Marqueurs HTML des clients mail (Outlook, Gmail) : le bloc cité commence
  // souvent par une citation ou un séparateur suivi de « De : / From : ».
  /<blockquote[\s>]/i,
  /id=["']?divRplyFwdMsg["']?/i,
  /id=["']?appendonsend["']?/i,
  /class=["'][^"']*\bgmail_quote\b/i,
  /(?:<br\s*\/?>|<\/p>|<\/div>)\s*(?:<p[^>]*>|<div[^>]*>)?\s*(?:De|From)\s*:\s/i,
];

function stripQuoted(raw) {
  const text = String(raw || '');
  let cut = text.length;
  for (const re of QUOTE_MARKERS) {
    const match = re.exec(text);
    if (match && match.index > 120 && match.index < cut) cut = match.index;
  }
  return { text: text.slice(0, cut), truncated: cut < text.length };
}

function looksLikeHtml(value) {
  return /<\/?[a-z][\s\S]*>/i.test(String(value || ''));
}

// ── Horloge de la scène (rafraîchie sans faire re-rendre le reste) ───────────
function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="hidden flex-col items-end leading-tight sm:flex">
      <span className="font-mono text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">
        {now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
      </span>
      <span className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-400 dark:text-slate-500">
        {now.toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short' })}
      </span>
    </div>
  );
}

function Kbd({ children }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-slate-300 bg-white px-1 font-mono text-[10px] font-bold text-slate-600 shadow-sm dark:border-white/15 dark:bg-white/[0.06] dark:text-slate-300 dark:shadow-none">
      {children}
    </kbd>
  );
}

function MetaTile({ icon: Icon, label, value, title }) {
  if (!value) return null;
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 shadow-sm dark:border-white/[0.08] dark:bg-white/[0.03] dark:shadow-none">
      <p className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-[0.16em] text-slate-400 dark:text-slate-500">
        <Icon className="h-3 w-3 shrink-0" /> {label}
      </p>
      <p className="mt-0.5 truncate text-[12px] font-semibold text-slate-800 dark:text-slate-200" title={title || String(value)}>{value}</p>
    </div>
  );
}

// ── Une bulle d'email du fil ─────────────────────────────────────────────────
function MessageBubble({ msg, isLast, open, onToggle, isDark }) {
  const inbound = msg.direction === 'INBOUND';
  const sender = msg.sender || (inbound ? 'Expéditeur inconnu' : 'Équipe support');
  const { text: rawBody, truncated, bodyHtml } = useMemo(() => {
    const stripped = stripQuoted(msg.bodyHtml || msg.body || '');
    // `sanitizeHtml` adapte les couleurs inline au thème courant : on le rejoue
    // quand le mode change pour que le fil reste lisible après bascule.
    const html = msg.bodyHtml && looksLikeHtml(stripped.text) ? sanitizeHtml(stripped.text) : null;
    return { ...stripped, bodyHtml: html };
  }, [msg.bodyHtml, msg.body, isDark]);

  return (
    <div
      className={`overflow-hidden rounded-2xl border transition-colors ${
        inbound
          ? 'border-slate-200 bg-white shadow-sm dark:border-white/[0.08] dark:bg-white/[0.035] dark:shadow-none'
          : 'border-amber-200 bg-amber-50/70 shadow-sm dark:border-amber-300/20 dark:bg-amber-300/[0.055] dark:shadow-none'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 dark:focus-visible:ring-amber-300/50"
      >
        <span
          className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-black ring-1 ${
            inbound
              ? 'bg-sky-100 text-sky-700 ring-sky-200 dark:bg-sky-400/15 dark:text-sky-200 dark:ring-sky-300/30'
              : 'bg-amber-100 text-amber-700 ring-amber-200 dark:bg-amber-300/15 dark:text-amber-200 dark:ring-amber-300/30'
          }`}
        >
          {initialsOf(sender, inbound ? '?' : 'EQ')}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">{sender}</span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider ${
                inbound
                  ? 'bg-sky-100 text-sky-700 dark:bg-sky-400/10 dark:text-sky-300'
                  : 'bg-amber-100 text-amber-700 dark:bg-amber-300/10 dark:text-amber-300'
              }`}
            >
              {inbound ? 'Reçu' : 'Envoyé'}
            </span>
            {isLast && (
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider text-slate-600 dark:bg-white/10 dark:text-slate-300">
                dernier
              </span>
            )}
            <span className="ml-auto shrink-0 text-[10px] tabular-nums text-slate-400 dark:text-slate-500">{formatTime(msg.timestamp)}</span>
          </span>
          <span className={`mt-0.5 block truncate text-[11px] ${open ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500/80 dark:text-slate-400/80'}`}>
            {msg.subject || '(sans objet)'}
          </span>
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="border-t border-slate-200 px-3 pb-3 pt-2 dark:border-white/[0.08]">
              {msg.summary && (
                <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] italic text-amber-800 dark:border-amber-300/15 dark:bg-amber-300/[0.06] dark:text-amber-100/80">
                  {msg.summary}
                </p>
              )}
              <div className="max-h-[300px] overflow-y-auto pr-1 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                {bodyHtml ? (
                  <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-a:text-amber-600 prose-img:rounded-lg dark:prose-invert dark:prose-a:text-amber-300" dangerouslySetInnerHTML={{ __html: bodyHtml }} />
                ) : (
                  <p className="whitespace-pre-wrap break-words">{rawBody || '(message vide)'}</p>
                )}
              </div>
              {truncated && (
                <p className="mt-2 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  <Inbox className="h-3 w-3" /> Historique cité masqué
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Une bulle de suivi (interne) du fil ──────────────────────────────────────
function FollowupBubble({ f, isLast, open, onToggle, isDark }) {
  const sender = f.author?.fullName || f.author?.name || 'Utilisateur inconnu';
  const isPrivate = f.isPrivate;
  const created = f.createdAt || f.timestamp || '';
  const bodyHtml = f.bodyHtml || f.html;
  const rawBody = f.content || f.body || '';

  return (
    <div
      className={`overflow-hidden rounded-2xl border transition-colors ${
        isPrivate
          ? 'border-slate-200 bg-slate-50/60 shadow-sm dark:border-white/[0.08] dark:bg-white/[0.03]'
          : 'border-amber-200 bg-amber-50/60 shadow-sm dark:border-amber-300/20 dark:bg-amber-300/[0.05] dark:shadow-none'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 dark:focus-visible:ring-amber-300/50"
      >
        <span
          className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-black ring-1 ${
            isPrivate
              ? 'bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-700/15 dark:text-slate-300 dark:ring-slate-300/30'
              : 'bg-amber-100 text-amber-700 ring-amber-200 dark:bg-amber-300/15 dark:text-amber-200 dark:ring-amber-300/30'
          }`}
        >
          {initialsOf(sender, 'SU')}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">{sender}</span>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider ${
                isPrivate
                  ? 'bg-slate-100 text-slate-700 dark:bg-slate-700/10 dark:text-slate-300'
                  : 'bg-amber-100 text-amber-700 dark:bg-amber-300/10 dark:text-amber-300'
              }`}
            >
              {isPrivate ? 'Interne' : 'Suivi'}
            </span>
            {isLast && (
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider text-slate-600 dark:bg-white/10 dark:text-slate-300">
                dernier
              </span>
            )}
            <span className="ml-auto shrink-0 text-[10px] tabular-nums text-slate-400 dark:text-slate-500">{formatTime(created)}</span>
          </span>
          <span className={`mt-0.5 block truncate text-[11px] ${open ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500/80 dark:text-slate-400/80'}`}>
            {f.subject || '(sans sujet)'}
          </span>
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="border-t border-slate-200 px-3 pb-3 pt-2 dark:border-white/[0.08]">
              <div className="max-h-[300px] overflow-y-auto pr-1 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                {bodyHtml ? (
                  <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-a:text-amber-600 prose-img:rounded-lg dark:prose-invert dark:prose-a:text-amber-300" dangerouslySetInnerHTML={{ __html: bodyHtml }} />
                ) : (
                  <p className="whitespace-pre-wrap break-words">{rawBody || '(suivi vide)'}</p>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Panneau « Conversation » ─────────────────────────────────────────────────
function EmailThread({ messages, attachmentsCount, loading, error, openMsgs, onToggle, threadRef, isDark, headerless = false, followups = [] }) {
  const merged = useMemo(() => {
    const items = [
      ...messages.map((m) => ({ ...m, kind: 'email', date: m.timestamp })),
      ...followups.map((f) => ({ ...f, kind: 'followup', date: f.createdAt || f.timestamp })),
    ];
    items.sort((a, b) => {
      const da = new Date(a.date || 0).getTime();
      const db = new Date(b.date || 0).getTime();
      return da - db;
    });
    return items;
  }, [messages, followups]);

  const lastId = merged[merged.length - 1]?.id;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!headerless && (
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08]">
          <Mail className="h-4 w-4 text-amber-600 dark:text-amber-300/80" />
          <p className="text-sm font-bold text-slate-900 dark:text-slate-100">Conversation</p>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold tabular-nums text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
            {merged.length}
          </span>
          {attachmentsCount > 0 && (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:border-white/10 dark:text-slate-300">
              <Paperclip className="h-3 w-3" /> {attachmentsCount}
            </span>
          )}
        </div>
      )}

      <div ref={threadRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-2xl border border-slate-200 bg-slate-100 dark:border-white/5 dark:bg-white/[0.03]" />
            ))}
          </div>
        )}

        {!loading && error && (
          <div className="rounded-2xl border border-red-200 bg-red-50 px-3 py-4 text-center text-xs text-red-700 dark:border-red-400/20 dark:bg-red-500/[0.06] dark:text-red-200">
            Impossible de charger la conversation de ce ticket.
          </div>
        )}

        {!loading && !error && merged.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <Mail className="h-8 w-8 text-slate-300 dark:text-slate-600" />
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Aucun échange sur ce ticket</p>
            <p className="text-[11px] text-slate-400 dark:text-slate-500">Les emails et suivis apparaîtront ici dès le premier message.</p>
          </div>
        )}

        {!loading && !error && merged.map((item) => {
          if (item.kind === 'followup') {
            return (
              <FollowupBubble
                key={item.id}
                f={item}
                isLast={item.id === lastId}
                open={openMsgs.has(item.id)}
                onToggle={() => onToggle(item.id)}
                isDark={isDark}
              />
            );
          }
          return (
            <MessageBubble
              key={item.id}
              msg={item}
              isLast={item.id === lastId}
              open={openMsgs.has(item.id)}
              onToggle={() => onToggle(item.id)}
              isDark={isDark}
            />
          );
        })}
      </div>
    </div>
  );
}

// ── Onglets du panneau latéral (Conversation / Équipes) ─────────────────────
function AsideTabs({ tab, onChange, messagesCount, teamsCount, attachmentsCount }) {
  const tabs = [
    { id: 'conversation', label: 'Conversation', icon: Mail, count: messagesCount },
    { id: 'teams', label: 'Équipes', icon: ChartPie, count: teamsCount },
  ];
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-2 py-2 dark:border-white/[0.08]">
      {tabs.map(({ id, label, icon: Icon, count }) => {
        const active = tab === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            aria-pressed={active}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
              active
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-300/15 dark:text-amber-200'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-slate-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
            <span className={`rounded-full px-1.5 py-0.5 text-[9px] tabular-nums ${
              active
                ? 'bg-amber-200/70 text-amber-900 dark:bg-amber-300/20 dark:text-amber-100'
                : 'bg-slate-100 text-slate-500 dark:bg-white/[0.08] dark:text-slate-400'
            }`}>
              {count}
            </span>
          </button>
        );
      })}
      {tab === 'conversation' && attachmentsCount > 0 && (
        <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:border-white/10 dark:text-slate-300">
          <Paperclip className="h-3 w-3" /> {attachmentsCount}
        </span>
      )}
    </div>
  );
}

// ── Répartition par équipe (donut + légende cliquable) ──────────────────────
// Palette volontairement indépendante du skin : en projection, les parts doivent
// rester distinguables même avec un skin monochrome (Graphite, Console…).
const TEAM_COLORS = [
  '#6366f1', '#f59e0b', '#10b981', '#0ea5e9', '#a855f7',
  '#f43f5e', '#14b8a6', '#fb923c', '#8b5cf6', '#22c55e',
];

function TeamBreakdown({ tickets, currentTeamId, onPickTeam }) {
  const { groups, total, teamCount } = useMemo(() => {
    const map = new Map();
    for (const t of tickets) {
      const id = t.team?.id ?? 'none';
      const entry = map.get(id) || { id, name: t.team?.name || 'Sans équipe', count: 0 };
      entry.count += 1;
      map.set(id, entry);
    }
    // Couleur attribuée sur l'ordre alphabétique : stable d'un rafraîchissement
    // à l'autre, contrairement à un index basé sur le nombre de tickets.
    const ordered = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    const colored = ordered.map((g, i) => ({
      ...g,
      color: g.id === 'none' ? '#94a3b8' : TEAM_COLORS[i % TEAM_COLORS.length],
    }));
    return {
      groups: colored.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      total: tickets.length,
      teamCount: ordered.filter((g) => g.id !== 'none').length,
    };
  }, [tickets]);

  const R = 54;
  const CIRC = 2 * Math.PI * R;
  let cursor = 0;

  if (!total) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <ChartPie className="h-8 w-8 text-slate-300 dark:text-slate-600" />
        <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Aucune donnée à répartir</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-4 pt-3">
        <p className="text-sm font-bold text-slate-900 dark:text-slate-100">Répartition par équipe</p>
        <p className="text-[11px] text-slate-400 dark:text-slate-500">
          {teamCount} équipe{teamCount > 1 ? 's' : ''} · {total} ticket{total > 1 ? 's' : ''} dans le périmètre
        </p>
      </div>

      <div className="flex shrink-0 flex-col items-center px-4 py-4">
        <div className="relative h-40 w-40 shrink-0">
          <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90" role="img" aria-label="Répartition des tickets par équipe">
            <circle cx="70" cy="70" r={R} fill="none" strokeWidth="16" className="stroke-slate-200 dark:stroke-white/10" />
            {groups.map((g) => {
              const len = (g.count / total) * CIRC;
              const dash = Math.max(len - 2, 0);
              const el = (
                <circle
                  key={g.id}
                  cx="70"
                  cy="70"
                  r={R}
                  fill="none"
                  strokeWidth="16"
                  stroke={g.color}
                  strokeDasharray={`${dash} ${CIRC - dash}`}
                  strokeDashoffset={-cursor}
                />
              );
              cursor += len;
              return el;
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="font-mono text-3xl font-black leading-none tabular-nums text-slate-900 dark:text-white">{total}</span>
            <span className="mt-1 text-[9px] font-bold uppercase tracking-[0.16em] text-slate-400 dark:text-slate-500">tickets</span>
          </div>
        </div>
        <p className="mt-2 text-center text-[11px] font-semibold text-slate-500 dark:text-slate-400">
          {groups[0].name} en tête · {Math.round((groups[0].count / total) * 100)} %
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {groups.map((g) => {
          const pct = Math.round((g.count / total) * 100);
          const isCurrent = (currentTeamId ?? 'none') === g.id;
          return (
            <button
              key={g.id}
              type="button"
              onClick={() => onPickTeam?.(g.id)}
              title={`Voir le premier ticket de « ${g.name} »`}
              className={`relative flex w-full items-center gap-2 overflow-hidden rounded-lg px-2 py-2 text-left transition-colors ${
                isCurrent
                  ? 'bg-amber-50 ring-1 ring-inset ring-amber-300/70 dark:bg-amber-300/10 dark:ring-amber-300/30'
                  : 'hover:bg-slate-100 dark:hover:bg-white/[0.06]'
              }`}
            >
              {/* Barre proportionnelle discrète, en fond de ligne */}
              <span
                aria-hidden
                className="absolute inset-y-0 left-0 opacity-[0.14] dark:opacity-[0.18]"
                style={{ width: `${pct}%`, backgroundColor: g.color }}
              />
              <span className="relative h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: g.color }} />
              <span className="relative min-w-0 flex-1 truncate text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                {g.name}
              </span>
              {isCurrent && (
                <span className="relative shrink-0 rounded-full bg-amber-200/80 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider text-amber-900 dark:bg-amber-300/20 dark:text-amber-200">
                  à l'écran
                </span>
              )}
              <span className="relative shrink-0 text-[11px] tabular-nums text-slate-400 dark:text-slate-500">{pct}%</span>
              <span className="relative w-6 shrink-0 text-right text-[12px] font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {g.count}
              </span>
            </button>
          );
        })}
      </div>

      <p className="shrink-0 border-t border-slate-200 px-4 py-2 text-[10px] text-slate-400 dark:border-white/[0.08] dark:text-slate-500">
        Clique une équipe pour sauter à son premier ticket.
      </p>
    </div>
  );
}

// ── Vue principale ───────────────────────────────────────────────────────────
export default function TicketStageView({
  tickets = [],
  filterQs = '',
  sortBy,
  sortOrder,
  onSortChange,
  onOpen,
  onExit,
}) {
  const reduceMotion = useReducedMotion();
  const { theme, toggleTheme } = useTheme() || {};
  const isDark = theme === 'dark';
  const total = tickets.length;

  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [visited, setVisited] = useState(() => new Set());
  const [autoplay, setAutoplay] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [emailsOpen, setEmailsOpen] = useState(false); // volet mobile
  const [asideTab, setAsideTab] = useState('conversation'); // 'conversation' | 'teams'
  const [descExpanded, setDescExpanded] = useState(false);
  const [openMsgs, setOpenMsgs] = useState(() => new Set());
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);

  const rootRef = useRef(null);
  const threadRef = useRef(null);
  const stripRef = useRef(null);
  const cacheRef = useRef(new Map());
  // Le swipe ne doit pas intercepter la sélection de texte ni le scroll vertical
  // à la souris : on ne l'active que sur les écrans tactiles.
  const [coarsePointer] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches
  );
  const pinnedIdRef = useRef(null);

  const safeIndex = total ? Math.min(Math.max(index, 0), total - 1) : 0;
  const current = tickets[safeIndex] || null;
  const currentId = current?.id ?? null;

  // Tri courant : la valeur combinée doit exister parmi les options, sinon le
  // <select> afficherait une autre option que le tri réellement appliqué.
  const sortValue = `${sortBy || 'createdAt'}:${sortOrder || 'asc'}`;
  const stageSortOptions = TICKET_SORT_OPTIONS.some((o) => o.value === sortValue)
    ? TICKET_SORT_OPTIONS
    : [...TICKET_SORT_OPTIONS, { value: sortValue, sortBy, sortOrder, label: `Tri actuel (${sortBy} ${sortOrder || 'asc'})` }];

  const goTo = useCallback((nextIndex, dir) => {
    if (!total) return;
    const clamped = Math.min(Math.max(nextIndex, 0), total - 1);
    setDirection(dir ?? (clamped >= safeIndex ? 1 : -1));
    setIndex(clamped);
  }, [total, safeIndex]);

  const goNext = useCallback(() => {
    if (safeIndex >= total - 1) { setAutoplay(false); return; }
    goTo(safeIndex + 1, 1);
  }, [safeIndex, total, goTo]);

  const goPrev = useCallback(() => goTo(safeIndex - 1, -1), [safeIndex, goTo]);

  // Nombre d'équipes distinctes dans le périmètre (badge de l'onglet)
  const teamCount = useMemo(
    () => new Set(tickets.map((t) => t.team?.id ?? 'none')).size,
    [tickets]
  );

  // Clic sur une équipe du graphe → premier ticket de cette équipe
  const pickTeam = useCallback((teamId) => {
    const idx = tickets.findIndex((t) => (t.team?.id ?? 'none') === teamId);
    if (idx !== -1) goTo(idx, idx >= safeIndex ? 1 : -1);
  }, [tickets, goTo, safeIndex]);

  // Ouvre un onglet du panneau : bascule sur desktop, feuille sur mobile
  const openPanel = useCallback((tab) => {
    setAsideTab(tab);
    if (typeof window !== 'undefined' && !window.matchMedia?.('(min-width: 1024px)').matches) {
      setEmailsOpen(true);
    }
  }, []);

  // Ticket courant marqué comme vu (progression de la revue)
  useEffect(() => {
    if (!currentId) return;
    setVisited((prev) => (prev.has(currentId) ? prev : new Set(prev).add(currentId)));
    setDescExpanded(false);
    pinnedIdRef.current = currentId;
  }, [currentId]);

  // La liste est rechargée en silence toutes les 15 s : si un ticket arrive en tête,
  // l'index glisserait et la scène changerait de ticket en pleine réunion. On
  // ré-ancre donc l'index sur le ticket affiché tant qu'il existe encore.
  useEffect(() => {
    const pinned = pinnedIdRef.current;
    if (!total || pinned == null) return;
    const found = tickets.findIndex((t) => t.id === pinned);
    if (found !== -1 && found !== safeIndex) setIndex(found);
  }, [tickets, total, safeIndex]);

  // Chargement de la fiche complète (messages + HTML), avec cache mémoire
  useEffect(() => {
    if (!currentId) { setDetail(null); return undefined; }
    const cached = cacheRef.current.get(currentId);
    if (cached) {
      setDetail(cached);
      setDetailError(false);
      setDetailLoading(false);
      return undefined;
    }
    let cancelled = false;
    setDetail(null);
    setDetailLoading(true);
    setDetailError(false);
    api.get(`/tickets/${currentId}`)
      .then(({ data }) => {
        cacheRef.current.set(currentId, data);
        if (!cancelled) { setDetail(data); setDetailLoading(false); }
      })
      .catch(() => {
        if (!cancelled) { setDetailError(true); setDetailLoading(false); }
      });
    return () => { cancelled = true; };
  }, [currentId]);

  // Préchargement discret des voisins → navigation instantanée en réunion
  useEffect(() => {
    if (!total) return undefined;
    const timer = setTimeout(() => {
      [tickets[safeIndex + 1], tickets[safeIndex - 1]].filter(Boolean).forEach((t) => {
        if (cacheRef.current.has(t.id)) return;
        api.get(`/tickets/${t.id}`)
          .then(({ data }) => cacheRef.current.set(t.id, data))
          .catch(() => {});
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [safeIndex, total, tickets]);

  // Le message le plus récent est déplié par défaut, puis on colle au bas du fil
  const messages = detail?.messages || [];
  useEffect(() => {
    if (!detail?.messages) return;
    const last = detail.messages[detail.messages.length - 1];
    setOpenMsgs(new Set(last ? [last.id] : []));
  }, [detail]);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, currentId]);

  // Rail de vignettes : garder la carte active visible
  useEffect(() => {
    const strip = stripRef.current;
    const node = strip?.children?.[safeIndex];
    if (node?.scrollIntoView) {
      node.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  }, [safeIndex, reduceMotion]);

  // Défilement automatique — s'arrête au dernier ticket, jamais de boucle muette
  useEffect(() => {
    if (!autoplay || total <= 1) return undefined;
    const id = setInterval(() => {
      setDirection(1);
      setIndex((prev) => Math.min(prev + 1, total - 1));
    }, AUTOPLAY_MS);
    return () => clearInterval(id);
  }, [autoplay, total]);

  useEffect(() => {
    if (autoplay && total > 0 && safeIndex >= total - 1) setAutoplay(false);
  }, [autoplay, safeIndex, total]);

  // Plein écran natif (le bouton est le seul moyen : pas de plein écran au montage,
  // les navigateurs l'interdisent sans geste utilisateur)
  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await rootRef.current?.requestFullscreen?.();
    } catch { /* refusé par le navigateur — on ignore */ }
  }, []);

  const toggleMsg = useCallback((id) => {
    setOpenMsgs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // Clavier : navigation, plein écran, autoplay, fermeture
  useEffect(() => {
    function onKeyDown(event) {
      const target = event.target;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;

      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
        case 'j':
        case 'J':
          event.preventDefault(); goNext(); break;
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
        case 'k':
        case 'K':
          event.preventDefault(); goPrev(); break;
        case 'Home':
          event.preventDefault(); goTo(0, -1); break;
        case 'End':
          event.preventDefault(); goTo(total - 1, 1); break;
        case 'f':
        case 'F':
          event.preventDefault(); toggleFullscreen(); break;
        case 'a':
        case 'A':
          event.preventDefault(); setAutoplay((v) => !v); break;
        case 'e':
        case 'E':
          event.preventDefault(); setEmailsOpen((v) => !v); break;
        case 't':
        case 'T':
          event.preventDefault(); openPanel(asideTab === 'teams' ? 'conversation' : 'teams'); break;
        case 'Escape':
          if (document.fullscreenElement) { document.exitFullscreen?.(); }
          else if (emailsOpen) { setEmailsOpen(false); }
          else { onExit?.(); }
          break;
        default:
          break;
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev, goTo, total, toggleFullscreen, emailsOpen, onExit, openPanel, asideTab]);

  useEffect(() => { rootRef.current?.focus?.(); }, []);

  // ── Contenu de la « slide » courante ──────────────────────────────────────
  const slide = useMemo(() => {
    if (!current) return null;
    const status = STAGE_STATUS[current.status] || STAGE_STATUS.NEW;
    const priority = STAGE_PRIORITY[current.priority] || STAGE_PRIORITY.P4;
    const sla = slaState(current);
    const assignees = (current.assignees || []).map((a) => a.fullName).filter(Boolean).join(', ');
    const assignee = current.assignedTo?.fullName || assignees || 'Non assigné';
    const requester = current.requester?.fullName || current.requester?.email || current.sourceName || 'Demandeur inconnu';
    const content = String(current.content || '').trim();
    const descriptionHtml = content && looksLikeHtml(content) ? sanitizeHtml(content) : null;
    const longDescription = content.length > 480 || (descriptionHtml ? descriptionHtml.length > 900 : false);

    return { status, priority, sla, assignee, requester, content, descriptionHtml, longDescription };
  }, [current, isDark]);

  const slideMotion = reduceMotion
    ? {
      initial: { opacity: 0 },
      animate: { opacity: 1, transition: { duration: 0.15 } },
      exit: { opacity: 0, transition: { duration: 0.1 } },
    }
    : {
      initial: (dir) => ({ opacity: 0, x: dir > 0 ? 48 : -48 }),
      animate: { opacity: 1, x: 0, transition: { duration: 0.32, ease: [0.16, 1, 0.3, 1] } },
      exit: (dir) => ({ opacity: 0, x: dir > 0 ? -32 : 32, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } }),
    };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Présentation des tickets ouverts"
      className="relative flex h-full w-full flex-col overflow-hidden bg-slate-50 text-slate-900 outline-none dark:bg-[#070a12] dark:text-slate-100"
      style={{
        backgroundImage: isDark
          ? 'radial-gradient(1100px 620px at 8% -12%, color-mix(in srgb, var(--color-primary) 26%, transparent), transparent 62%), radial-gradient(900px 520px at 102% -6%, rgba(245,158,11,0.16), transparent 58%)'
          : 'radial-gradient(1100px 620px at 8% -12%, color-mix(in srgb, var(--color-primary) 12%, transparent), transparent 62%), radial-gradient(900px 520px at 102% -6%, rgba(245,158,11,0.10), transparent 58%)',
      }}
    >
      {/* Texture de fond discrète */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.5] dark:opacity-[0.28]"
        style={{
          backgroundImage: isDark
            ? 'linear-gradient(to right, rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.04) 1px, transparent 1px)'
            : 'linear-gradient(to right, rgba(15,23,42,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.05) 1px, transparent 1px)',
          backgroundSize: '76px 76px',
          maskImage: 'radial-gradient(ellipse at 50% 30%, black, transparent 78%)',
          WebkitMaskImage: 'radial-gradient(ellipse at 50% 30%, black, transparent 78%)',
        }}
      />

      {/* Annonce du changement de ticket aux lecteurs d'écran */}
      <p className="sr-only" aria-live="polite">
        {current ? `Ticket ${safeIndex + 1} sur ${total} : ${current.title}` : 'Aucun ticket'}
      </p>

      {/* ── BARRE SUPÉRIEURE ─────────────────────────────────────────────── */}
      <header className="relative z-10 flex shrink-0 items-center gap-3 border-b border-slate-200 bg-white/80 px-3 py-2.5 backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.03] sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-amber-300 to-amber-500 text-[#0a0c10] shadow-lg shadow-amber-500/20">
            <Presentation className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-[9px] font-bold uppercase tracking-[0.22em] text-amber-600 dark:text-amber-300/90">
              Tickets<span className="hidden sm:inline"> · Présentation</span>
            </p>
            <p className="truncate text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              {total
                ? `${total} ticket${total > 1 ? 's' : ''} · ${Math.min(visited.size, total)} vu${Math.min(visited.size, total) > 1 ? 's' : ''}`
                : 'Aucun ticket à présenter'}
            </p>
          </div>
        </div>

        <div className="hidden flex-1 items-center justify-center sm:flex">
          {total > 0 && (
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-sm font-black tabular-nums text-slate-900 dark:text-white">{String(safeIndex + 1).padStart(2, '0')}</span>
              <div className="h-1 w-28 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10 lg:w-44">
                <motion.div
                  className="h-full rounded-full bg-gradient-to-r from-amber-400 to-amber-500 dark:from-amber-300 dark:to-amber-500"
                  animate={{ width: `${((safeIndex + 1) / total) * 100}%` }}
                  transition={{ duration: reduceMotion ? 0 : 0.3, ease: 'easeOut' }}
                />
              </div>
              <span className="font-mono text-[11px] font-bold tabular-nums text-slate-400 dark:text-slate-500">{String(total).padStart(2, '0')}</span>
            </div>
          )}
        </div>

        <div className="flex-1 sm:hidden" />

        {onSortChange && (
          <label className="relative shrink-0">
            <ArrowUpDown className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
            <select
              value={sortValue}
              onChange={(e) => {
                const opt = stageSortOptions.find((o) => o.value === e.target.value);
                if (opt) onSortChange(opt.sortBy, opt.sortOrder);
              }}
              className="max-w-[190px] cursor-pointer rounded-xl border border-slate-200 bg-white/80 py-2 pl-8 pr-2 text-[11px] font-semibold text-slate-600 transition-colors hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400/40 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/10"
              title="Trier les tickets"
              aria-label="Trier les tickets"
            >
              {stageSortOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        )}

        <LiveClock />

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setAutoplay((v) => !v)}
            disabled={total <= 1}
            aria-pressed={autoplay}
            aria-label={autoplay ? 'Arrêter le défilement automatique' : 'Démarrer le défilement automatique (15 s par ticket)'}
            title={autoplay ? 'Défilement auto : activé' : 'Défilement auto (A)'}
            className={`relative grid h-9 w-9 place-items-center rounded-xl border transition-colors disabled:opacity-40 ${
              autoplay
                ? 'border-amber-300 bg-amber-100 text-amber-700 dark:border-amber-300/40 dark:bg-amber-300/15 dark:text-amber-200'
                : 'border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white'
            }`}
          >
            {autoplay ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {autoplay && <span className="absolute inset-x-2 -bottom-1 h-0.5 animate-pulse rounded-full bg-amber-500 dark:bg-amber-300" />}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Quitter le plein écran' : 'Passer en plein écran'}
            title={isFullscreen ? 'Quitter le plein écran (F)' : 'Plein écran (F)'}
            className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => toggleTheme?.()}
            aria-label={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
            title={isDark ? 'Mode clair' : 'Mode sombre'}
            className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => openPanel(asideTab === 'teams' ? 'conversation' : 'teams')}
            aria-label="Afficher la répartition par équipe"
            aria-pressed={asideTab === 'teams'}
            title="Répartition par équipe (T)"
            className={`grid h-9 w-9 place-items-center rounded-xl border transition-colors ${
              asideTab === 'teams'
                ? 'border-amber-300 bg-amber-100 text-amber-700 dark:border-amber-300/40 dark:bg-amber-300/15 dark:text-amber-200'
                : 'border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white'
            }`}
          >
            <ChartPie className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => openPanel('conversation')}
            aria-label="Afficher la conversation"
            title="Conversation (E)"
            className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white lg:hidden"
          >
            <Mail className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onExit?.()}
            aria-label="Quitter la présentation"
            title="Quitter (Échap)"
            className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-slate-600 transition-colors hover:border-red-300 hover:bg-red-50 hover:text-red-700 dark:border-white/10 dark:text-slate-300 dark:hover:border-red-400/30 dark:hover:bg-red-500/10 dark:hover:text-red-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* ── SCÈNE ────────────────────────────────────────────────────────── */}
      {!current ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <div className="grid h-16 w-16 place-items-center rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:shadow-none">
            <Inbox className="h-7 w-7 text-slate-400 dark:text-slate-500" />
          </div>
          <p className="text-lg font-bold text-slate-800 dark:text-slate-200">Aucun ticket à présenter</p>
          <p className="max-w-sm text-sm text-slate-500 dark:text-slate-400">
            Ajuste les filtres de la liste (statut, équipe, période) puis reviens dans cette vue.
          </p>
          <button
            type="button"
            onClick={() => onExit?.()}
            className="mt-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.06] dark:text-slate-200 dark:shadow-none dark:hover:bg-white/10"
          >
            Retour à la liste
          </button>
        </div>
      ) : (
        <main className="relative z-10 flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1">
          {/* Navigation latérale (desktop) */}
          <button
            type="button"
            onClick={goPrev}
            disabled={safeIndex === 0}
            aria-label="Ticket précédent"
            className="group absolute left-1 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-slate-200 bg-white/90 text-slate-600 shadow-md backdrop-blur-md transition-all hover:border-amber-300 hover:bg-amber-50 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-20 dark:border-white/10 dark:bg-black/30 dark:text-slate-300 dark:shadow-none dark:hover:border-amber-300/40 dark:hover:bg-amber-300/15 dark:hover:text-white lg:grid"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={goNext}
            disabled={safeIndex >= total - 1}
            aria-label="Ticket suivant"
            className="group absolute right-1 top-1/2 z-20 hidden h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-slate-200 bg-white/90 text-slate-600 shadow-md backdrop-blur-md transition-all hover:border-amber-300 hover:bg-amber-50 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-20 dark:border-white/10 dark:bg-black/30 dark:text-slate-300 dark:shadow-none dark:hover:border-amber-300/40 dark:hover:bg-amber-300/15 dark:hover:text-white lg:grid"
          >
            <ChevronRight className="h-5 w-5" />
          </button>

          {/* Slide */}
          <motion.section
            key={currentId}
            custom={direction}
            variants={slideMotion}
            initial="initial"
            animate="animate"
            exit="exit"
            drag={coarsePointer && !reduceMotion ? 'x' : false}
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.12}
            onDragEnd={(_, info) => {
              if (info.offset.x < -80) goNext();
              else if (info.offset.x > 80) goPrev();
            }}
            className="flex min-h-0 min-w-0 flex-1 cursor-grab flex-col overflow-y-auto px-4 pb-4 pt-4 active:cursor-grabbing sm:px-8 sm:pt-6 lg:px-12 lg:pt-7"
          >
            <div className="mx-auto flex w-full max-w-[900px] flex-col gap-4">
              {/* Bandeau statut */}
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold ${slide.status.cls}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${slide.status.dot}`} />
                  {slide.status.label}
                </span>
                <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-bold ${slide.priority.cls}`}>
                  {slide.priority.label}
                </span>
                {slide.sla && (
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold ${slide.sla.cls}`}>
                    <Clock className={`h-3 w-3 ${slide.sla.pulse ? 'animate-pulse' : ''}`} /> {slide.sla.label}
                  </span>
                )}
                {current.isMajorIncident && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700 dark:border-red-400/40 dark:bg-red-500/20 dark:text-red-200">
                    Incident majeur
                  </span>
                )}
                <span className="ml-auto font-mono text-xs font-bold text-slate-400 dark:text-slate-500">#{current.id}</span>
              </div>

              <div>
                <h1 className="text-balance text-[clamp(1.6rem,2.7vw,2.9rem)] font-black leading-[1.08] tracking-tight text-slate-900 dark:text-white">
                  {current.title}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5"><User className="h-3.5 w-3.5" /> {slide.requester}</span>
                  <span className="inline-flex items-center gap-1.5"><Users className="h-3.5 w-3.5" /> {slide.assignee}</span>
                  <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" /> {formatFullDate(current.createdAt)} · {timeAgo(current.createdAt)}</span>
                </div>
              </div>

              {/* Description */}
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-white/[0.08] dark:bg-white/[0.03] dark:shadow-none sm:p-4">
                <div className="mb-2 flex items-center gap-2">
                  <FileText className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300/70" />
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.2em] text-slate-400 dark:text-slate-500">Description</p>
                </div>
                <div className={`relative text-[13.5px] leading-relaxed text-slate-600 dark:text-slate-300 ${!descExpanded && slide.longDescription ? 'max-h-[210px] overflow-hidden' : ''}`}>
                  {slide.descriptionHtml ? (
                    <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-a:text-amber-600 prose-img:rounded-lg dark:prose-invert dark:prose-a:text-amber-300" dangerouslySetInnerHTML={{ __html: slide.descriptionHtml }} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{slide.content || 'Aucune description fournie.'}</p>
                  )}
                  {!descExpanded && slide.longDescription && (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-white to-transparent dark:from-[#0b101b]" />
                  )}
                </div>
                {slide.longDescription && (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((v) => !v)}
                    className="mt-1 text-[11px] font-bold text-amber-600 transition-colors hover:text-amber-700 dark:text-amber-300/90 dark:hover:text-amber-200"
                  >
                    {descExpanded ? 'Réduire' : 'Lire la description complète'}
                  </button>
                )}
              </div>

              {/* Résumé IA */}
              {current.aiSummary && (
                <div className="rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 to-transparent p-3.5 dark:border-amber-300/20 dark:from-amber-300/[0.09]">
                  <div className="mb-1 flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300" />
                    <p className="text-[9.5px] font-bold uppercase tracking-[0.2em] text-amber-700 dark:text-amber-300/90">Synthèse IA</p>
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-amber-900/90 dark:text-amber-50/85">{current.aiSummary}</p>
                </div>
              )}

              {/* Contexte */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <MetaTile icon={Tag} label="Catégorie" value={current.category} />
                <MetaTile icon={Users} label="Équipe" value={current.team?.name} />
                <MetaTile icon={MapPin} label="Lieu" value={current.locationName} />
                <MetaTile icon={Mail} label="Source" value={current.sourceName || current.source} />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => onOpen?.(current.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 py-2 text-[12px] font-bold text-[#0a0c10] shadow-sm transition-colors hover:bg-amber-300 dark:bg-amber-300 dark:shadow-none dark:hover:bg-amber-200"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Ouvrir la fiche complète
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  disabled={safeIndex >= total - 1}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-[12px] font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-100 disabled:opacity-30 dark:border-white/[0.12] dark:bg-transparent dark:text-slate-200 dark:shadow-none dark:hover:bg-white/10"
                >
                  Ticket suivant <ArrowRight className="h-3.5 w-3.5" />
                </button>
                <span className="ml-auto hidden text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 sm:inline">
                  {filterQs ? 'Périmètre de la liste courante' : 'Tous les tickets'}
                </span>
              </div>
            </div>
          </motion.section>
          </div>

          {/* Conversation / Répartition (desktop) */}
          <aside className="hidden w-[38%] min-w-[340px] max-w-[560px] shrink-0 flex-col border-l border-slate-200 bg-white/70 dark:border-white/[0.08] dark:bg-white/[0.02] lg:flex">
            <AsideTabs
              tab={asideTab}
              onChange={setAsideTab}
              messagesCount={messages.length}
              teamsCount={teamCount}
              attachmentsCount={detail?.attachments?.length || 0}
            />
            <div className="min-h-0 flex-1">
              {asideTab === 'conversation' ? (
                <EmailThread
                  messages={messages}
                  followups={detail?.followups || []}
                  attachmentsCount={detail?.attachments?.length || 0}
                  loading={detailLoading}
                  error={detailError}
                  openMsgs={openMsgs}
                  onToggle={toggleMsg}
                  threadRef={threadRef}
                  isDark={isDark}
                  headerless
                />
              ) : (
                <TeamBreakdown
                  tickets={tickets}
                  currentTeamId={current.team?.id ?? null}
                  onPickTeam={pickTeam}
                />
              )}
            </div>
          </aside>
        </main>
      )}

      {/* ── CONVERSATION (mobile, en feuille) ─────────────────────────────── */}
      <AnimatePresence>
        {emailsOpen && current && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 flex flex-col bg-slate-900/40 backdrop-blur-sm dark:bg-black/60 lg:hidden"
            onClick={() => setEmailsOpen(false)}
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 30, stiffness: 260 }}
              onClick={(e) => e.stopPropagation()}
              className="mt-14 flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-3xl border-t border-slate-200 bg-white dark:border-white/10 dark:bg-[#0b101b]"
            >
              <div className="flex items-center justify-between px-4 pt-3">
                <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 dark:text-slate-500">Ticket #{current.id}</span>
                <button
                  type="button"
                  onClick={() => setEmailsOpen(false)}
                  aria-label="Fermer la conversation"
                  className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 text-slate-600 dark:border-white/10 dark:text-slate-300"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <AsideTabs
                tab={asideTab}
                onChange={setAsideTab}
                messagesCount={messages.length}
                teamsCount={teamCount}
                attachmentsCount={detail?.attachments?.length || 0}
              />
              <div className="min-h-0 flex-1">
                {asideTab === 'conversation' ? (
                  <EmailThread
                    messages={messages}
                    followups={detail?.followups || []}
                    attachmentsCount={detail?.attachments?.length || 0}
                    loading={detailLoading}
                    error={detailError}
                    openMsgs={openMsgs}
                    onToggle={toggleMsg}
                    threadRef={threadRef}
                    isDark={isDark}
                    headerless
                  />
                ) : (
                  <TeamBreakdown
                    tickets={tickets}
                    currentTeamId={current.team?.id ?? null}
                    onPickTeam={pickTeam}
                  />
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── RAIL DE VIGNETTES + RACCOURCIS ───────────────────────────────── */}
      {total > 0 && (
        <footer className="relative z-10 shrink-0 border-t border-slate-200 bg-white/85 backdrop-blur-xl dark:border-white/[0.08] dark:bg-black/35">
          <div className="flex items-center gap-1.5 px-2 py-2 sm:px-3">
            <button
              type="button"
              onClick={goPrev}
              disabled={safeIndex === 0}
              aria-label="Ticket précédent"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-25 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <div ref={stripRef} className="flex min-w-0 flex-1 items-stretch gap-1.5 overflow-x-auto pb-0.5">
              {tickets.map((t, i) => {
                const active = i === safeIndex;
                const seen = visited.has(t.id);
                const prio = STAGE_PRIORITY[t.priority] || STAGE_PRIORITY.P4;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => goTo(i, i >= safeIndex ? 1 : -1)}
                    aria-current={active ? 'true' : undefined}
                    title={`#${t.id} — ${t.title}`}
                    className={`flex w-[170px] shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-all ${
                      active
                        ? 'border-amber-300 bg-amber-50 dark:border-amber-300/50 dark:bg-amber-300/15'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-white/[0.08] dark:bg-white/[0.03] dark:hover:border-white/20 dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? 'bg-amber-500 dark:bg-amber-300' : prio.dot}`} />
                    <span className={`shrink-0 font-mono text-[10px] font-bold tabular-nums ${active ? 'text-amber-700 dark:text-amber-200' : 'text-slate-400 dark:text-slate-500'}`}>
                      #{t.id}
                    </span>
                    <span className={`min-w-0 flex-1 truncate text-[10.5px] ${active ? 'font-semibold text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>
                      {t.title}
                    </span>
                    {seen && <Check className={`h-3 w-3 shrink-0 ${active ? 'text-amber-600 dark:text-amber-300' : 'text-emerald-500 dark:text-emerald-400/70'}`} />}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={goNext}
              disabled={safeIndex >= total - 1}
              aria-label="Ticket suivant"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-25 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="hidden items-center justify-between px-3 pb-2 text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-400 dark:text-slate-500 sm:flex">
            <span className="flex items-center gap-2.5">
              <span className="flex items-center gap-1"><Kbd>←</Kbd><Kbd>→</Kbd> naviguer</span>
              <span className="flex items-center gap-1"><Kbd>F</Kbd> plein écran</span>
              <span className="flex items-center gap-1"><Kbd>A</Kbd> défilement auto</span>
              <span className="flex items-center gap-1"><Kbd>T</Kbd> répartition</span>
              <span className="flex items-center gap-1"><Kbd>Échap</Kbd> quitter</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" /> {Math.min(visited.size, total)} / {total} présentés
            </span>
          </div>
        </footer>
      )}
    </div>
  );
}
