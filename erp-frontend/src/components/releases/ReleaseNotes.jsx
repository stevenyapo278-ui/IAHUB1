import { Sparkles, TrendingUp, Wrench, ShieldCheck } from 'lucide-react';

/**
 * Rendu partagé du journal des nouveautés (fenêtre « Quoi de neuf ? » et page
 * /nouveautes). Les types correspondent à ceux autorisés dans
 * erp-backend/src/data/releases.json.
 */

export const HIGHLIGHT_META = {
  feat: {
    label: 'Nouveauté',
    sectionLabel: 'Nouveautés',
    icon: Sparkles,
    badge: 'text-indigo-600 dark:text-indigo-300 bg-indigo-500/10 border-indigo-500/25',
  },
  improve: {
    label: 'Amélioration',
    sectionLabel: 'Améliorations',
    icon: TrendingUp,
    badge: 'text-sky-600 dark:text-sky-300 bg-sky-500/10 border-sky-500/25',
  },
  fix: {
    label: 'Correction',
    sectionLabel: 'Corrections',
    icon: Wrench,
    badge: 'text-emerald-600 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25',
  },
  security: {
    label: 'Sécurité',
    sectionLabel: 'Sécurité',
    icon: ShieldCheck,
    badge: 'text-amber-600 dark:text-amber-300 bg-amber-500/10 border-amber-500/25',
  },
};

const TYPE_ORDER = ['feat', 'improve', 'fix', 'security'];

export function formatReleaseDate(date) {
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }).format(parsed);
}

/** Découpe une date de release pour l'affichage « chronologie » (jour / mois / année). */
export function getDateParts(date) {
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return { day: '—', month: '', year: '' };
  }
  return {
    day: new Intl.DateTimeFormat('fr-FR', { day: '2-digit' }).format(parsed),
    month: new Intl.DateTimeFormat('fr-FR', { month: 'short' }).format(parsed).replace('.', ''),
    year: new Intl.DateTimeFormat('fr-FR', { year: 'numeric' }).format(parsed),
  };
}

function HighlightLine({ type, text }) {
  const meta = HIGHLIGHT_META[type] || HIGHLIGHT_META.feat;
  const Icon = meta.icon;
  return (
    <li className="flex items-start gap-3">
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${meta.badge}`}>
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
      <span className="text-sm leading-relaxed text-on-surface-variant">{text}</span>
    </li>
  );
}

/**
 * Bloc d'une release.
 * @param {{ release: object, grouped?: boolean, showSummary?: boolean, hideHeader?: boolean, columns?: 1|2 }} props
 */
export function ReleaseBlock({ release, grouped = false, showSummary = true, hideHeader = false, columns = 1 }) {
  if (!release) return null;

  const listClass = `flex flex-col gap-2.5 ${
    columns === 2 ? 'lg:grid lg:grid-cols-2 lg:gap-x-8 lg:gap-y-2.5' : ''
  }`;

  const groups = grouped
    ? TYPE_ORDER
      .map((type) => ({
        type,
        meta: HIGHLIGHT_META[type],
        items: (release.highlights || []).filter((highlight) => highlight.type === type),
      }))
      .filter((group) => group.items.length > 0)
    : null;

  return (
    <article className="flex flex-col gap-3">
      {!hideHeader && (
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-bold tracking-tight text-indigo-600 dark:text-indigo-300">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            v{release.version}
          </span>
          <span className="text-[11px] font-medium uppercase tracking-wider text-on-surface-variant">
            {formatReleaseDate(release.date)}
          </span>
        </header>
      )}

      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold tracking-tight text-on-surface">{release.title}</h3>
        {showSummary && release.summary && (
          <p className="text-sm leading-relaxed text-on-surface-variant">{release.summary}</p>
        )}
      </div>

      {grouped ? (
        <div className="flex flex-col gap-4">
          {groups.map((group) => (
            <div key={group.type} className="flex flex-col gap-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-on-surface-variant">
                {group.meta.sectionLabel}
              </p>
              <ul className={listClass}>
                {group.items.map((highlight, index) => (
                  <HighlightLine key={`${group.type}-${index}`} {...highlight} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <ul className={listClass}>
          {(release.highlights || []).map((highlight, index) => (
            <HighlightLine key={`${highlight.type}-${index}`} {...highlight} />
          ))}
        </ul>
      )}
    </article>
  );
}
