import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  Plus, Check, Pencil, ChevronDown, ChevronUp, Trash2, ClipboardList, Save, Copy, UserCog, UserCheck,
  ArrowLeft, GripVertical, Star, AlignLeft, Type as TypeIcon, List, ListChecks, CheckSquare, Calendar,
  User, Layers, Sparkles, Info, Eye, MousePointerClick, Settings2, X, TextCursorInput,
} from 'lucide-react';
import api from '../../api/client';
import Toggle from '../../components/Toggle';
import SearchableSelect from '../../components/SearchableSelect';
import {
  PRIORITY_OPTIONS, TYPE_OPTIONS, URGENCY_IMPACT_OPTIONS, SOURCE_OPTIONS, SOURCE_LABELS,
} from '../../constants/tickets';

// ── Demandes de reporting / types de demande : éditeur des champs ───────────
// Administration des FormDefinition affichées par /form-request et /requests,
// depuis Paramètres > Types de demande. Le brouillon est édité en deux colonnes :
// à gauche l'identité, les sections/champs, l'affectation et la validation ;
// à droite un aperçu « côté demandeur » et le résumé du formulaire.
// L'ordre du tableau des champs = l'ordre affiché côté demande.

// ── Types de champ (icône + libellé) ────────────────────────────────────────
const FIELD_TYPES = [
  { value: 'text', label: 'Texte court', icon: TypeIcon, hint: 'Une ligne de saisie' },
  { value: 'textarea', label: 'Texte long', icon: AlignLeft, hint: 'Plusieurs lignes' },
  { value: 'actor', label: 'Acteur', icon: User, hint: 'Nom libre (personne)' },
  { value: 'select', label: 'Liste déroulante', icon: List, hint: 'Un choix parmi la liste' },
  { value: 'multiselect', label: 'Liste multiple', icon: ListChecks, hint: 'Plusieurs choix' },
  { value: 'checkboxes', label: 'Case à cocher', icon: CheckSquare, hint: 'Oui / non' },
  { value: 'checkboxtext', label: 'Case + texte', icon: TextCursorInput, hint: 'Case cochée + précision' },
  { value: 'date', label: 'Date', icon: Calendar, hint: 'Sélecteur de date' },
];
// Types réellement alimentés par une liste d'options (le type « checkboxes »
// rend une case unique OUI/NON dans FormRequest : ses options sont ignorées).
const OPTION_TYPES = ['select', 'multiselect'];
const typeMeta = (value) => FIELD_TYPES.find((t) => t.value === value) || FIELD_TYPES[0];

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `u${Date.now()}${Math.random().toString(16).slice(2)}`);

const EMPTY_FORM = {
  name: '', description: '', category: 'Demande reporting', isActive: true,
  sections: [{ name: 'Section 1', order: 1, uuid: uid(), questions: [] }],
  assignment: null,
  approval: null,
};

// Libellés par rubrique : Paramètres > Modèles de tickets (demandes de
// reporting) ou Paramètres > Types de demande (demandes génériques).
const KIND_LABELS = {
  REPORTING: {
    title: 'Demandes de reporting',
    subtitle: 'Sections et champs du formulaire de demande de reporting (menu « Demande reporting »).',
    editorTitle: 'Formulaire de reporting',
    newLabel: 'Nouveau formulaire',
    defaultCategory: 'Demande reporting',
  },
  REQUEST: {
    title: 'Types de demande',
    subtitle: 'Types de demande proposés dans le menu « Demandes » (champs, affectation, validation hiérarchique).',
    editorTitle: 'Type de demande',
    newLabel: 'Nouveau type de demande',
    defaultCategory: 'Demande',
  },
};

const EMPTY_ASSIGNMENT = {
  teamId: null, assignedToId: null, priority: null, type: null,
  urgency: null, impact: null, locationId: null, source: null,
};

// Validation hiérarchique : deux modes — « always » (toute demande est validée
// par le supérieur, comme un circuit d'approbation classique) ou conditionnel
// (déclencheur du formulaire). Normalise aussi les configurations historiques.
function normalizeApproval(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a) || !a.enabled) return null;
  const mode = a.mode === 'always' ? 'always' : 'conditional';
  return {
    enabled: true,
    mode,
    trigger: mode === 'conditional'
      ? { question: '', equals: '', ...(a.trigger || {}) }
      : { question: '', equals: '' },
  };
}

const sortByRow = (questions) =>
  [...(questions || [])].sort((a, b) => ((a.row || 0) - (b.row || 0)) || ((a.col || 0) - (b.col || 0)));

// values (tableau JSON sérialisé) ↔ options en pastilles
function parseValues(values) {
  if (!values) return [];
  if (Array.isArray(values)) return values.map(String);
  try {
    const parsed = JSON.parse(values);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return String(values).split('\n').map((s) => s.trim()).filter(Boolean);
  }
}
function valuesToJson(items) {
  return items.length ? JSON.stringify(items) : null;
}

// ── Primitives d'interface ──────────────────────────────────────────────────

const inputCls =
  'w-full rounded-xl border border-outline-variant bg-surface px-3 py-2 text-sm text-on-surface placeholder:text-on-surface-variant transition-colors focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

function Field({ label, hint, required, children, className = '' }) {
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-on-surface-variant">
        {label}
        {required && <span className="text-rose-500"> *</span>}
      </span>
      {children}
      {hint && <span className="text-[10px] leading-snug text-on-surface-variant">{hint}</span>}
    </div>
  );
}

function Select({ value, onChange, children, ariaLabel, className = '' }) {
  return (
    <div className={`relative ${className}`}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={ariaLabel}
        className={`${inputCls} cursor-pointer appearance-none pr-9`}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-variant" aria-hidden="true" />
    </div>
  );
}

function Card({ children, className = '', border = 'border-outline-variant' }) {
  return (
    <section className={`rounded-2xl border bg-surface-container-lowest shadow-sm ${border} ${className}`}>
      {children}
    </section>
  );
}

function CardHeader({ icon: Icon, title, subtitle, tone = 'indigo', right, className = '' }) {
  const tones = {
    indigo: 'border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
    emerald: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    amber: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
    slate: 'border-outline-variant bg-surface-container text-on-surface-variant',
  };
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`}>
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${tones[tone]}`}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-on-surface">{title}</p>
        {subtitle && <p className="mt-0.5 text-[11px] leading-snug text-on-surface-variant">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

// Sélecteur de type de champ : bouton + palette d'icônes.
// La palette est positionnée en `fixed` et bornée à l'écran (marges de 12 px),
// avec défilement interne : jamais coupée en bas de page ni hors viewport.
const TYPE_MENU_HEIGHT = 316;

function TypeMenu({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const ref = useRef(null);
  const menuRef = useRef(null);
  const current = typeMeta(value);
  const CurrentIcon = current.icon;

  const place = useCallback(() => {
    const btn = ref.current?.getBoundingClientRect();
    if (!btn) return;
    const margin = 12;
    const width = 256;
    const spaceBelow = window.innerHeight - btn.bottom - margin;
    const spaceAbove = btn.top - margin;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(160, Math.min(TYPE_MENU_HEIGHT, openUp ? spaceAbove : spaceBelow));
    const left = Math.min(Math.max(margin, btn.right - width), window.innerWidth - width - margin);
    const top = openUp ? btn.top - 4 - maxHeight : btn.bottom + 4;
    setPos({ top, left, maxHeight });
  }, []);

  // Position calculée au clic (jamais de setState synchrone dans un effet)
  function toggle() {
    if (open) { setOpen(false); setPos(null); }
    else { place(); setOpen(true); }
  }

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    // Capture + stopPropagation : Échap ferme la palette et ne doit pas
    // atteindre le raccourci global d'annulation de l'éditeur.
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      setOpen(false);
    };
    const onScroll = () => place();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScroll);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, place]);

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Type de champ : ${current.label}`}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
          open
            ? 'border-indigo-500/50 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
            : 'border-outline-variant bg-surface text-on-surface-variant hover:border-indigo-500/40 hover:text-on-surface'
        }`}
      >
        <CurrentIcon className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">{current.label}</span>
        <ChevronDown className={`h-3 w-3 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {open && pos && (
        <div
          ref={menuRef}
          data-popover="true"
          style={{ top: pos.top, left: pos.left, maxHeight: pos.maxHeight }}
          className="fixed z-50 w-64 overflow-y-auto overscroll-contain rounded-xl border border-outline-variant bg-surface p-1 shadow-xl"
        >
          {FIELD_TYPES.map((t) => {
            const Icon = t.icon;
            const active = t.value === value;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => { onChange(t.value); setOpen(false); }}
                className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  active ? 'bg-indigo-500/10' : 'hover:bg-surface-container'
                }`}
              >
                <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${active ? 'text-indigo-600 dark:text-indigo-300' : 'text-on-surface-variant'}`} aria-hidden="true" />
                <span className="min-w-0">
                  <span className={`block text-xs font-semibold ${active ? 'text-indigo-600 dark:text-indigo-300' : 'text-on-surface'}`}>{t.label}</span>
                  <span className="block text-[10px] text-on-surface-variant">{t.hint}</span>
                </span>
                {active && <Check className="ml-auto mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-300" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Éditeur d'options sous forme de pastilles (Entrée ou virgule = valider)
function OptionsEditor({ values, onChange }) {
  const [items, setItems] = useState(() => parseValues(values));
  const [input, setInput] = useState('');
  const pushed = useRef(values ?? null);

  useEffect(() => {
    if (values !== pushed.current) {
      pushed.current = values ?? null;
      setItems(parseValues(values));
    }
  }, [values]);

  function push(next) {
    const json = valuesToJson(next);
    pushed.current = json;
    setItems(next);
    onChange(json);
  }

  function commit(raw) {
    const parts = String(raw).split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return;
    const next = [...items];
    parts.forEach((p) => { if (!next.includes(p)) next.push(p); });
    push(next);
    setInput('');
  }

  return (
    <div className="rounded-xl border border-outline-variant bg-surface p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((opt, i) => (
          <span
            key={`${opt}-${i}`}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/25 bg-indigo-500/10 py-0.5 pl-2 pr-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300"
          >
            {opt}
            <button
              type="button"
              onClick={() => push(items.filter((_, k) => k !== i))}
              aria-label={`Retirer l'option ${opt}`}
              className="rounded p-0.5 transition-colors hover:bg-indigo-500/20"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          value={input}
          onChange={(e) => {
            const v = e.target.value;
            if (/[,\n;]/.test(v)) commit(v); else setInput(v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); commit(input); }
            else if (e.key === 'Backspace' && input === '' && items.length > 0) push(items.slice(0, -1));
          }}
          onBlur={() => { if (input.trim()) commit(input); }}
          aria-label="Ajouter une option"
          placeholder={items.length ? 'Ajouter…' : 'Saisir une option puis Entrée'}
          className="min-w-[9rem] flex-1 bg-transparent px-1.5 py-1 text-xs text-on-surface placeholder:text-on-surface-variant focus:outline-none"
        />
      </div>
    </div>
  );
}

// ── Carte d'un champ ────────────────────────────────────────────────────────
function QuestionCard({
  q, index, total, otherQuestions, onPatch, onDelete, onMoveUp, onMoveDown,
  onDragStart, onDragOver, onDrop, dragging, dragOver,
}) {
  const [details, setDetails] = useState(false);
  const hasOptions = OPTION_TYPES.includes(q.fieldtype);
  const condition = q.requiredIf?.question || '';
  const meta = typeMeta(q.fieldtype);
  const MetaIcon = meta.icon;
  const hasDetails = hasOptions || !!q.description || !!condition;

  return (
    <div
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={`group rounded-xl border bg-surface p-2.5 transition-all ${
        dragging ? 'border-dashed border-indigo-500/50 opacity-50' : dragOver ? 'border-indigo-500 ring-2 ring-indigo-500/20' : 'border-outline-variant hover:border-indigo-500/30'
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <div className="flex min-w-0 flex-1 basis-[10rem] items-center gap-1.5">
          <button
            type="button"
            draggable
            onDragStart={onDragStart}
            aria-label="Déplacer le champ"
            title="Glisser pour réordonner"
            className="hidden shrink-0 cursor-grab rounded p-0.5 text-on-surface-variant transition-colors hover:text-on-surface active:cursor-grabbing sm:block"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </button>

          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-surface-container text-[11px] font-bold tabular-nums text-on-surface-variant">
            {index + 1}
          </span>

          <input
            value={q.name}
            onChange={(e) => onPatch({ name: e.target.value })}
            placeholder="Intitulé du champ *"
            aria-label={`Intitulé du champ ${index + 1}`}
            className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-sm font-semibold text-on-surface placeholder:font-normal placeholder:text-on-surface-variant transition-colors hover:border-outline-variant focus:border-indigo-500 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onPatch({ required: !q.required })}
            aria-pressed={!!q.required}
            title={q.required ? 'Champ obligatoire (cliquer pour retirer)' : 'Rendre le champ obligatoire'}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
              q.required
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                : 'border-outline-variant bg-surface text-on-surface-variant hover:text-on-surface'
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${q.required ? 'fill-current' : ''}`} aria-hidden="true" />
            <span className="hidden md:inline">Requis</span>
          </button>

          <TypeMenu value={q.fieldtype} onChange={(v) => onPatch({ fieldtype: v })} />

          <div className="flex shrink-0 flex-col">
            <button type="button" onClick={onMoveUp} disabled={index === 0} title="Monter"
              aria-label="Monter le champ"
              className="rounded p-0.5 text-on-surface-variant transition-colors hover:text-indigo-600 disabled:opacity-25">
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button type="button" onClick={onMoveDown} disabled={index === total - 1} title="Descendre"
              aria-label="Descendre le champ"
              className="rounded p-0.5 text-on-surface-variant transition-colors hover:text-indigo-600 disabled:opacity-25">
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDetails((d) => !d)}
            aria-expanded={details}
            title={details ? 'Masquer les options' : 'Options, aide, condition'}
            className={`relative shrink-0 rounded-lg p-1.5 transition-colors ${
              details ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300' : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            {!details && hasDetails && (
              <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-indigo-500" aria-hidden="true" />
            )}
          </button>

          <button type="button" onClick={onDelete} title="Supprimer le champ" aria-label="Supprimer le champ"
            className="shrink-0 rounded-lg p-1.5 text-on-surface-variant opacity-70 transition-all hover:bg-rose-500/10 hover:text-rose-600 focus:opacity-100 lg:opacity-0 lg:group-hover:opacity-100">
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {(q.required || condition || (hasOptions && parseValues(q.values).length > 0)) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-1 sm:pl-7">
          {condition && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
              <Info className="h-3 w-3" aria-hidden="true" />
              Requis si «&nbsp;{condition}&nbsp;»{q.requiredIf?.equals ? ` = ${q.requiredIf.equals}` : ''}
              <button
                type="button"
                onClick={() => onPatch({ requiredIf: null })}
                aria-label="Retirer la condition"
                className="rounded p-0.5 hover:bg-amber-500/20"
              >
                <X className="h-2.5 w-2.5" aria-hidden="true" />
              </button>
            </span>
          )}
          {hasOptions && (
            <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface-container px-1.5 py-0.5 text-[10px] font-semibold text-on-surface-variant">
              <MetaIcon className="h-3 w-3" aria-hidden="true" />
              {parseValues(q.values).length || 0} option(s)
            </span>
          )}
          {q.description && (
            <span className="inline-flex items-center gap-1 rounded-md border border-outline-variant bg-surface-container px-1.5 py-0.5 text-[10px] font-medium text-on-surface-variant">
              <AlignLeft className="h-3 w-3" aria-hidden="true" />
              Aide
            </span>
          )}
        </div>
      )}

      {details && (
        <div className="mt-3 space-y-3 border-t border-outline-variant pt-3">
          <Field
            label="Texte d'aide"
            hint={(q.fieldtype === 'text' || q.fieldtype === 'textarea' || q.fieldtype === 'checkboxtext')
              ? 'Affiché dans le champ tant qu\'il est vide (placeholder).'
              : 'Utilisé uniquement par les champs Texte et Case + texte.'}
          >
            <input
              value={q.description || ''}
              onChange={(e) => onPatch({ description: e.target.value })}
              placeholder="Ex. Indiquez la fonction telle qu'elle figure sur votre badge"
              className={inputCls}
            />
          </Field>

          {hasOptions && (
            <Field
              label="Options"
              hint="Entrée ou virgule pour ajouter. Backspace retire la dernière pastille."
            >
              <OptionsEditor values={q.values} onChange={(v) => onPatch({ values: v })} />
            </Field>
          )}

          {q.fieldtype === 'checkboxes' && (
            <p className="flex items-start gap-1.5 rounded-xl border border-outline-variant bg-surface-container px-2.5 py-2 text-[11px] leading-snug text-on-surface-variant">
              <CheckSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Case à cocher simple : le demandeur coche pour répondre « OUI ». Aucune option à saisir.
            </p>
          )}

          {q.fieldtype === 'checkboxtext' && (
            <p className="flex items-start gap-1.5 rounded-xl border border-outline-variant bg-surface-container px-2.5 py-2 text-[11px] leading-snug text-on-surface-variant">
              <TextCursorInput className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Case à cocher avec précision : dès que le demandeur coche, un champ texte apparaît à côté (le « Texte d'aide » ci-dessus sert d'exemple). La réponse est enregistrée « OUI — précision ».
            </p>
          )}

          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto]">
            <Field label="Obligatoire seulement si…" hint="Laisser vide : le champ suit toujours « Requis ».">
              <SearchableSelect
                options={otherQuestions}
                value={condition}
                onChange={(v) => onPatch({ requiredIf: v ? { ...(q.requiredIf || {}), question: v } : null })}
                placeholder="Aucune condition"
                searchPlaceholder="Rechercher un champ…"
                ariaLabel="Champ de la condition"
              />
            </Field>
            <Field label="Valeur attendue" hint="Vide = champ rempli / case cochée.">
              <input
                value={q.requiredIf?.equals || ''}
                onChange={(e) => onPatch({
                  requiredIf: q.requiredIf?.question
                    ? { question: q.requiredIf.question, equals: e.target.value || undefined }
                    : null,
                })}
                placeholder="ex. OUI"
                disabled={!condition}
                className={`${inputCls} disabled:cursor-not-allowed disabled:opacity-50`}
              />
            </Field>
            {condition ? (
              <button
                type="button"
                onClick={() => onPatch({ requiredIf: null })}
                className="mb-0.5 self-end rounded-xl border border-outline-variant px-3 py-2 text-[11px] font-semibold text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface"
              >
                Retirer
              </button>
            ) : <span />}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Aperçu « côté demandeur » ───────────────────────────────────────────────
function PreviewControl({ q }) {
  const meta = typeMeta(q.fieldtype);
  const Icon = meta.icon;
  if (q.fieldtype === 'checkboxes') {
    return (
      <span className="flex items-center gap-2 text-[11px] text-on-surface">
        <span className="flex h-3.5 w-3.5 items-center justify-center rounded border border-outline-variant" />
        {q.name || 'Case à cocher'}
      </span>
    );
  }
  if (q.fieldtype === 'checkboxtext') {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex h-8 items-center gap-2 rounded-lg border border-outline-variant bg-surface px-2.5 text-[11px] font-medium text-on-surface">
          <span className="flex h-3.5 w-3.5 items-center justify-center rounded border border-outline-variant" />
          {q.name || 'Case à cocher'}
        </span>
        <span className="flex h-8 min-w-[5rem] flex-1 items-center gap-1.5 rounded-lg border border-dashed border-outline-variant bg-surface-container-low px-2 text-[11px] italic text-on-surface-variant">
          <TextCursorInput className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{q.description || 'Précision…'}</span>
        </span>
      </span>
    );
  }
  return (
    <span className="flex h-8 items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-2.5 text-[11px] text-on-surface-variant">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className={`truncate ${(q.fieldtype === 'text' || q.fieldtype === 'textarea') && q.description ? 'italic' : ''}`}>
        {q.fieldtype === 'select' || q.fieldtype === 'multiselect'
          ? 'Sélectionner…'
          : q.fieldtype === 'date'
            ? 'jj/mm/aaaa'
            : (q.description || meta.hint)}
      </span>
      {(q.fieldtype === 'select' || q.fieldtype === 'multiselect') && (
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
    </span>
  );
}

function FormPreview({ draft }) {
  const totalQuestions = draft.sections.reduce((n, s) => n + s.questions.length, 0);
  return (
    <div className="rounded-2xl border border-outline-variant bg-surface p-3">
      <div className="flex items-center gap-2 pb-3">
        <Eye className="h-3.5 w-3.5 text-on-surface-variant" aria-hidden="true" />
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">Aperçu demandeur</p>
      </div>

      <div className="overflow-hidden rounded-xl border border-outline-variant bg-surface-container-lowest">
        <div className="border-b border-outline-variant bg-gradient-to-br from-indigo-500/10 to-transparent px-3 py-3">
          <p className="truncate text-sm font-black leading-tight text-on-surface">{draft.name || 'Nom du formulaire'}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
              {draft.category || 'Sans catégorie'}
            </span>
            <span className="text-[9px] font-semibold text-on-surface-variant">
              {draft.sections.length} section(s) · {totalQuestions} champ(s)
            </span>
          </div>
        </div>

        <div className="max-h-[52vh] space-y-3 overflow-y-auto overscroll-contain p-3">
          {draft.sections.map((sec, si) => (
            <div key={sec.uuid || si} className="space-y-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-indigo-600 dark:text-indigo-300">
                {sec.name || `Section ${si + 1}`}
              </p>
              {sec.questions.length === 0 && (
                <p className="text-[10px] italic text-on-surface-variant">Aucun champ</p>
              )}
              {sec.questions.map((q, qi) => (
                <div key={q.uuid || qi} className="space-y-1">
                  <p className="flex items-center gap-1 text-[11px] font-semibold text-on-surface">
                    {q.name || 'Champ sans intitulé'}
                    {(q.required || q.requiredIf?.question) && <span className="text-rose-500">*</span>}
                  </p>
                  <PreviewControl q={q} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-snug text-on-surface-variant">
        <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
        L'affectation et la validation ci-contre ne sont jamais visibles par le demandeur.
      </p>
    </div>
  );
}

// ── Écran principal ────────────────────────────────────────────────────────
export default function ReportingFormsSection({ kind = 'REPORTING' } = {}) {
  const labels = KIND_LABELS[kind] || KIND_LABELS.REPORTING;
  const [forms, setForms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState(null); // null | 'new' | id
  const [draft, setDraft] = useState(null);
  const [openSec, setOpenSec] = useState({}); // index de section ouverte
  const [saving, setSaving] = useState(false);
  const [teams, setTeams] = useState([]);
  const [locations, setLocations] = useState([]);
  const [drag, setDrag] = useState(null); // { si, qi }
  const [dragOver, setDragOver] = useState(null); // { si, qi }
  const [baseline, setBaseline] = useState(null);

  const dirty = !!(draft && baseline && JSON.stringify(draft) !== baseline);

  function applyForms({ data }) { setForms(data); setLoading(false); }
  function failLoad(err) {
    setLoading(false);
    toast.error(err.response?.data?.error || 'Erreur de chargement des formulaires');
  }
  function load() {
    setLoading(true);
    api.get('/form-definitions', { params: { kind } }).then(applyForms).catch(failLoad);
  }
  // chargement initial : setState uniquement en callbacks async
  useEffect(() => {
    api.get('/form-definitions', { params: { kind } }).then(applyForms).catch(failLoad);
  }, [kind]);

  // Référentiels du bloc Affectation : chargés à l'ouverture de l'éditeur
  const editing = editingId !== null;
  useEffect(() => {
    if (!editing) return;
    api.get('/teams').then(({ data }) => setTeams(Array.isArray(data) ? data : [])).catch(() => {});
    api.get('/locations').then(({ data }) => setLocations(Array.isArray(data) ? data : [])).catch(() => {});
  }, [editing]);

  // Techniciens = membres non-REQUESTER des équipes, dédupliqués
  const techById = new Map();
  teams.forEach((t) => (t.members || []).forEach((m) => {
    if (m.role === 'REQUESTER') return;
    const existing = techById.get(m.id);
    if (existing) { existing.teamIds.push(t.id); return; }
    techById.set(m.id, { ...m, teamIds: [t.id], teamName: t.name });
  }));
  const technicians = [...techById.values()].sort((a, b) => (a.fullName || '').localeCompare(b.fullName || ''));

  function startEdit(f) {
    const next = {
      name: f.name,
      description: f.description || '',
      category: f.category || '',
      isActive: f.isActive,
      assignment: { ...EMPTY_ASSIGNMENT, ...(f.assignment || {}) },
      approval: normalizeApproval(f.approval),
      // Trier par champ `order` : c'est lui qui pilote l'affichage dans
      // /formRequest (le tableau JSON source n'est pas forcément trié)
      sections: (f.sections || [])
        .slice()
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((s) => ({ ...s, questions: sortByRow(s.questions) })),
    };
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setEditingId(f.id);
    const secs = f.sections || [];
    setOpenSec(secs.length <= 3 ? Object.fromEntries(secs.map((_, i) => [i, true])) : { 0: false });
  }
  function startNew() {
    const next = {
      ...EMPTY_FORM,
      category: labels.defaultCategory,
      assignment: { ...EMPTY_ASSIGNMENT },
      sections: [{ ...EMPTY_FORM.sections[0], uuid: uid() }],
    };
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setEditingId('new');
    setOpenSec({ 0: true });
  }
  function duplicate(f) {
    const next = {
      name: `${f.name} (copie)`,
      description: f.description || '',
      category: f.category || '',
      isActive: false,
      assignment: { ...EMPTY_ASSIGNMENT, ...(f.assignment || {}) },
      approval: normalizeApproval(f.approval),
      sections: (f.sections || [])
        .slice()
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((s) => ({
          ...s, uuid: uid(), questions: sortByRow(s.questions).map((q) => ({ ...q, uuid: uid() })),
        })),
    };
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setEditingId('new');
    setOpenSec({ 0: (f.sections || []).length <= 3 });
  }
  function cancel() {
    if (dirty && !window.confirm('Abandonner les modifications non enregistrées ?')) return;
    setEditingId(null);
    setDraft(null);
    setBaseline(null);
  }

  async function toggleActive(f) {
    try {
      await api.patch(`/form-definitions/${f.id}`, { isActive: !f.isActive });
      toast.success(f.isActive ? 'Formulaire désactivé (masqué de la rubrique)' : 'Formulaire activé');
      load();
    } catch (err) { toast.error(err.response?.data?.error || 'Erreur lors de la modification'); }
  }

  async function save() {
    if (!draft.name.trim()) return toast.error('Nom du formulaire requis');
    for (let i = 0; i < draft.sections.length; i += 1) {
      const s = draft.sections[i];
      if (!s.name.trim()) return toast.error(`Section ${i + 1} : nom requis`);
      for (const q of s.questions) {
        if (!q.name.trim()) return toast.error(`Champ sans intitulé dans « ${s.name} »`);
        if (OPTION_TYPES.includes(q.fieldtype) && parseValues(q.values).length === 0) {
          return toast.error(`« ${q.name.trim()} » : ajoutez au moins une option`);
        }
      }
    }
    const approvalAlways = draft.approval?.enabled && draft.approval.mode === 'always';
    if (draft.approval?.enabled && !approvalAlways && !String(draft.approval.trigger?.question || '').trim()) {
      return toast.error('Validation supérieure : choisissez le champ déclencheur ou passez en mode « Toujours »');
    }
    setSaving(true);
    try {
      // Affectation : clés vides supprimées → null si tout est vide (effacée)
      const a = draft.assignment || {};
      const cleaned = {};
      for (const [k, v] of Object.entries(a)) if (v !== null && v !== undefined && v !== '') cleaned[k] = v;
      // Validation hiérarchique : { enabled, mode: 'always' } ou
      // { enabled, trigger: { question, equals? } } ou null.
      const ap = draft.approval;
      const apTriggerQ = String(ap?.trigger?.question || '').trim();
      const apEquals = String(ap?.trigger?.equals || '').trim();
      const approval = ap?.enabled
        ? (approvalAlways
          ? { enabled: true, mode: 'always' }
          : (apTriggerQ ? { enabled: true, trigger: { question: apTriggerQ, ...(apEquals ? { equals: apEquals } : {}) } } : null))
        : null;
      const payload = {
        name: draft.name.trim(),
        description: draft.description || null,
        category: draft.category || null,
        kind,
        isActive: draft.isActive,
        assignment: Object.keys(cleaned).length > 0 ? cleaned : null,
        approval,
        sections: draft.sections.map((s, i) => ({
          ...s,
          order: i + 1,
          questions: sortByRow(s.questions).map((q, j) => ({ ...q, row: j + 1 })),
        })),
      };
      if (editingId === 'new') {
        await api.post('/form-definitions', payload);
        toast.success('Formulaire créé');
      } else {
        await api.patch(`/form-definitions/${editingId}`, payload);
        toast.success('Formulaire mis à jour');
      }
      setEditingId(null);
      setDraft(null);
      setBaseline(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Erreur lors de l\'enregistrement');
    } finally { setSaving(false); }
  }

  // Raccourcis : ⌘/Ctrl+S enregistre, Échap annule
  useEffect(() => {
    if (!editing) return undefined;
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving) save();
      } else if (e.key === 'Escape' && !e.defaultPrevented) {
        // Jamais d'annulation depuis un champ de saisie ni quand un menu
        // (palette de types, liste déroulante) est ouvert.
        const target = e.target;
        if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
        if (document.querySelector('[role="listbox"], [data-popover="true"]')) return;
        cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, saving, draft, dirty]);

  // ── Mutations sur le brouillon ───────────────────────────────────────────
  function setSections(updater) { setDraft((d) => ({ ...d, sections: updater(d.sections) })); }
  function patchSection(i, patch) {
    setSections((secs) => secs.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  }
  function confirmDelete(message, action) {
    toast(message, {
      action: { label: 'Supprimer', onClick: action },
      cancel: { label: 'Annuler', onClick: () => {} },
      duration: 7000,
    });
  }
  function removeSection(i) {
    if (draft.sections.length <= 1) return toast.error('Le formulaire doit garder au moins une section');
    const sec = draft.sections[i];
    confirmDelete(`Supprimer la section « ${sec.name} » et ses ${sec.questions.length} champ(s) ?`, () => {
      setSections((secs) => secs.filter((_, k) => k !== i));
      setOpenSec({});
    });
  }
  function duplicateSection(i) {
    setSections((secs) => {
      const src = secs[i];
      const copy = {
        ...src,
        uuid: uid(),
        name: `${src.name} (copie)`,
        questions: src.questions.map((q) => ({ ...q, uuid: uid() })),
      };
      const next = [...secs];
      next.splice(i + 1, 0, copy);
      return next;
    });
    setOpenSec((o) => ({ ...o, [i + 1]: true }));
    toast.success('Section dupliquée');
  }
  function addSection() {
    setSections((secs) => [...secs, { name: `Section ${secs.length + 1}`, order: secs.length + 1, uuid: uid(), questions: [] }]);
    setOpenSec((o) => ({ ...o, [draft.sections.length]: true }));
  }
  function patchQuestion(si, qi, patch) {
    setDraft((d) => {
      const oldName = String(d.sections[si]?.questions?.[qi]?.name || '').trim();
      const newName = patch.name !== undefined ? String(patch.name).trim() : null;
      const renamed = newName !== null && newName !== '' && newName !== oldName;
      const sections = d.sections.map((s, k) => (k !== si ? s : {
        ...s, questions: s.questions.map((q, j) => (j === qi ? { ...q, ...patch } : q)),
      }));
      if (!renamed) return { ...d, sections };
      // Les conditions « obligatoire si » et la validation hiérarchique
      // référencent l'intitulé du champ source : suivre le renommage.
      const fixedSections = sections.map((s) => ({ ...s, questions: s.questions.map((q) => (
        q.requiredIf && q.requiredIf.question === oldName
          ? { ...q, requiredIf: { ...q.requiredIf, question: newName } }
          : q
      )) }));
      const approval = (d.approval && d.approval.trigger && d.approval.trigger.question === oldName)
        ? { ...d.approval, trigger: { ...d.approval.trigger, question: newName } }
        : d.approval;
      return { ...d, sections: fixedSections, approval };
    });
  }
  function removeQuestion(si, qi) {
    const q = draft.sections[si].questions[qi];
    const removedName = String(q.name || '').trim();
    confirmDelete(`Supprimer le champ « ${q.name || 'sans intitulé'} » ?`, () => {
      const hadApprovalTrigger = !!(draft.approval?.enabled && draft.approval.trigger?.question === removedName);
      setDraft((d) => ({
        ...d,
        approval: hadApprovalTrigger ? null : d.approval,
        sections: d.sections.map((s, k) => (k !== si ? s : {
          ...s,
          questions: s.questions
            .filter((_, j) => j !== qi)
            // Les conditions « obligatoire si » qui visaient ce champ sont retirées
            .map((x, j) => ({
              ...x, row: j + 1,
              requiredIf: removedName && x.requiredIf && x.requiredIf.question === removedName ? null : x.requiredIf,
            })),
        })),
      }));
      if (hadApprovalTrigger) toast.info('Validation supérieure désactivée (champ déclencheur supprimé)');
    });
  }
  function addQuestion(si, fieldtype = 'text') {
    setSections((secs) => secs.map((s, k) => (k !== si ? s : {
      ...s, questions: [...s.questions, {
        name: '', fieldtype, required: false, values: null, description: '',
        row: s.questions.length + 1, col: 1, uuid: uid(),
      }],
    })));
    setOpenSec((o) => ({ ...o, [si]: true }));
  }
  function moveQuestion(si, qi, dir) {
    setSections((secs) => secs.map((s, k) => {
      if (k !== si) return s;
      const qs = [...s.questions];
      const to = qi + dir;
      if (to < 0 || to >= qs.length) return s;
      [qs[qi], qs[to]] = [qs[to], qs[qi]];
      return { ...s, questions: qs.map((q, j) => ({ ...q, row: j + 1 })) };
    }));
  }
  // Glisser-déposer d'un champ dans sa section
  function dropQuestion(si, to) {
    if (!drag || drag.si !== si || drag.qi === to) return;
    setSections((secs) => secs.map((s, k) => {
      if (k !== si) return s;
      const qs = [...s.questions];
      const [moved] = qs.splice(drag.qi, 1);
      qs.splice(to, 0, moved);
      return { ...s, questions: qs.map((q, j) => ({ ...q, row: j + 1 })) };
    }));
    setDrag(null);
    setDragOver(null);
  }
  function setAssignment(key, value) {
    setDraft((d) => ({ ...d, assignment: { ...EMPTY_ASSIGNMENT, ...d.assignment, [key]: value || null } }));
  }
  // Validation hiérarchique : { enabled, mode: 'always' } ou
  // { enabled, trigger: { question, equals? } } (conditionnel).
  function patchApproval(patch) {
    setDraft((d) => ({
      ...d,
      approval: { enabled: false, mode: 'always', trigger: { question: '', equals: '' }, ...(d.approval || {}), ...patch },
    }));
  }
  function toggleApproval(enabled) {
    // À l'activation, on démarre en validation systématique (circuit classique
    // façon GESTION_ACCESS) ; l'admin peut basculer en conditionnel ensuite.
    if (enabled) patchApproval({ enabled: true, mode: 'always', trigger: { question: '', equals: '' } });
    else patchApproval({ enabled: false });
  }

  const nbFields = (f) => f.fieldCount ?? (f.sections || []).reduce((n, s) => n + (s.questions?.length || 0), 0);

  // Autres champs du formulaire (source potentielle d'une condition)
  function otherQuestions(si, qi) {
    const out = [];
    draft.sections.forEach((s, k) => s.questions.forEach((q, j) => {
      if (k === si && j === qi) return;
      const name = String(q.name || '').trim();
      if (!name) return;
      out.push({ value: name, label: `${s.name} › ${name}` });
    }));
    return out;
  }

  const totalQuestions = useMemo(
    () => (draft ? draft.sections.reduce((n, s) => n + s.questions.length, 0) : 0),
    [draft]
  );
  const requiredCount = useMemo(
    () => (draft ? draft.sections.reduce((n, s) => n + s.questions.filter((q) => q.required || q.requiredIf?.question).length, 0) : 0),
    [draft]
  );

  // ── Édition ──────────────────────────────────────────────────────────────
  if (editingId !== null && draft) {
    return (
      <div className="space-y-4">
        {/* Barre d'actions collante */}
        <div className="sticky top-2 z-30 flex flex-wrap items-center gap-2 rounded-2xl border border-outline-variant bg-surface-container-lowest px-2.5 py-2 shadow-sm sm:gap-3 sm:px-3 sm:py-2.5">
          <button
            type="button"
            onClick={cancel}
            title="Retour à la liste"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-outline-variant text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 truncate text-sm font-bold text-on-surface">
              {editingId === 'new' ? `Nouveau ${labels.editorTitle.toLowerCase()}` : draft.name || labels.editorTitle}
              {dirty && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                  Non enregistré
                </span>
              )}
            </p>
            <p className="truncate text-[11px] text-on-surface-variant">
              {draft.sections.length} section(s) · {totalQuestions} champ(s) · {requiredCount} requis
            </p>
          </div>
          <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
            <kbd className="hidden rounded-md border border-outline-variant px-1.5 py-0.5 font-mono text-[10px] text-on-surface-variant lg:inline-block">
              Ctrl S
            </kbd>
            <button onClick={cancel}
              className="rounded-xl border border-outline-variant px-3.5 py-2 text-xs font-semibold text-on-surface transition-colors hover:bg-surface-container">
              Annuler
            </button>
            <button onClick={save} disabled={saving}
              className="flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-on-primary transition-all hover:opacity-90 disabled:opacity-50">
              <Save className="h-3.5 w-3.5" aria-hidden="true" /> {saving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          {/* Colonne principale */}
          <div className="min-w-0 space-y-4">
            {/* Identité */}
            <Card>
              <div className="p-4">
                <CardHeader
                  icon={ClipboardList}
                  title="Identité du formulaire"
                  subtitle="Nom, catégorie et visibilité dans la rubrique Demandes."
                  right={(
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold text-on-surface-variant">
                        {draft.isActive ? 'Actif' : 'Inactif'}
                      </span>
                      <Toggle checked={draft.isActive} onChange={(v) => setDraft((d) => ({ ...d, isActive: v }))} label="Formulaire actif" />
                    </div>
                  )}
                />
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Field label="Nom du formulaire" required className="sm:col-span-2">
                    <input
                      className={`${inputCls} text-sm font-semibold`}
                      value={draft.name}
                      onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                      placeholder="Ex. Demande de création de compte"
                      aria-label="Nom du formulaire"
                      autoFocus={editingId === 'new'}
                    />
                  </Field>
                  <Field label="Catégorie" hint="Affichée sous le nom, côté demandeur.">
                    <input className={inputCls} value={draft.category || ''}
                      onChange={(e) => setDraft((d) => ({ ...d, category: e.target.value }))}
                      placeholder="Demande" aria-label="Catégorie" />
                  </Field>
                  <Field label="Description" hint="Résumé affiché dans la liste des demandes.">
                    <input className={inputCls} value={draft.description || ''}
                      onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                      placeholder="À quoi sert ce formulaire ?" aria-label="Description" />
                  </Field>
                </div>
              </div>
            </Card>

            {/* Sections & champs */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 px-1">
                <Layers className="h-4 w-4 text-indigo-500" aria-hidden="true" />
                <p className="text-sm font-bold text-on-surface">Sections & champs</p>
                <span className="rounded-full border border-outline-variant bg-surface-container px-2 py-0.5 text-[10px] font-bold text-on-surface-variant">
                  {draft.sections.length} section(s)
                </span>
                <button
                  type="button"
                  onClick={addSection}
                  className="ml-auto flex items-center gap-1.5 rounded-xl border border-dashed border-outline-variant px-3 py-1.5 text-[11px] font-bold text-on-surface-variant transition-colors hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-300"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Ajouter une section
                </button>
              </div>

              {draft.sections.map((sec, si) => {
                const open = !!openSec[si];
                return (
                  <div key={sec.uuid || si} className="rounded-2xl border border-outline-variant bg-surface-container-lowest shadow-sm">
                    <div className="flex flex-wrap items-center gap-2 rounded-t-2xl border-b border-outline-variant bg-surface-container px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => setOpenSec((o) => ({ ...o, [si]: !o[si] }))}
                        aria-expanded={open}
                        title={open ? 'Replier' : 'Déplier'}
                        className="rounded-lg p-1 text-on-surface-variant transition-colors hover:bg-surface hover:text-on-surface"
                      >
                        <ChevronDown className={`h-4 w-4 transition-transform duration-200 ${open ? '' : '-rotate-90'}`} aria-hidden="true" />
                      </button>
                      <span className="rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                        Section {si + 1}
                      </span>
                      <div className="order-last flex w-full min-w-0 items-center gap-2 sm:order-none sm:w-auto sm:flex-1">
                        <input
                          value={sec.name}
                          onChange={(e) => patchSection(si, { name: e.target.value })}
                          placeholder="Nom de la section"
                          aria-label={`Nom de la section ${si + 1}`}
                          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-on-surface transition-colors hover:border-outline-variant focus:border-indigo-500 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                        <span className="shrink-0 text-[10px] font-semibold text-on-surface-variant">{sec.questions.length} champ(s)</span>
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-1 sm:ml-0">
                        <button type="button" onClick={() => duplicateSection(si)} title="Dupliquer la section"
                          aria-label="Dupliquer la section"
                          className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface hover:text-on-surface">
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" onClick={() => removeSection(si)} title="Supprimer la section"
                          aria-label="Supprimer la section"
                          className="rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-rose-500/10 hover:text-rose-600">
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {open && (
                      <div className="space-y-2 p-2.5">
                        {sec.questions.length === 0 && (
                          <button
                            type="button"
                            onClick={() => addQuestion(si)}
                            className="flex w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-outline-variant px-3 py-6 text-center transition-colors hover:border-indigo-500 hover:bg-indigo-500/5"
                          >
                            <MousePointerClick className="h-5 w-5 text-on-surface-variant" aria-hidden="true" />
                            <span className="text-xs font-semibold text-on-surface">Aucun champ pour l'instant</span>
                            <span className="text-[11px] text-on-surface-variant">Cliquez pour ajouter votre premier champ.</span>
                          </button>
                        )}

                        {sec.questions.map((q, qi) => (
                          <QuestionCard
                            key={q.uuid || qi}
                            q={q}
                            index={qi}
                            total={sec.questions.length}
                            otherQuestions={otherQuestions(si, qi)}
                            onPatch={(patch) => patchQuestion(si, qi, patch)}
                            onDelete={() => removeQuestion(si, qi)}
                            onMoveUp={() => moveQuestion(si, qi, -1)}
                            onMoveDown={() => moveQuestion(si, qi, 1)}
                            onDragStart={() => setDrag({ si, qi })}
                            onDragOver={(e) => { if (drag && drag.si === si) { e.preventDefault(); setDragOver({ si, qi }); } }}
                            onDrop={(e) => { e.preventDefault(); dropQuestion(si, qi); setDragOver(null); }}
                            dragging={drag?.si === si && drag?.qi === qi}
                            dragOver={dragOver?.si === si && dragOver?.qi === qi}
                          />
                        ))}

                        {sec.questions.length > 0 && (
                          <button
                            type="button"
                            onClick={() => addQuestion(si)}
                            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-outline-variant px-3 py-2.5 text-[11px] font-bold text-on-surface-variant transition-colors hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-300"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Ajouter un champ
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Affectation automatique */}
            <Card border="border-indigo-500/25">
              <div className="p-4">
                <CardHeader
                  icon={UserCog}
                  tone="indigo"
                  title="Affectation automatique du ticket"
                  subtitle="Appliquée à chaque soumission — jamais visible par le demandeur."
                />
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Field label="Équipe assignée">
                    <SearchableSelect
                      options={teams.map((t) => ({ value: String(t.id), label: t.name }))}
                      value={draft.assignment?.teamId ? String(draft.assignment.teamId) : ''}
                      onChange={(v) => setAssignment('teamId', v)}
                      placeholder="Aucune équipe"
                      searchPlaceholder="Rechercher une équipe…"
                      ariaLabel="Équipe assignée"
                    />
                  </Field>
                  <Field label="Assigné à">
                    <SearchableSelect
                      options={technicians.map((m) => ({ value: String(m.id), label: m.fullName, subLabel: m.teamName }))}
                      value={draft.assignment?.assignedToId ? String(draft.assignment.assignedToId) : ''}
                      onChange={(v) => setAssignment('assignedToId', v)}
                      placeholder={technicians.length > 0 ? 'Aucun technicien' : 'Aucun technicien disponible'}
                      searchPlaceholder="Rechercher un technicien…"
                      ariaLabel="Technicien assigné"
                      subLabelKey="subLabel"
                    />
                  </Field>
                  <Field label="Priorité">
                    <Select value={draft.assignment?.priority || ''} onChange={(v) => setAssignment('priority', v)} ariaLabel="Priorité">
                      <option value="">Par défaut (P3)</option>
                      {PRIORITY_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
                    </Select>
                  </Field>
                  <Field label="Type">
                    <Select value={draft.assignment?.type || ''} onChange={(v) => setAssignment('type', v)} ariaLabel="Type de ticket">
                      <option value="">Par défaut (Demande)</option>
                      {TYPE_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </Select>
                  </Field>
                  <Field label="Urgence">
                    <Select value={draft.assignment?.urgency || ''} onChange={(v) => setAssignment('urgency', v)} ariaLabel="Urgence">
                      <option value="">Par défaut (Moyenne)</option>
                      {URGENCY_IMPACT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  </Field>
                  <Field label="Impact">
                    <Select value={draft.assignment?.impact || ''} onChange={(v) => setAssignment('impact', v)} ariaLabel="Impact">
                      <option value="">Par défaut (Moyenne)</option>
                      {URGENCY_IMPACT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  </Field>
                  <Field label="Lieu">
                    <SearchableSelect
                      options={locations.map((l) => ({ value: String(l.id), label: l.completename || l.name }))}
                      value={draft.assignment?.locationId ? String(draft.assignment.locationId) : ''}
                      onChange={(v) => setAssignment('locationId', v)}
                      placeholder="Aucun lieu"
                      searchPlaceholder="Rechercher un lieu…"
                      ariaLabel="Lieu"
                    />
                  </Field>
                  <Field label="Source">
                    <Select value={draft.assignment?.source || ''} onChange={(v) => setAssignment('source', v)} ariaLabel="Source">
                      <option value="">Par défaut (Formulaire)</option>
                      {SOURCE_OPTIONS.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s] || s}</option>)}
                    </Select>
                  </Field>
                </div>
              </div>
            </Card>

            {/* Validation hiérarchique */}
            <Card border="border-emerald-500/25">
              <div className="p-4">
                <CardHeader
                  icon={UserCheck}
                  tone="emerald"
                  title="Validation supérieure"
                  subtitle="Le demandeur choisit son supérieur (et des copies) ; celui-ci approuve ou refuse avant traitement."
                  right={(
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold text-on-surface-variant">
                        {draft.approval?.enabled ? 'Activée' : 'Désactivée'}
                      </span>
                      <Toggle checked={!!draft.approval?.enabled} onChange={toggleApproval} label="Validation supérieure" />
                    </div>
                  )}
                />

                {draft.approval?.enabled && (
                  <div className="mt-4 space-y-3">
                    <div className="grid gap-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-on-surface-variant">Déclenchement</span>
                      <div className="inline-flex w-fit rounded-xl border border-outline-variant bg-surface-container p-0.5">
                        {[
                          { value: 'always', label: 'Toujours', hint: 'Toute demande est validée' },
                          { value: 'conditional', label: 'Sur condition', hint: 'Quand un champ est vrai' },
                        ].map((opt) => {
                          const active = (draft.approval.mode === 'always' ? 'always' : 'conditional') === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => patchApproval({ mode: opt.value })}
                              aria-pressed={active}
                              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                                active
                                  ? 'bg-surface text-emerald-600 shadow-sm dark:text-emerald-400'
                                  : 'text-on-surface-variant hover:text-on-surface'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {draft.approval.mode !== 'always' && (
                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)]">
                        <Field label="Quand ce champ est vrai" required>
                          <SearchableSelect
                            options={otherQuestions(-1, -1)}
                            value={draft.approval.trigger?.question || ''}
                            onChange={(v) => patchApproval({
                              trigger: { ...(draft.approval.trigger || {}), question: v },
                            })}
                            placeholder="Choisir un champ déclencheur"
                            searchPlaceholder="Rechercher un champ…"
                            ariaLabel="Champ déclencheur"
                          />
                        </Field>
                        <Field label="Valeur attendue" hint="Vide = rempli / coché">
                          <input
                            value={draft.approval.trigger?.equals || ''}
                            onChange={(e) => patchApproval({
                              trigger: { ...(draft.approval.trigger || {}), equals: e.target.value },
                            })}
                            placeholder="ex. OUI"
                            className={inputCls}
                          />
                        </Field>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Card>
          </div>

          {/* Colonne latérale */}
          <aside className="min-w-0">
            <div className="space-y-3 xl:sticky xl:top-20">
              <FormPreview draft={draft} />

              <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-3">
                <p className="pb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">Résumé</p>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: draft.sections.length, label: 'Sections' },
                    { value: totalQuestions, label: 'Champs' },
                    { value: requiredCount, label: 'Requis' },
                  ].map((s) => (
                    <div key={s.label} className="rounded-xl border border-outline-variant bg-surface px-2 py-2 text-center">
                      <p className="text-lg font-black leading-none text-on-surface tabular-nums">{s.value}</p>
                      <p className="mt-1 text-[9px] font-bold uppercase tracking-wider text-on-surface-variant">{s.label}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    draft.isActive
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-outline-variant bg-surface-container text-on-surface-variant'
                  }`}>
                    {draft.isActive ? 'Actif' : 'Inactif'}
                  </span>
                  <span className="rounded-md border border-outline-variant bg-surface-container px-1.5 py-0.5 text-[10px] font-semibold text-on-surface-variant">
                    {draft.approval?.enabled
                      ? (draft.approval.mode === 'always' ? 'Validation : toujours' : 'Validation : conditionnelle')
                      : 'Sans validation'}
                  </span>
                  {Object.entries(draft.assignment || {}).some(([, v]) => v) && (
                    <span className="rounded-md border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
                      Affectation auto
                    </span>
                  )}
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // ── Liste ────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-on-surface">
            <ClipboardList className="h-4 w-4 text-primary" aria-hidden="true" />
            {labels.title}
            {!loading && (
              <span className="rounded-full border border-outline-variant bg-surface-container px-2 py-0.5 text-[10px] font-bold text-on-surface-variant">
                {forms.length}
              </span>
            )}
          </h3>
          <p className="text-[11px] text-on-surface-variant">{labels.subtitle}</p>
        </div>
        <button
          onClick={startNew}
          className="flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-bold text-on-primary transition-all hover:opacity-90"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {labels.newLabel}
        </button>
      </div>

      {loading ? (
        <p className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 text-center text-xs text-on-surface-variant">Chargement…</p>
      ) : forms.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-outline-variant p-10 text-center">
          <Sparkles className="mx-auto h-6 w-6 text-indigo-500" aria-hidden="true" />
          <p className="mt-2 text-sm font-bold text-on-surface">Aucun formulaire</p>
          <p className="text-[11px] text-on-surface-variant">Créez votre premier {labels.editorTitle.toLowerCase()} pour la rubrique Demandes.</p>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {forms.map((f) => (
            <div
              key={f.id}
              className={`group flex flex-col gap-3 rounded-2xl border bg-surface-container-lowest p-4 shadow-sm transition-all hover:shadow-md ${
                f.isActive ? 'border-outline-variant hover:border-indigo-500/30' : 'border-outline-variant opacity-70'
              }`}
            >
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                  <ClipboardList className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-on-surface">{f.name}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {f.category && (
                      <span className="rounded-full border border-outline-variant bg-surface-container px-1.5 py-0.5 text-[10px] font-semibold text-on-surface-variant">
                        {f.category}
                      </span>
                    )}
                    {f.glpiUuid && (
                      <span className="rounded-full border border-purple-500/25 bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-purple-600 dark:text-purple-400" title="Formulaire importé — les éditions locales sont conservées">
                        Importé
                      </span>
                    )}
                    {f.approval?.enabled && (
                      <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400"
                        title="Le supérieur hiérarchique du demandeur doit approuver la demande">
                        {f.approval.mode === 'always' ? 'Validation : toujours' : 'Validation : conditionnelle'}
                      </span>
                    )}
                  </div>
                </div>
                <Toggle checked={f.isActive} onChange={() => toggleActive(f)} label={f.isActive ? 'Désactiver' : 'Activer'} />
              </div>

              <p className="min-h-[2rem] text-[11px] leading-snug text-on-surface-variant">
                {f.description || 'Aucune description'}
              </p>

              <div className="flex items-center gap-2 border-t border-outline-variant pt-2.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
                  {f.sectionCount} section(s) · {nbFields(f)} champ(s)
                </span>
                <div className="ml-auto flex items-center gap-1">
                  <button onClick={() => startEdit(f)}
                    className="flex items-center gap-1.5 rounded-lg border border-outline-variant px-2.5 py-1.5 text-[11px] font-semibold text-on-surface transition-colors hover:bg-surface-container">
                    <Pencil className="h-3 w-3" aria-hidden="true" /> Modifier
                  </button>
                  <button onClick={() => duplicate(f)} title="Dupliquer (copie inactive)"
                    className="rounded-lg border border-outline-variant p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface">
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
