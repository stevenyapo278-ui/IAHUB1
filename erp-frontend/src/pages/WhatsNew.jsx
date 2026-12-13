import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, BadgeCheck, History, Loader2 } from 'lucide-react';
import { fetchAllReleases, fetchReleaseState } from '../services/releases';
import { ReleaseBlock, formatReleaseDate } from '../components/releases/ReleaseNotes';
import { compareVersions } from '../utils/versionCompare';

/**
 * Page « Nouveautés » : historique complet des versions publiées.
 * Accessible à tous les utilisateurs connectés (lien depuis la sidebar et la
 * fenêtre « Quoi de neuf ? »). Les versions postérieures à la dernière visite
 * de l'utilisateur sont signalées « Nouveau ».
 */
export default function WhatsNew() {
  const [releases, setReleases] = useState([]);
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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

  const isUnseen = useMemo(
    () => (release) => {
      if (!lastSeen) return release.version === currentVersion;
      try {
        return compareVersions(release.version, lastSeen) > 0;
      } catch {
        return false;
      }
    },
    [lastSeen, currentVersion]
  );

  return (
    <div className="relative min-h-full">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-24 -right-24 h-72 w-72 rounded-full bg-primary/5 blur-3xl" />
        <div className="absolute top-40 -left-24 h-72 w-72 rounded-full bg-indigo-500/5 blur-3xl" />
      </div>

      <div className="relative mx-auto max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8">
        <header className="relative overflow-hidden rounded-3xl border border-outline-variant/40 bg-surface p-5 shadow-sm sm:p-7">
          <span className="pointer-events-none absolute -top-16 -right-10 h-52 w-52 rounded-full bg-gradient-to-br from-primary/10 to-transparent" />
          <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-5">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary shadow-inner">
              <History className="h-7 w-7" />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-extrabold tracking-tight text-on-surface sm:text-2xl">Nouveautés</h1>
              <p className="mt-1 text-xs leading-relaxed text-on-surface-variant sm:text-sm">
                Toutes les évolutions de la plateforme, de la plus récente à la plus ancienne.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {currentVersion && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary">
                  <BadgeCheck className="h-3.5 w-3.5" />
                  Version actuelle : v{currentVersion}
                </span>
              )}
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 rounded-xl border border-outline-variant bg-surface px-3.5 py-2 text-xs font-semibold text-on-surface-variant transition-colors hover:bg-surface-container"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Retour
              </Link>
            </div>
          </div>

          {lastSeen && (
            <p className="relative mt-4 text-[11px] font-medium text-on-surface-variant">
              Dernière version consultée : v{lastSeen}
            </p>
          )}
        </header>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-red-500/25 bg-red-500/5 px-3.5 py-2.5 text-xs font-semibold text-red-600">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-outline-variant/40 bg-surface py-16 text-sm text-on-surface-variant">
            <Loader2 className="h-4 w-4 animate-spin" />
            Chargement du journal…
          </div>
        ) : (
          <div className="relative">
            <span className="absolute left-[7px] top-2 bottom-6 w-px bg-outline-variant/50 sm:left-[9px]" aria-hidden="true" />
            <ol className="flex flex-col gap-6">
              {releases.map((release) => (
                <li key={release.version} className="relative pl-8 sm:pl-10">
                  <span
                    className={`absolute left-0 top-2 h-[15px] w-[15px] rounded-full border-2 sm:h-[19px] sm:w-[19px] ${
                      isUnseen(release)
                        ? 'border-primary bg-primary/20 shadow-[0_0_0_4px] shadow-primary/10'
                        : 'border-outline-variant bg-surface-container-lowest'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="rounded-2xl border border-outline-variant/40 bg-surface p-4 shadow-sm transition-colors hover:border-primary/30 sm:p-5">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      {isUnseen(release) && (
                        <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                          Nouveau
                        </span>
                      )}
                      <span className="text-[11px] font-medium text-on-surface-variant">
                        Publiée le {formatReleaseDate(release.date)}
                      </span>
                    </div>
                    <ReleaseBlock release={release} grouped showSummary />
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
