import { useEffect, useMemo, useRef, useState } from 'react';

/** Flottant aléatoire entre min et max */
function random(min, max) {
  return min + Math.random() * (max - min);
}

/** Retourne true si l'utilisateur préfère les animations réduites */
function useReducedMotion() {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (e) => setReduced(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  return reduced;
}

export { useReducedMotion };

/** Détecte si on est en mode sombre (classe 'dark' sur <html>) */
function useDarkMode() {
  const [isDark, setIsDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}

// Palette de fête de fin d'année : or, ambre, blanc chaud, bleu nuit, violet, turquoise.
const NEWYEAR_COLORS = ['#fbbf24', '#fde68a', '#ffffff', '#60a5fa', '#a78bfa', '#f472b6', '#34d399', '#fb923c'];

const dur = (base, speed = 1) =>
  `${Math.max(0.25, base / (Number(speed) || 1)).toFixed(2)}s`;

/* ─────────────────────────────────────────────────────────────────────────────
   1. ÉTINCELLES DANS LA SIDEBAR
───────────────────────────────────────────────────────────────────────────── */
export function SidebarSparkles({ speed = 1 }) {
  const reduced = useReducedMotion();
  const particles = useMemo(() => Array.from({ length: 18 }, (_, i) => ({
    id: i,
    left: random(4, 96),
    size: random(5, 10),
    fall: random(9, 17),
    start: random(0, 14),
    opacity: random(0.35, 0.9),
    sway: random(8, 18) * (Math.random() > 0.5 ? 1 : -1),
    color: NEWYEAR_COLORS[i % NEWYEAR_COLORS.length],
    glyph: i % 4 === 0 ? '✦' : '·',
  })), []);

  if (reduced) return null;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ zIndex: 10 }} aria-hidden="true">
      {particles.map((p) => (
        <span
          key={p.id}
          className="newyear-spark"
          style={{
            left: `${p.left}%`,
            color: p.color,
            fontSize: `${p.size}px`,
            textShadow: `0 0 ${p.size}px ${p.color}`,
            animationDuration: dur(p.fall, speed),
            animationDelay: `-${p.start.toFixed(1)}s`,
            opacity: p.opacity,
            '--newyear-sway': `${p.sway}px`,
          }}
        >
          {p.glyph}
        </span>
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   2. FEUX D'ARTIFICE EN CANVAS (plein écran, non interactif)
───────────────────────────────────────────────────────────────────────────── */
function FireworksCanvas({ color, speed = 1 }) {
  const canvasRef = useRef(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    if (reduced) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let width = 0;
    let height = 0;
    let frameId = 0;
    let lastSpawn = 0;
    let nextDelay = random(350, 900);
    const particles = [];
    const palette = [color, ...NEWYEAR_COLORS];

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const spawnBurst = () => {
      const x = random(width * 0.12, width * 0.88);
      const y = random(height * 0.12, height * 0.48);
      const burstColor = palette[Math.floor(Math.random() * palette.length)];
      const count = Math.round(random(38, 62));
      const baseSpeed = random(1.8, 3.4);
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + random(-0.08, 0.08);
        const velocity = baseSpeed * random(0.45, 1.15);
        particles.push({
          x,
          y,
          px: x,
          py: y,
          vx: Math.cos(angle) * velocity,
          vy: Math.sin(angle) * velocity,
          life: random(0.75, 1.25),
          maxLife: 1.25,
          color: Math.random() > 0.22 ? burstColor : '#ffffff',
          size: random(1.1, 2.2),
        });
      }
      // Éclat central
      particles.push({
        x, y, px: x, py: y, vx: 0, vy: 0,
        life: 0.35, maxLife: 0.35, color: '#ffffff', size: 14,
      });
    };

    let previous = performance.now();
    const render = (now) => {
      const dt = Math.min(0.05, (now - previous) / 1000);
      previous = now;

      if (!document.hidden) {
        if (now >= lastSpawn) {
          spawnBurst();
          lastSpawn = now + random(750, 1600) / (Number(speed) || 1);
        }

        ctx.clearRect(0, 0, width, height);
        ctx.globalCompositeOperation = 'lighter';

        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.life -= dt;
          if (p.life <= 0) {
            particles.splice(i, 1);
            continue;
          }
          p.px = p.x;
          p.py = p.y;
          p.vx *= 0.985;
          p.vy = p.vy * 0.985 + 0.55 * dt * 60;
          p.x += p.vx * dt * 60;
          p.y += p.vy * dt * 60;
          const alpha = Math.max(0, p.life / p.maxLife);
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = p.color;
          ctx.fillStyle = p.color;
          ctx.lineWidth = p.size;
          ctx.beginPath();
          ctx.moveTo(p.px, p.py);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * 0.65, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }
      frameId = requestAnimationFrame(render);
    };
    frameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', resize);
    };
  }, [color, speed, reduced]);

  if (reduced) return null;
  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0"
      style={{ zIndex: 36 }}
      aria-hidden="true"
    />
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   3. CONFETTIS QUI TOMBENT (CSS pur, léger)
───────────────────────────────────────────────────────────────────────────── */
function FallingConfetti({ speed = 1, count = 30 }) {
  const reduced = useReducedMotion();
  const pieces = useMemo(() => Array.from({ length: count }, (_, i) => ({
    id: i,
    left: random(0, 100),
    delay: random(0, 12),
    fall: random(8, 16),
    size: random(4, 8),
    color: NEWYEAR_COLORS[i % NEWYEAR_COLORS.length],
    sway: random(20, 60) * (Math.random() > 0.5 ? 1 : -1),
    spin: random(240, 720),
    round: i % 3 === 0,
  })), [count]);

  if (reduced) return null;

  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden" style={{ zIndex: 35 }} aria-hidden="true">
      {pieces.map((p) => (
        <span
          key={p.id}
          className={`newyear-fall${p.round ? ' newyear-fall--round' : ''}`}
          style={{
            left: `${p.left}%`,
            width: `${p.size}px`,
            height: p.round ? `${p.size}px` : `${p.size * 1.7}px`,
            backgroundColor: p.color,
            boxShadow: `0 0 5px ${p.color}88`,
            animationDuration: dur(p.fall, speed),
            animationDelay: `-${p.delay.toFixed(1)}s`,
            '--newyear-sway': `${p.sway}px`,
            '--newyear-spin': `${p.spin}deg`,
          }}
        />
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   4. BOKEH — grandes sphères floues en arrière-plan
───────────────────────────────────────────────────────────────────────────── */
function BokehLights({ color, isDark, nightMode }) {
  const orbs = useMemo(() => [
    { id: 0, size: 280, x: 8,  y: 12, dx: 30,  dy: 22,  dur: 14, delay: 0,   c: color },
    { id: 1, size: 200, x: 78, y: 58, dx: -22, dy: 28,  dur: 18, delay: 3,   c: NEWYEAR_COLORS[3] },
    { id: 2, size: 320, x: 88, y: 8,  dx: -28, dy: 24,  dur: 16, delay: 1.5, c: NEWYEAR_COLORS[4] },
    { id: 3, size: 180, x: 42, y: 80, dx: 22,  dy: -22, dur: 12, delay: 5,   c: NEWYEAR_COLORS[2] },
    { id: 4, size: 240, x: 4,  y: 68, dx: 32,  dy: -18, dur: 20, delay: 2,   c: NEWYEAR_COLORS[5] },
    { id: 5, size: 200, x: 55, y: 35, dx: -28, dy: 22,  dur: 15, delay: 7,   c: color },
  ], [color]);

  const opacity = nightMode ? (isDark ? 0.14 : 0.09) : isDark ? 0.08 : 0.05;

  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden" style={{ zIndex: 0 }} aria-hidden="true">
      {orbs.map((o) => (
        <span
          key={o.id}
          className="newyear-orb"
          style={{
            left: `${o.x}%`,
            top: `${o.y}%`,
            width: o.size,
            height: o.size,
            background: `radial-gradient(circle, ${o.c} 0%, transparent 70%)`,
            opacity,
            '--orb-dx': `${o.dx}px`,
            '--orb-dy': `${o.dy}px`,
            animationDuration: `${o.dur}s`,
            animationDelay: `${o.delay}s`,
          }}
        />
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   5. CIEL ÉTOILÉ (mode nuit)
───────────────────────────────────────────────────────────────────────────── */
const STAR_TONES = ['rgba(255,255,255,0.95)', 'rgba(191,219,254,0.9)', 'rgba(253,230,138,0.92)', 'rgba(221,214,254,0.85)'];

function NightSky({ speed = 1, isDark, stars = true }) {
  const items = useMemo(() => Array.from({ length: 90 }, (_, i) => ({
    id: i,
    left: random(0, 100),
    top: random(0, 100),
    size: random(1, 2.6),
    glyph: i % 12 === 0 ? '✦' : null,
    tone: STAR_TONES[i % STAR_TONES.length],
    duration: random(2.2, 5.4),
    delay: random(0, 5),
  })), []);

  return (
    <>
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          zIndex: 33,
          background: isDark
            ? 'radial-gradient(circle at 50% 0%, rgba(30,58,138,0.55), rgba(2,6,23,0.4) 70%)'
            : 'radial-gradient(circle at 50% 0%, rgba(147,197,253,0.22), rgba(224,231,255,0.12) 70%)',
          mixBlendMode: isDark ? 'screen' : 'multiply',
          opacity: isDark ? 0.55 : 0.35,
        }}
        aria-hidden="true"
      />
      {stars && (
        <div className="pointer-events-none fixed inset-0" style={{ zIndex: 34 }} aria-hidden="true">
          {items.map((s) => (s.glyph ? (
            <span
              key={s.id}
              className="newyear-star newyear-star--glyph"
              style={{
                left: `${s.left}%`,
                top: `${s.top}%`,
                color: s.tone,
                fontSize: `${s.size * 4}px`,
                animationDuration: dur(s.duration, speed),
                animationDelay: `${(-s.delay).toFixed(2)}s`,
              }}
            >
              {s.glyph}
            </span>
          ) : (
            <span
              key={s.id}
              className="newyear-star"
              style={{
                left: `${s.left}%`,
                top: `${s.top}%`,
                width: s.size,
                height: s.size,
                background: s.tone,
                boxShadow: `0 0 ${s.size * 2.4}px ${s.tone}`,
                animationDuration: dur(s.duration, speed),
                animationDelay: `${(-s.delay).toFixed(2)}s`,
              }}
            />
          )))}
        </div>
      )}
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   6. ÉTOILES SCINTILLANTES (toujours visibles si activées)
───────────────────────────────────────────────────────────────────────────── */
function TwinklingStars({ speed = 1, isDark }) {
  const reduced = useReducedMotion();
  const stars = useMemo(() => Array.from({ length: 42 }, (_, i) => ({
    id: i,
    left: random(0, 100),
    top: random(0, 82),
    size: random(1, 2.2),
    tone: STAR_TONES[i % STAR_TONES.length],
    duration: random(2.4, 5.8),
    delay: random(0, 5),
    glyph: i % 9 === 0,
  })), []);

  if (reduced) return null;

  return (
    <div
      className="pointer-events-none fixed inset-0 overflow-hidden"
      style={{ zIndex: 34, opacity: isDark ? 0.75 : 0.45 }}
      aria-hidden="true"
    >
      {stars.map((s) => (s.glyph ? (
        <span
          key={s.id}
          className="newyear-star newyear-star--glyph"
          style={{
            left: `${s.left}%`,
            top: `${s.top}%`,
            color: s.tone,
            fontSize: `${s.size * 4.5}px`,
            animationDuration: dur(s.duration, speed),
            animationDelay: `${(-s.delay).toFixed(2)}s`,
          }}
        >
          ✦
        </span>
      ) : (
        <span
          key={s.id}
          className="newyear-star"
          style={{
            left: `${s.left}%`,
            top: `${s.top}%`,
            width: s.size,
            height: s.size,
            background: s.tone,
            boxShadow: `0 0 ${s.size * 3}px ${s.tone}`,
            animationDuration: dur(s.duration, speed),
            animationDelay: `${(-s.delay).toFixed(2)}s`,
          }}
        />
      )))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   7. ÉCLATS DE COULEUR AU CLIC
───────────────────────────────────────────────────────────────────────────── */
function ClickBurst({ speed = 1 }) {
  const [bursts, setBursts] = useState([]);
  const idRef = useRef(0);
  const reduced = useReducedMotion();

  useEffect(() => {
    if (reduced) return undefined;
    const onClick = (e) => {
      if (typeof e.button === 'number' && e.button !== 0) return;
      if (e.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;

      const id = ++idRef.current;
      const particles = Array.from({ length: 9 }, (_, i) => ({
        dx: random(-54, 54),
        dy: random(-72, -14),
        size: random(3.5, 7),
        spin: random(-220, 220),
        color: NEWYEAR_COLORS[i % NEWYEAR_COLORS.length],
        glyph: Math.random() > 0.55 ? (Math.random() > 0.5 ? '✦' : '✧') : null,
        delay: random(0, 0.14),
      }));
      setBursts((b) => [...b.slice(-3), { id, x: e.clientX, y: e.clientY, particles }]);
      setTimeout(() => setBursts((b) => b.filter((x) => x.id !== id)), 1400);
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [reduced]);

  if (reduced || !bursts.length) return null;

  return (
    <div className="pointer-events-none fixed inset-0" style={{ zIndex: 70 }} aria-hidden="true">
      {bursts.map((b) => (
        <div key={b.id} className="newyear-burst" style={{ left: b.x, top: b.y }}>
          {b.particles.map((p, i) => (
            <span
              key={i}
              className={`newyear-particle${p.glyph ? ' newyear-particle--glyph' : ''}`}
              style={{
                '--dx': `${p.dx.toFixed(0)}px`,
                '--dy': `${p.dy.toFixed(0)}px`,
                '--spin': `${p.spin.toFixed(0)}deg`,
                color: p.color,
                width: p.glyph ? undefined : p.size,
                height: p.glyph ? undefined : p.size,
                backgroundColor: p.glyph ? undefined : p.color,
                fontSize: `${p.size * 2}px`,
                animationDuration: dur(0.95, speed),
                animationDelay: `${p.delay.toFixed(2)}s`,
              }}
            >
              {p.glyph || ''}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   COMPOSANT PRINCIPAL
───────────────────────────────────────────────────────────────────────────── */
export default function NewYearEffects({
  enabled = true,
  color = '#f59e0b',
  speed = 1,
  nightMode = false,
  fireworks = true,
  confetti = true,
  stars = true,
}) {
  const isDark = useDarkMode();

  if (!enabled) return null;

  return (
    <>
      <BokehLights color={color} isDark={isDark} nightMode={nightMode} />
      {nightMode && <NightSky speed={speed} isDark={isDark} stars={stars} />}
      {stars && !nightMode && <TwinklingStars speed={speed} isDark={isDark} />}
      {fireworks && <FireworksCanvas color={color} speed={speed} />}
      {confetti && <FallingConfetti speed={speed} />}
      <ClickBurst speed={speed} />
    </>
  );
}
