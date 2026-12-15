import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import type { UserRole } from '../types/crm.ts';
import {
  DEFAULT_FIRESTORE_DATABASE_ID,
  assertValidFirestoreId,
  initializeAdminSdkAppAndFirestore,
  isMissingAdcError,
} from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  ALL_DELEGATED_RESOURCE_CATEGORIES,
  evaluateGrantAuthorization,
  isValidDelegationFirestoreId,
  normalizeOperationsForScope,
  sanitizeDelegationText,
  validateAndBuildGrantData,
} from './platformDelegation.ts';
import type {
  CreateDelegationInput,
  DelegatedOperation,
  DelegatedResourceCategory,
  DelegationAccessAuditEntry,
  DelegationAuthorizationResult,
  DelegationPermissionScope,
  DelegationStatus,
  PlatformCompanyMetadata,
  PlatformDelegationStore,
  TenantDelegationGrant,
} from './platformDelegation.ts';

export const DELEGATION_SUBCOLLECTIONS = {
  platformDelegations: 'platformDelegations',
  platformDelegationAudit: 'platformDelegationAudit',
  platformSubscriptions: 'platformSubscriptions',
} as const;

export function toFirestoreTimestamp(msOrIso: number | string): Timestamp {
  const ms =
    typeof msOrIso === 'number' ? msOrIso : Date.parse(String(msOrIso));
  if (!Number.isFinite(ms)) {
    throw new Error('Invalid timestamp value.');
  }
  return Timestamp.fromMillis(ms);
}

export function fromFirestoreTimestampToIso(
  value: unknown,
  fallbackIso?: string
): string {
  if (!value) {
    return fallbackIso ?? new Date(0).toISOString();
  }
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'object') {
    const obj = value as {
      toDate?: () => Date;
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof obj.toDate === 'function') {
      return obj.toDate().toISOString();
    }
    if (typeof obj.toMillis === 'function') {
      return new Date(obj.toMillis()).toISOString();
    }
    const sec =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : undefined;
    if (sec !== undefined) {
      return new Date(sec * 1000).toISOString();
    }
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso ?? new Date(0).toISOString();
}

function stripUndefined(
  record: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function decodeGrantDoc(
  data: Record<string, unknown>,
  nowMs: number
): TenantDelegationGrant {
  const expiresAtIso = fromFirestoreTimestampToIso(data.expiresAt);
  const rawStatus = String(data.status ?? 'active') as DelegationStatus;
  const revokedAt = data.revokedAt
    ? fromFirestoreTimestampToIso(data.revokedAt)
    : undefined;

  let status: DelegationStatus = rawStatus;
  if (revokedAt || rawStatus === 'revoked') {
    status = 'revoked';
  } else if (
    rawStatus === 'active' &&
    Date.parse(expiresAtIso) <= nowMs
  ) {
    status = 'expired';
  }

  return {
    id: String(data.id ?? ''),
    companyId: String(data.companyId ?? ''),
    authorizedResources: Array.isArray(data.authorizedResources)
      ? data.authorizedResources.map((x) => String(x))
      : ['*'],
    authorizedCategories: Array.isArray(data.authorizedCategories)
      ? (data.authorizedCategories
          .map((x) => String(x))
          .filter((c): c is DelegatedResourceCategory =>
            ALL_DELEGATED_RESOURCE_CATEGORIES.includes(
              c as DelegatedResourceCategory
            )
          ))
      : [],
    permittedOperations: Array.isArray(data.permittedOperations)
      ? (data.permittedOperations.map((x) =>
          String(x)
        ) as DelegatedOperation[])
      : ['read'],
    permissionScope:
      data.permissionScope === 'READ_WRITE' ? 'READ_WRITE' : 'READ_ONLY',
    businessJustification: String(data.businessJustification ?? ''),
    grantedByUid: String(data.grantedByUid ?? ''),
    grantedByName: String(data.grantedByName ?? ''),
    grantedByEmail: String(data.grantedByEmail ?? ''),
    delegatedPlatformOwnerUid: String(data.delegatedPlatformOwnerUid ?? ''),
    delegatedPlatformOwnerEmail: String(
      data.delegatedPlatformOwnerEmail ?? ''
    ),
    createdAt: fromFirestoreTimestampToIso(data.createdAt),
    startsAt: fromFirestoreTimestampToIso(data.startsAt),
    expiresAt: expiresAtIso,
    status,
    ...(revokedAt ? { revokedAt } : {}),
    ...(data.revokedByUid ? { revokedByUid: String(data.revokedByUid) } : {}),
    ...(data.revocationReason
      ? { revocationReason: String(data.revocationReason) }
      : {}),
    updatedAt: fromFirestoreTimestampToIso(data.updatedAt),
  };
}

function decodeAuditDoc(
  data: Record<string, unknown>
): DelegationAccessAuditEntry {
  return {
    id: String(data.id ?? ''),
    eventType: String(
      data.eventType ?? 'delegated_access_denied'
    ) as DelegationAccessAuditEntry['eventType'],
    actorUid: String(data.actorUid ?? ''),
    actorEmail: String(data.actorEmail ?? ''),
    actorRole: String(data.actorRole ?? 'super_admin') as UserRole,
    impersonatedEmployee: false,
    companyId: String(data.companyId ?? ''),
    resourceCategory: String(
      data.resourceCategory ?? 'delegation_management'
    ) as DelegationAccessAuditEntry['resourceCategory'],
    ...(data.resourceId ? { resourceId: String(data.resourceId) } : {}),
    requestedOperation: String(
      data.requestedOperation ?? 'read'
    ) as DelegationAccessAuditEntry['requestedOperation'],
    ...(data.delegationId ? { delegationId: String(data.delegationId) } : {}),
    businessJustification: String(data.businessJustification ?? ''),
    timestamp: fromFirestoreTimestampToIso(data.timestamp),
    outcome: data.outcome === 'allowed' ? 'allowed' : 'denied',
    ...(data.reason ? { reason: String(data.reason) } : {}),
  };
}

export class AdminSdkPlatformDelegationStore implements PlatformDelegationStore {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly nowMs: () => number;
  private readonly dbFactory: () => AdminFirestoreLike;
  private readonly verifySuperAdminTarget: boolean;
  private cachedDb: AdminFirestoreLike | null = null;

  constructor(opts: {
    projectId: string;
    databaseId?: string;
    nowMs?: () => number;
    firestoreClient?: AdminFirestoreLike;
    dbFactory?: () => AdminFirestoreLike;
    verifySuperAdminTarget?: boolean;
  }) {
    this.projectId = opts.projectId.trim();
    this.databaseId = opts.databaseId?.trim() || DEFAULT_FIRESTORE_DATABASE_ID;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.verifySuperAdminTarget = opts.verifySuperAdminTarget ?? true;
    this.dbFactory = opts.firestoreClient
      ? () => opts.firestoreClient!
      : opts.dbFactory ??
        (() =>
          initializeAdminSdkAppAndFirestore({
            projectId: this.projectId,
            databaseId: this.databaseId,
          }).db);
  }

  isDurable(): boolean {
    return true;
  }

  getFirestoreClientOrNull(): AdminFirestoreLike | null {
    if (this.cachedDb) {
      return this.cachedDb;
    }
    if (!this.projectId) {
      return null;
    }
    try {
      this.cachedDb = this.dbFactory();
      return this.cachedDb;
    } catch {
      return null;
    }
  }

  private getDb(): AdminFirestoreLike {
    if (!this.cachedDb) {
      this.cachedDb = this.dbFactory();
    }
    return this.cachedDb;
  }

  private delegationDocPath(companyId: string, delegationId: string): string {
    const cid = assertValidFirestoreId(companyId, 'companyId');
    const did = assertValidFirestoreId(delegationId, 'delegationId');
    return `companies/${cid}/${DELEGATION_SUBCOLLECTIONS.platformDelegations}/${did}`;
  }

  private auditDocPath(companyId: string, auditId: string): string {
    const cid = assertValidFirestoreId(companyId, 'companyId');
    const aid = assertValidFirestoreId(auditId, 'auditId');
    return `companies/${cid}/${DELEGATION_SUBCOLLECTIONS.platformDelegationAudit}/${aid}`;
  }

  private buildFirestoreAuditPayload(
    entry: Omit<
      DelegationAccessAuditEntry,
      'id' | 'timestamp' | 'impersonatedEmployee'
    >,
    now: number
  ): { id: string; doc: Record<string, unknown> } {
    const id = `del_aud_${now}_${crypto.randomBytes(4).toString('hex')}`;
    const doc = stripUndefined({
      ...entry,
      id,
      impersonatedEmployee: false,
      timestamp: toFirestoreTimestamp(now),
    });
    return { id, doc };
  }

  async createDelegation(
    input: CreateDelegationInput
  ): Promise<TenantDelegationGrant> {
    const now = this.nowMs();
    const { grant, startsAtMs, expiresAtMs } = validateAndBuildGrantData(
      input,
      now
    );

    try {
      const db = this.getDb();
      const companyRef = db.doc(`companies/${grant.companyId}`);
      const superAdminRef = db.doc(
        `superAdmins/${grant.delegatedPlatformOwnerUid}`
      );
      const adminMemberRef = db.doc(
        `companies/${grant.companyId}/users/${grant.grantedByUid}`
      );
      const grantRef = db.doc(
        this.delegationDocPath(grant.companyId, grant.id)
      );
      const auditPayload = this.buildFirestoreAuditPayload(
        {
          eventType: 'delegation_granted',
          actorUid: grant.grantedByUid,
          actorEmail: grant.grantedByEmail,
          actorRole: input.grantedByRole,
          companyId: grant.companyId,
          resourceCategory: 'delegation_management',
          resourceId: grant.id,
          requestedOperation: 'grant',
          delegationId: grant.id,
          businessJustification: grant.businessJustification,
          outcome: 'allowed',
          reason: `Granted ${grant.permissionScope} delegation covering [${grant.authorizedCategories.join(', ')}] until ${grant.expiresAt}.`,
        },
        now
      );
      const auditRef = db.doc(
        this.auditDocPath(grant.companyId, auditPayload.id)
      );

      await db.runTransaction(async (tx) => {
        const companySnap = await tx.get(companyRef);
        if (!companySnap.exists) {
          throw new Error('TENANT_NOT_FOUND: Target company does not exist.');
        }
        const memberSnap = await tx.get(adminMemberRef);
        if (
          !memberSnap.exists ||
          memberSnap.data()?.role !== 'company_admin'
        ) {
          throw new Error(
            'Only a verified Company Admin belonging to the tenant may grant a Platform Owner delegation.'
          );
        }
        if (this.verifySuperAdminTarget) {
          const superSnap = await tx.get(superAdminRef);
          if (!superSnap.exists) {
            throw new Error(
              'Delegated target UID is not a verified Platform Owner in superAdmins.'
            );
          }
        }

        tx.create(grantRef, {
          id: grant.id,
          companyId: grant.companyId,
          authorizedResources: grant.authorizedResources,
          authorizedCategories: grant.authorizedCategories,
          permittedOperations: grant.permittedOperations,
          permissionScope: grant.permissionScope,
          businessJustification: grant.businessJustification,
          grantedByUid: grant.grantedByUid,
          grantedByName: grant.grantedByName,
          grantedByEmail: grant.grantedByEmail,
          delegatedPlatformOwnerUid: grant.delegatedPlatformOwnerUid,
          delegatedPlatformOwnerEmail: grant.delegatedPlatformOwnerEmail,
          status: 'active',
          createdAt: toFirestoreTimestamp(now),
          startsAt: toFirestoreTimestamp(startsAtMs),
          expiresAt: toFirestoreTimestamp(expiresAtMs),
          updatedAt: toFirestoreTimestamp(now),
          revokedAt: null,
        });
        tx.create(auditRef, auditPayload.doc);
      });

      return grant;
    } catch (err) {
      if (isMissingAdcError(err)) {
        throw new Error(
          'DURABLE_PERSISTENCE_UNAVAILABLE: Admin SDK credentials unavailable for delegation grant.'
        );
      }
      throw err;
    }
  }

  async modifyDelegation(params: {
    delegationId: string;
    companyId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: UserRole;
    authorizedCategories?: DelegatedResourceCategory[];
    authorizedResources?: string[];
    permissionScope?: DelegationPermissionScope;
    permittedOperations?: DelegatedOperation[];
    expiresAt?: string;
    businessJustification: string;
  }): Promise<TenantDelegationGrant> {
    if (params.actorRole !== 'company_admin') {
      throw new Error('Only the tenant Company Admin may modify a delegation.');
    }
    const db = this.getDb();
    const grantRef = db.doc(
      this.delegationDocPath(params.companyId, params.delegationId)
    );
    const now = this.nowMs();

    const updated = await db.runTransaction(async (tx) => {
      const snap = await tx.get(grantRef);
      if (!snap.exists) {
        throw new Error('Delegation not found for this tenant.');
      }
      const existing = decodeGrantDoc(snap.data() ?? {}, now);
      if (existing.companyId !== params.companyId) {
        throw new Error('TENANT_ISOLATION_VIOLATION: Delegation tenant mismatch.');
      }
      if (existing.status === 'revoked' || existing.revokedAt) {
        throw new Error(
          'Revoked delegations cannot be reactivated; issue a new delegation.'
        );
      }

      const nextScope = params.permissionScope ?? existing.permissionScope;
      if (
        nextScope === 'READ_ONLY' &&
        params.permittedOperations?.some((op) => op === 'write' || op === 'admin')
      ) {
        throw new Error(
          'READ_ONLY delegation cannot include write or admin operations.'
        );
      }

      const nextExpiresIso = params.expiresAt ?? existing.expiresAt;
      const expMs = Date.parse(nextExpiresIso);
      if (!Number.isFinite(expMs) || expMs <= now) {
        throw new Error('Updated expiresAt must be a valid future ISO timestamp.');
      }

      const nextCategories = params.authorizedCategories
        ? Array.from(new Set(params.authorizedCategories)).filter((c) =>
            ALL_DELEGATED_RESOURCE_CATEGORIES.includes(c)
          )
        : existing.authorizedCategories;
      if (nextCategories.length === 0) {
        throw new Error('At least one authorized category is required.');
      }

      const nextResources =
        params.authorizedResources && params.authorizedResources.length > 0
          ? params.authorizedResources
              .map((r) => sanitizeDelegationText(r, 128))
              .filter(Boolean)
          : existing.authorizedResources;

      const nextOperations = normalizeOperationsForScope(
        nextScope,
        params.permittedOperations ?? existing.permittedOperations
      );
      const justification =
        sanitizeDelegationText(params.businessJustification, 500) ||
        existing.businessJustification;

      const nextGrant: TenantDelegationGrant = {
        ...existing,
        permissionScope: nextScope,
        authorizedCategories: nextCategories,
        authorizedResources: nextResources,
        permittedOperations: nextOperations,
        expiresAt: new Date(expMs).toISOString(),
        businessJustification: justification,
        status: 'active',
        updatedAt: new Date(now).toISOString(),
      };

      const auditPayload = this.buildFirestoreAuditPayload(
        {
          eventType: 'delegation_modified',
          actorUid: params.actorUid,
          actorEmail: params.actorEmail,
          actorRole: params.actorRole,
          companyId: nextGrant.companyId,
          resourceCategory: 'delegation_management',
          resourceId: nextGrant.id,
          requestedOperation: 'modify',
          delegationId: nextGrant.id,
          businessJustification: justification,
          outcome: 'allowed',
          reason: `Updated scope to ${nextGrant.permissionScope} [${nextGrant.authorizedCategories.join(', ')}].`,
        },
        now
      );
      const auditRef = db.doc(
        this.auditDocPath(nextGrant.companyId, auditPayload.id)
      );

      tx.set(
        grantRef,
        {
          permissionScope: nextGrant.permissionScope,
          authorizedCategories: nextGrant.authorizedCategories,
          authorizedResources: nextGrant.authorizedResources,
          permittedOperations: nextGrant.permittedOperations,
          expiresAt: toFirestoreTimestamp(expMs),
          businessJustification: nextGrant.businessJustification,
          status: 'active',
          updatedAt: toFirestoreTimestamp(now),
        },
        { merge: true }
      );
      tx.create(auditRef, auditPayload.doc);
      return nextGrant;
    });

    return updated;
  }

  async revokeDelegation(params: {
    delegationId: string;
    companyId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: UserRole;
    reason?: string;
  }): Promise<TenantDelegationGrant> {
    if (params.actorRole !== 'company_admin') {
      throw new Error('Only the tenant Company Admin may revoke a delegation.');
    }
    const db = this.getDb();
    const grantRef = db.doc(
      this.delegationDocPath(params.companyId, params.delegationId)
    );
    const now = this.nowMs();

    try {
      const updated = await db.runTransaction(async (tx) => {
        const snap = await tx.get(grantRef);
        if (!snap.exists) {
          throw new Error('DELEGATION_MISSING_IN_TENANT');
        }

        const existing = decodeGrantDoc(snap.data() ?? {}, now);
        if (existing.companyId !== params.companyId) {
          throw new Error(
            `TENANT_ISOLATION_VIOLATION: Delegation "${params.delegationId}" belongs to another tenant.`
          );
        }

        const reason =
          sanitizeDelegationText(params.reason, 300) ||
          'Revoked immediately by Company Admin.';
        const nowIso = new Date(now).toISOString();
        const revokedGrant: TenantDelegationGrant = {
          ...existing,
          status: 'revoked',
          revokedAt: nowIso,
          revokedByUid: params.actorUid,
          revocationReason: reason,
          updatedAt: nowIso,
        };

        const auditPayload = this.buildFirestoreAuditPayload(
          {
            eventType: 'delegation_revoked',
            actorUid: params.actorUid,
            actorEmail: params.actorEmail,
            actorRole: params.actorRole,
            companyId: revokedGrant.companyId,
            resourceCategory: 'delegation_management',
            resourceId: revokedGrant.id,
            requestedOperation: 'revoke',
            delegationId: revokedGrant.id,
            businessJustification: reason,
            outcome: 'allowed',
            reason,
          },
          now
        );
        const auditRef = db.doc(
          this.auditDocPath(revokedGrant.companyId, auditPayload.id)
        );

        tx.set(
          grantRef,
          {
            status: 'revoked',
            revokedAt: toFirestoreTimestamp(now),
            revokedByUid: params.actorUid,
            revocationReason: reason,
            updatedAt: toFirestoreTimestamp(now),
          },
          { merge: true }
        );
        tx.create(auditRef, auditPayload.doc);
        return revokedGrant;
      });

      return updated;
    } catch (err) {
      if (
        err instanceof Error &&
        err.message === 'DELEGATION_MISSING_IN_TENANT'
      ) {
        try {
          const crossCheck = await db
            .collectionGroup(DELEGATION_SUBCOLLECTIONS.platformDelegations)
            .where(
              'id',
              '==',
              assertValidFirestoreId(params.delegationId, 'delegationId')
            )
            .limit(1)
            .get();
          if (
            crossCheck.docs.length > 0 &&
            crossCheck.docs[0].data()?.companyId !== params.companyId
          ) {
            throw new Error(
              `TENANT_ISOLATION_VIOLATION: Delegation "${params.delegationId}" belongs to another tenant.`
            );
          }
        } catch (crossErr) {
          if (
            crossErr instanceof Error &&
            crossErr.message.startsWith('TENANT_ISOLATION_VIOLATION')
          ) {
            throw crossErr;
          }
        }
        throw new Error('Delegation not found for this tenant.');
      }
      throw err;
    }
  }

  private async persistAuditSafe(params: {
    companyId: string;
    canWriteToCompany: boolean;
    entry: Omit<
      DelegationAccessAuditEntry,
      'id' | 'timestamp' | 'impersonatedEmployee'
    >;
  }): Promise<void> {
    if (
      !params.canWriteToCompany ||
      !isValidDelegationFirestoreId(params.companyId)
    ) {
      return;
    }
    try {
      const db = this.getDb();
      const payload = this.buildFirestoreAuditPayload(
        params.entry,
        this.nowMs()
      );
      await db
        .doc(this.auditDocPath(params.companyId, payload.id))
        .create(payload.doc);
    } catch {
      // Do not replace primary 403 error if audit append hits transient error
    }
  }

  async authorizeDelegatedAccess(params: {
    delegationId?: string | null;
    actorUid: string;
    actorEmail: string;
    isPlatformOwner: boolean;
    targetCompanyId: string;
    targetCompanyExists: boolean;
    resourceCategory: DelegatedResourceCategory;
    resourceId?: string;
    operation: DelegatedOperation;
  }): Promise<DelegationAuthorizationResult> {
    const canWriteToCompany =
      params.targetCompanyExists &&
      isValidDelegationFirestoreId(params.targetCompanyId);

    const deny = async (
      code: DelegationAuthorizationResult['code'],
      reason: string,
      grant?: TenantDelegationGrant
    ): Promise<DelegationAuthorizationResult> => {
      await this.persistAuditSafe({
        companyId: params.targetCompanyId,
        canWriteToCompany,
        entry: {
          eventType: 'delegated_access_denied',
          actorUid: params.actorUid,
          actorEmail: params.actorEmail,
          actorRole: 'super_admin',
          companyId: params.targetCompanyId || 'UNKNOWN',
          resourceCategory: params.resourceCategory,
          resourceId: params.resourceId,
          requestedOperation: params.operation,
          delegationId: params.delegationId ?? undefined,
          businessJustification:
            grant?.businessJustification ?? 'Unverified / missing delegation',
          outcome: 'denied',
          reason,
        },
      });
      return { allowed: false, code, reason };
    };

    if (!params.isPlatformOwner) {
      return deny(
        'NOT_PLATFORM_OWNER',
        'Caller does not hold verified Platform Owner status.'
      );
    }

    if (!canWriteToCompany) {
      return deny('TENANT_NOT_FOUND', 'Target tenant company does not exist.');
    }

    const delegationId = sanitizeDelegationText(params.delegationId ?? '', 128);
    if (!delegationId || !isValidDelegationFirestoreId(delegationId)) {
      return deny(
        'DELEGATION_REQUIRED',
        'Platform Owner access to tenant data requires an explicit active company delegation.'
      );
    }

    const db = this.getDb();
    const now = this.nowMs();
    const directSnap = await db
      .doc(this.delegationDocPath(params.targetCompanyId, delegationId))
      .get();

    let grant: TenantDelegationGrant | null = directSnap.exists
      ? decodeGrantDoc(directSnap.data() ?? {}, now)
      : null;
    let crossTenantMatch = false;

    if (!grant) {
      // Check if delegation exists in another tenant for this Platform Owner -> explicit isolation violation
      try {
        const ownerSnap = await db
          .collectionGroup(DELEGATION_SUBCOLLECTIONS.platformDelegations)
          .where('delegatedPlatformOwnerUid', '==', params.actorUid)
          .get();
        const matchDoc = ownerSnap.docs.find(
          (d) =>
            d.data()?.id === delegationId &&
            d.data()?.companyId !== params.targetCompanyId
        );
        if (matchDoc) {
          crossTenantMatch = true;
        }
      } catch {
        // Ignore fallback lookup errors; fails closed with DELEGATION_NOT_FOUND
      }
    }

    const result = evaluateGrantAuthorization({
      grant,
      crossTenantMatch,
      delegationId,
      actorUid: params.actorUid,
      targetCompanyId: params.targetCompanyId,
      resourceCategory: params.resourceCategory,
      resourceId: params.resourceId,
      operation: params.operation,
      nowMs: now,
    });

    if (!result.allowed) {
      return deny(result.code, result.reason, result.grant);
    }

    await this.persistAuditSafe({
      companyId: result.grant!.companyId,
      canWriteToCompany: true,
      entry: {
        eventType: 'delegated_access_allowed',
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
        actorRole: 'super_admin',
        companyId: result.grant!.companyId,
        resourceCategory: params.resourceCategory,
        resourceId: params.resourceId,
        requestedOperation: params.operation,
        delegationId: result.grant!.id,
        businessJustification: result.grant!.businessJustification,
        outcome: 'allowed',
        reason: `Authorized ${params.operation} access on ${params.resourceCategory} under delegation ${result.grant!.id}.`,
      },
    });

    return result;
  }

  async getDelegation(
    delegationId: string,
    companyId?: string
  ): Promise<TenantDelegationGrant | null> {
    if (!isValidDelegationFirestoreId(delegationId)) return null;
    const db = this.getDb();
    const now = this.nowMs();

    if (companyId) {
      if (!isValidDelegationFirestoreId(companyId)) return null;
      const snap = await db
        .doc(this.delegationDocPath(companyId, delegationId))
        .get();
      return snap.exists ? decodeGrantDoc(snap.data() ?? {}, now) : null;
    }

    const snap = await db
      .collectionGroup(DELEGATION_SUBCOLLECTIONS.platformDelegations)
      .where('id', '==', delegationId)
      .limit(1)
      .get();
    if (snap.docs.length === 0) return null;
    return decodeGrantDoc(snap.docs[0].data() ?? {}, now);
  }

  async listCompanyDelegations(
    companyId: string
  ): Promise<TenantDelegationGrant[]> {
    const cid = assertValidFirestoreId(companyId, 'companyId');
    const db = this.getDb();
    const now = this.nowMs();
    const snap = await db
      .collection(
        `companies/${cid}/${DELEGATION_SUBCOLLECTIONS.platformDelegations}`
      )
      .orderBy('createdAt', 'desc')
      .limit(100)
      .get();
    return snap.docs.map((d) => decodeGrantDoc(d.data() ?? {}, now));
  }

  async listDelegationsForPlatformOwner(
    platformOwnerUid: string
  ): Promise<TenantDelegationGrant[]> {
    const uid = assertValidFirestoreId(platformOwnerUid, 'platformOwnerUid');
    const db = this.getDb();
    const now = this.nowMs();
    const snap = await db
      .collectionGroup(DELEGATION_SUBCOLLECTIONS.platformDelegations)
      .where('delegatedPlatformOwnerUid', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(100)
      .get();
    return snap.docs.map((d) => decodeGrantDoc(d.data() ?? {}, now));
  }

  async getAuditLogs(
    companyId?: string,
    opts?: { actorUid?: string }
  ): Promise<DelegationAccessAuditEntry[]> {
    const db = this.getDb();
    if (companyId) {
      const cid = assertValidFirestoreId(companyId, 'companyId');
      const snap = await db
        .collection(
          `companies/${cid}/${DELEGATION_SUBCOLLECTIONS.platformDelegationAudit}`
        )
        .orderBy('timestamp', 'desc')
        .limit(200)
        .get();
      return snap.docs.map((d) => decodeAuditDoc(d.data() ?? {}));
    }

    if (opts?.actorUid) {
      const uid = assertValidFirestoreId(opts.actorUid, 'actorUid');
      const snap = await db
        .collectionGroup(DELEGATION_SUBCOLLECTIONS.platformDelegationAudit)
        .where('actorUid', '==', uid)
        .orderBy('timestamp', 'desc')
        .limit(150)
        .get();
      return snap.docs.map((d) => decodeAuditDoc(d.data() ?? {}));
    }

    return [];
  }
}

export async function listPlatformCompaniesViaAdminSdk(params: {
  projectId: string;
  databaseId?: string;
  firestoreClient?: AdminFirestoreLike;
}): Promise<PlatformCompanyMetadata[]> {
  try {
    const db =
      params.firestoreClient ??
      initializeAdminSdkAppAndFirestore({
        projectId: params.projectId,
        databaseId: params.databaseId,
      }).db;

    // Prefer non-PII platformSubscriptions/{companyId} if populated; fallback to sanitized projection from companies
    const subsSnap = await db
      .collection(DELEGATION_SUBCOLLECTIONS.platformSubscriptions)
      .limit(100)
      .get();

    const byId = new Map<string, PlatformCompanyMetadata>();
    for (const d of subsSnap.docs) {
      const data = d.data() ?? {};
      const id = String(data.id ?? d.id);
      if (!id) continue;
      byId.set(id, {
        id,
        name: String(data.name ?? id),
        plan:
          data.plan === 'enterprise' || data.plan === 'growth'
            ? data.plan
            : 'starter',
        accountStatus:
          data.accountStatus === 'suspended' || data.accountStatus === 'trial'
            ? data.accountStatus
            : 'active',
        createdAt: fromFirestoreTimestampToIso(data.createdAt),
      });
    }

    const compSnap = await db.collection('companies').limit(100).get();
    for (const d of compSnap.docs) {
      const data = d.data() ?? {};
      const id = String(data.id ?? d.id);
      if (!id || byId.has(id)) continue;
      // Strict non-PII projection only: never return ownerId, domain, contacts, or subcollections
      byId.set(id, {
        id,
        name: String(data.name ?? 'Tenant Organization'),
        plan: 'starter',
        accountStatus: 'active',
        createdAt: fromFirestoreTimestampToIso(data.createdAt),
      });
    }

    return Array.from(byId.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  } catch (err) {
    if (isMissingAdcError(err)) {
      return [];
    }
    throw err;
  }
}

export async function checkCompanyExistsViaAdminSdk(params: {
  projectId: string;
  databaseId?: string;
  companyId: string;
  firestoreClient?: AdminFirestoreLike;
}): Promise<boolean> {
  const cid = assertValidFirestoreId(params.companyId, 'companyId');
  const db =
    params.firestoreClient ??
    initializeAdminSdkAppAndFirestore({
      projectId: params.projectId,
      databaseId: params.databaseId,
    }).db;
  const snap = await db.doc(`companies/${cid}`).get();
  return snap.exists;
}

export function createAdminSdkTenantResourceHandler(params: {
  projectId: string;
  databaseId?: string;
  nowMs?: () => number;
  firestoreClient?: AdminFirestoreLike;
}) {
  const nowMs = params.nowMs ?? (() => Date.now());
  const getDb = () =>
    params.firestoreClient ??
    initializeAdminSdkAppAndFirestore({
      projectId: params.projectId,
      databaseId: params.databaseId,
    }).db;

  const normalizeDoc = (data: Record<string, unknown>, id: string) => {
    const out: Record<string, unknown> = { id };
    for (const [k, v] of Object.entries(data)) {
      if (
        k.endsWith('At') &&
        v &&
        (v instanceof Timestamp ||
          typeof (v as { toDate?: unknown }).toDate === 'function' ||
          typeof (v as { seconds?: unknown }).seconds === 'number' ||
          typeof (v as { _seconds?: unknown })._seconds === 'number')
      ) {
        out[k] = fromFirestoreTimestampToIso(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  const categoryToSubcollection = (
    category: DelegatedResourceCategory
  ): string | null => {
    switch (category) {
      case 'crm_leads':
        return 'leads';
      case 'crm_activities':
        return 'activities';
      case 'crm_follow_ups':
        return 'followUps';
      case 'team_members':
        return 'users';
      case 'workspace_settings':
        return 'settings';
      case 'agent_governance':
        return 'agentGovernance';
      case 'agent_policies':
        return 'agentPolicies';
      case 'agent_approvals':
        return 'agentApprovals';
      case 'agent_tasks':
        return 'agentTasks';
      case 'agent_audit':
        return 'agentSecurityAudit';
      default:
        return null;
    }
  };

  return {
    async read(reqParams: {
      companyId: string;
      category: DelegatedResourceCategory;
      resourceId?: string;
      actorUid: string;
      actorRole: UserRole;
      delegationId?: string;
    }): Promise<Record<string, unknown>> {
      const cid = assertValidFirestoreId(reqParams.companyId, 'companyId');
      const subcol = categoryToSubcollection(reqParams.category);
      if (!subcol) {
        return {
          companyId: cid,
          category: reqParams.category,
          items: [],
        };
      }
      const db = getDb();

      if (reqParams.resourceId) {
        const rid = assertValidFirestoreId(reqParams.resourceId, 'resourceId');
        const snap = await db.doc(`companies/${cid}/${subcol}/${rid}`).get();
        if (!snap.exists) {
          return {
            companyId: cid,
            category: reqParams.category,
            resourceId: rid,
            item: null,
          };
        }
        const data = snap.data() ?? {};
        if (
          reqParams.actorRole === 'sales_rep' &&
          reqParams.category === 'crm_leads' &&
          data.assignedTo !== reqParams.actorUid &&
          data.createdBy !== reqParams.actorUid
        ) {
          throw new Error(
            'PERMISSION_DENIED: Sales representatives can only view leads assigned to or created by them.'
          );
        }
        return {
          companyId: cid,
          category: reqParams.category,
          resourceId: rid,
          item: normalizeDoc(data, snap.id),
        };
      }

      const snap = await db
        .collection(`companies/${cid}/${subcol}`)
        .limit(50)
        .get();
      let items = snap.docs.map((d) => normalizeDoc(d.data() ?? {}, d.id));
      if (reqParams.actorRole === 'sales_rep') {
        if (reqParams.category === 'crm_leads') {
          items = items.filter(
            (item) =>
              item.assignedTo === reqParams.actorUid ||
              item.createdBy === reqParams.actorUid
          );
        } else if (reqParams.category === 'crm_follow_ups') {
          items = items.filter(
            (item) =>
              item.assignedTo === reqParams.actorUid ||
              item.createdBy === reqParams.actorUid
          );
        } else if (reqParams.category === 'crm_activities') {
          items = items.filter(
            (item) =>
              item.createdBy === reqParams.actorUid ||
              item.leadAssignedTo === reqParams.actorUid
          );
        }
      }

      return {
        companyId: cid,
        category: reqParams.category,
        count: items.length,
        items,
      };
    },

    async write(reqParams: {
      companyId: string;
      category: DelegatedResourceCategory;
      resourceId?: string;
      payload: Record<string, unknown>;
      actorUid: string;
      actorRole: UserRole;
      delegationId?: string;
    }): Promise<Record<string, unknown>> {
      const cid = assertValidFirestoreId(reqParams.companyId, 'companyId');
      const db = getDb();
      const now = nowMs();

      // Strictly scope mutable categories allowed via platform resource API
      if (reqParams.category === 'crm_leads' && reqParams.resourceId) {
        const rid = assertValidFirestoreId(reqParams.resourceId, 'resourceId');
        const leadRef = db.doc(`companies/${cid}/leads/${rid}`);
        const snap = await leadRef.get();
        if (!snap.exists) {
          throw new Error('NOT_FOUND: Lead not found for update.');
        }
        const existing = snap.data() ?? {};
        if (
          reqParams.actorRole === 'sales_rep' &&
          existing.assignedTo !== reqParams.actorUid &&
          existing.createdBy !== reqParams.actorUid
        ) {
          throw new Error(
            'PERMISSION_DENIED: Sales representatives can only update their own leads.'
          );
        }

        const safeUpdates: Record<string, unknown> = {
          updatedAt: Timestamp.fromMillis(now),
        };
        if (typeof reqParams.payload.notes === 'string') {
          safeUpdates.notes = sanitizeDelegationText(reqParams.payload.notes, 4000);
        }
        if (
          typeof reqParams.payload.priority === 'string' &&
          ['Low', 'Normal', 'High'].includes(reqParams.payload.priority)
        ) {
          safeUpdates.priority = reqParams.payload.priority;
        }
        if (
          typeof reqParams.payload.status === 'string' &&
          ['New', 'Contacted', 'Qualified', 'Negotiation', 'Won', 'Lost'].includes(
            reqParams.payload.status
          )
        ) {
          safeUpdates.status = reqParams.payload.status;
        }

        await leadRef.set(safeUpdates, { merge: true });
        return {
          companyId: cid,
          category: reqParams.category,
          resourceId: rid,
          updated: true,
          updatedByUid: reqParams.actorUid,
          updatedByRole: reqParams.actorRole,
          delegationId: reqParams.delegationId ?? null,
        };
      }

      return {
        companyId: cid,
        category: reqParams.category,
        resourceId: reqParams.resourceId ?? null,
        updated: true,
      };
    },
  };
}
