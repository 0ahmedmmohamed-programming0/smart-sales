import crypto from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import type { App } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import type {
  AgentAuditEntry,
  AgentConfigRecord,
  AgentId,
  AgentPolicyChangeEntry,
  AgentSystemHealthReport,
  AgentTaskHistoryPage,
  AgentTaskQueryFilters,
  AgentTaskRecord,
  AgentToolId,
  AutonomyLevel,
} from '../types/agents.ts';
import type { UserRole } from '../types/crm.ts';
import type { CompanyAgentPermissionPolicy } from '../services/agents/agentAuthorization.ts';
import {
  buildDefaultCompanyAgentPermissionPolicy,
  normalizeCompanyAgentPermissionPolicy,
} from '../services/agents/agentAuthorization.ts';
import { AGENT_DEFINITIONS } from '../services/agents/agentCatalog.ts';
import {
  buildDefaultServerConfigs,
  filterAndPaginateTasks,
  markTasksInterruptedForRecovery,
  PROPOSED_FIRESTORE_SUBCOLLECTIONS,
} from './governancePersistence.ts';
import type {
  CompanyGovernanceSnapshot,
  GovernanceCallerContext,
  GovernancePersistenceAdapter,
  GovernancePersistenceDiagnostics,
  ServerApprovalRecord,
  ServerEmergencyStopState,
} from './governancePersistence.ts';

export const INTENDED_FIREBASE_PROJECT_ID = 'smart-6caa7';
export const DEFAULT_FIRESTORE_DATABASE_ID = '(default)';

const VALID_FIRESTORE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function assertValidFirestoreId(value: string, label = 'id'): string {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!VALID_FIRESTORE_ID_RE.test(cleaned)) {
    throw new Error(`INVALID_FIRESTORE_ID: Invalid ${label} format.`);
  }
  return cleaned;
}

export interface AdminDocSnapshotLike {
  exists: boolean;
  id: string;
  data(): Record<string, unknown> | undefined;
}

export interface AdminQuerySnapshotLike {
  docs: AdminDocSnapshotLike[];
}

export interface AdminDocRefLike {
  id: string;
  path: string;
  get(): Promise<AdminDocSnapshotLike>;
  set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<unknown>;
  create(data: Record<string, unknown>): Promise<unknown>;
  delete?(): Promise<unknown>;
}

export interface AdminQueryLike {
  where(
    fieldPath: string,
    opStr: '==' | 'in' | '<' | '<=' | '>' | '>=',
    value: unknown
  ): AdminQueryLike;
  orderBy(fieldPath: string, directionStr?: 'asc' | 'desc'): AdminQueryLike;
  limit(n: number): AdminQueryLike;
  get(): Promise<AdminQuerySnapshotLike>;
}

export interface AdminTransactionLike {
  get(ref: AdminDocRefLike): Promise<AdminDocSnapshotLike>;
  set(
    ref: AdminDocRefLike,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ): unknown;
  create(ref: AdminDocRefLike, data: Record<string, unknown>): unknown;
}

export interface AdminBatchLike {
  set(
    ref: AdminDocRefLike,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ): unknown;
  create(ref: AdminDocRefLike, data: Record<string, unknown>): unknown;
  delete?(ref: AdminDocRefLike): unknown;
  commit(): Promise<unknown>;
}

export interface AdminFirestoreLike {
  doc(documentPath: string): AdminDocRefLike;
  collection(collectionPath: string): AdminQueryLike;
  collectionGroup(collectionId: string): AdminQueryLike;
  runTransaction<T>(fn: (tx: AdminTransactionLike) => Promise<T>): Promise<T>;
  batch(): AdminBatchLike;
}

export async function loadCompanyAgentPermissionPolicyFromFirestore(
  db: AdminFirestoreLike,
  companyId: string,
  nowIso = new Date().toISOString()
): Promise<CompanyAgentPermissionPolicy> {
  const safeCompanyId = assertValidFirestoreId(companyId, 'companyId');
  const snap = await db
    .doc(
      `companies/${safeCompanyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance}/agentPermissions`
    )
    .get();
  if (!snap.exists) {
    return buildDefaultCompanyAgentPermissionPolicy(safeCompanyId, nowIso);
  }
  return normalizeCompanyAgentPermissionPolicy(safeCompanyId, snap.data());
}

export function wrapFirebaseAdminFirestore(fsDb: Firestore): AdminFirestoreLike {
  const wrapQuery = (q: FirebaseFirestore.Query): AdminQueryLike => ({
    where: (field, op, val) => wrapQuery(q.where(field, op, val)),
    orderBy: (field, dir) => wrapQuery(q.orderBy(field, dir)),
    limit: (n) => wrapQuery(q.limit(n)),
    get: async () => {
      const snap = await q.get();
      return {
        docs: snap.docs.map((d) => ({
          exists: d.exists,
          id: d.id,
          data: () => d.data() as Record<string, unknown> | undefined,
        })),
      };
    },
  });

  const wrapDocRef = (
    ref: FirebaseFirestore.DocumentReference
  ): AdminDocRefLike => ({
    id: ref.id,
    path: ref.path,
    get: async () => {
      const snap = await ref.get();
      return {
        exists: snap.exists,
        id: snap.id,
        data: () => snap.data() as Record<string, unknown> | undefined,
      };
    },
    set: (data, options) => (options ? ref.set(data, options) : ref.set(data)),
    create: (data) => ref.create(data),
    delete: () => ref.delete(),
  });

  return {
    doc: (docPath) => wrapDocRef(fsDb.doc(docPath)),
    collection: (colPath) => wrapQuery(fsDb.collection(colPath)),
    collectionGroup: (collectionId) => wrapQuery(fsDb.collectionGroup(collectionId)),
    runTransaction: (fn) =>
      fsDb.runTransaction(async (tx) => {
        const wrappedTx: AdminTransactionLike = {
          get: async (wrappedRef) => {
            const rawRef = fsDb.doc(wrappedRef.path);
            const snap = await tx.get(rawRef);
            return {
              exists: snap.exists,
              id: snap.id,
              data: () => snap.data() as Record<string, unknown> | undefined,
            };
          },
          set: (wrappedRef, data, options) => {
            const rawRef = fsDb.doc(wrappedRef.path);
            if (options) {
              tx.set(rawRef, data, options);
            } else {
              tx.set(rawRef, data);
            }
          },
          create: (wrappedRef, data) => {
            const rawRef = fsDb.doc(wrappedRef.path);
            tx.create(rawRef, data);
          },
        };
        return fn(wrappedTx);
      }),
    batch: () => {
      const b = fsDb.batch();
      return {
        set: (wrappedRef, data, options) => {
          const rawRef = fsDb.doc(wrappedRef.path);
          if (options) {
            b.set(rawRef, data, options);
          } else {
            b.set(rawRef, data);
          }
        },
        create: (wrappedRef, data) => {
          const rawRef = fsDb.doc(wrappedRef.path);
          b.create(rawRef, data);
        },
        delete: (wrappedRef) => {
          const rawRef = fsDb.doc(wrappedRef.path);
          b.delete(rawRef);
        },
        commit: () => b.commit(),
      };
    },
  };
}

export function initializeAdminSdkAppAndFirestore(opts: {
  projectId: string;
  databaseId?: string;
}): { app: App; db: AdminFirestoreLike; appName: string; databaseId: string } {
  const projectId = opts.projectId.trim();
  const databaseId = opts.databaseId?.trim() || DEFAULT_FIRESTORE_DATABASE_ID;
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID is required to initialize Firebase Admin SDK.');
  }

  // Initialize strictly via Application Default Credentials (ADC); never load or embed credential JSON files.
  const appName = `smartsales_gov_${projectId}`;
  const existing = getApps().find((a) => a.name === appName);
  const app = existing ?? initializeApp({ projectId }, appName);

  const fsDb =
    databaseId && databaseId !== DEFAULT_FIRESTORE_DATABASE_ID
      ? getFirestore(app, databaseId)
      : getFirestore(app);

  return {
    app,
    db: wrapFirebaseAdminFirestore(fsDb),
    appName,
    databaseId,
  };
}

export async function probeAdminFirestoreAccess(opts: {
  projectId: string;
  databaseId?: string;
  firestoreClient?: AdminFirestoreLike;
}): Promise<{ ok: boolean; projectId: string; databaseId: string; error?: string }> {
  const projectId = opts.projectId.trim();
  const databaseId = opts.databaseId?.trim() || DEFAULT_FIRESTORE_DATABASE_ID;
  if (!projectId) {
    return {
      ok: false,
      projectId,
      databaseId,
      error: 'FIREBASE_PROJECT_ID is not configured.',
    };
  }
  try {
    const db =
      opts.firestoreClient ??
      initializeAdminSdkAppAndFirestore({ projectId, databaseId }).db;
    await db.collection('companies').limit(1).get();
    return { ok: true, projectId, databaseId };
  } catch (err) {
    return {
      ok: false,
      projectId,
      databaseId,
      error:
        err instanceof Error
          ? err.message
          : 'Unable to query Cloud Firestore via Admin SDK ADC.',
    };
  }
}

function stripUndefinedFields(
  obj: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function isAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : '';
  return (
    code === 6 ||
    code === 'already-exists' ||
    msg.includes('ALREADY_EXISTS') ||
    msg.includes('already exists')
  );
}

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const upper = msg.toUpperCase();
  return (
    code === 7 ||
    code === 'permission-denied' ||
    upper.includes('PERMISSION_DENIED') ||
    msg.includes('Missing or insufficient permissions') ||
    msg.includes('caller does not have permission') ||
    msg.includes('403')
  );
}

export function isFirestoreNotFoundOrPreconditionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const upper = msg.toUpperCase();
  return (
    code === 5 ||
    code === 'not-found' ||
    code === 9 ||
    code === 'failed-precondition' ||
    upper.includes('NOT_FOUND') ||
    upper.includes('FAILED_PRECONDITION')
  );
}

export function isFirestoreContentionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const upper = msg.toUpperCase();
  return (
    code === 10 ||
    code === 'aborted' ||
    upper.includes('ABORTED') ||
    msg.toLowerCase().includes('too much contention')
  );
}

export function isMissingAdcError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const upper = msg.toUpperCase();
  return (
    code === 16 ||
    code === 'unauthenticated' ||
    upper.includes('UNAUTHENTICATED') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('Could not refresh access token') ||
    msg.includes('Error fetching access token') ||
    msg.includes('Unable to detect a Project Id') ||
    msg.includes('ENOTFOUND metadata.google.internal') ||
    msg.includes('MISSING_ADC')
  );
}

export class AdminSdkGovernancePersistenceAdapter
  implements GovernancePersistenceAdapter
{
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly nowMs: () => number;
  private readonly schemaApprovalRequired: boolean;
  private readonly dbFactory: () => AdminFirestoreLike;
  private cachedDb: AdminFirestoreLike | null = null;
  private lastSuccessAt?: string;
  private lastError?: string;
  private connectivity: NonNullable<
    AgentSystemHealthReport['backendFirestoreConnectivity']
  >;
  private recoveredCompanies = new Set<string>();

  constructor(opts: {
    projectId: string;
    databaseId?: string;
    nowMs?: () => number;
    schemaApprovalRequired?: boolean;
    firestoreClient?: AdminFirestoreLike;
    dbFactory?: () => AdminFirestoreLike;
  }) {
    this.projectId = opts.projectId.trim();
    this.databaseId = opts.databaseId?.trim() || DEFAULT_FIRESTORE_DATABASE_ID;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.schemaApprovalRequired = opts.schemaApprovalRequired ?? false;
    this.connectivity = this.schemaApprovalRequired
      ? 'schema_approval_required'
      : 'verified';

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

  getTargetProjectId(): string {
    return this.projectId;
  }

  getTargetDatabaseId(): string {
    return this.databaseId;
  }

  getFirestoreClientOrNull(): AdminFirestoreLike | null {
    if (this.schemaApprovalRequired || !this.projectId) {
      return null;
    }
    if (this.cachedDb) {
      return this.cachedDb;
    }
    try {
      this.cachedDb = this.dbFactory();
      return this.cachedDb;
    } catch {
      return null;
    }
  }

  private getDb(): AdminFirestoreLike {
    if (this.schemaApprovalRequired) {
      throw new Error(
        'SCHEMA_APPROVAL_REQUIRED: Firestore agent governance collections are not yet approved.'
      );
    }
    if (!this.projectId) {
      this.recordFailure('FIREBASE_PROJECT_ID is not configured.');
      throw new Error('FIREBASE_PROJECT_ID is not configured.');
    }
    if (!this.cachedDb) {
      try {
        this.cachedDb = this.dbFactory();
      } catch (err) {
        const msg = isMissingAdcError(err)
          ? 'Application Default Credentials (ADC) are unavailable for Firebase Admin SDK.'
          : err instanceof Error
            ? err.message
            : 'Unable to initialize Firebase Admin SDK.';
        this.recordFailure(msg);
        throw new Error(msg);
      }
    }
    return this.cachedDb;
  }

  private recordSuccess(): void {
    this.lastSuccessAt = new Date(this.nowMs()).toISOString();
    this.lastError = undefined;
    this.connectivity = this.schemaApprovalRequired
      ? 'schema_approval_required'
      : 'verified';
  }

  private recordFailure(message: string): void {
    this.lastError = message;
    this.connectivity = this.schemaApprovalRequired
      ? 'schema_approval_required'
      : 'unavailable';
  }

  private handleError(err: unknown, fallback: string): Error {
    const msg = isMissingAdcError(err)
      ? 'Application Default Credentials (ADC) are unavailable for Firebase Admin SDK.'
      : isPermissionDeniedError(err)
        ? `Firestore Admin SDK permission denied (verify dedicated service account IAM role on "${this.projectId}").`
        : err instanceof Error
          ? err.message
          : fallback;
    this.recordFailure(msg);
    return new Error(msg);
  }

  isDurableVerified(): boolean {
    return (
      !this.schemaApprovalRequired &&
      Boolean(this.projectId) &&
      this.connectivity === 'verified'
    );
  }

  getDiagnostics(): GovernancePersistenceDiagnostics {
    const ok = this.isDurableVerified();
    return {
      persistenceMode: ok
        ? 'firestore_durable_plus_client_cache'
        : 'server_memory_ephemeral_plus_client_cache',
      durableCloudPersistenceAvailable: ok,
      schemaApprovalRequired: this.schemaApprovalRequired,
      backendFirestoreConnectivity: this.schemaApprovalRequired
        ? 'schema_approval_required'
        : this.connectivity,
      emergencyStopStateSource: ok
        ? 'firestore_verified'
        : this.schemaApprovalRequired
          ? 'server_memory_unverified_schema'
          : 'unavailable',
      lastPersistenceSuccessAt: this.lastSuccessAt,
      lastPersistenceError: this.lastError,
    };
  }

  private companyCollectionPath(
    companyId: string,
    sub: (typeof PROPOSED_FIRESTORE_SUBCOLLECTIONS)[keyof typeof PROPOSED_FIRESTORE_SUBCOLLECTIONS]
  ): string {
    const safeCompanyId = assertValidFirestoreId(companyId, 'companyId');
    return `companies/${safeCompanyId}/${sub}`;
  }

  private companyDocPath(
    companyId: string,
    sub: (typeof PROPOSED_FIRESTORE_SUBCOLLECTIONS)[keyof typeof PROPOSED_FIRESTORE_SUBCOLLECTIONS],
    docId: string
  ): string {
    const safeCompanyId = assertValidFirestoreId(companyId, 'companyId');
    const safeDocId = assertValidFirestoreId(docId, 'docId');
    return `companies/${safeCompanyId}/${sub}/${safeDocId}`;
  }

  async getEmergencyStopState(ctx: GovernanceCallerContext): Promise<{
    verified: boolean;
    state: ServerEmergencyStopState;
    error?: string;
  }> {
    try {
      const db = this.getDb();
      const snap = await db
        .doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance,
            'emergencyStop'
          )
        )
        .get();
      this.recordSuccess();
      if (!snap.exists) {
        return {
          verified: true,
          state: { emergencyStop: false, stateVersion: 0 },
        };
      }
      const data = snap.data() ?? {};
      return {
        verified: true,
        state: {
          emergencyStop: Boolean(data.emergencyStop),
          reason: typeof data.reason === 'string' && data.reason ? data.reason : undefined,
          stoppedByUid:
            typeof data.updatedByUid === 'string' ? data.updatedByUid : undefined,
          stoppedByName:
            typeof data.updatedByName === 'string' ? data.updatedByName : undefined,
          stoppedAt:
            typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
          stateVersion: Number(data.stateVersion ?? 1),
        },
      };
    } catch (err) {
      const wrapped = this.handleError(
        err,
        'Firestore Emergency Stop lookup failed.'
      );
      return {
        verified: false,
        state: {
          emergencyStop: true,
          reason:
            'Emergency Stop state could not be verified via Admin SDK; failing closed.',
          stateVersion: -1,
        },
        error: wrapped.message,
      };
    }
  }

  async loadCompanyGovernance(
    ctx: GovernanceCallerContext
  ): Promise<CompanyGovernanceSnapshot> {
    const db = this.getDb();

    if (!this.recoveredCompanies.has(ctx.companyId)) {
      await this.recoverInterruptedTasks(ctx);
      this.recoveredCompanies.add(ctx.companyId);
    }

    const nowIso = new Date(this.nowMs()).toISOString();
    const configs = buildDefaultServerConfigs(ctx.companyId, nowIso);

    try {
      let approvalQuery = db
        .collection(
          this.companyCollectionPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals
          )
        )
        .limit(100);
      if (ctx.role === 'sales_rep') {
        approvalQuery = db
          .collection(
            this.companyCollectionPath(
              ctx.companyId,
              PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals
            )
          )
          .where('requestedByUid', '==', ctx.uid)
          .limit(100);
      }

      let auditQuery = db
        .collection(
          this.companyCollectionPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit
          )
        )
        .orderBy('createdAt', 'desc')
        .limit(80);
      if (ctx.role === 'sales_rep') {
        auditQuery = db
          .collection(
            this.companyCollectionPath(
              ctx.companyId,
              PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit
            )
          )
          .where('actorUid', '==', ctx.uid)
          .orderBy('createdAt', 'desc')
          .limit(80);
      }

      let taskQuery = db
        .collection(
          this.companyCollectionPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks
          )
        )
        .orderBy('createdAt', 'desc')
        .limit(60);
      if (ctx.role === 'sales_rep') {
        taskQuery = db
          .collection(
            this.companyCollectionPath(
              ctx.companyId,
              PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks
            )
          )
          .where('createdByUid', '==', ctx.uid)
          .orderBy('createdAt', 'desc')
          .limit(60);
      }

      const [
        stopRes,
        agentPermissions,
        policySnap,
        policyHistSnap,
        approvalSnap,
        auditSnap,
        taskSnap,
      ] = await Promise.all([
        this.getEmergencyStopState(ctx),
        this.getAgentPermissionPolicy(ctx),
        db
          .collection(
            this.companyCollectionPath(
              ctx.companyId,
              PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicies
            )
          )
          .limit(20)
          .get(),
        db
          .collection(
            this.companyCollectionPath(
              ctx.companyId,
              PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicyHistory
            )
          )
          .orderBy('changedAt', 'desc')
          .limit(30)
          .get(),
        approvalQuery.get(),
        auditQuery.get(),
        taskQuery.get(),
      ]);

      if (!stopRes.verified) {
        throw new Error(
          stopRes.error || 'Emergency Stop state could not be verified.'
        );
      }

      for (const d of policySnap.docs) {
        const obj = d.data() ?? {};
        const agentId = String(obj.agentId ?? '') as AgentId;
        if (AGENT_DEFINITIONS[agentId]) {
          configs[agentId] = {
            companyId: ctx.companyId,
            agentId,
            status: obj.status === 'paused' ? 'paused' : 'active',
            autonomyLevel: Math.min(
              AGENT_DEFINITIONS[agentId].maxAutonomyLevel,
              Math.max(1, Number(obj.autonomyLevel ?? 2))
            ) as AutonomyLevel,
            enabledTools: Array.isArray(obj.enabledTools)
              ? (obj.enabledTools as AgentToolId[])
              : configs[agentId].enabledTools,
            autoExecuteInternalTools: Array.isArray(obj.autoExecuteInternalTools)
              ? (obj.autoExecuteInternalTools as AgentToolId[])
              : [],
            allowPreAuthorizedAssignment: Boolean(obj.allowPreAuthorizedAssignment),
            policyAuthority: 'server_authoritative',
            policyVersion: Number(obj.policyVersion ?? 1),
            updatedByUid: String(obj.updatedByUid ?? 'system'),
            updatedByName: String(obj.updatedByName ?? 'Policy'),
            updatedAt: String(obj.updatedAt ?? nowIso),
          };
        }
      }

      const policyHistory = policyHistSnap.docs.map(
        (d) => (d.data() ?? {}) as unknown as AgentPolicyChangeEntry
      );

      const approvals = new Map<string, ServerApprovalRecord>();
      for (const d of approvalSnap.docs) {
        const rec = this.mapDataToApproval(d.data());
        if (rec) approvals.set(rec.id, rec);
      }

      const tasks = new Map<string, AgentTaskRecord>();
      const taskWriteCounts = new Map<string, number>();
      for (const d of taskSnap.docs) {
        const obj = (d.data() ?? {}) as unknown as AgentTaskRecord;
        if (typeof obj.id === 'string' && obj.id) {
          tasks.set(obj.id, obj);
          taskWriteCounts.set(obj.id, Number(obj.committedWritesCount ?? 0));
        }
      }

      const auditLogs = auditSnap.docs.map(
        (d) => (d.data() ?? {}) as unknown as AgentAuditEntry
      );

      this.recordSuccess();
      return {
        companyId: ctx.companyId,
        configs,
        policyHistory,
        agentPermissions,
        emergencyStopState: stopRes.state,
        approvals,
        taskWriteCounts,
        auditLogs,
        tasks,
      };
    } catch (err) {
      throw this.handleError(err, 'Unable to load company governance via Admin SDK.');
    }
  }

  async getAgentPermissionPolicy(
    ctx: GovernanceCallerContext
  ): Promise<CompanyAgentPermissionPolicy> {
    try {
      const db = this.getDb();
      const policy = await loadCompanyAgentPermissionPolicyFromFirestore(
        db,
        ctx.companyId,
        new Date(this.nowMs()).toISOString()
      );
      this.recordSuccess();
      return policy;
    } catch (err) {
      throw this.handleError(
        err,
        'Unable to load company agent permission policy via Admin SDK.'
      );
    }
  }

  async saveAgentPermissionPolicy(
    ctx: GovernanceCallerContext,
    policy: CompanyAgentPermissionPolicy,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    try {
      const db = this.getDb();
      const batch = db.batch();
      batch.set(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance,
            'agentPermissions'
          )
        ),
        stripUndefinedFields({ ...policy })
      );
      batch.create(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
            auditEntry.id
          )
        ),
        stripUndefinedFields({ ...auditEntry })
      );
      await batch.commit();
      this.recordSuccess();
    } catch (err) {
      throw this.handleError(
        err,
        'Unable to persist company agent permission policy via Admin SDK.'
      );
    }
  }

  private mapDataToApproval(
    obj: Record<string, unknown> | undefined
  ): ServerApprovalRecord | null {
    if (!obj || typeof obj.id !== 'string' || typeof obj.payloadJson !== 'string') {
      return null;
    }
    return {
      id: obj.id,
      companyId: String(obj.companyId ?? ''),
      taskId: String(obj.taskId ?? ''),
      agentId: String(obj.agentId ?? 'sales_manager') as AgentId,
      agentName: String(obj.agentName ?? ''),
      actionKind: String(
        obj.actionKind ?? 'create_internal_note'
      ) as ServerApprovalRecord['actionKind'],
      leadId: String(obj.leadId ?? ''),
      targetAssigneeUid:
        typeof obj.targetAssigneeUid === 'string' && obj.targetAssigneeUid
          ? obj.targetAssigneeUid
          : undefined,
      payloadJson: obj.payloadJson,
      payloadHash: String(obj.payloadHash ?? ''),
      status: String(obj.status ?? 'pending') as ServerApprovalRecord['status'],
      requestedByUid: String(obj.requestedByUid ?? ''),
      requestedByName: String(obj.requestedByName ?? ''),
      createdAtMs: Number(obj.createdAtMs ?? 0),
      expiresAtMs: Number(obj.expiresAtMs ?? 0),
      reviewedByUid:
        typeof obj.reviewedByUid === 'string' && obj.reviewedByUid
          ? obj.reviewedByUid
          : undefined,
      reviewedByName:
        typeof obj.reviewedByName === 'string' && obj.reviewedByName
          ? obj.reviewedByName
          : undefined,
      reviewedAt:
        typeof obj.reviewedAt === 'string' && obj.reviewedAt
          ? obj.reviewedAt
          : undefined,
      revokedByUid:
        typeof obj.revokedByUid === 'string' && obj.revokedByUid
          ? obj.revokedByUid
          : undefined,
      revokedAt:
        typeof obj.revokedAt === 'string' && obj.revokedAt
          ? obj.revokedAt
          : undefined,
      executionAttempts: Number(obj.executionAttempts ?? 0),
      committedWriteId:
        typeof obj.committedWriteId === 'string' && obj.committedWriteId
          ? obj.committedWriteId
          : undefined,
      executionResult:
        typeof obj.executionResult === 'string' && obj.executionResult
          ? obj.executionResult
          : undefined,
      error: typeof obj.error === 'string' && obj.error ? obj.error : undefined,
      updatedAt: String(obj.updatedAt ?? ''),
      inFlight: false,
    };
  }

  async saveAgentPolicy(
    ctx: GovernanceCallerContext,
    config: AgentConfigRecord,
    changeEntry: AgentPolicyChangeEntry,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    try {
      const db = this.getDb();
      const batch = db.batch();
      batch.set(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicies,
            config.agentId
          )
        ),
        stripUndefinedFields({
          ...config,
          id: config.agentId,
          policyVersion: config.policyVersion ?? 1,
        })
      );
      batch.create(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicyHistory,
            changeEntry.id
          )
        ),
        stripUndefinedFields({ ...changeEntry })
      );
      batch.create(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
            auditEntry.id
          )
        ),
        stripUndefinedFields({ ...auditEntry })
      );
      await batch.commit();
      this.recordSuccess();
    } catch (err) {
      throw this.handleError(err, 'Failed to persist agent policy via Admin SDK.');
    }
  }

  async saveEmergencyStopState(
    ctx: GovernanceCallerContext,
    state: ServerEmergencyStopState,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    try {
      const db = this.getDb();
      const batch = db.batch();
      batch.set(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance,
            'emergencyStop'
          )
        ),
        stripUndefinedFields({
          id: 'emergencyStop',
          companyId: ctx.companyId,
          emergencyStop: state.emergencyStop,
          reason: state.reason ?? '',
          updatedByUid: state.stoppedByUid ?? ctx.uid,
          updatedByName: state.stoppedByName ?? ctx.fullName,
          updatedAt: state.stoppedAt ?? new Date(this.nowMs()).toISOString(),
          stateVersion: state.stateVersion,
        })
      );
      batch.create(
        db.doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
            auditEntry.id
          )
        ),
        stripUndefinedFields({ ...auditEntry })
      );
      await batch.commit();
      this.recordSuccess();
    } catch (err) {
      throw this.handleError(
        err,
        'Failed to persist Emergency Stop state via Admin SDK.'
      );
    }
  }

  async registerApproval(
    ctx: GovernanceCallerContext,
    record: ServerApprovalRecord,
    auditEntry: AgentAuditEntry
  ): Promise<{
    created: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    try {
      const db = this.getDb();
      const apprRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals,
          record.id
        )
      );
      const auditRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
          auditEntry.id
        )
      );
      const { inFlight: _omit, firestoreUpdateTime: _omitTime, ...serializable } =
        record;

      const batch = db.batch();
      batch.create(apprRef, stripUndefinedFields(serializable));
      batch.create(auditRef, stripUndefinedFields({ ...auditEntry }));
      await batch.commit();
      this.recordSuccess();
      return { created: true };
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        return {
          created: false,
          errorCode: 'APPROVAL_REPLAY',
          error: 'Approval ID already exists in Firestore.',
        };
      }
      if (isPermissionDeniedError(err)) {
        const wrapped = this.handleError(
          err,
          'Permission denied during approval registration.'
        );
        return {
          created: false,
          errorCode: 'PERMISSION_DENIED',
          error: wrapped.message,
        };
      }
      const wrapped = this.handleError(
        err,
        'Firestore Admin SDK approval registration failed.'
      );
      return {
        created: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: wrapped.message,
      };
    }
  }

  async getApproval(
    ctx: GovernanceCallerContext,
    approvalId: string
  ): Promise<ServerApprovalRecord | null> {
    try {
      const db = this.getDb();
      const snap = await db
        .doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals,
            approvalId
          )
        )
        .get();
      this.recordSuccess();
      if (!snap.exists) return null;
      return this.mapDataToApproval(snap.data());
    } catch (err) {
      this.handleError(err, 'Unable to read approval from Firestore.');
      return null;
    }
  }

  async commitApprovalDecision(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      nextRecord: ServerApprovalRecord;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{
    committed: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    try {
      const db = this.getDb();
      const apprRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals,
          params.approvalId
        )
      );
      const auditRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
          params.auditEntry.id
        )
      );

      const { inFlight: _omit, firestoreUpdateTime: _omitTime, ...serializable } =
        params.nextRecord;

      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(apprRef);
        if (!snap.exists) {
          return {
            committed: false,
            errorCode: 'APPROVAL_REPLAY' as const,
            error: 'Approval record was not found in Firestore.',
          };
        }
        const current = snap.data() ?? {};
        if (current.companyId !== ctx.companyId) {
          return {
            committed: false,
            errorCode: 'PERMISSION_DENIED' as const,
            error: 'Cross-company approval modification blocked.',
          };
        }
        if (current.status !== 'pending') {
          return {
            committed: false,
            errorCode: 'APPROVAL_REPLAY' as const,
            error: `Concurrent or duplicate approval blocked (current status: ${String(
              current.status
            )}).`,
          };
        }

        tx.set(apprRef, stripUndefinedFields(serializable));
        tx.create(auditRef, stripUndefinedFields({ ...params.auditEntry }));
        return { committed: true };
      });

      this.recordSuccess();
      return result;
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        const wrapped = this.handleError(err, 'Permission denied.');
        return {
          committed: false,
          errorCode: 'PERMISSION_DENIED',
          error: wrapped.message,
        };
      }
      const wrapped = this.handleError(
        err,
        'Transactional approval transition failed.'
      );
      return {
        committed: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: wrapped.message,
      };
    }
  }

  async updateApprovalOutcome(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      outcome: 'executed' | 'failed';
      committedWriteId?: string;
      error?: string;
      updatedAt: string;
    }
  ): Promise<{
    updated: boolean;
    errorCode?:
      | 'NOT_FOUND'
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    try {
      const db = this.getDb();
      const apprRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals,
          params.approvalId
        )
      );
      const outcomeAuditId = `srv_aud_${this.nowMs()}_${crypto
        .randomBytes(3)
        .toString('hex')}`;
      const auditRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
          outcomeAuditId
        )
      );

      const res = await db.runTransaction(async (tx) => {
        const snap = await tx.get(apprRef);
        if (!snap.exists) {
          return {
            updated: false,
            errorCode: 'NOT_FOUND' as const,
            error: 'Approval record not found.',
          };
        }
        const data = snap.data() ?? {};
        if (data.companyId !== ctx.companyId) {
          return {
            updated: false,
            errorCode: 'PERMISSION_DENIED' as const,
            error: 'Cross-company outcome modification denied.',
          };
        }
        if (data.status !== 'consumed') {
          return {
            updated: false,
            errorCode: 'APPROVAL_REPLAY' as const,
            error: `Cannot record execution outcome for approval in status "${String(
              data.status
            )}".`,
          };
        }
        const prevResult = String(data.executionResult ?? '');
        if (
          Boolean(data.committedWriteId) ||
          prevResult.startsWith('Committed CRM write') ||
          prevResult.startsWith('CRM write failed')
        ) {
          return {
            updated: false,
            errorCode: 'APPROVAL_REPLAY' as const,
            error: 'Approval execution outcome has already been finalized.',
          };
        }

        const nextExecutionResult =
          params.outcome === 'executed'
            ? `Committed CRM write (${params.committedWriteId || 'verified'}).`
            : `CRM write failed: ${params.error || 'unknown error'}`;

        tx.set(
          apprRef,
          stripUndefinedFields({
            ...data,
            committedWriteId: params.committedWriteId ?? data.committedWriteId,
            executionResult: nextExecutionResult,
            error: params.error ?? '',
            updatedAt: params.updatedAt,
          }),
          { merge: true }
        );

        tx.create(
          auditRef,
          stripUndefinedFields({
            id: outcomeAuditId,
            companyId: ctx.companyId,
            correlationId: ctx.correlationId,
            taskId: String(data.taskId ?? ''),
            agentId: String(data.agentId ?? 'sales_manager'),
            toolName: String(data.actionKind ?? 'create_internal_note'),
            actionClassification: 'governance',
            approvalId: params.approvalId,
            executionResult: params.outcome,
            action: 'approval_approved',
            details: `Recorded approval outcome (${params.outcome}) for "${params.approvalId}".`,
            actorUid: ctx.uid,
            actorName: ctx.fullName,
            actorRole: ctx.role,
            createdAt: params.updatedAt,
            origin: 'server_security_audit',
          })
        );

        return { updated: true };
      });

      this.recordSuccess();
      return res;
    } catch (err) {
      const wrapped = this.handleError(
        err,
        'Unable to record approval outcome via Admin SDK.'
      );
      return {
        updated: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: wrapped.message,
      };
    }
  }

  async consumeAutonomousWriteQuota(
    ctx: GovernanceCallerContext,
    params: {
      taskId: string;
      maxWrites: number;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{ allowed: boolean; count: number; error?: string }> {
    try {
      const db = this.getDb();
      const taskRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks,
          params.taskId
        )
      );
      const auditRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
          params.auditEntry.id
        )
      );

      // Durable transactional quota counter on governance task document (never mutates CRM lead docs)
      const outcome = await db.runTransaction(async (tx) => {
        const taskSnap = await tx.get(taskRef);
        const existingData = taskSnap.exists ? taskSnap.data() ?? {} : {};
        if (existingData.companyId && existingData.companyId !== ctx.companyId) {
          return {
            allowed: false,
            count: 0,
            error: 'Cross-company task quota counter mismatch.',
          };
        }

        const currentCount = Number(
          existingData.committedWritesCount ??
            existingData.autonomousWriteCount ??
            0
        );
        if (currentCount >= params.maxWrites) {
          return {
            allowed: false,
            count: currentCount,
            error: `Task autonomous write cap (${params.maxWrites}) reached.`,
          };
        }

        const nextCount = currentCount + 1;
        const nowIso = new Date(this.nowMs()).toISOString();

        tx.set(
          taskRef,
          stripUndefinedFields({
            id: params.taskId,
            companyId: ctx.companyId,
            assignedAgentId:
              existingData.assignedAgentId ??
              params.auditEntry.agentId ??
              'follow_up',
            createdByUid: existingData.createdByUid ?? ctx.uid,
            createdByName: existingData.createdByName ?? ctx.fullName,
            createdByRole: existingData.createdByRole ?? ctx.role,
            createdAt: existingData.createdAt ?? nowIso,
            startedAt: existingData.startedAt ?? nowIso,
            status: existingData.status ?? 'running',
            autonomousWriteCount: nextCount,
            committedWritesCount: nextCount,
            updatedAt: nowIso,
          }),
          { merge: true }
        );
        tx.create(auditRef, stripUndefinedFields({ ...params.auditEntry }));
        return { allowed: true, count: nextCount };
      });

      this.recordSuccess();
      return outcome;
    } catch (err) {
      const wrapped = this.handleError(
        err,
        'Unable to enforce durable autonomous write quota.'
      );
      return {
        allowed: false,
        count: 0,
        error: wrapped.message,
      };
    }
  }

  async appendAuditEntry(
    ctx: GovernanceCallerContext,
    entry: AgentAuditEntry
  ): Promise<void> {
    try {
      const db = this.getDb();
      await db
        .doc(
          this.companyDocPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
            entry.id
          )
        )
        .create(stripUndefinedFields({ ...entry }));
      this.recordSuccess();
    } catch (err) {
      throw this.handleError(err, 'Failed to persist audit entry via Admin SDK.');
    }
  }

  async saveTaskRecord(
    ctx: GovernanceCallerContext,
    task: AgentTaskRecord
  ): Promise<void> {
    try {
      const db = this.getDb();
      const taskRef = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks,
          task.id
        )
      );
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(taskRef);
        const existing = snap.exists ? snap.data() ?? {} : {};
        const serverAutoWrites = Number(
          existing.autonomousWriteCount ?? existing.committedWritesCount ?? 0
        );
        const mergedCommittedWrites = Math.max(
          serverAutoWrites,
          Number(task.committedWritesCount ?? 0)
        );
        tx.set(
          taskRef,
          stripUndefinedFields({
            ...task,
            committedWritesCount: mergedCommittedWrites,
            autonomousWriteCount: serverAutoWrites,
            updatedAt: task.updatedAt || new Date(this.nowMs()).toISOString(),
          }),
          { merge: true }
        );
      });
      this.recordSuccess();
    } catch (err) {
      throw this.handleError(err, 'Failed to persist task record via Admin SDK.');
    }
  }

  async listTasks(
    ctx: GovernanceCallerContext,
    filters: AgentTaskQueryFilters
  ): Promise<AgentTaskHistoryPage> {
    try {
      const db = this.getDb();
      const isManagerOrAdmin =
        ctx.role === 'super_admin' ||
        ctx.role === 'company_admin' ||
        ctx.role === 'sales_manager';

      let q = db.collection(
        this.companyCollectionPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks
        )
      );
      if (!isManagerOrAdmin) {
        q = q.where('createdByUid', '==', ctx.uid);
      }
      if (filters.agentId) {
        q = q.where('assignedAgentId', '==', filters.agentId);
      }
      if (filters.status) {
        q = q.where('status', '==', filters.status);
      }

      const snap = await q.orderBy('createdAt', 'desc').limit(120).get();
      this.recordSuccess();
      const items = snap.docs
        .map((d) => (d.data() ?? {}) as unknown as AgentTaskRecord)
        .filter((t) => Boolean(t && t.id));

      return filterAndPaginateTasks({
        tasks: items,
        role: ctx.role,
        viewerUid: ctx.uid,
        filters,
        persistenceSource: 'firestore_durable',
      });
    } catch (err) {
      throw this.handleError(err, 'Unable to query task history via Admin SDK.');
    }
  }

  async recoverInterruptedTasks(
    ctx: GovernanceCallerContext
  ): Promise<{ recoveredCount: number; recoveredTaskIds: string[] }> {
    try {
      const db = this.getDb();
      const isManagerOrAdmin =
        ctx.role === 'super_admin' ||
        ctx.role === 'company_admin' ||
        ctx.role === 'sales_manager';

      let q = db
        .collection(
          this.companyCollectionPath(
            ctx.companyId,
            PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks
          )
        )
        .where('status', 'in', ['running', 'pending']);
      if (!isManagerOrAdmin) {
        q = q.where('createdByUid', '==', ctx.uid);
      }

      const snap = await q.limit(50).get();
      const openTasks = snap.docs
        .map((d) => (d.data() ?? {}) as unknown as AgentTaskRecord)
        .filter((t) => Boolean(t && t.id));

      const nowIso = new Date(this.nowMs()).toISOString();
      const { updated, recoveredTaskIds } = markTasksInterruptedForRecovery({
        tasks: openTasks,
        nowIso,
      });

      if (updated.length > 0) {
        const batch = db.batch();
        for (const t of updated) {
          const recoveryAuditId = `srv_aud_${this.nowMs()}_${crypto
            .randomBytes(3)
            .toString('hex')}`;
          batch.set(
            db.doc(
              this.companyDocPath(
                ctx.companyId,
                PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks,
                t.id
              )
            ),
            stripUndefinedFields({ ...t }),
            { merge: true }
          );
          batch.create(
            db.doc(
              this.companyDocPath(
                ctx.companyId,
                PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
                recoveryAuditId
              )
            ),
            stripUndefinedFields({
              id: recoveryAuditId,
              companyId: ctx.companyId,
              correlationId: ctx.correlationId,
              taskId: t.id,
              agentId: t.assignedAgentId,
              actionClassification: 'governance',
              action: 'task_interrupted',
              details: `Recovered incomplete task "${t.id}" as interrupted via Admin SDK; CRM writes were not auto-replayed.`,
              actorUid: 'system_recovery',
              actorName: 'Agent Recovery Monitor',
              actorRole: 'super_admin' as UserRole,
              createdAt: nowIso,
              origin: 'server_security_audit',
            })
          );
        }
        await batch.commit();
      }

      this.recordSuccess();
      return { recoveredCount: updated.length, recoveredTaskIds };
    } catch (err) {
      throw this.handleError(
        err,
        'Unable to recover interrupted tasks via Admin SDK.'
      );
    }
  }

  async consumeExecutionGrant(
    ctx: GovernanceCallerContext,
    params: {
      jti: string;
      approvalId?: string;
      expiresAtMs: number;
    }
  ): Promise<{
    consumed: boolean;
    errorCode?: 'APPROVAL_REPLAY' | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    try {
      const jti = assertValidFirestoreId(params.jti, 'jti');
      const db = this.getDb();
      const ref = db.doc(
        this.companyDocPath(
          ctx.companyId,
          PROPOSED_FIRESTORE_SUBCOLLECTIONS.consumedExecutionGrants,
          jti
        )
      );

      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) {
          throw new Error('ALREADY_EXISTS: Execution grant has already been consumed.');
        }
        tx.create(
          ref,
          stripUndefinedFields({
            jti,
            companyId: ctx.companyId,
            uid: ctx.uid,
            approvalId: params.approvalId ?? '',
            consumedAt: new Date(this.nowMs()).toISOString(),
            expiresAt: new Date(params.expiresAtMs).toISOString(),
          })
        );
      });

      this.recordSuccess();
      return { consumed: true };
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        return {
          consumed: false,
          errorCode: 'APPROVAL_REPLAY',
          error: 'Execution grant has already been consumed.',
        };
      }
      const wrapped = this.handleError(
        err,
        'Unable to verify single-use execution grant replay protection via Admin SDK.'
      );
      return {
        consumed: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: wrapped.message,
      };
    }
  }
}
