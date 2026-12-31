import { createHash } from 'node:crypto';

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 200;
const store = new Map<string, CacheEntry>();

export function buildGeminiCacheKey(parts: Array<string | undefined | null>): string {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(part ?? '');
    hash.update('\u0000');
  }
  hash.update('v1');
  return hash.digest('hex');
}

export function readGeminiCache<T>(key: string, now = Date.now()): T | null {
  const hit = store.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= now) {
    store.delete(key);
    return null;
  }
  return hit.value as T;
}

export function writeGeminiCache<T>(key: string, value: T, ttlMs = DEFAULT_TTL_MS, now = Date.now()): void {
  if (!store.has(key) && store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }
  store.set(key, { value, expiresAt: now + ttlMs });
}

export function clearGeminiCache(): void {
  store.clear();
}

export function isRetryableGeminiError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b429\b|RESOURCE_EXHAUSTED|quota exceeded/i.test(message);
}

export async function retryOnceOnQuota<T>(run: () => Promise<T>, delayMs = 1200): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isRetryableGeminiError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return run();
  }
}
