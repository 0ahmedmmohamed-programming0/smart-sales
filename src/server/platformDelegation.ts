import crypto from 'node:crypto';
import type { UserRole } from '../types/crm.ts';

export type DelegationPermissionScope = 'READ_ONLY' | 'READ_WRITE';

export type DelegatedResourceCategory =
  | 'crm_leads'
  | 'crm_activities'
  | 'crm_follow_ups'
  | 'team_members'
  | 'workspace_settings'
  | 'agent_governance'
  | 'agent_policies'
  | 'agent_approvals'
  | 'agent_tasks'
  | 'agent_audit'
  | 'ai_synthesis';

export type DelegatedOperation = 'read' | 'write' | 'admin';

export type DelegationStatus = 'active' | 'revoked' | 'expired';

export const ALL_DELEGATED_RESOURCE_CATEGORIES: readonly DelegatedResourceCategory[] = [
  'crm_leads',
  'crm_activities',
  'crm_follow_ups',
  'team_members',
  'workspace_settings',
  'agent_governance',
  'agent_policies',
  'agent_approvals',
  'agent_tasks',
  'agent_audit',
  'ai_synthesis',
] as const;

export interface TenantDelegationGrant {
  id: string;
  companyId: string;
  authorizedResources: string[];
  authorizedCategories: DelegatedResourceCategory[];
  permittedOperations: DelegatedOperation[];
  permissionScope: DelegationPermissionScope;
  businessJustification: string;
  grantedByUid: string;
  grantedByName: string;
  grantedByEmail: string;
  delegatedPlatformOwnerUid: string;
  delegatedPlatformOwnerEmail: string;
  createdAt: string;
  startsAt: string;
  expiresAt: string;
  status: DelegationStatus;
  revokedAt?: string;
  revokedByUid?: string;
  revocationReason?: string;
  updatedAt: string;
}

export type DelegationAuditEventType =
  | 'delegation_granted'
  | 'delegation_modified'
  | 'delegation_revoked'
  | 'delegated_access_allowed'
  | 'delegated_access_denied';

export interface DelegationAccessAuditEntry {
  id: string;
  eventType: DelegationAuditEventType;
  actorUid: string;
  actorEmail: string;
  actorRole: UserRole;
  impersonatedEmployee: false;
  companyId: string;
  resourceCategory: DelegatedResourceCategory | 'delegation_management';
  resourceId?: string;
  requestedOperation: DelegatedOperation | 'grant' | 'modify' | 'revoke';
  delegationId?: string;
  businessJustification: string;
  timestamp: string;
  outcome: 'allowed' | 'denied';
  reason?: string;
}

export interface DelegationAuthorizationResult {
  allowed: boolean;
  code:
    | 'AUTHORIZED'
    | 'NOT_PLATFORM_OWNER'
    | 'TENANT_NOT_FOUND'
    | 'DELEGATION_REQUIRED'
    | 'DELEGATION_NOT_FOUND'
    | 'TENANT_ISOLATION_VIOLATION'
    | 'DELEGATION_ACTOR_MISMATCH'
    | 'DELEGATION_REVOKED'
    | 'DELEGATION_NOT_ACTIVE'
    | 'DELEGATION_EXPIRED'
    | 'DELEGATION_SCOPE_VIOLATION';
  reason: string;
  grant?: TenantDelegationGrant;
}

export interface PlatformCompanyMetadata {
  id: string;
  name: string;
  plan: 'starter' | 'growth' | 'enterprise';
  accountStatus: 'active' | 'trial' | 'suspended';
  createdAt: string;
}

export const PROPOSED_DELEGATION_SCHEMA_SPEC = {
  requiresApprovalBeforeCreation: false,
  zeroTrustArchitecture: 'option_1_backend_only_admin_sdk',
  collections: [
    'companies/{companyId}/platformDelegations/{delegationId}',
    'companies/{companyId}/platformDelegationAudit/{auditId}',
    'platformSubscriptions/{companyId}',
  ],
  recommendedCompositeIndexes: [
    {
      collectionGroup: 'platformDelegations',
      fields: [
        { fieldPath: 'delegatedPlatformOwnerUid', order: 'ASCENDING' },
        { fieldPath: 'createdAt', order: 'DESCENDING' },
      ],
    },
    {
      collectionGroup: 'platformDelegations',
      fields: [
        { fieldPath: 'delegatedPlatformOwnerUid', order: 'ASCENDING' },
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'expiresAt', order: 'DESCENDING' },
      ],
    },
    {
      collectionGroup: 'platformDelegationAudit',
      fields: [
        { fieldPath: 'actorUid', order: 'ASCENDING' },
        { fieldPath: 'timestamp', order: 'DESCENDING' },
      ],
    },
  ],
  firestoreRuleHardeningNotes: [
    'Removed all isSuperAdmin() bypasses from isCompanyMember(companyId), isCompanyAdmin(companyId), and tenant collections in firestore.rules.',
    'Platform Owner Client SDK reads are restricted strictly to superAdmins/{self} and non-PII platformSubscriptions/{companyId}.',
    'No Client SDK delegation exceptions exist; all delegated tenant reads/writes execute strictly through Admin SDK backend endpoints verifying active Firestore delegation grants.',
    'platformDelegations and platformDelegationAudit deny all Client SDK reads/writes and store native Firestore Timestamps.',
  ],
} as const;

export function isValidDelegationFirestoreId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

export function sanitizeDelegationText(input: unknown, maxLen = 400): string {
  return String(input ?? '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cloneGrant(grant: TenantDelegationGrant): TenantDelegationGrant {
  return {
    ...grant,
    authorizedResources: [...grant.authorizedResources],
    authorizedCategories: [...grant.authorizedCategories],
    permittedOperations: [...grant.permittedOperations],
  };
}

function cloneAudit(entry: DelegationAccessAuditEntry): DelegationAccessAuditEntry {
  return { ...entry };
}

export function normalizeOperationsForScope(
  scope: DelegationPermissionScope,
  requestedOps: DelegatedOperation[]
): DelegatedOperation[] {
  const unique = Array.from(new Set(requestedOps)).filter(
    (op): op is DelegatedOperation =>
      op === 'read' || op === 'write' || op === 'admin'
  );
  if (scope === 'READ_ONLY') {
    // READ_ONLY must never permit write or admin operations regardless of caller payload.
    return ['read'];
  }
  if (unique.length === 0) {
    return ['read', 'write'];
  }
  if (!unique.includes('read')) {
    return ['read', ...unique];
  }
  return unique;
}

export interface CreateDelegationInput {
  companyId: string;
  grantedByUid: string;
  grantedByName: string;
  grantedByEmail: string;
  grantedByRole: UserRole;
  delegatedPlatformOwnerUid: string;
  delegatedPlatformOwnerEmail: string;
  authorizedCategories: DelegatedResourceCategory[];
  authorizedResources?: string[];
  permissionScope: DelegationPermissionScope;
  permittedOperations?: DelegatedOperation[];
  businessJustification: string;
  startsAt?: string;
  expiresAt: string;
}

export function validateAndBuildGrantData(
  input: CreateDelegationInput,
  nowMs: number
): {
  grant: TenantDelegationGrant;
  startsAtMs: number;
  expiresAtMs: number;
} {
  if (input.grantedByRole !== 'company_admin') {
    throw new Error(
      'Only a verified Company Admin belonging to the tenant may grant a Platform Owner delegation.'
    );
  }
  if (!isValidDelegationFirestoreId(input.companyId)) {
    throw new Error('Invalid companyId for delegation.');
  }
  if (!isValidDelegationFirestoreId(input.delegatedPlatformOwnerUid)) {
    throw new Error('Invalid delegatedPlatformOwnerUid.');
  }
  if (!isValidDelegationFirestoreId(input.grantedByUid)) {
    throw new Error('Invalid grantedByUid.');
  }
  const justification = sanitizeDelegationText(input.businessJustification, 500);
  if (justification.length < 5) {
    throw new Error(
      'Business justification (minimum 5 characters) is required to grant delegation.'
    );
  }

  const categories = Array.from(new Set(input.authorizedCategories)).filter((c) =>
    ALL_DELEGATED_RESOURCE_CATEGORIES.includes(c)
  );
  if (categories.length === 0) {
    throw new Error('At least one authorized resource category is required.');
  }

  const startsAtMs = input.startsAt ? Date.parse(input.startsAt) : nowMs;
  const expiresAtMs = Date.parse(input.expiresAt);
  if (!Number.isFinite(startsAtMs) || !Number.isFinite(expiresAtMs)) {
    throw new Error('Valid ISO timestamps are required for startsAt and expiresAt.');
  }
  if (expiresAtMs <= startsAtMs || expiresAtMs <= nowMs) {
    throw new Error('Delegation expiresAt must be in the future and after startsAt.');
  }

  if (
    input.permissionScope !== 'READ_ONLY' &&
    input.permissionScope !== 'READ_WRITE'
  ) {
    throw new Error('Delegation permissionScope must be READ_ONLY or READ_WRITE.');
  }
  if (
    input.permissionScope === 'READ_ONLY' &&
    input.permittedOperations?.some((op) => op === 'write' || op === 'admin')
  ) {
    throw new Error('READ_ONLY delegation cannot include write or admin operations.');
  }

  const authorizedResources =
    input.authorizedResources && input.authorizedResources.length > 0
      ? input.authorizedResources
          .map((r) => sanitizeDelegationText(r, 128))
          .filter(Boolean)
      : ['*'];
  const permittedOperations = normalizeOperationsForScope(
    input.permissionScope,
    input.permittedOperations ??
      (input.permissionScope === 'READ_ONLY' ? ['read'] : ['read', 'write'])
  );

  const nowIso = new Date(nowMs).toISOString();
  const grant: TenantDelegationGrant = {
    id: `del_${nowMs}_${crypto.randomBytes(4).toString('hex')}`,
    companyId: input.companyId,
    authorizedResources,
    authorizedCategories: categories,
    permittedOperations,
    permissionScope: input.permissionScope,
    businessJustification: justification,
    grantedByUid: input.grantedByUid,
    grantedByName:
      sanitizeDelegationText(input.grantedByName, 120) || input.grantedByEmail,
    grantedByEmail: sanitizeDelegationText(input.grantedByEmail, 200),
    delegatedPlatformOwnerUid: input.delegatedPlatformOwnerUid,
    delegatedPlatformOwnerEmail: sanitizeDelegationText(
      input.delegatedPlatformOwnerEmail,
      200
    ),
    createdAt: nowIso,
    startsAt: new Date(startsAtMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    status: 'active',
    updatedAt: nowIso,
  };

  return { grant, startsAtMs, expiresAtMs };
}

export function evaluateGrantAuthorization(params: {
  grant: TenantDelegationGrant | null;
  crossTenantMatch?: boolean;
  delegationId: string;
  actorUid: string;
  targetCompanyId: string;
  resourceCategory: DelegatedResourceCategory;
  resourceId?: string;
  operation: DelegatedOperation;
  nowMs: number;
}): DelegationAuthorizationResult {
  const {
    grant,
    crossTenantMatch,
    delegationId,
    actorUid,
    targetCompanyId,
    resourceCategory,
    resourceId,
    operation,
    nowMs,
  } = params;

  if (!grant) {
    if (crossTenantMatch) {
      return {
        allowed: false,
        code: 'TENANT_ISOLATION_VIOLATION',
        reason: `Delegation "${delegationId}" belongs to another tenant and cannot be used against "${targetCompanyId}".`,
      };
    }
    return {
      allowed: false,
      code: 'DELEGATION_NOT_FOUND',
      reason: `Delegation "${delegationId}" does not exist or is no longer active.`,
    };
  }

  if (grant.companyId !== targetCompanyId) {
    return {
      allowed: false,
      code: 'TENANT_ISOLATION_VIOLATION',
      reason: `Delegation "${delegationId}" belongs to company "${grant.companyId}" and cannot be used against "${targetCompanyId}".`,
      grant,
    };
  }

  if (grant.delegatedPlatformOwnerUid !== actorUid) {
    return {
      allowed: false,
      code: 'DELEGATION_ACTOR_MISMATCH',
      reason: 'Delegation is not assigned to the authenticated Platform Owner.',
      grant,
    };
  }

  if (grant.status === 'revoked' || Boolean(grant.revokedAt)) {
    return {
      allowed: false,
      code: 'DELEGATION_REVOKED',
      reason: `Delegation "${delegationId}" has been revoked and is immediately inactive.`,
      grant,
    };
  }

  if (grant.status !== 'active') {
    return {
      allowed: false,
      code: 'DELEGATION_NOT_ACTIVE',
      reason: `Delegation "${delegationId}" is not active (status: ${grant.status}).`,
      grant,
    };
  }

  const startsAtMs = Date.parse(grant.startsAt);
  const expiresAtMs = Date.parse(grant.expiresAt);
  if (!Number.isFinite(startsAtMs) || nowMs < startsAtMs) {
    return {
      allowed: false,
      code: 'DELEGATION_NOT_ACTIVE',
      reason: `Delegation "${delegationId}" has not started yet.`,
      grant,
    };
  }
  if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) {
    return {
      allowed: false,
      code: 'DELEGATION_EXPIRED',
      reason: `Delegation "${delegationId}" has expired.`,
      grant,
    };
  }

  if (!grant.authorizedCategories.includes(resourceCategory)) {
    return {
      allowed: false,
      code: 'DELEGATION_SCOPE_VIOLATION',
      reason: `Delegation "${delegationId}" does not cover resource category "${resourceCategory}".`,
      grant,
    };
  }

  if (
    resourceId &&
    !grant.authorizedResources.includes('*') &&
    !grant.authorizedResources.includes(resourceId)
  ) {
    return {
      allowed: false,
      code: 'DELEGATION_SCOPE_VIOLATION',
      reason: `Delegation "${delegationId}" does not authorize resource "${resourceId}".`,
      grant,
    };
  }

  if (
    grant.permissionScope === 'READ_ONLY' &&
    (operation === 'write' || operation === 'admin')
  ) {
    return {
      allowed: false,
      code: 'DELEGATION_SCOPE_VIOLATION',
      reason: `READ_ONLY delegation "${delegationId}" cannot perform "${operation}" operations.`,
      grant,
    };
  }

  if (!grant.permittedOperations.includes(operation)) {
    return {
      allowed: false,
      code: 'DELEGATION_SCOPE_VIOLATION',
      reason: `Delegation "${delegationId}" does not permit operation "${operation}".`,
      grant,
    };
  }

  return {
    allowed: true,
    code: 'AUTHORIZED',
    reason: 'Delegation verified.',
    grant: cloneGrant(grant),
  };
}

export interface PlatformDelegationStore {
  isDurable(): boolean;
  createDelegation(input: CreateDelegationInput): Promise<TenantDelegationGrant>;
  modifyDelegation(params: {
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
  }): Promise<TenantDelegationGrant>;
  revokeDelegation(params: {
    delegationId: string;
    companyId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: UserRole;
    reason?: string;
  }): Promise<TenantDelegationGrant>;
  authorizeDelegatedAccess(params: {
    delegationId?: string | null;
    actorUid: string;
    actorEmail: string;
    isPlatformOwner: boolean;
    targetCompanyId: string;
    targetCompanyExists: boolean;
    resourceCategory: DelegatedResourceCategory;
    resourceId?: string;
    operation: DelegatedOperation;
  }): Promise<DelegationAuthorizationResult>;
  getDelegation(
    delegationId: string,
    companyId?: string
  ): Promise<TenantDelegationGrant | null>;
  listCompanyDelegations(companyId: string): Promise<TenantDelegationGrant[]>;
  listDelegationsForPlatformOwner(
    platformOwnerUid: string
  ): Promise<TenantDelegationGrant[]>;
  getAuditLogs(
    companyId?: string,
    opts?: { actorUid?: string }
  ): Promise<DelegationAccessAuditEntry[]>;
}

export class InMemoryPlatformDelegationStore implements PlatformDelegationStore {
  private readonly grants = new Map<string, TenantDelegationGrant>();
  private readonly auditLogs: DelegationAccessAuditEntry[] = [];
  private readonly nowMs: () => number;

  constructor(opts?: { nowMs?: () => number }) {
    this.nowMs = opts?.nowMs ?? (() => Date.now());
  }

  isDurable(): boolean {
    return false;
  }

  private appendAudit(
    entry: Omit<
      DelegationAccessAuditEntry,
      'id' | 'timestamp' | 'impersonatedEmployee'
    >
  ): void {
    const record: DelegationAccessAuditEntry = {
      ...entry,
      id: `del_aud_${this.nowMs()}_${crypto.randomBytes(4).toString('hex')}`,
      impersonatedEmployee: false,
      timestamp: new Date(this.nowMs()).toISOString(),
    };
    this.auditLogs.unshift(record);
    if (this.auditLogs.length > 500) {
      this.auditLogs.length = 500;
    }
  }

  async createDelegation(
    input: CreateDelegationInput
  ): Promise<TenantDelegationGrant> {
    const { grant } = validateAndBuildGrantData(input, this.nowMs());
    this.grants.set(grant.id, grant);
    this.appendAudit({
      eventType: 'delegation_granted',
      actorUid: input.grantedByUid,
      actorEmail: input.grantedByEmail,
      actorRole: input.grantedByRole,
      companyId: grant.companyId,
      resourceCategory: 'delegation_management',
      resourceId: grant.id,
      requestedOperation: 'grant',
      delegationId: grant.id,
      businessJustification: grant.businessJustification,
      outcome: 'allowed',
      reason: `Granted ${grant.permissionScope} delegation covering [${grant.authorizedCategories.join(', ')}] until ${grant.expiresAt}.`,
    });
    return cloneGrant(grant);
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
    const existing = this.grants.get(params.delegationId);
    if (!existing || existing.companyId !== params.companyId) {
      throw new Error('Delegation not found for this tenant.');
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
      throw new Error('READ_ONLY delegation cannot include write or admin operations.');
    }

    const nextExpiresAt = params.expiresAt ?? existing.expiresAt;
    const expMs = Date.parse(nextExpiresAt);
    if (!Number.isFinite(expMs) || expMs <= this.nowMs()) {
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

    const justification =
      sanitizeDelegationText(params.businessJustification, 500) ||
      existing.businessJustification;
    const updated: TenantDelegationGrant = {
      ...existing,
      permissionScope: nextScope,
      authorizedCategories: nextCategories,
      authorizedResources:
        params.authorizedResources && params.authorizedResources.length > 0
          ? params.authorizedResources
              .map((r) => sanitizeDelegationText(r, 128))
              .filter(Boolean)
          : existing.authorizedResources,
      permittedOperations: normalizeOperationsForScope(
        nextScope,
        params.permittedOperations ?? existing.permittedOperations
      ),
      expiresAt: new Date(expMs).toISOString(),
      businessJustification: justification,
      updatedAt: new Date(this.nowMs()).toISOString(),
    };

    this.grants.set(updated.id, updated);
    this.appendAudit({
      eventType: 'delegation_modified',
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      companyId: updated.companyId,
      resourceCategory: 'delegation_management',
      resourceId: updated.id,
      requestedOperation: 'modify',
      delegationId: updated.id,
      businessJustification: justification,
      outcome: 'allowed',
      reason: `Updated scope to ${updated.permissionScope} [${updated.authorizedCategories.join(', ')}].`,
    });

    return cloneGrant(updated);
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
    const existing = this.grants.get(params.delegationId);
    if (!existing) {
      throw new Error('Delegation not found for this tenant.');
    }
    if (existing.companyId !== params.companyId) {
      throw new Error(
        `TENANT_ISOLATION_VIOLATION: Delegation "${params.delegationId}" belongs to another tenant.`
      );
    }

    const nowIso = new Date(this.nowMs()).toISOString();
    const reason =
      sanitizeDelegationText(params.reason, 300) ||
      'Revoked immediately by Company Admin.';
    const updated: TenantDelegationGrant = {
      ...existing,
      status: 'revoked',
      revokedAt: nowIso,
      revokedByUid: params.actorUid,
      revocationReason: reason,
      updatedAt: nowIso,
    };

    this.grants.set(updated.id, updated);
    this.appendAudit({
      eventType: 'delegation_revoked',
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      companyId: updated.companyId,
      resourceCategory: 'delegation_management',
      resourceId: updated.id,
      requestedOperation: 'revoke',
      delegationId: updated.id,
      businessJustification: reason,
      outcome: 'allowed',
      reason,
    });

    return cloneGrant(updated);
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
    const deny = (
      code: DelegationAuthorizationResult['code'],
      reason: string,
      grant?: TenantDelegationGrant
    ): DelegationAuthorizationResult => {
      this.appendAudit({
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
      });
      return { allowed: false, code, reason };
    };

    if (!params.isPlatformOwner) {
      return deny(
        'NOT_PLATFORM_OWNER',
        'Caller does not hold verified Platform Owner status.'
      );
    }

    if (
      !params.targetCompanyExists ||
      !isValidDelegationFirestoreId(params.targetCompanyId)
    ) {
      return deny('TENANT_NOT_FOUND', 'Target tenant company does not exist.');
    }

    const delegationId = sanitizeDelegationText(params.delegationId ?? '', 128);
    if (!delegationId || !isValidDelegationFirestoreId(delegationId)) {
      return deny(
        'DELEGATION_REQUIRED',
        'Platform Owner access to tenant data requires an explicit active company delegation.'
      );
    }

    const grant = this.grants.get(delegationId) ?? null;
    const result = evaluateGrantAuthorization({
      grant,
      delegationId,
      actorUid: params.actorUid,
      targetCompanyId: params.targetCompanyId,
      resourceCategory: params.resourceCategory,
      resourceId: params.resourceId,
      operation: params.operation,
      nowMs: this.nowMs(),
    });

    if (!result.allowed) {
      return deny(result.code, result.reason, result.grant);
    }

    this.appendAudit({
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
    });

    return result;
  }

  async getDelegation(
    delegationId: string,
    companyId?: string
  ): Promise<TenantDelegationGrant | null> {
    const grant = this.grants.get(delegationId);
    if (!grant) return null;
    if (companyId && grant.companyId !== companyId) return null;
    const copy = cloneGrant(grant);
    if (copy.status === 'active' && Date.parse(copy.expiresAt) <= this.nowMs()) {
      copy.status = 'expired';
    }
    return copy;
  }

  async listCompanyDelegations(
    companyId: string
  ): Promise<TenantDelegationGrant[]> {
    const now = this.nowMs();
    return Array.from(this.grants.values())
      .filter((g) => g.companyId === companyId)
      .map((g) => {
        const copy = cloneGrant(g);
        if (copy.status === 'active' && Date.parse(copy.expiresAt) <= now) {
          copy.status = 'expired';
        }
        return copy;
      });
  }

  async listDelegationsForPlatformOwner(
    platformOwnerUid: string
  ): Promise<TenantDelegationGrant[]> {
    const now = this.nowMs();
    return Array.from(this.grants.values())
      .filter((g) => g.delegatedPlatformOwnerUid === platformOwnerUid)
      .map((g) => {
        const copy = cloneGrant(g);
        if (copy.status === 'active' && Date.parse(copy.expiresAt) <= now) {
          copy.status = 'expired';
        }
        return copy;
      });
  }

  async getAuditLogs(
    companyId?: string,
    opts?: { actorUid?: string }
  ): Promise<DelegationAccessAuditEntry[]> {
    let filtered = this.auditLogs;
    if (companyId) {
      filtered = filtered.filter((entry) => entry.companyId === companyId);
    } else if (opts?.actorUid) {
      const uid = opts.actorUid;
      const ownerDelegationIds = new Set(
        Array.from(this.grants.values())
          .filter((g) => g.delegatedPlatformOwnerUid === uid)
          .map((g) => g.id)
      );
      filtered = filtered.filter(
        (entry) =>
          entry.actorUid === uid ||
          (entry.delegationId ? ownerDelegationIds.has(entry.delegationId) : false)
      );
    }
    return filtered.map(cloneAudit);
  }
}
