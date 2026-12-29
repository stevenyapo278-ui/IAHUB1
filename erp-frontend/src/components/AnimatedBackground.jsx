import { useEffect } from 'react';
import NewYearEffects from './NewYearEffects';
import { useNewYear } from '../hooks/useNewYear';

export default function AnimatedBackground() {
  const newYear = useNewYear();

  // Classes globales utilisées par le CSS (cadre des cartes, halo sidebar,
  // palette festive). Source unique : ce composant.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('newyear-on', newYear.active);
    root.classList.toggle('newyear-night', newYear.active && newYear.nightMode);
    root.classList.toggle('newyear-palette', newYear.active && newYear.palette);
    return () => {
      root.classList.remove('newyear-on', 'newyear-night', 'newyear-palette');
    };
  }, [newYear.active, newYear.nightMode, newYear.palette]);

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
      {/* ── Effets Nouvel An — rendu directement (sans wrapper) pour que les
           z-index internes (feux d'artifice z-36, étoiles z-33/34) ne soient
           pas emprisonnés dans un contexte d'empilement inférieur au header. */}
      {newYear.active && (
        <NewYearEffects
          color={newYear.color}
          speed={newYear.speed}
          nightMode={newYear.nightMode}
          fireworks={newYear.fireworks}
          confetti={newYear.confetti}
          stars={newYear.stars}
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
