import { useEffect, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';

/**
 * Bouton « plein écran » réutilisable pour les cartes Leaflet.
 * ─────────────────────────────────────────────────────────────────────────
 * Cible l'élément passé par `targetRef` (le conteneur `.trip-map`) via l'API
 * Fullscreen du navigateur. Un `fullscreenchange` est émis par le navigateur,
 * ce qui réveille le ResizeObserver des cartes : Leaflet recalcule sa taille
 * sans code spécifique.
 */
export default function MapFullscreenButton({ targetRef, className = '' }) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const supported = typeof document !== 'undefined' && document.fullscreenEnabled;

  useEffect(() => {
    function onChange() {
      setIsFullscreen(document.fullscreenElement === targetRef?.current);
    }
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [targetRef]);

  if (!supported) return null;

  async function toggle() {
    const target = targetRef?.current;
    if (!target) return;
    try {
      if (document.fullscreenElement === target) {
        await document.exitFullscreen();
      } else {
        await target.requestFullscreen();
      }
    } catch {
      // Refus du navigateur (politique, geste non reconnu) : on ne fait rien.
    }
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isFullscreen ? 'Quitter le plein écran' : 'Afficher la carte en plein écran'}
      title={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
      className={`absolute top-2.5 right-3 z-[500] flex items-center justify-center h-8 w-8 rounded-lg bg-surface/90 backdrop-blur border border-outline-variant/50 text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high shadow-sm transition-colors ${className}`}
    >
      {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
    </button>
  );
}
