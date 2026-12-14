import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

export const GMAIL_OAUTH_STATE_COOKIE = 'smartsales_gmail_oauth_nonce';
export const GMAIL_OAUTH_CALLBACK_PATH = '/api/integrations/gmail/oauth/callback';

export interface PendingGmailOAuthState {
  nonceHash: string;
  companyId: string;
  uid: string;
  fullName: string;
  actorRole: 'company_admin' | 'sales_manager' | 'sales_rep' | 'super_admin';
  expiresAt: number;
}

const globalOAuthStore = globalThis as typeof globalThis & {
  __smartSalesGmailOAuthStates?: Map<string, PendingGmailOAuthState>;
};

const pendingStates = (globalOAuthStore.__smartSalesGmailOAuthStates ??= new Map());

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

export function createGmailOAuthState(params: {
  companyId: string;
  uid: string;
  fullName: string;
  actorRole?: PendingGmailOAuthState['actorRole'];
  nowMs?: number;
}): { state: string; nonce: string } {
  const now = params.nowMs ?? Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    companyId: params.companyId,
    uid: params.uid,
    fullName: params.fullName,
    actorRole: params.actorRole ?? 'company_admin',
    expiresAt: now + STATE_TTL_MS,
  });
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
  const now = params.nowMs ?? Date.now();
  if (entry.expiresAt <= now) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return null;
  }
  return entry;
}

export function invalidateGmailOAuthState(incomingState: string | undefined): void {
  if (!incomingState) return;
  pendingStates.delete(incomingState);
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

function resolveEncryptionKeyBytes(secretOverride?: string): Buffer {
  const rawSecret =
    secretOverride?.trim() ||
    process.env['OAUTH_TOKEN_ENCRYPTION_KEY']?.trim() ||
    process.env['AGENT_GOVERNANCE_SECRET']?.trim() ||
    '';

  if (!rawSecret || rawSecret.length < 16) {
    throw new Error(
      'OAUTH_ENCRYPTION_KEY_MISSING: Configure OAUTH_TOKEN_ENCRYPTION_KEY (or AGENT_GOVERNANCE_SECRET) before encrypting OAuth tokens at rest.'
    );
  }
  return crypto.createHash('sha256').update(rawSecret, 'utf8').digest();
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
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('INVALID_ENCRYPTED_TOKEN_FORMAT');
  }
  const key = resolveEncryptionKeyBytes(secretOverride);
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
