import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Check, PartyPopper, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  acknowledgeReleases,
  fetchReleaseState,
  getCachedReleaseState,
} from '../services/releases';
import { ReleaseBlock } from './releases/ReleaseNotes';

/**
 * Fenêtre « Quoi de neuf ? »
 * ──────────────────────────
 * Affichée automatiquement une seule fois par version et par utilisateur, à la
 * première connexion qui suit un déploiement. L'accusé de lecture est persisté
 * côté serveur (User.lastSeenVersion) : un utilisateur qui a déjà vu la version
 * courante n'est plus interrompu, quel que soit son appareil.
 *
 * Un garde local (localStorage) évite un double affichage dans le même
 * navigateur si l'acquittement serveur échoue (réseau indisponible).
 */

const SEEN_PREFIX = 'whatsnew:seen:';

function readLocalSeen(userId) {
  try {
    return localStorage.getItem(`${SEEN_PREFIX}${userId}`);
  } catch {
    return null;
  }
}

function writeLocalSeen(userId, version) {
  try {
    localStorage.setItem(`${SEEN_PREFIX}${userId}`, version);
  } catch {
    // localStorage indisponible : l'accusé serveur reste la source de vérité
  }
}

export default function WhatsNewModal() {
  const { user, authReady } = useAuth();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(() => getCachedReleaseState());
  const [acknowledging, setAcknowledging] = useState(false);
  const closeButtonRef = useRef(null);
  const userId = user?.id;
  const canPrompt = Boolean(authReady && userId && !user?.mustChangePassword);

  // Chargement de l'état + décision d'affichage
  useEffect(() => {
    if (!canPrompt) return undefined;
    let cancelled = false;

    fetchReleaseState()
      .then((data) => {
        if (cancelled || !data) return;
        setState(data);
        if (!data.hasUnseen) return;

        if (readLocalSeen(userId) === data.currentVersion) {
          // Déjà affiché sur ce navigateur : on répare l'acquittement serveur
          // sans réafficher la fenêtre.
          if (data.lastSeenVersion !== data.currentVersion) {
            acknowledgeReleases(data.currentVersion).catch(() => {});
          }
          return;
        }
        setOpen(true);
      })
      .catch(() => {
        // Journal indisponible : ne bloque jamais l'application
      });

    return () => { cancelled = true; };
  }, [canPrompt, userId]);

  const unseen = useMemo(() => state?.unseen || [], [state]);
  const currentVersion = state?.currentVersion;

  const acknowledge = useCallback(async () => {
    if (!userId || !currentVersion) return;
    writeLocalSeen(userId, currentVersion);
    setAcknowledging(true);
    try {
      const next = await acknowledgeReleases(currentVersion);
      setState(next);
    } catch {
      // L'acquittement réessayera au prochain chargement (garde locale en place)
    } finally {
      setAcknowledging(false);
      setOpen(false);
    }
  }, [userId, currentVersion]);

  // Échap + verrouillage du scroll
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') acknowledge();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, acknowledge]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[9000] flex items-end sm:items-center justify-center p-0 sm:p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <div
            className="absolute inset-0 bg-slate-950/55 backdrop-blur-sm"
            onClick={acknowledge}
            aria-hidden="true"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="whats-new-title"
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.99 }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className="liquid-surface-panel relative w-full sm:max-w-2xl max-h-[92vh] sm:max-h-[85vh] flex flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-outline-variant bg-surface-container-lowest shadow-2xl shadow-black/25"
          >
            {/* En-tête */}
            <div className="relative shrink-0 overflow-hidden border-b border-outline-variant px-5 sm:px-7 pt-6 pb-5">
              <div
                className="pointer-events-none absolute inset-0 opacity-70"
                style={{
                  background:
                    'radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--color-primary) 16%, transparent) 0%, transparent 55%)',
                }}
                aria-hidden="true"
              />
              <button
                ref={closeButtonRef}
                type="button"
                onClick={acknowledge}
                aria-label="Fermer"
                className="absolute right-4 top-4 z-10 rounded-lg p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
              >
                <X className="h-4 w-4" />
              </button>

              <div className="relative flex items-start gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                  <PartyPopper className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-primary">
                    Quoi de neuf ?
                  </p>
                  <h2 id="whats-new-title" className="mt-0.5 text-lg sm:text-xl font-semibold tracking-tight text-on-surface">
                    Votre plateforme a évolué
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-on-surface-variant">
                    {unseen.length > 1
                      ? `${unseen.length} versions publiées depuis votre dernière visite.`
                      : 'Voici les changements livrés depuis votre dernière visite.'}
                  </p>
                </div>
              </div>
            </div>

            {/* Contenu défilant */}
            <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-5">
              <div className="flex flex-col gap-7">
                {unseen.map((release, index) => (
                  <div key={release.version}>
                    {index > 0 && <div className="mb-7 h-px bg-outline-variant" aria-hidden="true" />}
                    <ReleaseBlock release={release} />
                  </div>
                ))}

                {unseen.length === 0 && (
                  <p className="text-sm text-on-surface-variant">
                    Aucune nouveauté à afficher pour le moment.
                  </p>
                )}
              </div>
            </div>

            {/* Pied */}
            <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-outline-variant bg-surface-container-low px-5 sm:px-7 py-4 sm:flex-row sm:items-center sm:justify-between">
              <Link
                to="/nouveautes"
                onClick={acknowledge}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-on-surface-variant transition-colors hover:text-primary"
              >
                Voir l'historique complet
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>

              <button
                type="button"
                onClick={acknowledge}
                disabled={acknowledging}
                className="btn-gradient inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold shadow-md transition-all hover:shadow-lg disabled:cursor-not-allowed disabled:opacity-70"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                J'ai compris
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
