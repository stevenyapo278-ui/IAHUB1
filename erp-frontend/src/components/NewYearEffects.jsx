import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * ─── Décor de Nouvel An « Midnight Gala » ────────────────────────────────────
 *
 * Direction artistique : palette champagne / or / ivoire sur bleu nuit, traits
 * fins et lumineux, aucune couleur criarde. Toutes les animations plein écran
 * (feux d'artifice, étoiles, poussière d'or, éclats au clic) sont rendues dans
 * un seul canvas via requestAnimationFrame, avec :
 *   • des fusées qui montent depuis le bas et éclatent à l'apogée ;
 *   • 5 types de bouquets (pivoine, chrysanthème, anneau, saule, palmier) ;
 *   • des traînées persistantes (fondu `destination-out`) plutôt qu'un simple
 *     clearRect, pour un rendu soyeux de type longue exposition ;
 *   • un plafond de particules et un dimensionnement devicePixelRatio borné ;
 *   • mise en pause automatique quand l'onglet est masqué ;
 *   • respect complet de `prefers-reduced-motion`.
 */

function random(min, max) {
  return min + Math.random() * (max - min);
}

function pick(list) {
  return list[(Math.random() * list.length) | 0];
}

/** Retourne true si l'utilisateur préfère les animations réduites */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (e) => setReduced(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  return reduced;
}

/* ── Palette ─────────────────────────────────────────────────────────────── */

function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mix(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

const MOON_PALETTE = ['#EEF5FF', '#B7D0FF', '#7FA6FF', '#FFFFFF'];
const ROSE_PALETTE = ['#FFE8F0', '#FFB2CC', '#E88AAE', '#FFFFFF'];
const IVORY = '#FFF7E8';
const GOLD_DUST = ['#F6D28C', '#FFE9BF', '#E7B563', '#FFF7E8'];

function buildPalette(color) {
  const base = color || '#F2C572';
  return [
    mix(base, '#FFFFFF', 0.55),
    base,
    mix(base, '#1A1206', 0.18),
    IVORY,
  ];
}

/* ── Petit moteur de particules ──────────────────────────────────────────── */

const MAX_PARTICLES = 1200;
const TAU = Math.PI * 2;

function createFireworksField() {
  const state = {
    rockets: [],
    particles: [],
    rings: [],
    flashes: [],
    stars: [],
    dust: [],
    foils: [],
    lastLaunch: 0,
    nextLaunchAt: 0,
    width: 0,
    height: 0,
    scale: 1,
  };

  function seedAmbient(width, height) {
    state.stars = Array.from({ length: 110 }, () => ({
      nx: Math.random(),
      ny: Math.random(),
      r: random(0.5, 1.7),
      base: random(0.25, 0.9),
      speed: random(0.5, 1.6),
      phase: random(0, TAU),
      tint: Math.random() < 0.25 ? '#F6D28C' : Math.random() < 0.5 ? '#DCE9FF' : '#FFFFFF',
    }));

    state.dust = Array.from({ length: 30 }, () => ({
      nx: Math.random(),
      ny: Math.random(),
      r: random(1.2, 2.8),
      speed: random(0.012, 0.032),
      sway: random(8, 26),
      phase: random(0, TAU),
      swaySpeed: random(0.00025, 0.0006),
      color: pick(GOLD_DUST),
      alpha: random(0.18, 0.55),
    }));

    state.foils = Array.from({ length: 22 }, () => ({
      nx: Math.random(),
      ny: Math.random(),
      w: random(1.4, 2.8),
      h: random(6, 13),
      speed: random(0.018, 0.04),
      sway: random(18, 54),
      phase: random(0, TAU),
      swaySpeed: random(0.0003, 0.0008),
      spin: random(-0.0025, 0.0025),
      rot: random(0, TAU),
      color: pick(['#F2C572', '#F8DFAD', '#E5B266', '#FFF3DA', '#B7D0FF']),
      alpha: random(0.28, 0.6),
    }));
  }

  function launch(palette, options = {}) {
    const { width, height, scale } = state;
    if (!width || !height) return;
    const x = width * random(0.16, 0.84);
    // Certains bouquets sont volontairement plus haut pour créer de la profondeur.
    const targetRatio = options.high ? random(0.12, 0.24) : random(0.2, 0.44);
    const targetY = height * targetRatio;
    const startY = height * (options.contained ? 1.02 : 1.06);
    const flight = random(0.95, 1.25);
    // Gravité calculée pour que la fusée atteigne exactement sa cible à l'apogée
    // (vitesse verticale nulle) après `flight` secondes.
    const gravity = (2 * (startY - targetY)) / (flight * flight);
    const paletteChoice = Math.random() < 0.68
      ? palette
      : Math.random() < 0.55 ? MOON_PALETTE : ROSE_PALETTE;

    state.rockets.push({
      x,
      y: startY,
      px: x,
      py: startY,
      vx: random(-22, 22) * scale,
      vy: -gravity * flight,
      gravity,
      targetY,
      palette: paletteChoice,
      emit: 0,
      high: !!options.high,
    });
  }

  function burst(x, y, palette) {
    const { scale } = state;
    const roll = Math.random();
    const type = roll < 0.4
      ? 'peony'
      : roll < 0.6
        ? 'chrysanthemum'
        : roll < 0.76
          ? 'ring'
          : roll < 0.9
            ? 'willow'
            : 'palm';

    const white = palette[palette.length - 1];
    const main = palette[1];
    const light = palette[0];

    const push = (p) => {
      if (state.particles.length < MAX_PARTICLES) state.particles.push(p);
    };

    let count = 0;
    let baseSpeed = 0;
    let lifeMin = 1.2;
    let lifeMax = 2.0;
    let drag = 1.5;
    let gravity = 42;
    let size = 1.25;

    if (type === 'peony') {
      count = 78;
      baseSpeed = 228;
      lifeMin = 1.3; lifeMax = 2.0; drag = 1.65; gravity = 46; size = 1.3;
    } else if (type === 'chrysanthemum') {
      count = 96;
      baseSpeed = 170;
      lifeMin = 1.7; lifeMax = 2.55; drag = 1.05; gravity = 52; size = 1.22;
    } else if (type === 'ring') {
      count = 68;
      baseSpeed = 188;
      lifeMin = 1.4; lifeMax = 1.95; drag = 1.35; gravity = 22; size = 1.25;
    } else if (type === 'willow') {
      count = 64;
      baseSpeed = 140;
      lifeMin = 2.3; lifeMax = 3.2; drag = 0.62; gravity = 84; size = 1.28;
    } else {
      count = 22;
      baseSpeed = 215;
      lifeMin = 1.5; lifeMax = 2.15; drag = 1.35; gravity = 62; size = 2.1;
    }

    // Adaptation mobile : moins de particules, vitesse normalisée par la hauteur.
    const density = Math.min(1, Math.max(0.55, state.width / 1280));
    count = Math.round(count * density);

    for (let i = 0; i < count; i++) {
      const life = random(lifeMin, lifeMax);
      let vx;
      let vy;
      const angle = (TAU * i) / count + random(-0.06, 0.06);

      if (type === 'ring') {
        const tilt = random(-0.35, 0.35);
        const cx = Math.cos(angle) * baseSpeed;
        const cy = Math.sin(angle) * baseSpeed * 0.52;
        vx = (cx * Math.cos(tilt) - cy * Math.sin(tilt)) * scale;
        vy = (cx * Math.sin(tilt) + cy * Math.cos(tilt)) * scale;
      } else {
        // Pivoine / chrysanthème : répartition sphérique avec un léger relief.
        const speed = baseSpeed * random(0.68, 1.08) * scale;
        const radiusBoost = type === 'palm' ? random(0.9, 1.08) : 1;
        vx = Math.cos(angle) * speed * radiusBoost;
        vy = Math.sin(angle) * speed * radiusBoost;
      }

      // Couleur : majorité dans le nuancier du bouquet, éclats blanc chaud.
      const cRoll = Math.random();
      const color = cRoll < 0.14
        ? white
        : cRoll < 0.42
          ? light
          : cRoll < 0.9
            ? main
            : palette[2];

      push({
        x, y, px: x, py: y, vx, vy,
        life, maxLife: life,
        drag, gravity: gravity * scale,
        size: size * random(0.75, 1.35),
        color,
        glitter: Math.random() < 0.22,
        tw: random(0, TAU),
        twSpeed: random(0.008, 0.02),
        width: type === 'palm' ? random(1.6, 2.6) : undefined,
      });
    }

    // Cœur du bouquet : second souffle plus dense, plus court, blanc chaud.
    if (type !== 'ring' && type !== 'palm') {
      const innerCount = Math.round(count * 0.4);
      for (let i = 0; i < innerCount; i++) {
        const life = random(lifeMin, lifeMax) * 0.62;
        const angle = random(0, TAU);
        const speed = baseSpeed * random(0.22, 0.58) * scale;
        push({
          x, y, px: x, py: y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life, maxLife: life,
          drag: drag * 1.15, gravity: gravity * scale,
          size: size * random(0.7, 1.05),
          color: Math.random() < 0.6 ? white : light,
          glitter: Math.random() < 0.35,
          tw: random(0, TAU),
          twSpeed: random(0.01, 0.024),
        });
      }
    }

    // Flash central + onde de choc très discrète.
    state.rings.push({
      x, y, r: 4 * scale, maxR: random(52, 78) * scale,
      life: 0.55, maxLife: 0.55, color: light,
    });
    state.flashes.push({
      x, y, r: random(90, 130) * scale,
      life: 0.2, maxLife: 0.2, color: main,
    });
  }

  function spawnClickBurst(x, y) {
    const { scale } = state;
    const count = 12;
    for (let i = 0; i < count; i++) {
      const angle = (TAU * i) / count + random(-0.2, 0.2);
      const speed = random(55, 135) * scale;
      const life = random(0.45, 0.85);
      state.particles.push({
        x, y, px: x, py: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 24 * scale,
        life, maxLife: life,
        drag: 2.4, gravity: 42 * scale,
        size: random(0.8, 1.5),
        color: pick(GOLD_DUST),
        glitter: Math.random() < 0.5,
        tw: random(0, TAU),
        twSpeed: random(0.01, 0.024),
      });
    }
    state.rings.push({
      x, y, r: 2, maxR: 34 * scale,
      life: 0.45, maxLife: 0.45, color: '#F6D28C',
    });
  }

  function update(dt) {
    const { width, height, scale } = state;
    if (!width || !height) return;

    // ── Fusées ──
    for (let i = state.rockets.length - 1; i >= 0; i--) {
      const r = state.rockets[i];
      r.px = r.x;
      r.py = r.y;
      r.vy += r.gravity * dt;
      r.x += r.vx * dt;
      r.y += r.vy * dt;

      // Traînée : étincelles minuscules lâchées derrière la fusée.
      r.emit += dt;
      if (r.emit > 0.016 && state.particles.length < MAX_PARTICLES) {
        r.emit = 0;
        const life = random(0.22, 0.5);
        state.particles.push({
          x: r.x + random(-1.5, 1.5),
          y: r.y + random(0, 4),
          px: r.x, py: r.y,
          vx: random(-16, 16) * scale,
          vy: random(18, 58) * scale,
          life, maxLife: life,
          drag: 1.4, gravity: 16 * scale,
          size: random(0.5, 1.15),
          color: r.palette[0],
          glitter: Math.random() < 0.3,
          tw: random(0, TAU), twSpeed: 0.02,
        });
      }

      if (r.vy >= -18 * scale || r.y <= r.targetY || r.y < height * 0.06) {
        burst(r.x, r.y, r.palette);
        state.rockets.splice(i, 1);
      }
    }

    // ── Particules ──
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.px = p.x;
      p.py = p.y;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy = p.vy * damp + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) state.particles.splice(i, 1);
    }

    // ── Anneaux / flashs ──
    for (let i = state.rings.length - 1; i >= 0; i--) {
      const ring = state.rings[i];
      ring.life -= dt;
      const t = 1 - ring.life / ring.maxLife;
      ring.r = 4 + (ring.maxR - 4) * (1 - Math.pow(1 - t, 2.2));
      if (ring.life <= 0) state.rings.splice(i, 1);
    }
    for (let i = state.flashes.length - 1; i >= 0; i--) {
      state.flashes[i].life -= dt;
      if (state.flashes[i].life <= 0) state.flashes.splice(i, 1);
    }

    // ── Décor ambiant (positions normalisées) ──
    const now = performance.now();
    for (const d of state.dust) {
      d.ny -= d.speed * dt;
      if (d.ny < -0.04) {
        d.ny = 1.04;
        d.nx = Math.random();
      }
    }
    for (const f of state.foils) {
      f.ny += f.speed * dt;
      f.rot += f.spin * dt * 16;
      if (f.ny > 1.06) {
        f.ny = -0.06;
        f.nx = Math.random();
      }
    }
    // Les étoiles n'ont pas d'état : leur scintillement est calculé au rendu.
    state._now = now;
  }

  function render(ctx, options) {
    const { width, height } = state;
    if (!width || !height) return;
    const { stars, ambient, confetti } = options;
    const t = state._now || performance.now();

    // 1) Fondu des traînées (effet pose longue) plutôt qu'un clear net.
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.125)';
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // 2) Étoiles discrètes
    if (stars) {
      for (const s of state.stars) {
        const twinkle = 0.55 + 0.45 * Math.sin(t * 0.001 * s.speed + s.phase);
        ctx.globalAlpha = s.base * twinkle;
        ctx.fillStyle = s.tint;
        ctx.beginPath();
        ctx.arc(s.nx * width, s.ny * height, s.r, 0, TAU);
        ctx.fill();
      }
    }

    // 3) Poussière d'or flottante
    if (ambient) {
      for (const d of state.dust) {
        const x = d.nx * width + Math.sin(t * d.swaySpeed + d.phase) * d.sway;
        const y = d.ny * height;
        ctx.globalAlpha = d.alpha * (0.65 + 0.35 * Math.sin(t * 0.0012 + d.phase));
        const grad = ctx.createRadialGradient(x, y, 0, x, y, d.r * 4);
        grad.addColorStop(0, d.color);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, d.r * 4, 0, TAU);
        ctx.fill();
      }
    }

    // 4) Flocons de feuille d'or (remplace les confettis multicolores)
    if (confetti) {
      for (const f of state.foils) {
        const x = f.nx * width + Math.sin(t * f.swaySpeed + f.phase) * f.sway;
        const y = f.ny * height;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(f.rot);
        ctx.globalAlpha = f.alpha * 0.85;
        ctx.fillStyle = f.color;
        ctx.fillRect(-f.w / 2, -f.h / 2, f.w, f.h);
        ctx.restore();
      }
    }

    // 5) Anneaux / ondes de choc
    for (const ring of state.rings) {
      const a = Math.max(0, ring.life / ring.maxLife);
      ctx.globalAlpha = a * 0.5;
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.r, 0, TAU);
      ctx.stroke();
    }

    // 6) Flashs de bouquet
    for (const f of state.flashes) {
      const a = Math.max(0, f.life / f.maxLife);
      const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r);
      grad.addColorStop(0, f.color);
      grad.addColorStop(0.35, f.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = a * 0.32;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, TAU);
      ctx.fill();
    }

    // 7) Fusées (trait + point chaud)
    for (const r of state.rockets) {
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = r.palette[0];
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(r.px, r.py);
      ctx.lineTo(r.x, r.y);
      ctx.stroke();

      ctx.globalAlpha = 0.55;
      ctx.fillStyle = r.palette[1];
      ctx.beginPath();
      ctx.arc(r.x, r.y, 5, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = IVORY;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 1.5, 0, TAU);
      ctx.fill();
    }

    // 8) Particules des bouquets
    for (const p of state.particles) {
      const lifeRatio = Math.max(0, p.life / p.maxLife);
      const fade = Math.pow(lifeRatio, 0.72);
      const flicker = p.glitter
        ? 0.55 + 0.45 * Math.sin(p.tw + t * p.twSpeed)
        : 1;
      const alpha = Math.max(0, Math.min(1, fade * flicker));

      // Traînée entre la position précédente et actuelle
      ctx.globalAlpha = alpha * 0.85;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = (p.width || p.size) * Math.max(0.35, lifeRatio);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      // Halo doux
      ctx.globalAlpha = alpha * 0.38;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 2.4, 0, TAU);
      ctx.fill();

      // Cœur incandescent
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.glitter ? IVORY : '#FFF2D6';
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.4, p.size * 0.62), 0, TAU);
      ctx.fill();
    }

    ctx.restore();
  }

  return { state, seedAmbient, launch, spawnClickBurst, update, render };
}

/* ── Composant canvas réutilisable (plein écran ou scène de connexion) ──── */

export function FireworksField({
  contained = false,
  color = '#F2C572',
  speed = 1,
  density = 1,
  fireworks = true,
  confetti = true,
  stars = true,
  ambient = true,
  interactive = false,
  className = '',
}) {
  const canvasRef = useRef(null);
  const reduced = useReducedMotion();
  const palette = useMemo(() => buildPalette(color), [color]);

  useEffect(() => {
    if (reduced) return undefined;
    if (!fireworks && !confetti && !stars && !ambient) return undefined;

    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const engine = createFireworksField();
    const { state } = engine;
    const host = canvas.parentElement;
    let rafId = 0;
    let lastTime = 0;
    let mounted = true;

    const resize = () => {
      const rect = contained && host
        ? host.getBoundingClientRect()
        : { width: window.innerWidth, height: window.innerHeight };
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      state.width = width;
      state.height = height;
      state.scale = Math.min(1.25, Math.max(0.52, height / 820));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (!state.stars.length) engine.seedAmbient(width, height);
      // Nouvelle cadence proportionnelle à la surface visible.
      state.nextLaunchAt = performance.now() + random(450, 900);
    };
    resize();

    let resizeTimer = 0;
    const scheduleResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(resize, 150);
    };

    let resizeObserver;
    if (contained && host && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleResize);
      resizeObserver.observe(host);
    } else {
      window.addEventListener('resize', scheduleResize);
    }

    const onPointer = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const target = e.target;
      if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;
      engine.spawnClickBurst(x, y);
    };
    if (interactive) window.addEventListener('pointerdown', onPointer, { capture: true, passive: true });

    const frame = (now) => {
      if (!mounted) return;
      rafId = requestAnimationFrame(frame);
      if (document.hidden) {
        lastTime = now;
        return;
      }
      const dt = lastTime ? Math.min(0.033, (now - lastTime) / 1000) : 0.016;
      lastTime = now;

      if (fireworks && now >= state.nextLaunchAt) {
        const volley = Math.random() < 0.3 ? 2 : 1;
        for (let i = 0; i < volley; i++) {
          engine.launch(palette, { high: i > 0 });
        }
        const rate = Math.max(0.25, Number(speed) || 1);
        const baseDelay = contained ? random(1300, 2300) : random(1500, 2700);
        state.nextLaunchAt = now + (baseDelay / rate) / Math.max(0.6, density);
      }

      engine.update(dt);
      engine.render(ctx, { stars, ambient, confetti });
    };
    rafId = requestAnimationFrame(frame);

    return () => {
      mounted = false;
      cancelAnimationFrame(rafId);
      clearTimeout(resizeTimer);
      if (resizeObserver) resizeObserver.disconnect();
      else window.removeEventListener('resize', scheduleResize);
      if (interactive) window.removeEventListener('pointerdown', onPointer, { capture: true });
    };
  }, [reduced, contained, palette, speed, density, fireworks, confetti, stars, ambient, interactive]);

  if (reduced) return null;

  return (
    <canvas
      ref={canvasRef}
      className={className}
      aria-hidden="true"
      style={{
        position: contained ? 'absolute' : 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: contained ? 1 : 32,
      }}
    />
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   MOTES DE LUMIÈRE DANS LA SIDEBAR
───────────────────────────────────────────────────────────────────────────── */
export function SidebarSparkles({ speed = 1 }) {
  const reduced = useReducedMotion();
  const motes = useMemo(() => Array.from({ length: 14 }, (_, i) => ({
    id: i,
    left: random(8, 92),
    size: random(1.6, 3.4),
    rise: random(11, 19),
    start: random(0, 16),
    sway: random(10, 28) * (Math.random() > 0.5 ? 1 : -1),
    opacity: random(0.25, 0.75),
    color: GOLD_DUST[i % GOLD_DUST.length],
  })), []);

  if (reduced) return null;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ zIndex: 10 }} aria-hidden="true">
      {motes.map((m) => (
        <span
          key={m.id}
          className="newyear-mote"
          style={{
            left: `${m.left}%`,
            width: `${m.size}px`,
            height: `${m.size}px`,
            backgroundColor: m.color,
            boxShadow: `0 0 ${m.size * 3.5}px ${m.color}`,
            animationDuration: `${Math.max(6, m.rise / (Number(speed) || 1)).toFixed(1)}s`,
            animationDelay: `-${m.start.toFixed(1)}s`,
            opacity: m.opacity,
            '--newyear-sway': `${m.sway}px`,
          }}
        />
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   COMPOSANT PRINCIPAL (arrière-plan global)
───────────────────────────────────────────────────────────────────────────── */
export default function NewYearEffects({
  enabled = true,
  color = '#F2C572',
  speed = 1,
  nightMode = false,
  fireworks = true,
  confetti = true,
  stars = true,
}) {
  if (!enabled) return null;

  return (
    <>
      {/* Atmosphère : voile bleu nuit + aurores très douces, toujours statique
          ou lente pour ne jamais concurrencer le contenu. */}
      <div
        className={`ny-atmosphere${nightMode ? ' ny-atmosphere--night' : ''}`}
        aria-hidden="true"
      />
      <FireworksField
        contained={false}
        interactive
        color={color}
        speed={speed}
        density={1}
        fireworks={fireworks}
        confetti={confetti}
        stars={stars}
        ambient
      />
    </>
  );
}
