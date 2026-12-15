import { auth } from './firebaseConfig.ts';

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

export interface PlatformCompanyMetadataDto {
  id: string;
  name: string;
  plan: 'starter' | 'growth' | 'enterprise';
  accountStatus: 'active' | 'trial' | 'suspended';
  createdAt: string;
}

export interface TenantDelegationGrantDto {
  id: string;
  companyId: string;
  authorizedResources: string[];
  authorizedCategories: DelegatedResourceCategory[];
  permittedOperations: Array<'read' | 'write' | 'admin'>;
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
  status: 'active' | 'revoked' | 'expired';
  revokedAt?: string;
  revokedByUid?: string;
  revocationReason?: string;
  updatedAt: string;
}

export interface DelegationAuditEntryDto {
  id: string;
  eventType:
    | 'delegation_granted'
    | 'delegation_modified'
    | 'delegation_revoked'
    | 'delegated_access_allowed'
    | 'delegated_access_denied';
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  impersonatedEmployee: boolean;
  companyId: string;
  resourceCategory: string;
  resourceId?: string;
  requestedOperation: string;
  delegationId?: string;
  businessJustification: string;
  timestamp: string;
  outcome: 'allowed' | 'denied';
  reason?: string;
}

export class PlatformApiError extends Error {
  code: string;
  status: number;

  constructor(message: string, code = 'PLATFORM_API_ERROR', status = 500) {
    super(message);
    this.name = 'PlatformApiError';
    this.code = code;
    this.status = status;
  }
}

async function getBearerHeaders(extra?: Record<string, string>): Promise<HeadersInit> {
  const user = auth?.currentUser;
  if (!user) {
    throw new PlatformApiError('Authenticated Firebase session required.', 'UNAUTHORIZED', 401);
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    throw new PlatformApiError(
      String(data.error || `Request failed with status ${res.status}`),
      String(data.code || 'PLATFORM_API_ERROR'),
      res.status
    );
  }
  return data as T;
}

export async function fetchPlatformCompanies(): Promise<PlatformCompanyMetadataDto[]> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/platform/companies', { method: 'GET', headers });
  const data = await parseJsonResponse<{ companies: PlatformCompanyMetadataDto[] }>(res);
  return data.companies ?? [];
}

export async function fetchPlatformDelegations(): Promise<{
  durablePersistenceApproved: boolean;
  delegations: TenantDelegationGrantDto[];
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/platform/delegations', { method: 'GET', headers });
  const data = await parseJsonResponse<{
    durablePersistenceApproved: boolean;
    delegations: TenantDelegationGrantDto[];
  }>(res);
  return {
    durablePersistenceApproved: Boolean(data.durablePersistenceApproved),
    delegations: data.delegations ?? [],
  };
}

export async function grantPlatformDelegation(params: {
  companyId: string;
  delegatedPlatformOwnerUid: string;
  delegatedPlatformOwnerEmail: string;
  authorizedCategories: DelegatedResourceCategory[];
  authorizedResources?: string[];
  permissionScope: DelegationPermissionScope;
  businessJustification: string;
  expiresAt: string;
}): Promise<TenantDelegationGrantDto> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/platform/delegations', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ delegation: TenantDelegationGrantDto }>(res);
  return data.delegation;
}

export async function revokePlatformDelegation(params: {
  delegationId: string;
  companyId: string;
  reason?: string;
}): Promise<TenantDelegationGrantDto> {
  const headers = await getBearerHeaders();
  const res = await fetch(
    `/api/platform/delegations/${encodeURIComponent(params.delegationId)}/revoke`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        companyId: params.companyId,
        reason: params.reason,
      }),
    }
  );
  const data = await parseJsonResponse<{ delegation: TenantDelegationGrantDto }>(res);
  return data.delegation;
}

export async function fetchPlatformDelegationAudit(): Promise<DelegationAuditEntryDto[]> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/platform/delegations/audit', {
    method: 'GET',
    headers,
  });
  const data = await parseJsonResponse<{ auditLogs: DelegationAuditEntryDto[] }>(res);
  return data.auditLogs ?? [];
}

export async function fetchDelegatedTenantResource(params: {
  companyId: string;
  category: DelegatedResourceCategory;
  delegationId: string;
  resourceId?: string;
}): Promise<{
  companyId: string;
  category: string;
  delegatedAccess: boolean;
  delegationId: string | null;
  data: Record<string, unknown>;
}> {
  const headers = await getBearerHeaders({
    'X-Delegation-Id': params.delegationId,
  });
  const qs = params.resourceId
    ? `?resourceId=${encodeURIComponent(params.resourceId)}`
    : '';
  const res = await fetch(
    `/api/platform/tenants/${encodeURIComponent(params.companyId)}/resources/${encodeURIComponent(params.category)}${qs}`,
    { method: 'GET', headers }
  );
  return parseJsonResponse(res);
}

export async function writeDelegatedTenantResource(params: {
  companyId: string;
  category: DelegatedResourceCategory;
  delegationId: string;
  resourceId?: string;
  payload: Record<string, unknown>;
}): Promise<{
  companyId: string;
  category: string;
  delegatedAccess: boolean;
  delegationId: string | null;
  data: Record<string, unknown>;
}> {
  const headers = await getBearerHeaders({
    'X-Delegation-Id': params.delegationId,
  });
  const res = await fetch(
    `/api/platform/tenants/${encodeURIComponent(params.companyId)}/resources/${encodeURIComponent(params.category)}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...params.payload,
        ...(params.resourceId ? { resourceId: params.resourceId } : {}),
      }),
    }
  );
  return parseJsonResponse(res);
}
