/**
 * Scène décorative de Nouvel An : ciel étoilé, feux d'artifice et silhouette
 * de ville. Entièrement en CSS (aucun canvas), respecte `prefers-reduced-motion`.
 */
const FIREWORKS = [
  { left: '18%', top: '20%', size: 230, color: '#fbbf24', delay: '0s', duration: '3.4s' },
  { left: '66%', top: '14%', size: 190, color: '#60a5fa', delay: '0.7s', duration: '3.8s' },
  { left: '44%', top: '34%', size: 170, color: '#f472b6', delay: '1.5s', duration: '4.1s' },
  { left: '80%', top: '38%', size: 150, color: '#a78bfa', delay: '2.1s', duration: '3.6s' },
  { left: '8%', top: '46%', size: 130, color: '#34d399', delay: '1.1s', duration: '3.9s' },
];

const STARS = Array.from({ length: 55 }, (_, i) => ({
  left: `${(i * 37.7) % 100}%`,
  top: `${(i * 53.3) % 72}%`,
  size: 1 + ((i * 7) % 3),
  delay: `${(i % 9) * 0.37}s`,
  opacity: 0.35 + ((i * 13) % 60) / 100,
}));

const SKYLINE = [34, 52, 28, 68, 44, 80, 38, 58, 30, 74, 48, 64, 36, 82, 42, 56, 32, 70, 46, 60];

export default function NewYearScene({ className = '', title = false }) {
  return (
    <div className={`newyear-scene ${className}`.trim()}>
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
            }}
          />
        ))}
      </div>

      <div className="newyear-scene-fireworks" aria-hidden="true">
        {FIREWORKS.map((f, i) => (
          <span
            key={i}
            className="newyear-scene-firework"
            style={{
              left: f.left,
              top: f.top,
              width: f.size,
              height: f.size,
              color: f.color,
              animationDelay: f.delay,
              animationDuration: f.duration,
            }}
          />
        ))}
      </div>

      <div className="newyear-scene-skyline" aria-hidden="true">
        {SKYLINE.map((h, i) => (
          <span key={i} style={{ height: `${h}%`, animationDelay: `${(i % 5) * 0.4}s` }} />
        ))}
      </div>

      {title && (
        <div className="newyear-scene-caption" aria-hidden="true">
          <h2 className="newyear-scene-title">Bonne année</h2>
          <p className="newyear-scene-sub">Happy New Year</p>
        </div>
      )}
    </div>
  );
}
