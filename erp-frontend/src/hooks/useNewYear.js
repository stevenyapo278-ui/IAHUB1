import { useState, useEffect } from 'react';

/**
 * ─── useNewYear — source unique de vérité pour le décor de Nouvel An ─────────
 *
 * Combine :
 *   1. la préférence personnelle (localStorage, clé `newyear_prefs_v1`) ;
 *   2. le mode global décidé par le SUPERADMIN (`newYearGlobalMode` exposé par
 *      /system-settings/public) :
 *        - "auto" : chaque utilisateur active/désactive librement ;
 *        - "on"   : décor activé pour tout le monde ;
 *        - "off"  : décor désactivé pour tout le monde.
 *
 * Toute modification personnelle passe par `writeNewYearPrefs()` qui persiste
 * et diffuse `newyear-prefs-changed`. Les changements de mode global diffusent
 * `newyear-global-changed` pour que tous les composants se resynchronisent.
 */

export const NEWYEAR_STORAGE_KEY = 'newyear_prefs_v1';

/** Fallback : VITE_NEWYEAR_ENABLED active le décor au premier chargement. */
function envDefaultActive() {
  try {
    return import.meta.env.VITE_NEWYEAR_ENABLED === 'true';
  } catch {
    return false;
  }
}

export const DEFAULT_NEWYEAR = {
  active: envDefaultActive(),
  color: '#F2C572',
  speed: 1,
  nightMode: false,
  emoji: '🎆',
  // Décorations (toutes optionnelles, activées par défaut)
  fireworks: true,    // feux d'artifice plein écran en canvas
  confetti: true,     // confettis qui tombent + célébration à la résolution
  stars: true,        // étoiles scintillantes et ciel étoilé en mode nuit
  palette: false,     // palette dorée / bleu nuit (désactivée par défaut)
};

export function readNewYearPrefs() {
  if (typeof window === 'undefined') return { ...DEFAULT_NEWYEAR };
  try {
    const raw = localStorage.getItem(NEWYEAR_STORAGE_KEY);
    if (raw) return { ...DEFAULT_NEWYEAR, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...DEFAULT_NEWYEAR };
}

/** Persiste un patch + notifie tous les composants abonnés. */
export function writeNewYearPrefs(patch) {
  const next = { ...readNewYearPrefs(), ...patch };
  try {
    localStorage.setItem(NEWYEAR_STORAGE_KEY, JSON.stringify(next));
  } catch { /* quota / mode privé */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('newyear-prefs-changed'));
  }
  return next;
}

export function useNewYear() {
  const [prefs, setPrefs] = useState(readNewYearPrefs);
  // null = mode global en cours de chargement, sinon "auto" | "on" | "off"
  const [globalMode, setGlobalMode] = useState(null);

  // Mode global (endpoint public, sans token)
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:4000/api'}/system-settings/public`, {
        cache: 'no-store',
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('non ok'))))
        .then((data) => {
          if (cancelled) return;
          const mode = ['auto', 'on', 'off'].includes(data.newYearGlobalMode)
            ? data.newYearGlobalMode
            : 'auto';
          setGlobalMode(mode);
        })
        .catch(() => { if (!cancelled) setGlobalMode('auto'); });
    };
    load();
    window.addEventListener('newyear-global-changed', load);
    return () => {
      cancelled = true;
      window.removeEventListener('newyear-global-changed', load);
    };
  }, []);

  // Réagit aux changements de préférences personnelles (même onglet ou autre)
  useEffect(() => {
    const sync = () => setPrefs(readNewYearPrefs());
    window.addEventListener('storage', sync);
    window.addEventListener('newyear-prefs-changed', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('newyear-prefs-changed', sync);
    };
  }, []);

  const mode = globalMode || 'auto';
  const active = mode === 'on' ? true : mode === 'off' ? false : !!prefs.active;

  return {
    active,
    globalMode: mode,
    globalModeLoaded: globalMode !== null,
    prefs,
    color: prefs.color || DEFAULT_NEWYEAR.color,
    speed: Number(prefs.speed) || 1,
    nightMode: !!prefs.nightMode,
    emoji: prefs.emoji || DEFAULT_NEWYEAR.emoji,
    fireworks: prefs.fireworks !== false,
    confetti: prefs.confetti !== false,
    stars: prefs.stars !== false,
    palette: !!prefs.palette,
  };
}

export default useNewYear;
