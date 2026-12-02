/**
 * TicketFilterModal — filtres avancés de la vue Tickets (modale centrée).
 *
 * Remplace l'ancien tiroir latéral (`TicketFilterDrawer`) avec :
 *   - une modale centrée, verre dépoli + panneau flottant ;
 *   - des champs multi-sélection (statut, priorité, origine, source, catégorie,
 *     équipe, assigné) envoyés à l'API sous forme de liste « a,b,c » ;
 *   - un brouillon local : rien n'est appliqué avant « Appliquer », ce qui évite
 *     de recharger la liste à chaque clic.
 *
 * Props :
 *   open / onClose            : ouverture de la modale
 *   filters                   : état courant (valeurs encodées « a,b,c »)
 *   onApply(nextFilters)      : applique le brouillon
 *   onClear()                 : réinitialise tous les filtres
 *   activeFilterCount         : nombre de filtres actifs (badge du header)
 *   teams, users, flatCategories : sources de données des listes
 *   savedViews + onSaveView / onRestoreView / onDeleteSavedView
 */
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  X, SlidersHorizontal, Check, RotateCcw, Bookmark, Trash2, Plus,
  User, Sparkles, Flag, Timer, Tag, Users, Layers, CalendarDays, Inbox,
} from 'lucide-react';
import SearchableMultiSelect from './SearchableMultiSelect';
import DateRangePicker from './ui/date-range-picker';

// ── Encodage des filtres ─────────────────────────────────────────────────────
// L'état vit sous forme de chaînes (« NEW,OPEN ») : l'URL, la query string de
// l'API et les vues sauvegardées restent lisibles et rétrocompatibles.
function toList(value) {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  return raw.map((item) => String(item).trim()).filter(Boolean);
}

function encode(list) {
  return list.length > 0 ? list.join(',') : '';
}

const MULTI_KEYS = ['status', 'priority', 'source', 'origin', 'category', 'teamId', 'assignedToId'];
const BOOLEAN_KEYS = ['mine', 'aiProcessed', 'closeSuggested', 'slaBreached'];

function fromFilters(filters = {}) {
  const draft = {};
  for (const key of MULTI_KEYS) draft[key] = toList(filters[key]);
  for (const key of BOOLEAN_KEYS) draft[key] = filters[key] === 'true';
  draft.approvalStatus = filters.approvalStatus || '';
  draft.dateFrom = filters.dateFrom || '';
  draft.dateTo = filters.dateTo || '';
  return draft;
}

function toFilters(draft) {
  const next = {};
  for (const key of MULTI_KEYS) next[key] = encode(draft[key]);
  for (const key of BOOLEAN_KEYS) next[key] = draft[key] ? 'true' : '';
  next.approvalStatus = draft.approvalStatus || '';
  next.dateFrom = draft.dateFrom || '';
  next.dateTo = draft.dateTo || '';
  return next;
}

function countActive(draft) {
  let count = 0;
  for (const key of MULTI_KEYS) if (draft[key].length > 0) count += 1;
  for (const key of BOOLEAN_KEYS) if (draft[key]) count += 1;
  if (draft.approvalStatus) count += 1;
  if (draft.dateFrom || draft.dateTo) count += 1;
  return count;
}

// ── Référentiels d'options ───────────────────────────────────────────────────
const STATUS_OPTIONS = [
  { value: 'OPEN_GROUP', label: 'Ouverts', hint: 'Actifs + en attente' },
  { value: 'NOT_CLOSED', label: 'Non clôturés', hint: 'Tout sauf résolu / fermé' },
  { value: 'PENDING_GROUP', label: 'En attente', hint: 'Attente + attente demandeur' },
  { value: 'CLOSED_GROUP', label: 'Clôturés', hint: 'Résolu + fermé' },
  { value: 'NEW', label: 'Nouveau' },
  { value: 'OPEN', label: 'En cours' },
  { value: 'PLANNED', label: 'Planifié' },
  { value: 'WAITING_FOR_USER', label: 'Attente demandeur' },
  { value: 'SOLVED', label: 'Résolu' },
  { value: 'CLOSED', label: 'Fermé' },
];

const CLOSED_TOKENS = ['CLOSED_GROUP', 'SOLVED_GROUP', 'SOLVED', 'CLOSED'];

const PRIORITY_OPTIONS = [
  { value: 'P1', label: 'P1', hint: 'Critique', color: 'bg-rose-500' },
  { value: 'P2', label: 'P2', hint: 'Haute', color: 'bg-amber-500' },
  { value: 'P3', label: 'P3', hint: 'Moyenne', color: 'bg-sky-500' },
  { value: 'P4', label: 'P4', hint: 'Basse', color: 'bg-slate-400' },
];

const ORIGIN_OPTIONS = [
  { value: 'MANUAL', label: 'Manuel' },
  { value: 'PORTAIL', label: 'Portail' },
  { value: 'EMAIL', label: 'Email' },
  { value: 'CHATBOT', label: 'Chatbot' },
];

const SOURCE_OPTIONS = [
  { value: 'erp', label: 'ERP interne' },
  { value: 'glpi', label: 'GLPI' },
];

const APPROVAL_OPTIONS = [
  { value: 'PENDING', label: 'En attente hotline' },
  { value: 'APPROVED', label: 'Approuvés' },
  { value: 'REJECTED', label: 'Rejetés' },
];

const TOGGLE_OPTIONS = [
  { key: 'mine', label: 'Mes tickets', desc: 'Assignés à moi', Icon: User },
  { key: 'aiProcessed', label: 'Traité par IA', desc: 'Analysés par l’IA', Icon: Sparkles },
  { key: 'closeSuggested', label: 'Clôture suggérée', desc: 'Proposée par l’IA', Icon: Flag },
  { key: 'slaBreached', label: 'SLA dépassé', desc: 'Hors délai de prise en charge', Icon: Timer },
];

// ── Briques d'interface ──────────────────────────────────────────────────────

function Section({ title, hint, Icon, children, className = '', badge }) {
  return (
    <section
      className={`rounded-2xl border p-4 ${className}`}
      style={{
        borderColor: 'color-mix(in srgb, var(--color-outline-variant) 45%, transparent)',
        backgroundColor: 'color-mix(in srgb, var(--color-surface-container) 55%, transparent)',
      }}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          {Icon && <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--color-primary)' }} />}
          <h3
            className="text-[11px] font-black uppercase tracking-[0.12em] truncate"
            style={{ color: 'var(--color-on-surface)' }}
          >
            {title}
          </h3>
        </div>
        {badge > 0 && (
          <span className="shrink-0 min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-black tabular-nums">
            {badge}
          </span>
        )}
      </div>
      {hint && (
        <p className="text-[11px] leading-snug mb-3" style={{ color: 'color-mix(in srgb, var(--color-on-surface-variant) 80%, transparent)' }}>
          {hint}
        </p>
      )}
      {children}
    </section>
  );
}

function Chip({ active, onClick, children, title, dot }) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      title={title}
      whileTap={{ scale: 0.96 }}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
        active
          ? 'bg-primary text-primary-foreground border-primary shadow-[0_2px_10px_-2px_var(--color-primary)]'
          : 'text-on-surface-variant hover:text-on-surface'
      }`}
      style={active ? undefined : {
        borderColor: 'color-mix(in srgb, var(--color-outline-variant) 70%, transparent)',
        backgroundColor: 'var(--color-surface-container-lowest)',
      }}
    >
      {dot && <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />}
      {active && <Check className="w-3 h-3" strokeWidth={3} />}
      {children}
    </motion.button>
  );
}

function ToggleCard({ active, onClick, label, desc, Icon }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
        active ? 'border-primary/40 bg-primary/10' : 'hover:bg-surface-container-high'
      }`}
      style={active ? undefined : {
        borderColor: 'color-mix(in srgb, var(--color-outline-variant) 50%, transparent)',
      }}
    >
      <span className={`p-1.5 rounded-lg shrink-0 ${active ? 'bg-primary/20' : 'bg-surface-container-high'}`}>
        <Icon className={`w-3.5 h-3.5 ${active ? 'text-primary' : 'text-on-surface-variant'}`} />
      </span>
      <span className="flex-1 min-w-0">
        <span className={`block text-xs font-bold truncate ${active ? 'text-primary' : 'text-on-surface'}`}>{label}</span>
        <span className="block text-[10px] truncate" style={{ color: 'var(--color-on-surface-variant)' }}>{desc}</span>
      </span>
      <span
        className={`w-8 h-5 rounded-full flex items-center shrink-0 transition-colors ${
          active ? 'bg-primary justify-end' : 'bg-outline-variant/40 justify-start'
        }`}
      >
        <span className={`w-4 h-4 rounded-full mx-0.5 ${active ? 'bg-primary-foreground' : 'bg-surface-container-lowest'}`} />
      </span>
    </button>
  );
}

// ── Modale ───────────────────────────────────────────────────────────────────

export default function TicketFilterModal(props) {
  return createPortal(
    <AnimatePresence>
      {props.open && <ModalShell {...props} />}
    </AnimatePresence>,
    document.body
  );
}

function ModalShell({
  onClose, filters = {}, onApply, onClear, teams = [], users = [], flatCategories = [],
  savedViews = [], onSaveView, onRestoreView, onDeleteSavedView,
}) {
  // Le brouillon est initialisé au montage : la modale n'est montée qu'à
  // l'ouverture, donc chaque ouverture repart de l'état réellement appliqué.
  const [draft, setDraft] = useState(() => fromFilters(filters));

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const activeCount = countActive(draft);

  const categoryOptions = useMemo(
    () => flatCategories.map((o) => ({ label: o.label, value: o.name })),
    [flatCategories]
  );
  const teamOptions = useMemo(
    () => teams.map((t) => ({ label: t.name, value: String(t.id) })),
    [teams]
  );
  const userOptions = useMemo(
    () => [
      { label: 'Non assigné', value: 'none' },
      ...users.filter((u) => u.isActive).map((u) => ({ label: u.fullName, value: String(u.id) })),
    ],
    [users]
  );

  function toggleMulti(key, value) {
    setDraft((prev) => {
      const list = prev[key];
      let next = list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
      // « Non clôturés » et un statut clôturé explicite se contredisent : le
      // dernier choix l'emporte, sinon l'union renvoie tout le référentiel.
      if (key === 'status') {
        if (value === 'NOT_CLOSED' && next.includes('NOT_CLOSED')) {
          next = next.filter((item) => item === 'NOT_CLOSED' || !CLOSED_TOKENS.includes(item));
        } else if (CLOSED_TOKENS.includes(value)) {
          next = next.filter((item) => item !== 'NOT_CLOSED');
        }
      }
      return { ...prev, [key]: next };
    });
  }

  function setValue(key, value) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  function handleReset() {
    setDraft(fromFilters({}));
    onClear?.();
  }

  function handleApply() {
    onApply?.(toFilters(draft));
    onClose();
  }

  return (
    <>
      {/* Backdrop */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        onClick={onClose}
        className="fixed inset-0 z-[95] bg-black/55 backdrop-blur-md"
      />

      {/* Panneau */}
      <div className="fixed inset-0 z-[96] flex items-center justify-center p-3 sm:p-6 pointer-events-none">
        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.98 }}
          transition={{ type: 'spring', damping: 26, stiffness: 320 }}
          role="dialog"
          aria-modal="true"
          aria-label="Filtres avancés des tickets"
          className="pointer-events-auto relative w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden rounded-3xl shadow-2xl"
          style={{
            backgroundColor: 'var(--color-surface-container-lowest)',
            border: '1px solid color-mix(in srgb, var(--color-outline-variant) 60%, transparent)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Halo décoratif */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-40 opacity-60"
            style={{
              background:
                'radial-gradient(120% 100% at 15% 0%, color-mix(in srgb, var(--color-primary) 22%, transparent) 0%, transparent 65%)',
            }}
          />

          {/* Header */}
          <header className="relative flex items-start gap-3 px-5 sm:px-6 pt-5 pb-4">
            <div className="w-10 h-10 rounded-2xl bg-primary/15 flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-5 h-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-base font-black tracking-tight text-on-surface">Filtres avancés</h2>
              <p className="text-xs mt-0.5 text-on-surface-variant">
                {activeCount > 0
                  ? `${activeCount} critère${activeCount > 1 ? 's' : ''} sélectionné${activeCount > 1 ? 's' : ''} — appliquez pour actualiser la liste`
                  : 'Combinez plusieurs valeurs par critère, puis appliquez'}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer"
              className="w-8 h-8 rounded-xl flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          {/* Corps */}
          <div className="relative flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 pb-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Section
                title="Statut"
                Icon={Inbox}
                className="sm:col-span-2"
                badge={draft.status.length}
                hint="Les groupes (Ouverts, Clôturés…) se combinent avec un statut précis."
              >
                <div className="flex flex-wrap gap-1.5">
                  {STATUS_OPTIONS.map((opt) => (
                    <Chip
                      key={opt.value}
                      active={draft.status.includes(opt.value)}
                      onClick={() => toggleMulti('status', opt.value)}
                      title={opt.hint}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
              </Section>

              <Section title="Priorité" Icon={Flag} badge={draft.priority.length}>
                <div className="flex flex-wrap gap-1.5">
                  {PRIORITY_OPTIONS.map((opt) => (
                    <Chip
                      key={opt.value}
                      active={draft.priority.includes(opt.value)}
                      onClick={() => toggleMulti('priority', opt.value)}
                      title={opt.hint}
                      dot={opt.color}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
              </Section>

              <Section title="Origine" Icon={Layers} badge={draft.origin.length}>
                <div className="flex flex-wrap gap-1.5">
                  {ORIGIN_OPTIONS.map((opt) => (
                    <Chip
                      key={opt.value}
                      active={draft.origin.includes(opt.value)}
                      onClick={() => toggleMulti('origin', opt.value)}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-outline-variant/30">
                  {SOURCE_OPTIONS.map((opt) => (
                    <Chip
                      key={opt.value}
                      active={draft.source.includes(opt.value)}
                      onClick={() => toggleMulti('source', opt.value)}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
              </Section>

              <Section title="Catégorie" Icon={Tag} badge={draft.category.length}>
                <SearchableMultiSelect
                  options={categoryOptions}
                  value={draft.category}
                  onChange={(next) => setValue('category', next)}
                  placeholder="Toutes les catégories"
                  searchPlaceholder="Rechercher une catégorie…"
                />
              </Section>

              <Section title="Équipe" Icon={Users} badge={draft.teamId.length}>
                <SearchableMultiSelect
                  options={teamOptions}
                  value={draft.teamId}
                  onChange={(next) => setValue('teamId', next)}
                  placeholder="Toutes les équipes"
                  searchPlaceholder="Rechercher une équipe…"
                />
              </Section>

              <Section title="Assigné à" Icon={User} className="sm:col-span-2" badge={draft.assignedToId.length}>
                <SearchableMultiSelect
                  options={userOptions}
                  value={draft.assignedToId}
                  onChange={(next) => setValue('assignedToId', next)}
                  placeholder="Tout le monde"
                  searchPlaceholder="Rechercher un technicien…"
                />
              </Section>

              <Section title="Période" Icon={CalendarDays} className="sm:col-span-2" badge={draft.dateFrom || draft.dateTo ? 1 : 0}>
                <DateRangePicker
                  value={{
                    from: draft.dateFrom ? new Date(draft.dateFrom) : null,
                    to: draft.dateTo ? new Date(draft.dateTo) : null,
                  }}
                  onChange={({ from, to }) => {
                    setDraft((prev) => ({
                      ...prev,
                      dateFrom: from ? from.toISOString().slice(0, 10) : '',
                      dateTo: to ? to.toISOString().slice(0, 10) : '',
                    }));
                  }}
                  presets={false}
                />
              </Section>

              <Section title="Approbation" Icon={Check} className="sm:col-span-2" badge={draft.approvalStatus ? 1 : 0}>
                <div className="flex flex-wrap gap-1.5">
                  {APPROVAL_OPTIONS.map((opt) => (
                    <Chip
                      key={opt.value}
                      active={draft.approvalStatus === opt.value}
                      onClick={() => setValue('approvalStatus', draft.approvalStatus === opt.value ? '' : opt.value)}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
              </Section>

              <Section title="Options" Icon={Sparkles} className="sm:col-span-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {TOGGLE_OPTIONS.map(({ key, label, desc, Icon }) => (
                    <ToggleCard
                      key={key}
                      active={draft[key]}
                      onClick={() => setDraft((prev) => ({ ...prev, [key]: !prev[key] }))}
                      label={label}
                      desc={desc}
                      Icon={Icon}
                    />
                  ))}
                </div>
              </Section>

              <Section title="Vues sauvegardées" Icon={Bookmark} className="sm:col-span-2">
                <div className="flex items-center justify-between gap-3 mb-2">
                  <p className="text-[11px] text-on-surface-variant">
                    Appliquez un jeu de critères en un clic.
                  </p>
                  <button
                    type="button"
                    onClick={onSaveView}
                    className="flex items-center gap-1 text-xs font-bold text-primary hover:opacity-80 transition-opacity cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Enregistrer la vue
                  </button>
                </div>
                {savedViews.length === 0 ? (
                  <p className="text-xs italic py-1 text-on-surface-variant/60">
                    Aucune vue sauvegardée pour le moment.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {savedViews.map((view) => (
                      <span
                        key={view.name}
                        className="group inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full border border-outline-variant/60 bg-surface-container-lowest"
                      >
                        <button
                          type="button"
                          onClick={() => { onRestoreView(view); onClose(); }}
                          className="text-xs font-semibold text-on-surface hover:text-primary transition-colors cursor-pointer max-w-[180px] truncate"
                        >
                          {view.name}
                        </button>
                        <button
                          type="button"
                          aria-label={`Supprimer la vue ${view.name}`}
                          onClick={() => onDeleteSavedView(view.name)}
                          className="p-1 rounded-full text-on-surface-variant/50 hover:text-red-500 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </Section>
            </div>
          </div>

          {/* Footer */}
          <footer
            className="relative shrink-0 flex items-center justify-between gap-2 px-5 sm:px-6 py-4"
            style={{
              borderTop: '1px solid color-mix(in srgb, var(--color-outline-variant) 40%, transparent)',
              backgroundColor: 'color-mix(in srgb, var(--color-surface-container) 45%, transparent)',
            }}
          >
            <button
              type="button"
              onClick={handleReset}
              disabled={activeCount === 0}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Réinitialiser
            </button>

            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="btn-secondary">
                Annuler
              </button>
              <button
                type="button"
                onClick={handleApply}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-primary-foreground bg-primary hover:opacity-90 transition-opacity cursor-pointer shadow-[0_4px_14px_-4px_var(--color-primary)]"
              >
                <Check className="w-3.5 h-3.5" strokeWidth={3} />
                Appliquer{activeCount > 0 ? ` (${activeCount})` : ''}
              </button>
            </div>
          </footer>
        </motion.div>
      </div>
    </>
  );
}
