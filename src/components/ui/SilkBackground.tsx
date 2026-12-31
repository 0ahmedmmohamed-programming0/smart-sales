import { useReducedMotion } from 'motion/react';

/**
 * The backdrop behind the working app: long bands of warm light that drift
 * across charcoal, like light through silk. Pure CSS gradients on a fixed
 * layer, so it costs nothing to scroll and never repaints the content above
 * it. When the person asks their system for reduced motion the bands stay
 * still instead of drifting.
 */
export function SilkBackground({ className = '' }: { className?: string }) {
  const reduce = useReducedMotion();
  const drift = reduce ? undefined : 'silk-drift 70s ease-in-out infinite alternate';
  const driftSlow = reduce ? undefined : 'silk-drift-slow 110s ease-in-out infinite alternate';

  return (
    <div
      className={`pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-[#0b0a08] ${className}`}
      aria-hidden="true"
    >
      <div
        className="absolute -inset-[25%] opacity-90 will-change-transform"
        style={{
          background:
            'radial-gradient(48% 32% at 18% 12%, rgba(201,169,97,0.3) 0%, rgba(201,169,97,0) 62%), radial-gradient(42% 30% at 82% 6%, rgba(240,214,140,0.18) 0%, rgba(240,214,140,0) 60%)',
          animation: drift,
        }}
      />
      <div
        className="absolute -inset-[30%] opacity-80 will-change-transform"
        style={{
          background:
            'radial-gradient(52% 26% at 72% 78%, rgba(150,96,42,0.26) 0%, rgba(150,96,42,0) 64%), radial-gradient(40% 24% at 8% 88%, rgba(201,169,97,0.18) 0%, rgba(201,169,97,0) 66%)',
          animation: driftSlow,
        }}
      />
      {/* Two thin light streaks, the "silk" itself. */}
      <div
        className="absolute inset-0 opacity-[0.6] will-change-transform"
        style={{
          background:
            'linear-gradient(115deg, transparent 34%, rgba(240,214,140,0.1) 44%, rgba(240,214,140,0.035) 49%, transparent 58%), linear-gradient(155deg, transparent 58%, rgba(201,169,97,0.09) 68%, transparent 78%)',
          animation: driftSlow,
        }}
      />
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(120% 90% at 50% -10%, rgba(27,23,18,0.18) 0%, rgba(11,10,8,0.5) 55%, rgba(11,10,8,0.82) 100%)',
        }}
      />
    </div>
  );
}
