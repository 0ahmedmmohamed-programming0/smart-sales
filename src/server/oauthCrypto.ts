import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

export const GMAIL_OAUTH_STATE_COOKIE = 'smartsales_gmail_oauth_nonce';
export const GMAIL_OAUTH_CALLBACK_PATH = '/api/integrations/gmail/oauth/callback';
export const OAUTH_PENDING_STATES_COLLECTION = 'oauthPendingStates';

export interface PendingGmailOAuthState {
  nonceHash: string;
  companyId: string;
  uid: string;
  fullName: string;
  actorRole: 'company_admin' | 'sales_manager' | 'sales_rep' | 'super_admin';
  expiresAt: number;
}

/**
 * Where pending OAuth states live between the authorize redirect and the
 * callback. It must survive a process restart and be visible to every instance
 * of the server: a callback is frequently served by a different instance (or a
 * cold-started container) than the one that issued the state.
 */
export interface PendingOAuthStateStore {
  put(state: string, entry: PendingGmailOAuthState): Promise<void>;
  take(state: string): Promise<PendingGmailOAuthState | null>;
  delete(state: string): Promise<void>;
}

const globalOAuthStore = globalThis as typeof globalThis & {
  __smartSalesGmailOAuthStates?: Map<string, PendingGmailOAuthState>;
};

const pendingStates = (globalOAuthStore.__smartSalesGmailOAuthStates ??= new Map());

function pruneExpired(now: number): void {
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function isProductionOAuthRuntime(isProductionOverride?: boolean): boolean {
  if (typeof isProductionOverride === 'boolean') return isProductionOverride;
  return (
    process.env['NODE_ENV'] === 'production' ||
    process.env['npm_lifecycle_event'] === 'start'
  );
}

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

export function resolveAppBaseUrl(
  override?: string,
  opts?: { isProduction?: boolean }
): string {
  const isProd = isProductionOAuthRuntime(opts?.isProduction);
  const raw = (override ?? process.env['APP_URL'] ?? '').trim();
  const candidates = raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && p !== 'MY_APP_URL');

  const first = candidates[0] ?? '';
  if (!first) {
    if (isProd) {
      throw new Error(
        'APP_URL_NOT_CONFIGURED: APP_URL must be configured as an HTTPS origin in production.'
      );
    }
    return 'http://localhost:3000';
  }

  let parsed: URL;
  try {
    parsed = new URL(first);
  } catch {
    throw new Error('APP_URL_INVALID: APP_URL must be a valid URL origin.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('APP_URL_INVALID: APP_URL must use https or http.');
  }

  if (isProd && (parsed.protocol !== 'https:' || isLocalhostHostname(parsed.hostname))) {
    throw new Error(
      'APP_URL_INVALID_FOR_PRODUCTION: APP_URL must be a non-localhost HTTPS origin in production.'
    );
  }

  return parsed.origin;
}

export function getAppBaseUrl(
  override?: string,
  opts?: { isProduction?: boolean }
): string {
  return resolveAppBaseUrl(override, opts);
}

export function getGmailRedirectUri(
  appUrlOverride?: string,
  opts?: { isProduction?: boolean }
): string {
  return `${resolveAppBaseUrl(appUrlOverride, opts)}${GMAIL_OAUTH_CALLBACK_PATH}`;
}

/* ------------------------------------------------------------------------- */
/* Pending-state stores                                                      */
/* ------------------------------------------------------------------------- */

class InMemoryPendingOAuthStateStore implements PendingOAuthStateStore {
  async put(state: string, entry: PendingGmailOAuthState): Promise<void> {
    const now = Date.now();
    pruneExpired(now);
    pendingStates.set(state, entry);
  }

  async take(state: string): Promise<PendingGmailOAuthState | null> {
    const entry = pendingStates.get(state);
    if (!entry) return null;
    pendingStates.delete(state);
    return entry;
  }

  async delete(state: string): Promise<void> {
    pendingStates.delete(state);
  }
}

export interface OAuthStateFirestoreDocLike {
  get(): Promise<{
    exists: boolean;
    data(): Record<string, unknown> | undefined;
  }>;
  set(data: Record<string, unknown>): Promise<unknown>;
  delete?(): Promise<unknown>;
}

export interface OAuthStateFirestoreLike {
  doc(path: string): OAuthStateFirestoreDocLike;
}

function toPendingState(
  data: Record<string, unknown> | undefined
): PendingGmailOAuthState | null {
  if (!data) return null;
  const nonceHash = typeof data['nonceHash'] === 'string' ? data['nonceHash'] : '';
  const companyId = typeof data['companyId'] === 'string' ? data['companyId'] : '';
  const uid = typeof data['uid'] === 'string' ? data['uid'] : '';
  const fullName = typeof data['fullName'] === 'string' ? data['fullName'] : '';
  const actorRole = data['actorRole'];
  const expiresAt = typeof data['expiresAt'] === 'number' ? data['expiresAt'] : 0;
  if (!nonceHash || !companyId || !uid || !expiresAt) return null;
  const allowedRoles: Array<PendingGmailOAuthState['actorRole']> = [
    'company_admin',
    'sales_manager',
    'sales_rep',
    'super_admin',
  ];
  const role = allowedRoles.includes(actorRole as PendingGmailOAuthState['actorRole'])
    ? (actorRole as PendingGmailOAuthState['actorRole'])
    : 'company_admin';
  return { nonceHash, companyId, uid, fullName, actorRole: role, expiresAt };
}

/**
 * Durable pending-state store. Firestore rules deny every path that is not
 * explicitly opened, so this collection is reachable only through the Admin
 * SDK; the document id is the high-entropy state value and is never exposed to
 * a client.
 */
export class FirestorePendingOAuthStateStore implements PendingOAuthStateStore {
  private readonly db: OAuthStateFirestoreLike;
  private readonly collectionName: string;

  constructor(db: OAuthStateFirestoreLike, collectionName = OAUTH_PENDING_STATES_COLLECTION) {
    this.db = db;
    this.collectionName = collectionName;
  }

  private ref(state: string): OAuthStateFirestoreDocLike {
    return this.db.doc(`${this.collectionName}/${state}`);
  }

  async put(state: string, entry: PendingGmailOAuthState): Promise<void> {
    try {
      await this.ref(state).set({
        nonceHash: entry.nonceHash,
        companyId: entry.companyId,
        uid: entry.uid,
        fullName: entry.fullName,
        actorRole: entry.actorRole,
        expiresAt: entry.expiresAt,
        createdAt: Date.now(),
      });
    } catch (err) {
      // A durable store that refuses the write (missing Admin SDK permissions,
      // a paused database) must not break the sign-in flow: fall back to this
      // process's memory so a single-instance deployment still works, and log
      // the reason so the misconfiguration is visible.
      console.error(
        `[OAuthStateStore] durable put failed, falling back to in-memory state store: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      await inMemoryStore.put(state, entry);
    }
  }

  async take(state: string): Promise<PendingGmailOAuthState | null> {
    const ref = this.ref(state);
    let snap: { exists: boolean; data(): Record<string, unknown> | undefined };
    try {
      snap = await ref.get();
    } catch (err) {
      console.error(
        `[OAuthStateStore] durable read failed, falling back to in-memory state store: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return inMemoryStore.take(state);
    }
    if (!snap.exists) {
      // The write may have fallen back to memory; check there before failing.
      return inMemoryStore.take(state);
    }
    // Capture the payload before deleting: the snapshot is what we validate.
    const data = snap.data();
    // Single-use: delete before validating so a replayed callback cannot read
    // the same state twice.
    try {
      await ref.delete?.();
    } catch {
      // A delete failure must not turn a valid callback into a 500; the entry
      // still expires on its own TTL.
    }
    return toPendingState(data);
  }

  async delete(state: string): Promise<void> {
    try {
      await this.ref(state).delete?.();
    } catch {
      // Best effort: the entry expires on its own.
    }
    await inMemoryStore.delete(state);
  }
}

const inMemoryStore = new InMemoryPendingOAuthStateStore();
let activeStore: PendingOAuthStateStore = inMemoryStore;

export function setGmailOAuthStateStore(store: PendingOAuthStateStore | null): void {
  activeStore = store ?? inMemoryStore;
}

export function getGmailOAuthStateStore(): PendingOAuthStateStore {
  return activeStore;
}

function buildStateEntry(params: {
  companyId: string;
  uid: string;
  fullName: string;
  actorRole?: PendingGmailOAuthState['actorRole'];
  nowMs?: number;
}): { state: string; nonce: string; entry: PendingGmailOAuthState } {
  const now = params.nowMs ?? Date.now();
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  return {
    state,
    nonce,
    entry: {
      nonceHash: sha256Hex(nonce),
      companyId: params.companyId,
      uid: params.uid,
      fullName: params.fullName,
      actorRole: params.actorRole ?? 'company_admin',
      expiresAt: now + STATE_TTL_MS,
    },
  };
}

function verifyConsumedState(
  entry: PendingGmailOAuthState | null,
  params: { incomingState: string | undefined; cookieNonce: string | undefined; nowMs?: number }
): PendingGmailOAuthState | null {
  if (!entry) return null;
  if (!params.incomingState || !params.cookieNonce) return null;
  const now = params.nowMs ?? Date.now();
  if (entry.expiresAt <= now) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(params.cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return null;
  }
  return entry;
}

/**
 * Synchronous in-memory helpers. Kept for tests and for callers that run in a
 * single process; the HTTP router uses the async variants below so the state
 * survives restarts and multiple instances.
 */
export function createGmailOAuthState(params: {
  companyId: string;
  uid: string;
  fullName: string;
  actorRole?: PendingGmailOAuthState['actorRole'];
  nowMs?: number;
}): { state: string; nonce: string } {
  const now = params.nowMs ?? Date.now();
  pruneExpired(now);
  const { state, nonce, entry } = buildStateEntry(params);
  pendingStates.set(state, entry);
  return { state, nonce };
}

export function consumeGmailOAuthState(params: {
  incomingState: string | undefined;
  cookieNonce: string | undefined;
  nowMs?: number;
}): PendingGmailOAuthState | null {
  const { incomingState, cookieNonce } = params;
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState);
  return verifyConsumedState(entry, params);
}

export function invalidateGmailOAuthState(incomingState: string | undefined): void {
  if (!incomingState) return;
  pendingStates.delete(incomingState);
}

/** Async helpers backed by the configured store (Firestore in production). */
export async function createGmailOAuthStateAsync(params: {
  companyId: string;
  uid: string;
  fullName: string;
  actorRole?: PendingGmailOAuthState['actorRole'];
  nowMs?: number;
}): Promise<{ state: string; nonce: string }> {
  const { state, nonce, entry } = buildStateEntry(params);
  await activeStore.put(state, entry);
  return { state, nonce };
}

export async function consumeGmailOAuthStateAsync(params: {
  incomingState: string | undefined;
  cookieNonce: string | undefined;
  nowMs?: number;
}): Promise<PendingGmailOAuthState | null> {
  const { incomingState, cookieNonce } = params;
  if (!incomingState || !cookieNonce) return null;
  const entry = await activeStore.take(incomingState);
  return verifyConsumedState(entry, params);
}

export async function invalidateGmailOAuthStateAsync(
  incomingState: string | undefined
): Promise<void> {
  if (!incomingState) return;
  await activeStore.delete(incomingState);
}

export function sanitizeOAuthErrorMessage(rawMessage: unknown): string {
  const str = String(rawMessage ?? 'Gmail authorization failed.').trim();
  const scrubbed = str
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(ya29\.[A-Za-z0-9\-_]+|1\/\/[A-Za-z0-9\-_]+|GOCSPX-[A-Za-z0-9\-_]+)/g, '[REDACTED]')
    .replace(
      /(client_secret|refresh_token|access_token)\s*[:=]\s*[^\s&"']+/gi,
      '$1=[REDACTED]'
    )
    .replace(/[<>&]/g, '');
  return (scrubbed || 'Gmail authorization failed.').slice(0, 220);
}

export function renderGmailOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string
): string {
  const safeError = success ? undefined : sanitizeOAuthErrorMessage(errorMessage);
  const payload = success
    ? { type: 'GMAIL_OAUTH_SUCCESS' }
    : {
        type: 'GMAIL_OAUTH_ERROR',
        error: safeError || 'Gmail authorization failed.',
      };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const statusText = success
    ? 'Gmail connected successfully. This window will close automatically.'
    : `Gmail authorization failed: ${safeError || 'Unknown error'}`;

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>SmartSales Gmail Authorization</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#0f172a;background:#f8fafc;">
    <div id="oauth-callback-root" data-payload="${encodedPayload}"></div>
    <p>${statusText}</p>
    <script src="/api/integrations/gmail/oauth/callback.js"></script>
  </body>
</html>`;
}

/* ------------------------------------------------------------------------- */
/* Token encryption at rest                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The OAuth token key is a dedicated secret. It deliberately does NOT fall back
 * to AGENT_GOVERNANCE_SECRET: the governance secret also signs HMAC execution
 * grants, so sharing it would let a governance-key rotation silently make every
 * stored Gmail token undecryptable, and a leak of one secret would expose both.
 */
function resolveEncryptionKeyBytes(secretOverride?: string): Buffer {
  const rawSecret =
    secretOverride?.trim() || process.env['OAUTH_TOKEN_ENCRYPTION_KEY']?.trim() || '';

  if (!rawSecret || rawSecret.length < 16) {
    throw new Error(
      'OAUTH_ENCRYPTION_KEY_MISSING: Configure OAUTH_TOKEN_ENCRYPTION_KEY before encrypting OAuth tokens at rest.'
    );
  }
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
}

/**
 * Read-only legacy key. Tokens written before the dedicated key existed were
 * encrypted with AGENT_GOVERNANCE_SECRET; they stay readable so an upgrade does
 * not force every connected user to re-authorize. New writes never use it.
 */
function resolveLegacyEncryptionKeyBytes(): Buffer | null {
  const rawSecret = process.env['AGENT_GOVERNANCE_SECRET']?.trim() || '';
  if (!rawSecret || rawSecret.length < 16) return null;
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
}

function decryptWithKey(ciphertext: string, key: Buffer): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('INVALID_ENCRYPTED_TOKEN_FORMAT');
  }
  const iv = Buffer.from(parts[1], 'base64url');
  const authTag = Buffer.from(parts[2], 'base64url');
  const encrypted = Buffer.from(parts[3], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function encryptOAuthToken(
  plaintext: string,
  secretOverride?: string
): string {
  const key = resolveEncryptionKeyBytes(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptOAuthToken(
  ciphertext: string,
  secretOverride?: string
): string {
  const primaryResult: { ok: true; value: string } | { ok: false; error: unknown } = (() => {
    try {
      return { ok: true as const, value: decryptWithKey(ciphertext, resolveEncryptionKeyBytes(secretOverride)) };
    } catch (err) {
      return { ok: false as const, error: err };
    }
  })();

  if (primaryResult.ok) return primaryResult.value;

  if (!secretOverride) {
    const legacyKey = resolveLegacyEncryptionKeyBytes();
    if (legacyKey) {
      try {
        return decryptWithKey(ciphertext, legacyKey);
      } catch {
        // Fall through and rethrow the primary failure below.
      }
    }
  }

  throw primaryResult.error;
}
