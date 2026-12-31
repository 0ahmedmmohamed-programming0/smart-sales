import { animate, AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Variants } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/**
 * Shared motion vocabulary.
 * Durations stay inside 150–300ms, easing always decelerates, nothing bounces.
 * Every primitive honours the user's reduced-motion setting.
 */
export const MOTION_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const MOTION_FAST = 0.15;
export const MOTION_BASE = 0.22;
export const MOTION_SLOW = 0.3;

export const staggerContainer: Variants = {
  hidden: {},
  show: {
    transition: { staggerChildren: 0.045, delayChildren: 0.02 },
  },
};

export const staggerItem: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: MOTION_SLOW, ease: MOTION_EASE },
  },
};

interface StaggerProps {
  children: ReactNode;
  className?: string;
  /** Seconds to wait before the first child starts. */
  delay?: number;
  /** Re-run the entrance when this key changes (e.g. a filter). */
  animateKey?: string | number;
}

/** Container that reveals its <StaggerItem> children one after another. */
export function Stagger({ children, className, delay = 0, animateKey }: StaggerProps) {
  return (
    <motion.div
      key={animateKey}
      className={className}
      variants={{
        hidden: {},
        show: { transition: { staggerChildren: 0.045, delayChildren: delay } },
      }}
      initial="hidden"
      animate="show"
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <motion.div className={className} variants={staggerItem}>
      {children}
    </motion.div>
  );
}

/** Cross-fades page content when the route changes. */
export function PageTransition({
  routeKey,
  children,
  className,
}: {
  routeKey: string;
  children: ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={routeKey}
        className={className}
        initial={reduce ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reduce ? { opacity: 1 } : { opacity: 0, y: -4 }}
        transition={{ duration: MOTION_BASE, ease: MOTION_EASE }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

interface CountUpProps {
  value: number;
  /** Formats every intermediate frame, so currency and % keep their shape. */
  format?: (value: number) => string;
  className?: string;
  /** Seconds; keep inside the 150–300ms spirit plus a little reading time. */
  duration?: number;
  /** When the value is not a finite number, render this instead. */
  fallback?: string;
}

const defaultFormat = (value: number) =>
  Math.round(value).toLocaleString('en-US');

/** Numbers that count from zero (or from their previous value) on mount. */
export function CountUp({
  value,
  format = defaultFormat,
  className,
  duration = 0.85,
  fallback = '—',
}: CountUpProps) {
  const reduce = useReducedMotion();
  const isValid = Number.isFinite(value);
  const [text, setText] = useState(() =>
    isValid ? (reduce ? format(value) : format(0)) : fallback
  );
  const previous = useRef(0);

  useEffect(() => {
    if (!isValid) {
      setText(fallback);
      return;
    }
    if (reduce) {
      setText(format(value));
      previous.current = value;
      return;
    }
    const controls = animate(previous.current, value, {
      duration,
      ease: MOTION_EASE,
      onUpdate: (latest) => setText(format(latest)),
    });
    previous.current = value;
    return () => controls.stop();
  }, [value, isValid, reduce, duration, format, fallback]);

  return <span className={className}>{text}</span>;
}
