import { Timestamp } from 'firebase-admin/firestore';
import { sha256Hex } from '../services/agents/hash.ts';
import {
  DEFAULT_FIRESTORE_DATABASE_ID,
  assertValidFirestoreId,
  initializeAdminSdkAppAndFirestore,
  isFirestoreContentionError,
  isFirestoreNotFoundOrPreconditionError,
  isMissingAdcError,
  isPermissionDeniedError,
} from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';

export const RATE_LIMIT_ROOT_COLLECTION = 'platformSecurity';
export const RATE_LIMIT_CONTAINER_DOC = 'rateLimits';
export const RATE_LIMIT_BUCKETS_SUBCOLLECTION = 'buckets';
export const RATE_LIMIT_BUCKETS_PATH = `${RATE_LIMIT_ROOT_COLLECTION}/${RATE_LIMIT_CONTAINER_DOC}/${RATE_LIMIT_BUCKETS_SUBCOLLECTION}`;

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_BUCKET_RETENTION_GRACE_MS = 15 * 60_000;
const CLEANUP_THROTTLE_MS = 5 * 60_000;

const SAFE_LABEL_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function sanitizeScopeOrAction(value: string, label: string): string {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!SAFE_LABEL_RE.test(cleaned)) {
    throw new Error(`INVALID_RATE_LIMIT_${label.toUpperCase()}: Invalid ${label}.`);
  }
  return cleaned;
}

export interface RateLimitCheckInput {
  scope: 'agent_api' | 'platform_api';
  action: string;
  uid: string;
  /**
   * Must ONLY be a server-verified tenant companyId (or omitted/'platform'/'uid_scoped').
   * Never pass untrusted client request parameters or headers.
   */
  verifiedTenantId?: string;
  maxRequests: number;
  windowMs?: number;
  /**
   * Sensitive operations MUST fail closed (default: true) when the durable store is unavailable.
   */
  failClosed?: boolean;
}

export interface RateLimitDecision {
  allowed: boolean;
  unavailable: boolean;
  count: number;
  limit: number;
  remaining: number;
  resetAtMs: number;
  bucketId: string;
  durable: boolean;
  error?: string;
}

export interface RateLimiter {
  isDurable(): boolean;
  checkAndConsume(input: RateLimitCheckInput): Promise<RateLimitDecision>;
  cleanupExpiredBuckets?(opts?: { maxDelete?: number }): Promise<number>;
}

export function buildRateLimitBucketKey(params: {
  scope: string;
  action: string;
  uid: string;
  tenantScope: string;
  windowMs: number;
  windowStartMs: number;
}): {
  bucketId: string;
  actorUidHash: string;
} {
  const safeScope = sanitizeScopeOrAction(params.scope, 'scope');
  const safeAction = sanitizeScopeOrAction(params.action, 'action');
  const safeUid = assertValidFirestoreId(params.uid, 'uid');
  const safeTenant = assertValidFirestoreId(params.tenantScope, 'tenantScope');

  const actorUidHash = sha256Hex(`uid:v1:${safeUid}`).slice(0, 32);
  const canonical = JSON.stringify({
    v: 1,
    scope: safeScope,
    action: safeAction,
    actorUidHash,
    tenantScope: safeTenant,
    windowMs: params.windowMs,
    windowStartMs: params.windowStartMs,
  });

  // 192-bit hex digest prefix -> deterministic, collision-resistant, valid Firestore doc ID
  const bucketId = `rl_${sha256Hex(canonical).slice(0, 48)}`;
  return { bucketId, actorUidHash };
}

export class FirestoreRateLimiter implements RateLimiter {
  private durableFailureLogged = false;
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly nowMs: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly retentionGraceMs: number;
  private readonly autoCleanupEnabled: boolean;
  private readonly dbFactory: () => AdminFirestoreLike;
  private readonly fallbackLimiter: InMemoryRateLimiter;
  private cachedDb: AdminFirestoreLike | null = null;
  private lastCleanupAttemptMs = 0;

  constructor(opts: {
    projectId: string;
    databaseId?: string;
    nowMs?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
    retentionGraceMs?: number;
    autoCleanupEnabled?: boolean;
    firestoreClient?: AdminFirestoreLike;
    dbFactory?: () => AdminFirestoreLike;
  }) {
    this.projectId = opts.projectId.trim();
    this.databaseId = opts.databaseId?.trim() || DEFAULT_FIRESTORE_DATABASE_ID;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.fallbackLimiter = new InMemoryRateLimiter({ nowMs: this.nowMs });
    this.sleepFn =
      opts.sleepFn ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.retentionGraceMs = Math.max(
      60_000,
      opts.retentionGraceMs ?? DEFAULT_BUCKET_RETENTION_GRACE_MS
    );
    this.autoCleanupEnabled = opts.autoCleanupEnabled ?? false;

    if (opts.firestoreClient) {
      this.cachedDb = opts.firestoreClient;
      this.dbFactory = () => opts.firestoreClient!;
    } else if (opts.dbFactory) {
      this.dbFactory = opts.dbFactory;
    } else {
      this.dbFactory = () =>
        initializeAdminSdkAppAndFirestore({
          projectId: this.projectId,
          databaseId: this.databaseId,
        }).db;
    }
  }

  isDurable(): boolean {
    return true;
  }

  getProjectId(): string {
    return this.projectId;
  }

  private getDb(): AdminFirestoreLike {
    if (!this.projectId) {
      throw new Error('FIREBASE_PROJECT_ID is not configured for durable rate limiting.');
    }
    if (!this.cachedDb) {
      this.cachedDb = this.dbFactory();
    }
    return this.cachedDb;
  }

  async checkAndConsume(input: RateLimitCheckInput): Promise<RateLimitDecision> {
    const now = this.nowMs();
    const windowMs = Math.max(1000, input.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS);
    const maxRequests = Math.max(1, Math.floor(input.maxRequests));
    const windowStartMs = Math.floor(now / windowMs) * windowMs;
    const windowEndMs = windowStartMs + windowMs;
    const failClosed = input.failClosed ?? true;

    const tenantScope = input.verifiedTenantId
      ? assertValidFirestoreId(input.verifiedTenantId, 'verifiedTenantId')
      : input.scope === 'platform_api'
        ? 'platform'
        : 'uid_scoped';

    const { bucketId, actorUidHash } = buildRateLimitBucketKey({
      scope: input.scope,
      action: input.action,
      uid: input.uid,
      tenantScope,
      windowMs,
      windowStartMs,
    });

    const bucketPath = `${RATE_LIMIT_BUCKETS_PATH}/${bucketId}`;

    try {
      const db = this.getDb();
      const bucketRef = db.doc(bucketPath);

      const maxContentionRetries = 4;
      let txResult!: RateLimitDecision;
      for (let attempt = 0; attempt <= maxContentionRetries; attempt++) {
        try {
          txResult = await db.runTransaction(async (tx) => {
            const snap = await tx.get(bucketRef);
            const existing = snap.exists ? snap.data() ?? {} : null;

            const storedStartMs = existing ? Number(existing.windowStartMs ?? 0) : 0;
            const storedEndMs = existing ? Number(existing.windowEndMs ?? 0) : 0;
            const isSameActiveWindow =
              existing !== null &&
              storedStartMs === windowStartMs &&
              storedEndMs > now;

            const activeCount = isSameActiveWindow
              ? Math.max(0, Number(existing.count ?? 0))
              : 0;

            if (activeCount >= maxRequests) {
              return {
                allowed: false,
                unavailable: false,
                count: activeCount,
                limit: maxRequests,
                remaining: 0,
                resetAtMs: windowEndMs,
                bucketId,
                durable: true,
              };
            }

            const nextCount = activeCount + 1;
            tx.set(bucketRef, {
              bucketId,
              scope: input.scope,
              action: input.action,
              actorUidHash,
              tenantScope,
              count: nextCount,
              limit: maxRequests,
              windowMs,
              windowStartMs,
              windowEndMs,
              // Native Firestore Timestamp supports Cloud Firestore TTL auto-deletion
              expiresAt: Timestamp.fromMillis(windowEndMs + this.retentionGraceMs),
              updatedAt: Timestamp.fromMillis(now),
            });

            return {
              allowed: true,
              unavailable: false,
              count: nextCount,
              limit: maxRequests,
              remaining: Math.max(0, maxRequests - nextCount),
              resetAtMs: windowEndMs,
              bucketId,
              durable: true,
            };
          });
          break;
        } catch (txErr) {
          if (
            attempt < maxContentionRetries &&
            isFirestoreContentionError(txErr)
          ) {
            const backoffMs = 12 * (attempt + 1) + Math.floor(Math.random() * 15);
            await this.sleepFn(backoffMs);
            continue;
          }
          throw txErr;
        }
      }

      if (
        this.autoCleanupEnabled &&
        now - this.lastCleanupAttemptMs >= CLEANUP_THROTTLE_MS
      ) {
        this.lastCleanupAttemptMs = now;
        void this.cleanupExpiredBuckets({ maxDelete: 25 }).catch(() => {
          // Non-fatal opportunistic cleanup; Firestore TTL remains primary garbage collector
        });
      }

      return txResult;
    } catch (err) {
      const errCode =
        err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
      const rawMessage = err instanceof Error ? err.message : String(err ?? '');
      // Log the full cause once per process so the operator can find it without
      // flooding the log on every request while the durable store is degraded.
      if (!this.durableFailureLogged) {
        this.durableFailureLogged = true;
        console.error(
          `[FirestoreRateLimiter] checkAndConsume failed (projectId=${this.projectId || 'unset'}, databaseId=${this.databaseId}, scope=${input.scope}, action=${input.action}, bucketId=${bucketId}, code=${String(errCode ?? 'none')}): ${rawMessage} — degrading to the in-memory limiter for the rest of this process.`
        );
      }

      let safeError: string;
      if (
        !this.projectId ||
        rawMessage.includes('FIREBASE_PROJECT_ID is not configured')
      ) {
        safeError =
          'Durable rate-limit store unavailable: FIREBASE_PROJECT_ID is not configured.';
      } else if (isMissingAdcError(err)) {
        safeError =
          'Durable rate-limit store unavailable: Admin SDK credentials (ADC) missing.';
      } else if (isPermissionDeniedError(err)) {
        safeError =
          'Durable rate-limit store unavailable: Firestore Admin SDK permission denied (verify service account IAM roles).';
      } else if (isFirestoreNotFoundOrPreconditionError(err)) {
        safeError =
          'Durable rate-limit store unavailable: Cloud Firestore database not found or precondition failed.';
      } else if (isFirestoreContentionError(err)) {
        safeError =
          'Durable rate-limit store is temporarily unavailable due to transaction contention.';
      } else {
        safeError = 'Durable rate-limit store is temporarily unavailable.';
      }

      // A rate limiter must never take a feature down with it. Whatever the
      // durable store does - missing credentials, denied IAM, contention - we
      // degrade to the per-instance in-memory limiter with the same window and
      // limits, and report the degradation instead of refusing the request.
      const fallback = await this.fallbackLimiter.checkAndConsume(input);
      return {
        ...fallback,
        unavailable: true,
        durable: false,
        error: safeError,
      };
    }
  }

  async cleanupExpiredBuckets(opts?: { maxDelete?: number }): Promise<number> {
    const db = this.getDb();
    const maxDelete = Math.min(200, Math.max(1, opts?.maxDelete ?? 50));
    const nowTs = Timestamp.fromMillis(this.nowMs());
    const snap = await db
      .collection(RATE_LIMIT_BUCKETS_PATH)
      .where('expiresAt', '<', nowTs)
      .limit(maxDelete)
      .get();

    if (snap.docs.length === 0) {
      return 0;
    }

    const batch = db.batch();
    let queued = 0;
    for (const d of snap.docs) {
      const ref = db.doc(`${RATE_LIMIT_BUCKETS_PATH}/${d.id}`);
      if (typeof batch.delete === 'function') {
        batch.delete(ref);
        queued += 1;
      } else if (typeof ref.delete === 'function') {
        await ref.delete();
        queued += 1;
      }
    }
    if (queued > 0 && typeof batch.delete === 'function') {
      await batch.commit();
    }
    return queued;
  }
}

interface InMemoryBucketState {
  count: number;
  windowStartMs: number;
  windowEndMs: number;
  expiresAtMs: number;
}

export class InMemoryRateLimiter implements RateLimiter {
  private readonly nowMs: () => number;
  private readonly maxBuckets: number;
  private readonly retentionGraceMs: number;
  private readonly buckets = new Map<string, InMemoryBucketState>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(opts?: {
    nowMs?: () => number;
    maxBuckets?: number;
    retentionGraceMs?: number;
  }) {
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    this.maxBuckets = Math.max(50, opts?.maxBuckets ?? 2000);
    this.retentionGraceMs = Math.max(
      60_000,
      opts?.retentionGraceMs ?? DEFAULT_BUCKET_RETENTION_GRACE_MS
    );
  }

  isDurable(): boolean {
    return false;
  }

  private async withBucketLock<T>(
    bucketId: string,
    fn: () => Promise<T> | T
  ): Promise<T> {
    const prev = this.locks.get(bucketId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((res) => {
      release = res;
    });
    const chained = prev.then(() => current);
    this.locks.set(bucketId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(bucketId) === chained) {
        this.locks.delete(bucketId);
      }
    }
  }

  async checkAndConsume(input: RateLimitCheckInput): Promise<RateLimitDecision> {
    const now = this.nowMs();
    const windowMs = Math.max(1000, input.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS);
    const maxRequests = Math.max(1, Math.floor(input.maxRequests));
    const windowStartMs = Math.floor(now / windowMs) * windowMs;
    const windowEndMs = windowStartMs + windowMs;
    const tenantScope = input.verifiedTenantId
      ? assertValidFirestoreId(input.verifiedTenantId, 'verifiedTenantId')
      : input.scope === 'platform_api'
        ? 'platform'
        : 'uid_scoped';

    const { bucketId } = buildRateLimitBucketKey({
      scope: input.scope,
      action: input.action,
      uid: input.uid,
      tenantScope,
      windowMs,
      windowStartMs,
    });

    return this.withBucketLock(bucketId, () => {
      const existing = this.buckets.get(bucketId);
      const isSameActiveWindow =
        existing !== undefined &&
        existing.windowStartMs === windowStartMs &&
        existing.windowEndMs > now;
      const activeCount = isSameActiveWindow ? existing.count : 0;

      if (activeCount >= maxRequests) {
        return {
          allowed: false,
          unavailable: false,
          count: activeCount,
          limit: maxRequests,
          remaining: 0,
          resetAtMs: windowEndMs,
          bucketId,
          durable: false,
        };
      }

      if (this.buckets.size >= this.maxBuckets) {
        void this.cleanupExpiredBuckets({ maxDelete: 100 });
        if (this.buckets.size >= this.maxBuckets) {
          const oldestKey = this.buckets.keys().next().value;
          if (oldestKey) this.buckets.delete(oldestKey);
        }
      }

      const nextCount = activeCount + 1;
      this.buckets.set(bucketId, {
        count: nextCount,
        windowStartMs,
        windowEndMs,
        expiresAtMs: windowEndMs + this.retentionGraceMs,
      });

      return {
        allowed: true,
        unavailable: false,
        count: nextCount,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - nextCount),
        resetAtMs: windowEndMs,
        bucketId,
        durable: false,
      };
    });
  }

  async cleanupExpiredBuckets(opts?: { maxDelete?: number }): Promise<number> {
    const now = this.nowMs();
    const maxDelete = Math.max(1, opts?.maxDelete ?? 200);
    let deleted = 0;
    for (const [key, state] of this.buckets.entries()) {
      if (state.expiresAtMs <= now) {
        this.buckets.delete(key);
        deleted += 1;
        if (deleted >= maxDelete) break;
      }
    }
    return deleted;
  }
}
