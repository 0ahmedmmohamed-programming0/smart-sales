import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';

export type TerminalTone = 'cmd' | 'code' | 'secure' | 'pending' | 'success' | 'info' | 'system' | 'idle';

export interface TerminalLine {
  /** Stable key so React and the typing effect agree on identity. */
  id: string;
  tone: TerminalTone;
  text: string;
}

const TONE_CLASS: Record<TerminalTone, string> = {
  cmd: 'text-[#f2ede4]',
  code: 'text-[#d9c58f]',
  secure: 'text-[#7ee0b0]',
  pending: 'text-[#e0c060]',
  success: 'text-[#7ee0b0]',
  info: 'text-[#a99f90]',
  system: 'text-[#c9a961]',
  idle: 'text-[#a99f90]',
};

const TONE_PREFIX: Record<TerminalTone, string> = {
  cmd: '> ',
  code: '',
  secure: '',
  pending: '',
  success: '',
  info: '',
  system: '',
  idle: '> ',
};

/**
 * The boot terminal under the welcome card.
 *
 * Lines are not on a timer: the caller passes the lines that are true right
 * now, and this component reveals each one character by character. When the
 * caller appends a line it types; when it replaces the set the panel starts
 * over. That keeps the panel honest - it shows the state the app is actually
 * in, never a decorative sequence.
 */
export function TerminalPanel({
  lines,
  className = '',
  maxLines = 6,
}: {
  lines: TerminalLine[];
  className?: string;
  maxLines?: number;
}) {
  const reduce = useReducedMotion();
  const [typed, setTyped] = useState<{ id: string; text: string }[]>([]);
  const timerRef = useRef<number | null>(null);
  const visible = lines.slice(-maxLines);

  useEffect(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (reduce) {
      setTyped(visible.map((l) => ({ id: l.id, text: l.text })));
      return;
    }

    // Type the newest line, keep the ones already on screen.
    setTyped((prev) => {
      const keep = prev.filter((p) => visible.some((v) => v.id === p.id));
      return keep.length === visible.length && visible.every((v) => keep.some((k) => k.id === v.id))
        ? keep
        : visible.map((v) => {
            const already = keep.find((k) => k.id === v.id);
            return already ?? { id: v.id, text: '' };
          });
    });

    const last = visible[visible.length - 1];
    if (!last) return;
    let index = 0;
    timerRef.current = window.setInterval(() => {
      index += 1;
      setTyped((prev) => {
        const next = prev.map((p) => (p.id === last.id ? { ...p, text: last.text.slice(0, index) } : p));
        return next;
      });
      if (index >= last.text.length && timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }, 18);

    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible.map((v) => `${v.id}:${v.text}`).join('|'), reduce]);

  const typedById = new Map(typed.map((t) => [t.id, t.text]));

  return (
    <div
      className={`w-full overflow-hidden rounded-2xl border border-white/10 bg-black/70 shadow-[0_18px_60px_-20px_rgba(0,0,0,0.9)] backdrop-blur-md ${className}`}
      aria-live="polite"
      aria-atomic="false"
    >
      <div className="flex items-center gap-1.5 border-b border-white/5 px-3.5 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
        <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
        <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
        <span className="ms-2 font-mono text-[10px] tracking-widest text-white/25">SMARTSALES · BOOT</span>
      </div>
      <div className="min-h-[124px] px-3.5 py-3 font-mono text-[11px] leading-[1.75] sm:text-[12px]" dir="ltr">
        {visible.map((line, i) => {
          const text = typedById.get(line.id) ?? '';
          const isLast = i === visible.length - 1;
          return (
            <div key={line.id} className={TONE_CLASS[line.tone]}>
              <span className="opacity-70">{TONE_PREFIX[line.tone]}</span>
              {text}
              {isLast && (
                <span className="ms-0.5 inline-block h-[12px] w-[7px] translate-y-[2px] animate-pulse bg-[#7ee0b0]" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
