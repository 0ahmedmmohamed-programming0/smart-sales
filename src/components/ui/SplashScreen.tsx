import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n';

const SESSION_KEY = 'smartsales.splash.seen';
const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const HOLD_MS = 2600;

function alreadySeen(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_KEY) === '1';
  } catch {
    // Storage can be unavailable (private mode); showing it once more is harmless.
    return false;
  }
}

/**
 * First-open welcome: the product name settles in, one gold sheen passes over
 * it, then the whole screen fades onto the app. Click, tap or any key skips it.
 * Shown at most once per browser session, and skipped entirely when the person
 * asked their system for reduced motion.
 */
export function SplashScreen() {
  const { t } = useI18n();
  const reduce = useReducedMotion();
  const [visible, setVisible] = useState(() => !alreadySeen() && !reduce);

  const dismiss = useCallback(() => {
    setVisible(false);
    try {
      window.sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Non-fatal: the splash may appear again next session.
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(dismiss, HOLD_MS);
    const onKeyDown = () => dismiss();
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [visible, dismiss]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="splash"
          role="presentation"
          onClick={dismiss}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4, ease: EASE }}
          className="fixed inset-0 z-[200] flex items-center justify-center overflow-hidden bg-ink-950"
        >
          {/* gold aurora + hairline horizon */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(58% 48% at 50% 40%, rgba(212,175,55,0.18) 0%, rgba(212,175,55,0.06) 42%, transparent 72%)',
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-400/50 to-transparent"
          />

          <div className="relative flex flex-col items-center gap-5 px-6 text-center -mt-14">
            <motion.div
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.45, ease: EASE }}
              className="flex h-14 w-14 items-center justify-center rounded-2xl border border-brand-400/30 bg-brand-400/10"
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M4 17L9.5 11.5L13.5 15.5L20 8"
                  stroke="#d4af37"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M15.5 8H20V12.5"
                  stroke="#d4af37"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </motion.div>

            <div className="relative overflow-hidden">
              <motion.h1
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.12, ease: EASE }}
                className="bg-gradient-to-b from-brand-100 via-brand-300 to-brand-600 bg-clip-text font-display text-4xl font-bold tracking-tight text-transparent sm:text-5xl"
              >
                {t('app.name')}
              </motion.h1>
              <motion.span
                aria-hidden="true"
                initial={{ x: '-130%' }}
                animate={{ x: '130%' }}
                transition={{ duration: 0.9, delay: 0.55, ease: 'easeInOut' }}
                className="pointer-events-none absolute inset-y-0 left-0 w-1/2"
                style={{
                  background:
                    'linear-gradient(100deg, transparent 15%, rgba(255,246,219,0.9) 50%, transparent 85%)',
                  mixBlendMode: 'overlay',
                }}
              />
            </div>

            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.4, ease: EASE }}
              className="max-w-xs text-sm leading-relaxed text-ink-300"
            >
              {t('app.tagline')}
            </motion.p>

            <motion.span
              aria-hidden="true"
              initial={{ opacity: 0, scaleX: 0.4 }}
              animate={{ opacity: 1, scaleX: 1 }}
              transition={{ duration: 0.5, delay: 0.55, ease: EASE }}
              className="mt-1 h-px w-24 bg-gradient-to-r from-transparent via-brand-400/50 to-transparent"
            />
          </div>

          <button
            type="button"
            onClick={dismiss}
            className="absolute bottom-8 rounded-full border border-white/10 px-4 py-1.5 text-[11px] font-medium text-ink-400 transition-colors hover:border-brand-400/40 hover:text-brand-200"
          >
            {t('splash.skip')}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
