import { useEffect } from 'react';
import ChristmasEffects from './ChristmasEffects';
import { useXmas } from '../hooks/useXmas';

export default function AnimatedBackground() {
  const xmas = useXmas();

  // Classes globales utilisées par le CSS (cadre des cartes, halo sidebar,
  // palette festive). Source unique : ce composant.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('xmas-on', xmas.active);
    root.classList.toggle('xmas-night', xmas.active && xmas.nightMode);
    root.classList.toggle('xmas-palette', xmas.active && xmas.palette);
    return () => {
      root.classList.remove('xmas-on', 'xmas-night', 'xmas-palette');
    };
  }, [xmas.active, xmas.nightMode, xmas.palette]);

  // Met en pause les dégradés animés quand l'onglet est masqué : zéro travail
  // GPU en arrière-plan, reprise immédiate au retour.
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.classList.toggle('app-hidden', document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      root.classList.remove('app-hidden');
    };
  }, []);

  return (
    <>
      {/* ── Effets Noël — rendu directement (sans wrapper) pour que les z-index
           internes (neige z-35, nuit z-33/34) ne soient pas emprisonnés
           dans un contexte d'empilement inférieur au header (z-30). */}
      {xmas.active && (
        <ChristmasEffects
          color={xmas.color}
          speed={xmas.speed}
          nightMode={xmas.nightMode}
          snow={xmas.snow}
        />
      )}

      {/* ── Fond animé (dégradés subtils) — reste en arrière-plan ──
           Dégradés radiaux sans `filter: blur()` + animation CSS transform
           uniquement (composited), au lieu de deux motion.div en boucle. */}
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
        <div className="ambient-blob ambient-blob--one" />
        <div className="ambient-blob ambient-blob--two" />
        <div
          className="absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage: 'radial-gradient(circle, currentColor 1px, transparent 1px)',
            backgroundSize: '24px 24px',
          }}
        />

        {/* ── Lumière ambiante « Liquid Glass » — visible uniquement avec le skin liquid ── */}
        <div className="liquid-aurora">
          <span className="liquid-aurora__orb liquid-aurora__orb--one" />
          <span className="liquid-aurora__orb liquid-aurora__orb--two" />
          <span className="liquid-aurora__orb liquid-aurora__orb--three" />
        </div>
      </div>
    </>
  );
}
