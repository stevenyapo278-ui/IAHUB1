import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  BadgeCheck,
  Layers,
  Loader2,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { fetchAllReleases, fetchReleaseState } from '../services/releases';
import {
  ReleaseBlock,
  formatReleaseDate,
  getDateParts,
} from '../components/releases/ReleaseNotes';
import { compareVersions } from '../utils/versionCompare';

/**
 * Page « Nouveautés » — chronologie pleine largeur du journal des versions.
 *
 * Colonne de gauche : filtres par type + sommaire des versions (ancrage).
 * Chronologie : la date est alignée à gauche, reliée à sa carte par un rail.
 * Les versions postérieures à la dernière visite de l'utilisateur sont
 * marquées « Nouveau » (User.lastSeenVersion).
 *
 * NB couleurs : les couleurs du thème sont des `var()` — les modificateurs
 * d'opacité Tailwind (`bg-primary/10`) n'y sont pas générés (cf.
 * tailwind.config.js). On utilise donc les teintes de la palette standard
 * (indigo/sky/emerald/amber) et des couleurs pleines du thème.
 */

const FILTERS = [
  { key: 'all', label: 'Tout', icon: Layers },
  { key: 'feat', label: 'Nouveautés', icon: Sparkles },
  { key: 'improve', label: 'Améliorations', icon: TrendingUp },
  { key: 'fix', label: 'Corrections', icon: Wrench },
  { key: 'security', label: 'Sécurité', icon: ShieldCheck },
];

function StatCard({ value, label, mono = false, accent = false }) {
  return (
    <div className="rounded-2xl border border-outline-variant bg-surface px-3.5 py-3">
      <p
        className={`text-xl font-black tracking-tight ${mono ? 'font-mono text-base sm:text-lg' : ''} ${
          accent ? 'text-primary' : 'text-on-surface'
        }`}
      >
        {value}
      </p>
      <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-on-surface-variant">{label}</p>
    </div>
  );
}

function FilterChips({ filter, onChange, counts, compact = false }) {
  return (
    <div className={compact ? 'flex flex-wrap gap-1.5' : 'flex flex-col gap-1.5'}>
      {FILTERS.map(({ key, label, icon: Icon }) => {
        const active = filter === key;
        const count = key === 'all' ? counts.all : counts[key] || 0;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            aria-pressed={active}
            className={`group inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-all ${
              active
                ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-600 shadow-sm dark:text-indigo-300'
                : 'border-outline-variant bg-surface text-on-surface-variant hover:border-indigo-500/30 hover:text-on-surface'
            } ${compact ? '' : 'w-full justify-between'}`}
          >
            <span className="inline-flex items-center gap-2">
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
            </span>
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                active ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300' : 'bg-surface-container text-on-surface-variant'
              }`}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function VersionIndex({ releases, activeVersion, unseenSet, onSelect }) {
  return (
    <nav aria-label="Sommaire des versions" className="rounded-2xl border border-outline-variant bg-surface p-2">
      <p className="px-2 pb-2 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">
        Sommaire
      </p>
      <ul className="flex max-h-[46vh] flex-col overflow-y-auto pr-1">
        {releases.map((release) => {
          const active = activeVersion === release.version;
          const unseen = unseenSet.has(release.version);
          const { day, month, year } = getDateParts(release.date);
          return (
            <li key={release.version}>
              <button
                type="button"
                onClick={() => onSelect(release.version)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  active ? 'bg-indigo-500/10' : 'hover:bg-surface-container'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    active ? 'bg-primary' : unseen ? 'bg-indigo-400' : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                />
                <span className={`font-mono text-[11px] font-bold ${active ? 'text-primary' : 'text-on-surface'}`}>
                  v{release.version}
                </span>
                <span className="ml-auto text-[10px] font-medium tabular-nums text-on-surface-variant">
                  {day} {month} {year}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ReleaseCard({ release, unseen }) {
  const { day, month, year } = getDateParts(release.date);

  return (
    <li
      id={`release-${release.version}`}
      data-version={release.version}
      className="scroll-mt-6"
    >
      <div className="grid grid-cols-1 gap-y-2 sm:grid-cols-[88px_20px_minmax(0,1fr)] sm:gap-x-4">
        {/* Date — alignée à gauche de la chronologie */}
        <div className="hidden flex-col items-end pt-0.5 sm:flex">
          <span className="text-[28px] font-black leading-none tracking-tight text-on-surface tabular-nums">{day}</span>
          <span className="mt-1 text-[10px] font-bold uppercase tracking-[0.16em] text-on-surface-variant">{month}</span>
          <span className="text-[10px] font-medium tabular-nums text-on-surface-variant">{year}</span>
        </div>

        {/* Rail vertical */}
        <div className="relative hidden justify-center sm:flex" aria-hidden="true">
          <span className="absolute -bottom-6 top-0 w-px bg-gradient-to-b from-slate-300 via-slate-200 to-transparent dark:from-slate-600 dark:via-slate-700" />
          <span
            className={`relative mt-2.5 h-2.5 w-2.5 rounded-full ring-4 ${
              unseen
                ? 'bg-primary ring-indigo-500/15'
                : 'bg-slate-300 ring-surface dark:bg-slate-600'
            }`}
          />
        </div>

        {/* Carte */}
        <article
          className={`group relative overflow-hidden rounded-2xl border bg-surface shadow-sm transition-all duration-300 hover:shadow-[0_18px_45px_-28px_rgba(0,0,0,0.35)] ${
            unseen ? 'border-indigo-500/30 hover:border-indigo-500/50' : 'border-outline-variant hover:border-indigo-500/30'
          }`}
        >
          {unseen && (
            <span
              className="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-gradient-to-b from-primary via-indigo-500 to-sky-500"
              aria-hidden="true"
            />
          )}
          <span
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-indigo-500 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100"
            aria-hidden="true"
          />
          <div className="p-4 sm:p-5 lg:p-6">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] font-bold text-indigo-600 dark:text-indigo-300">
                v{release.version}
              </span>
              {unseen && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  Nouveau
                </span>
              )}
              <span className="text-[11px] font-medium text-on-surface-variant sm:hidden">
                {day} {month} {year}
              </span>
            </div>

            <ReleaseBlock release={release} grouped hideHeader columns={2} />
          </div>
        </article>
      </div>
    </li>
  );
}

export default function WhatsNew() {
  const [releases, setReleases] = useState([]);
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [activeVersion, setActiveVersion] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [history, current] = await Promise.all([fetchAllReleases(), fetchReleaseState()]);
        if (cancelled) return;
        setReleases(history.releases || []);
        setState(current);
      } catch (err) {
        if (!cancelled) {
          setError(err.response?.data?.error || 'Impossible de charger le journal des nouveautés.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const lastSeen = state?.lastSeenVersion || null;
  const currentVersion = state?.currentVersion || releases[0]?.version;

  const isUnseen = useCallback(
    (release) => {
      if (!lastSeen) return release.version === currentVersion;
      try {
        return compareVersions(release.version, lastSeen) > 0;
      } catch {
        return false;
      }
    },
    [lastSeen, currentVersion]
  );

  const unseenSet = useMemo(
    () => new Set(releases.filter(isUnseen).map((release) => release.version)),
    [releases, isUnseen]
  );

  const counts = useMemo(() => {
    const base = { all: 0, feat: 0, improve: 0, fix: 0, security: 0 };
    releases.forEach((release) => {
      (release.highlights || []).forEach((highlight) => {
        base.all += 1;
        if (base[highlight.type] !== undefined) base[highlight.type] += 1;
      });
    });
    return base;
  }, [releases]);

  const filteredReleases = useMemo(() => {
    if (filter === 'all') return releases;
    return releases
      .map((release) => ({
        ...release,
        highlights: (release.highlights || []).filter((highlight) => highlight.type === filter),
      }))
      .filter((release) => release.highlights.length > 0);
  }, [releases, filter]);

  // Sommaire : suivre la carte visible dans la chronologie
  useEffect(() => {
    if (filteredReleases.length === 0 || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target?.dataset?.version) {
          setActiveVersion(visible[0].target.dataset.version);
        }
      },
      { rootMargin: '-8% 0px -70% 0px', threshold: 0 }
    );
    filteredReleases.forEach((release) => {
      const element = document.getElementById(`release-${release.version}`);
      if (element) observer.observe(element);
    });
    return () => observer.disconnect();
  }, [filteredReleases]);

  const scrollToVersion = useCallback(
    (version) => {
      setActiveVersion(version);
      const scroll = () => {
        document.getElementById(`release-${version}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      if (!filteredReleases.some((release) => release.version === version)) {
        setFilter('all');
        window.setTimeout(scroll, 90);
        return;
      }
      scroll();
    },
    [filteredReleases]
  );

  const lastRelease = releases[0];

  return (
    <div className="min-h-full">
      {/* ── En-tête pleine largeur ───────────────────────────────────────── */}
      <header className="relative overflow-hidden border-b border-outline-variant bg-surface">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(80% 120% at 0% 0%, color-mix(in srgb, var(--color-primary) 14%, transparent) 0%, transparent 60%),'
              + 'radial-gradient(60% 100% at 100% 0%, rgba(99,102,241,0.10) 0%, transparent 65%)',
          }}
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.35]"
          style={{
            backgroundImage:
              'linear-gradient(to right, color-mix(in srgb, var(--color-outline-variant) 45%, transparent) 1px, transparent 1px),'
              + 'linear-gradient(to bottom, color-mix(in srgb, var(--color-outline-variant) 45%, transparent) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
            maskImage: 'radial-gradient(70% 100% at 50% 0%, black 20%, transparent 85%)',
            WebkitMaskImage: 'radial-gradient(70% 100% at 50% 0%, black 20%, transparent 85%)',
          }}
          aria-hidden="true"
        />

        <div className="relative mx-auto w-full max-w-[1680px] px-4 py-10 sm:px-6 lg:px-10 lg:py-14">
          <div className="flex flex-col gap-8 xl:flex-row xl:items-end xl:justify-between">
            <div className="min-w-0">
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-on-surface-variant transition-colors hover:text-primary"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Tableau de bord
              </Link>

              <p className="mt-5 flex w-fit items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-primary">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Journal des nouveautés
              </p>

              <h1 className="mt-3 max-w-3xl text-4xl font-black leading-[1.05] tracking-tight text-on-surface sm:text-5xl">
                Ce qui change,
                <span className="block bg-gradient-to-r from-primary via-indigo-500 to-sky-500 bg-clip-text text-transparent">
                  version après version.
                </span>
              </h1>

              <p className="mt-4 max-w-2xl text-sm leading-relaxed text-on-surface-variant sm:text-base">
                Chaque déploiement apporte son lot d'améliorations. Retrouvez ici l'historique complet des
                évolutions de la plateforme, de la plus récente à la plus ancienne.
              </p>
            </div>

            <div className="grid w-full shrink-0 grid-cols-3 gap-3 sm:gap-4 xl:w-[430px]">
              <StatCard value={loading ? '—' : releases.length} label="Versions" />
              <StatCard value={loading ? '—' : counts.all} label="Évolutions" />
              <StatCard value={currentVersion ? `v${currentVersion}` : '—'} label="Version actuelle" mono accent />
            </div>
          </div>

          {lastRelease && (
            <p className="mt-6 text-[11px] font-medium text-on-surface-variant">
              Dernière publication le {formatReleaseDate(lastRelease.date)}
              {lastSeen ? ` · votre dernière visite : v${lastSeen}` : ''}
            </p>
          )}
        </div>
      </header>

      {/* ── Corps : sommaire à gauche, chronologie à droite ──────────────── */}
      <div className="mx-auto w-full max-w-[1680px] px-4 py-8 sm:px-6 lg:px-10 lg:py-10">
        {error && (
          <div className="mb-6 flex items-center gap-2 rounded-xl border border-red-500/25 bg-red-500/5 px-3.5 py-2.5 text-xs font-semibold text-red-600">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-outline-variant bg-surface py-20 text-sm text-on-surface-variant">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Chargement du journal…
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)] xl:gap-10">
            {/* Colonne gauche */}
            <aside className="hidden lg:block">
              <div className="sticky top-6 flex flex-col gap-3">
                <div className="rounded-2xl border border-outline-variant bg-surface p-3">
                  <p className="px-1 pb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-on-surface-variant">
                    Filtrer par type
                  </p>
                  <FilterChips filter={filter} onChange={setFilter} counts={counts} />
                </div>
                <VersionIndex
                  releases={releases}
                  activeVersion={activeVersion}
                  unseenSet={unseenSet}
                  onSelect={scrollToVersion}
                />
              </div>
            </aside>

            {/* Chronologie */}
            <div className="min-w-0">
              <div className="mb-5 lg:hidden">
                <FilterChips filter={filter} onChange={setFilter} counts={counts} compact />
              </div>

              {filteredReleases.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-outline-variant bg-surface py-16 text-center">
                  <Layers className="h-6 w-6 text-on-surface-variant" aria-hidden="true" />
                  <p className="text-sm font-semibold text-on-surface">Aucune évolution dans cette catégorie</p>
                  <button
                    type="button"
                    onClick={() => setFilter('all')}
                    className="text-xs font-semibold text-primary hover:underline"
                  >
                    Afficher toutes les nouveautés
                  </button>
                </div>
              ) : (
                <ol className="flex flex-col gap-6">
                  {filteredReleases.map((release) => (
                    <ReleaseCard key={release.version} release={release} unseen={unseenSet.has(release.version)} />
                  ))}
                </ol>
              )}

              <p className="mt-8 flex items-center justify-center gap-1.5 text-[11px] text-on-surface-variant">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Ce journal est mis à jour à chaque déploiement.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
