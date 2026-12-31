import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'motion/react';

interface Star {
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  twinklePhase: number;
  twinkleSpeed: number;
  driftX: number;
  driftY: number;
  warm: boolean;
}

interface Nebula {
  x: number;
  y: number;
  r: number;
  hue: 'gold' | 'ember' | 'smoke';
  alpha: number;
  phase: number;
}

/**
 * The living backdrop behind the welcome and sign-in screens: a slow field of
 * gold stars over warm nebulae, with a faint pulse. Drawn on one canvas so the
 * cost stays flat regardless of how many points are on screen (no DOM nodes per
 * star), paused while the tab is hidden, and thinned out - not switched off -
 * when the person asked their system for reduced motion.
 */
export function SpaceBackground({ className = '' }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduced = Boolean(reduce);
    let width = 0;
    let height = 0;
    let dpr = 1;
    let stars: Star[] = [];
    let nebulae: Nebula[] = [];
    let raf = 0;
    let running = true;
    let t = 0;

    const build = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Density follows the surface area, capped so a large monitor stays cheap.
      const density = reduced ? 0.00009 : 0.00038;
      const count = Math.min(reduced ? 150 : 620, Math.round(width * height * density));
      stars = Array.from({ length: count }, () => {
        const warm = Math.random() < 0.72;
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          r: 0.5 + Math.random() * (reduced ? 1.3 : 2.1),
          baseAlpha: 0.3 + Math.random() * 0.62,
          twinklePhase: Math.random() * Math.PI * 2,
          twinkleSpeed: 0.15 + Math.random() * 0.5,
          driftX: (Math.random() - 0.5) * (reduced ? 0.02 : 0.09),
          driftY: -0.02 - Math.random() * (reduced ? 0.03 : 0.12),
          warm,
        };
      });

      nebulae = [
        { x: width * 0.22, y: height * 0.18, r: Math.max(width, height) * 0.58, hue: 'gold', alpha: 0.34, phase: 0 },
        { x: width * 0.84, y: height * 0.3, r: Math.max(width, height) * 0.46, hue: 'ember', alpha: 0.24, phase: 1.7 },
        { x: width * 0.5, y: height * 0.9, r: Math.max(width, height) * 0.62, hue: 'smoke', alpha: 0.2, phase: 3.1 },
        { x: width * 0.12, y: height * 0.72, r: Math.max(width, height) * 0.4, hue: 'gold', alpha: 0.16, phase: 4.4 },
      ];
    };

    const nebulaColor = (hue: Nebula['hue']) =>
      hue === 'gold' ? '212,175,55' : hue === 'ember' ? '150,96,42' : '88,76,60';

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const pulse = reduced ? 1 : 1 + Math.sin(t * 0.0006) * 0.12;

      for (const n of nebulae) {
        if (!reduced) {
          n.phase += 0.0016;
          n.x += Math.cos(n.phase) * 0.09;
          n.y += Math.sin(n.phase * 0.8) * 0.07;
        }
        const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r);
        const a = n.alpha * pulse;
        g.addColorStop(0, `rgba(${nebulaColor(n.hue)},${a})`);
        g.addColorStop(0.45, `rgba(${nebulaColor(n.hue)},${a * 0.35})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
      }

      for (const s of stars) {
        const twinkle = reduced ? 1 : 0.72 + Math.sin(t * 0.001 * s.twinkleSpeed + s.twinklePhase) * 0.28;
        const alpha = Math.min(1, s.baseAlpha * twinkle);
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = s.warm
          ? `rgba(240,214,140,${alpha})`
          : `rgba(226,232,240,${alpha * 0.7})`;
        ctx.fill();
      }
    };

    const step = () => {
      if (!running) return;
      t += 16;
      if (!reduced) {
        for (const s of stars) {
          s.x += s.driftX;
          s.y += s.driftY;
          if (s.y < -4) s.y = height + 4;
          if (s.x < -4) s.x = width + 4;
          if (s.x > width + 4) s.x = -4;
        }
      }
      draw();
      raf = window.requestAnimationFrame(step);
    };

    build();
    draw();
    if (!reduced) raf = window.requestAnimationFrame(step);

    const onResize = () => {
      build();
      draw();
    };
    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        window.cancelAnimationFrame(raf);
      } else if (!reduced) {
        running = true;
        raf = window.requestAnimationFrame(step);
      }
    };

    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      running = false;
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [reduce]);

  return (
    <div className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`} aria-hidden="true">
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(120% 90% at 50% -10%, #1b1712 0%, #12100e 45%, #0b0a08 100%)',
        }}
      />
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(62% 42% at 50% 55%, rgba(201,169,97,0.1) 0%, transparent 72%)',
        }}
      />
    </div>
  );
}
