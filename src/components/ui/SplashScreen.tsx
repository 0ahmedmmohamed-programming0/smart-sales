import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { SpaceBackground } from './SpaceBackground.tsx';
import { TerminalPanel } from './TerminalPanel.tsx';
import { bootLines, getBootStage, subscribeBootStage } from './bootProgress.ts';
import type { BootStage } from './bootProgress.ts';

const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
/** Longest the welcome can hold the screen before handing over to the app. */
const MAX_HOLD_MS = 14000;
/** How long the finished panel stays before it fades onto the app. */
const SETTLE_MS = 900;
/** Shortest time the welcome holds the screen, so it reads as a moment. */
const MIN_HOLD_MS = 3200;

/**
 * Welcome screen: the app boots in front of the person. Stars drift behind a
 * glass card, and the terminal underneath prints the stages the app has really
 * reached - modules, session restore, the Firestore handshake, membership
 * verification - then hands over once the dashboard is actually ready.
 * Click, tap or any key skips it.
 */
export function SplashScreen() {
  const { t } = useI18n();
  const reduce = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const [stage, setStage] = useState<BootStage>(() => getBootStage());
  const [minHoldDone, setMinHoldDone] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setMinHoldDone(true), reduce ? 900 : MIN_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [reduce]);

  const dismiss = useCallback(() => setVisible(false), []);

  useEffect(() => {
    const unsubscribe = subscribeBootStage((next) => setStage(next));
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = () => dismiss();
    window.addEventListener('keydown', onKeyDown);
    const maxTimer = window.setTimeout(dismiss, MAX_HOLD_MS);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(maxTimer);
    };
  }, [visible, dismiss]);

  // Hand over once the app reports the dashboard is up AND the welcome has had
  // its moment on screen.
  useEffect(() => {
    if (!visible || stage !== 'ready' || !minHoldDone) return;
    const timer = window.setTimeout(dismiss, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [stage, visible, minHoldDone, dismiss]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="splash"
          role="presentation"
          onClick={dismiss}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.04 }}
          transition={{ duration: reduce ? 0.2 : 0.55, ease: EASE }}
          className="fixed inset-0 z-[200] overflow-y-auto bg-[#0b0a08]"
        >
          <SpaceBackground />

          <div className="relative flex min-h-full flex-col items-center justify-center gap-6 px-5 py-10">
            <motion.div
              initial={reduce ? false : { opacity: 0, y: 14, rotate: -1.2 }}
              animate={{ opacity: 1, y: 0, rotate: -0.6 }}
              transition={{ duration: reduce ? 0.15 : 0.7, ease: EASE }}
              className="w-full max-w-sm rounded-[26px] border border-ink-50/12 bg-ink-50/[0.055] p-7 shadow-[0_30px_90px_-30px_rgba(0,0,0,0.95)] backdrop-blur-2xl"
            >
              <div className="mb-6 flex justify-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-brand-400/35 bg-brand-400/10 shadow-[0_10px_30px_-14px_rgba(201,169,97,0.9)]">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 17L9.5 11.5L13.5 15.5L20 8"
                    stroke="#c9a961"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M15.5 8H20V12.5"
                    stroke="#c9a961"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  </svg>
                </div>
              </div>

              <h1 className="text-[34px] font-extrabold leading-[1.05] tracking-tight text-[#f7f4ef]">
                {t('splash.welcome.line1')}
                <br />
                <span className="bg-gradient-to-r from-[#f0d68c] via-[#c9a961] to-[#9a7c3f] bg-clip-text text-transparent">
                  {t('splash.welcome.line2')}
                </span>
              </h1>
              <p className="mt-3 text-[13px] leading-relaxed text-ink-50/55">{t('app.tagline')}</p>

              <div className="mt-6 flex items-center gap-2">
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-brand-400/40 to-transparent" />
                <span className="font-mono text-[10px] tracking-[0.25em] text-ink-50/35">SMARTSALES AI</span>
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-brand-400/40 to-transparent" />
              </div>
            </motion.div>

            <motion.div
              initial={reduce ? false : { opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reduce ? 0.15 : 0.6, delay: reduce ? 0 : 0.18, ease: EASE }}
              className="w-full max-w-sm"
            >
              <TerminalPanel lines={bootLines(stage)} />
            </motion.div>

            <button
              type="button"
              onClick={dismiss}
              className="rounded-full border border-ink-50/20 bg-ink-50/[0.06] px-5 py-2 text-xs font-medium text-ink-50/75 transition-colors hover:border-brand-400/50 hover:bg-brand-400/10 hover:text-brand-200"
            >
              {t('splash.skip')}
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
