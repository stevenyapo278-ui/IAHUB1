import { useMemo } from 'react';
import { FireworksField } from './NewYearEffects';

/**
 * Scène éditoriale de Nouvel An « Midnight Gala » :
 *   • fond bleu nuit profond avec aurores champagne très douces ;
 *   • feux d'artifice réalistes rendus en canvas (même moteur que le décor global) ;
 *   • skyline en deux plans avec fenêtres éclairées ;
 *   • typographie fine : grand millésime en contour doré, titre sérif, sur-titre espacé.
 */

const STARS = Array.from({ length: 64 }, (_, i) => ({
  left: `${(i * 37.7 + 11) % 100}%`,
  top: `${(i * 53.3 + 7) % 68}%`,
  size: 1 + ((i * 7) % 3) * 0.55,
  delay: `${((i % 11) * 0.43).toFixed(2)}s`,
  duration: `${(2.8 + ((i * 5) % 38) / 10).toFixed(1)}s`,
  opacity: 0.22 + ((i * 17) % 55) / 100,
  warm: i % 4 === 0,
}));

// Hauteurs déterministes (en %) pour un skyline crédible et stable entre rendus.
const FAR_BUILDINGS = [38, 56, 44, 72, 50, 84, 60, 46, 76, 52, 66, 40, 78, 54, 62, 48, 70, 56, 42, 74, 58, 50, 68, 44];
const NEAR_BUILDINGS = [30, 48, 24, 62, 36, 74, 28, 54, 20, 66, 40, 58, 26, 70, 34, 50, 22, 64, 38, 56, 30, 60, 42, 52, 28, 68, 36, 46];

function getSeasonYear() {
  const now = new Date();
  const isJanFirst = now.getMonth() === 0 && now.getDate() === 1;
  return isJanFirst ? now.getFullYear() : now.getFullYear() + 1;
}

export default function NewYearScene({ className = '', title = false, color = '#F2C572' }) {
  const year = useMemo(getSeasonYear, []);

  return (
    <div className={`newyear-scene ${className}`.trim()}>
      {/* Aurores et halos de fond */}
      <div className="newyear-scene-aurora" aria-hidden="true" />

      {/* Ciel étoilé discret */}
      <div className="newyear-scene-stars" aria-hidden="true">
        {STARS.map((s, i) => (
          <span
            key={i}
            style={{
              left: s.left,
              top: s.top,
              width: s.size,
              height: s.size,
              opacity: s.opacity,
              animationDelay: s.delay,
              animationDuration: s.duration,
              background: s.warm ? '#F6D28C' : '#E6F0FF',
              boxShadow: `0 0 ${s.size * 3}px ${s.warm ? 'rgba(246,210,140,0.7)' : 'rgba(214,232,255,0.6)'}`,
            }}
          />
        ))}
      </div>

      {/* Feux d'artifice en canvas (même moteur que le décor global) */}
      <FireworksField
        contained
        interactive={false}
        color={color}
        speed={0.9}
        density={0.9}
        fireworks
        confetti={false}
        stars={false}
        ambient={false}
        className="newyear-scene-canvas"
      />

      {/* Halos urbains */}
      <div className="newyear-scene-horizon" aria-hidden="true" />

      {/* Skyline lointain */}
      <div className="newyear-scene-skyline newyear-scene-skyline--far" aria-hidden="true">
        {FAR_BUILDINGS.map((h, i) => (
          <span
            key={i}
            style={{
              height: `${h}%`,
              width: `${3.2 + ((i * 7) % 5) * 0.5}%`,
              animationDelay: `${(i % 6) * 0.7}s`,
            }}
          />
        ))}
      </div>

      {/* Skyline proche */}
      <div className="newyear-scene-skyline newyear-scene-skyline--near" aria-hidden="true">
        {NEAR_BUILDINGS.map((h, i) => (
          <span
            key={i}
            style={{
              height: `${h}%`,
              width: `${4.4 + ((i * 5) % 4) * 0.6}%`,
              animationDelay: `${(i % 7) * 0.9}s`,
            }}
          />
        ))}
      </div>

      {/* Voile sombre en bas pour asseoir la skyline */}
      <div className="newyear-scene-vignette" aria-hidden="true" />

      {title && (
        <div className="newyear-scene-caption">
          <p className="newyear-scene-eyebrow">
            <span className="newyear-scene-rule" aria-hidden="true" />
            Nouvelle année
            <span className="newyear-scene-rule" aria-hidden="true" />
          </p>
          <div className="newyear-scene-title-wrap">
            <h2 className="newyear-scene-title">Bonne Année</h2>
          </div>
          <div className="newyear-scene-year-wrap" aria-hidden="true">
            <div className="newyear-scene-year">{year}</div>
          </div>
          <p className="newyear-scene-sub">Une année de lumière et de promesses</p>
        </div>
      )}
    </div>
  );
}
