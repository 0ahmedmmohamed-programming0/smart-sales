import type { TerminalLine } from './TerminalPanel.tsx';

/**
 * The real boot stages of the app, in order. The welcome terminal reads this
 * store, so every line it prints corresponds to something that actually
 * happened - a module graph that finished loading, an auth session that was
 * restored, a membership document that came back from Firestore.
 */
export type BootStage =
  | 'modules'
  | 'auth'
  | 'handshake'
  | 'jwt'
  | 'granted'
  | 'rendering'
  | 'ready'
  | 'error';

const ORDER: BootStage[] = ['modules', 'auth', 'handshake', 'jwt', 'granted', 'rendering', 'ready'];

let current: BootStage = 'modules';
const listeners = new Set<(stage: BootStage) => void>();

export function getBootStage(): BootStage {
  return current;
}

export function setBootStage(stage: BootStage): void {
  const prevIndex = ORDER.indexOf(current);
  const nextIndex = ORDER.indexOf(stage);
  // Never walk backwards on a retry: the panel would look like it restarted.
  if (stage !== 'error' && nextIndex >= 0 && prevIndex >= 0 && nextIndex < prevIndex) return;
  if (current === stage) return;
  current = stage;
  for (const fn of listeners) fn(stage);
}

export function subscribeBootStage(fn: (stage: BootStage) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const LINES: Record<BootStage, TerminalLine> = {
  modules: { id: 'modules', tone: 'cmd', text: 'Initializing system modules...' },
  auth: { id: 'auth', tone: 'code', text: 'const session = await auth.restore();' },
  handshake: { id: 'handshake', tone: 'secure', text: '[SECURE] Establishing handshake with Firestore...' },
  jwt: { id: 'jwt', tone: 'pending', text: '[PENDING] Verifying JWT token and membership...' },
  granted: { id: 'granted', tone: 'success', text: '[SUCCESS] Authentication granted.' },
  rendering: { id: 'rendering', tone: 'cmd', text: 'Rendering user interface...' },
  ready: { id: 'ready', tone: 'system', text: '[SYSTEM] Dashboard loaded successfully.' },
  error: { id: 'error', tone: 'pending', text: '[ERROR] Session could not be verified. Retrying is safe.' },
};

/** Lines for every stage reached so far, oldest first. */
export function bootLines(stage: BootStage): TerminalLine[] {
  if (stage === 'error') return [...ORDER.map((s) => LINES[s]), LINES.error];
  const index = ORDER.indexOf(stage);
  return ORDER.slice(0, Math.max(0, index) + 1).map((s) => LINES[s]);
}
