import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import {
  AdminSdkGovernancePersistenceAdapter,
  DEFAULT_FIRESTORE_DATABASE_ID,
  INTENDED_FIREBASE_PROJECT_ID,
  assertValidFirestoreId,
  probeAdminFirestoreAccess,
} from './adminGovernancePersistence.ts';
import type {
  AdminDocRefLike,
  AdminDocSnapshotLike,
  AdminFirestoreLike,
  AdminQueryLike,
  AdminTransactionLike,
} from './adminGovernancePersistence.ts';
import {
  AdminSdkPlatformDelegationStore,
  listPlatformCompaniesViaAdminSdk,
} from './adminPlatformDelegation.ts';
import {
  resolveCallerMembershipFromFirestore,
  validateFirebaseProjectAlignment,
  verifyFirebaseBearerToken,
  verifyLeadAccessFromFirestore,
} from './agentGovernance.ts';
import type { ServerCallerMembership, VerifiedCallerIdentity } from './agentGovernance.ts';
import { createProductionApp } from './app.ts';
import { InMemoryGovernancePersistenceAdapter } from './governancePersistence.ts';
import { InMemoryPlatformDelegationStore } from './platformDelegation.ts';
import type { PlatformCompanyMetadata } from './platformDelegation.ts';
import {
  FirestoreRateLimiter,
  RATE_LIMIT_BUCKETS_PATH,
  buildRateLimitBucketKey,
} from './rateLimiter.ts';

const COMPANY_A = 'comp_alpha';
const COMPANY_B = 'comp_beta';

interface ActorFixture {
  uid: string;
  email: string;
  companyId: string;
  role: ServerCallerMembership['role'];
  fullName: string;
  isSuperAdmin: boolean;
}

const ACTORS: Record<string, ActorFixture> = {
  token_admin_a: {
    uid: 'uid_admin_a',
    email: 'admin@alpha.test',
    companyId: COMPANY_A,
    role: 'company_admin',
    fullName: 'Alice Alpha Admin',
    isSuperAdmin: false,
  },
  token_mgr_a: {
    uid: 'uid_mgr_a',
    email: 'manager@alpha.test',
    companyId: COMPANY_A,
    role: 'sales_manager',
    fullName: 'Mike Alpha Manager',
    isSuperAdmin: false,
  },
  token_rep_a1: {
    uid: 'uid_rep_a1',
    email: 'rep1@alpha.test',
    companyId: COMPANY_A,
    role: 'sales_rep',
    fullName: 'Rita Alpha Rep',
    isSuperAdmin: false,
  },
  token_rep_a2: {
    uid: 'uid_rep_a2',
    email: 'rep2@alpha.test',
    companyId: COMPANY_A,
    role: 'sales_rep',
    fullName: 'Ryan Alpha Rep2',
    isSuperAdmin: false,
  },
  token_admin_b: {
    uid: 'uid_admin_b',
    email: 'admin@beta.test',
    companyId: COMPANY_B,
    role: 'company_admin',
    fullName: 'Bob Beta Admin',
    isSuperAdmin: false,
  },
  token_platform_owner: {
    uid: 'uid_platform_owner',
    email: 'owner@smartsales.platform',
    companyId: '',
    role: 'super_admin',
    fullName: 'Platform Owner',
    isSuperAdmin: true,
  },
};

const COMPANIES: Record<string, PlatformCompanyMetadata> = {
  [COMPANY_A]: {
    id: COMPANY_A,
    name: 'Alpha Logistics',
    plan: 'enterprise',
    accountStatus: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  [COMPANY_B]: {
    id: COMPANY_B,
    name: 'Beta Manufacturing',
    plan: 'growth',
    accountStatus: 'active',
    createdAt: '2026-01-02T00:00:00.000Z',
  },
};

async function startSaaSSecurityServer(opts?: {
  nowMs?: () => number;
  isProduction?: boolean;
  appUrl?: string;
  distDir?: string;
  checkRevokedFn?: (token: string) => Promise<void>;
}) {
  let currentNow = 1_770_000_000_000;
  const nowMs = opts?.nowMs ?? (() => currentNow);
  const delegationStore = new InMemoryPlatformDelegationStore({ nowMs });
  const persistence = new InMemoryGovernancePersistenceAdapter({
    durableVerified: true,
    schemaApprovalRequired: false,
    nowMs,
  });

  const tenantData: Record<
    string,
    {
      leads: Array<{ id: string; name: string; assignedTo: string }>;
      teamMembers: Array<{ uid: string; email: string; role: string }>;
      settings: Record<string, unknown>;
    }
  > = {
    [COMPANY_A]: {
      leads: [
        { id: 'lead_a_1', name: 'Alpha Lead One', assignedTo: 'uid_rep_a1' },
        { id: 'lead_a_2', name: 'Alpha Lead Two', assignedTo: 'uid_rep_a2' },
      ],
      teamMembers: [
        { uid: 'uid_admin_a', email: 'admin@alpha.test', role: 'company_admin' },
        { uid: 'uid_rep_a1', email: 'rep1@alpha.test', role: 'sales_rep' },
      ],
      settings: { territoryRouting: 'round_robin' },
    },
    [COMPANY_B]: {
      leads: [
        { id: 'lead_b_1', name: 'Beta Confidential Deal', assignedTo: 'uid_rep_b1' },
      ],
      teamMembers: [
        { uid: 'uid_admin_b', email: 'admin@beta.test', role: 'company_admin' },
      ],
      settings: { territoryRouting: 'manual' },
    },
  };

  const verifyTokenFn = async (
    authHeader: string | undefined
  ): Promise<VerifiedCallerIdentity> => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new Error('Missing token');
    }
    const token = authHeader.slice(7).trim();
    if (opts?.checkRevokedFn) {
      await opts.checkRevokedFn(token);
    }
    const actor = ACTORS[token];
    if (!actor) {
      throw new Error('Invalid token');
    }
    return {
      uid: actor.uid,
      email: actor.email,
      emailVerified: true,
      rawToken: token,
    };
  };

  const resolveMembershipFn = async (params: {
    identity: VerifiedCallerIdentity;
    requestedCompanyId?: string;
    delegationId?: string;
    resourceCategory?: Parameters<
      InMemoryPlatformDelegationStore['authorizeDelegatedAccess']
    >[0]['resourceCategory'];
    resourceId?: string;
    operation?: Parameters<
      InMemoryPlatformDelegationStore['authorizeDelegatedAccess']
    >[0]['operation'];
  }): Promise<ServerCallerMembership> => {
    const actor = ACTORS[params.identity.rawToken];
    if (!actor) {
      throw new Error('Unknown actor');
    }

    if (actor.isSuperAdmin) {
      if (!params.requestedCompanyId) {
        return {
          uid: actor.uid,
          companyId: '',
          role: 'super_admin',
          fullName: actor.fullName,
          isSuperAdmin: true,
          delegated: false,
        };
      }
      const authRes = await delegationStore.authorizeDelegatedAccess({
        delegationId: params.delegationId,
        actorUid: actor.uid,
        actorEmail: actor.email,
        isPlatformOwner: true,
        targetCompanyId: params.requestedCompanyId,
        targetCompanyExists: Boolean(COMPANIES[params.requestedCompanyId]),
        resourceCategory: params.resourceCategory ?? 'agent_governance',
        resourceId: params.resourceId,
        operation: params.operation ?? 'read',
      });
      if (!authRes.allowed || !authRes.grant) {
        throw new Error(`${authRes.code}: ${authRes.reason}`);
      }
      return {
        uid: actor.uid,
        companyId: params.requestedCompanyId,
        role: 'super_admin',
        fullName: actor.fullName,
        isSuperAdmin: true,
        delegated: true,
        delegationId: authRes.grant.id,
      };
    }

    if (
      params.requestedCompanyId &&
      params.requestedCompanyId !== actor.companyId
    ) {
      throw new Error(
        'Cross-company access denied: caller does not belong to requested companyId.'
      );
    }

    return {
      uid: actor.uid,
      companyId: actor.companyId,
      role: actor.role,
      fullName: actor.fullName,
      isSuperAdmin: false,
    };
  };

  const { app, readiness } = await createProductionApp({
    isProduction: opts?.isProduction ?? true,
    appUrl: opts?.appUrl ?? 'https://smartsales.example.com',
    distDir: opts?.distDir,
    mountFrontend: Boolean(opts?.distDir),
    delegationStore,
    agentOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      hmacSecret: 'sec_saas_test_key_0123456789abcdefghijklmnopqrstuvwxyz',
      nowMs,
      persistenceAdapter: persistence,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => Boolean(COMPANIES[cid]),
      verifyLeadAccessFn: async ({ membership, leadId }) => {
        const companyLeads = tenantData[membership.companyId]?.leads ?? [];
        const lead = companyLeads.find((l) => l.id === leadId);
        if (!lead) {
          return { accessible: false, reason: 'Lead belongs to another tenant.' };
        }
        if (
          membership.role === 'sales_rep' &&
          lead.assignedTo !== membership.uid
        ) {
          return {
            accessible: false,
            reason: 'Sales rep cannot access lead assigned to another rep.',
          };
        }
        return { accessible: true };
      },
    },
    platformOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      nowMs,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => Boolean(COMPANIES[cid]),
      listPlatformCompaniesFn: async () => Object.values(COMPANIES),
      tenantResourceHandler: {
        read: async ({ companyId, category }) => {
          const tenant = tenantData[companyId];
          if (!tenant) throw new Error('Tenant not found');
          if (category === 'crm_leads') return { leads: tenant.leads };
          if (category === 'team_members') return { members: tenant.teamMembers };
          if (category === 'workspace_settings') return { settings: tenant.settings };
          return { category, items: [] };
        },
        write: async ({ companyId, category, payload }) => {
          const tenant = tenantData[companyId];
          if (!tenant) throw new Error('Tenant not found');
          if (category === 'crm_leads' && typeof payload.name === 'string') {
            const newLead = {
              id: `lead_new_${tenant.leads.length + 1}`,
              name: payload.name,
              assignedTo: 'uid_admin_a',
            };
            tenant.leads.push(newLead);
            return { lead: newLead };
          }
          if (category === 'workspace_settings') {
            tenant.settings = { ...tenant.settings, ...payload };
            return { settings: tenant.settings };
          }
          return { updated: true };
        },
      },
    },
  });

  readiness.markReady();

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    delegationStore,
    readiness,
    advanceTime: (ms: number) => {
      currentNow += ms;
    },
    getNow: () => currentNow,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function signTestJwt(params: {
  privateKey: string;
  kid: string;
  aud: string;
  iss: string;
  sub: string;
  email: string;
  emailVerified: boolean;
  exp: number;
  iat: number;
}): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: params.kid })
  ).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: params.aud,
      iss: params.iss,
      sub: params.sub,
      email: params.email,
      email_verified: params.emailVerified,
      exp: params.exp,
      iat: params.iat,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = signer.sign(params.privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

test('SaaS Security 1–4: Tenant isolation & Sales Rep RBAC boundaries', async () => {
  const srv = await startSaaSSecurityServer();
  try {
    // 1. Company A cannot read Company B leads
    const crossRead = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_B}/resources/crm_leads`,
      { headers: { Authorization: 'Bearer token_admin_a' } }
    );
    assert.equal(crossRead.status, 403);
    assert.equal(
      ((await crossRead.json()) as { code: string }).code,
      'TENANT_ISOLATION_VIOLATION'
    );

    // 2. Company A cannot modify Company B leads or policies
    const crossWrite = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_B}/resources/crm_leads`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_admin_a',
        },
        body: JSON.stringify({ name: 'Injected Cross-Tenant Lead' }),
      }
    );
    assert.equal(crossWrite.status, 403);
    assert.equal(
      ((await crossWrite.json()) as { code: string }).code,
      'TENANT_ISOLATION_VIOLATION'
    );

    // 3. Company A cannot access Company B employees
    const crossEmployees = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_B}/resources/team_members`,
      { headers: { Authorization: 'Bearer token_admin_a' } }
    );
    assert.equal(crossEmployees.status, 403);
    assert.equal(
      ((await crossEmployees.json()) as { code: string }).code,
      'TENANT_ISOLATION_VIOLATION'
    );

    // 4. Sales Rep cannot exceed permissions (directory, workspace settings, policy, emergency-stop, other rep lead)
    const repDirectory = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/team_members`,
      { headers: { Authorization: 'Bearer token_rep_a1' } }
    );
    assert.equal(repDirectory.status, 403);

    const repSettingsWrite = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/workspace_settings`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_rep_a1',
        },
        body: JSON.stringify({ territoryRouting: 'hijacked' }),
      }
    );
    assert.equal(repSettingsWrite.status, 403);

    const repPolicyUpdate = await fetch(`${srv.baseUrl}/api/agents/policy`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_rep_a1',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        agentId: 'follow_up',
        updates: { status: 'paused' },
      }),
    });
    assert.equal(repPolicyUpdate.status, 403);

    const repOtherLead = await fetch(
      `${srv.baseUrl}/api/agents/approvals/register`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_rep_a1',
        },
        body: JSON.stringify({
          companyId: COMPANY_A,
          approval: {
            id: 'apr_cross_rep_1',
            taskId: 'task_1',
            agentId: 'follow_up',
            payload: {
              kind: 'create_internal_note',
              leadId: 'lead_a_2', // assigned to uid_rep_a2
              note: 'Should be blocked',
            },
          },
        }),
      }
    );
    assert.equal(repOtherLead.status, 403);
  } finally {
    await srv.close();
  }
});

test('SaaS Security 5–12 & 17: Platform Owner separation, explicit scoped delegation, expiry, revocation, cross-tenant block, non-impersonation & immutable audit', async () => {
  const srv = await startSaaSSecurityServer();
  try {
    // 5a. Platform Owner CAN read platform-level company metadata without tenant PII
    const platformCompanies = await fetch(
      `${srv.baseUrl}/api/platform/companies`,
      { headers: { Authorization: 'Bearer token_platform_owner' } }
    );
    assert.equal(platformCompanies.status, 200);
    const compBody = (await platformCompanies.json()) as {
      companies: Array<Record<string, unknown>>;
    };
    assert.equal(compBody.companies.length, 2);
    assert.equal('leads' in compBody.companies[0], false);
    assert.equal('teamMembers' in compBody.companies[0], false);

    // 5b. Platform Owner CANNOT access tenant leads or agent governance WITHOUT delegation
    const noDelTenant = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/crm_leads`,
      { headers: { Authorization: 'Bearer token_platform_owner' } }
    );
    assert.equal(noDelTenant.status, 403);
    assert.equal(
      ((await noDelTenant.json()) as { code: string }).code,
      'DELEGATION_REQUIRED'
    );

    const noDelGov = await fetch(
      `${srv.baseUrl}/api/agents/governance?companyId=${COMPANY_A}`,
      { headers: { Authorization: 'Bearer token_platform_owner' } }
    );
    assert.equal(noDelGov.status, 403);
    assert.equal(
      ((await noDelGov.json()) as { code: string }).code,
      'DELEGATION_REQUIRED'
    );

    // Platform Owner CANNOT self-grant delegation
    const selfGrant = await fetch(`${srv.baseUrl}/api/platform/delegations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_platform_owner',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
        delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
        authorizedCategories: ['crm_leads'],
        permissionScope: 'READ_ONLY',
        businessJustification: 'Attempted self-grant must fail',
        expiresAt: new Date(srv.getNow() + 60_000).toISOString(),
      }),
    });
    assert.equal(selfGrant.status, 403);

    // 6 & 7. Company A Admin grants READ_ONLY delegation limited to ['crm_leads']
    const grantReadRes = await fetch(`${srv.baseUrl}/api/platform/delegations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
        delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
        authorizedCategories: ['crm_leads'],
        permissionScope: 'READ_ONLY',
        businessJustification: 'Investigate lead sync issue #442',
        expiresAt: new Date(srv.getNow() + 60 * 60 * 1000).toISOString(),
      }),
    });
    assert.equal(grantReadRes.status, 201);
    const readDelegation = (
      (await grantReadRes.json()) as { delegation: { id: string } }
    ).delegation;

    // 6. Platform Owner allowed strictly on delegated scope ('crm_leads' read)
    const allowedRead = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/crm_leads`,
      {
        headers: {
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': readDelegation.id,
        },
      }
    );
    assert.equal(allowedRead.status, 200);
    const allowedBody = (await allowedRead.json()) as {
      actorRole: string;
      delegatedAccess: boolean;
      delegationId: string;
    };
    // 12. Platform Owner identity is never impersonated as an employee
    assert.equal(allowedBody.actorRole, 'super_admin');
    assert.equal(allowedBody.delegatedAccess, true);
    assert.equal(allowedBody.delegationId, readDelegation.id);

    // Out-of-scope category ('team_members') rejected
    const outOfScopeCategory = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/team_members`,
      {
        headers: {
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': readDelegation.id,
        },
      }
    );
    assert.equal(outOfScopeCategory.status, 403);
    assert.equal(
      ((await outOfScopeCategory.json()) as { code: string }).code,
      'DELEGATION_SCOPE_VIOLATION'
    );

    // 7. READ_ONLY delegation blocks writes
    const readOnlyWriteBlock = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/crm_leads`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': readDelegation.id,
        },
        body: JSON.stringify({ name: 'Should Be Blocked Under READ_ONLY' }),
      }
    );
    assert.equal(readOnlyWriteBlock.status, 403);
    assert.equal(
      ((await readOnlyWriteBlock.json()) as { code: string }).code,
      'DELEGATION_SCOPE_VIOLATION'
    );

    // 11. Cross-tenant delegation (Company A grant used against Company B) rejected
    const crossTenantDel = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_B}/resources/crm_leads`,
      {
        headers: {
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': readDelegation.id,
        },
      }
    );
    assert.equal(crossTenantDel.status, 403);
    assert.equal(
      ((await crossTenantDel.json()) as { code: string }).code,
      'TENANT_ISOLATION_VIOLATION'
    );

    // 8. READ_WRITE delegation allows ONLY authorized categories (crm_leads + agent_policies)
    const grantRwRes = await fetch(`${srv.baseUrl}/api/platform/delegations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
        delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
        authorizedCategories: ['crm_leads', 'agent_policies'],
        permissionScope: 'READ_WRITE',
        businessJustification: 'Support repair of lead policy & test lead',
        expiresAt: new Date(srv.getNow() + 60_000).toISOString(),
      }),
    });
    assert.equal(grantRwRes.status, 201);
    const rwDelegation = (
      (await grantRwRes.json()) as { delegation: { id: string } }
    ).delegation;

    const rwLeadWrite = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/crm_leads`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': rwDelegation.id,
        },
        body: JSON.stringify({ name: 'Delegated Support Lead' }),
      }
    );
    assert.equal(rwLeadWrite.status, 200);

    const rwUnauthorizedCategory = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/workspace_settings`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': rwDelegation.id,
        },
        body: JSON.stringify({ territoryRouting: 'hijack' }),
      }
    );
    assert.equal(rwUnauthorizedCategory.status, 403);
    assert.equal(
      ((await rwUnauthorizedCategory.json()) as { code: string }).code,
      'DELEGATION_SCOPE_VIOLATION'
    );

    // 10. Revoked delegation is rejected immediately
    const revokeRes = await fetch(
      `${srv.baseUrl}/api/platform/delegations/${readDelegation.id}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_admin_a',
        },
        body: JSON.stringify({ reason: 'Support ticket resolved early' }),
      }
    );
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/crm_leads`,
      {
        headers: {
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': readDelegation.id,
        },
      }
    );
    assert.equal(afterRevoke.status, 403);
    assert.equal(
      ((await afterRevoke.json()) as { code: string }).code,
      'DELEGATION_REVOKED'
    );

    // 9. Expired delegation is rejected
    srv.advanceTime(61_000);
    const afterExpiry = await fetch(
      `${srv.baseUrl}/api/platform/tenants/${COMPANY_A}/resources/crm_leads`,
      {
        headers: {
          Authorization: 'Bearer token_platform_owner',
          'X-Delegation-Id': rwDelegation.id,
        },
      }
    );
    assert.equal(afterExpiry.status, 403);
    assert.equal(
      ((await afterExpiry.json()) as { code: string }).code,
      'DELEGATION_EXPIRED'
    );

    // 17. Immutable audit log verification (all grants, allowed accesses, denials, revocations recorded with impersonatedEmployee: false)
    const auditRes = await fetch(`${srv.baseUrl}/api/platform/delegations/audit`, {
      headers: { Authorization: 'Bearer token_admin_a' },
    });
    assert.equal(auditRes.status, 200);
    const auditData = (await auditRes.json()) as {
      auditLogs: Array<{
        eventType: string;
        impersonatedEmployee: boolean;
        actorRole: string;
        outcome: string;
      }>;
    };
    const eventTypes = new Set(auditData.auditLogs.map((e) => e.eventType));
    assert.equal(eventTypes.has('delegation_granted'), true);
    assert.equal(eventTypes.has('delegated_access_allowed'), true);
    assert.equal(eventTypes.has('delegated_access_denied'), true);
    assert.equal(eventTypes.has('delegation_revoked'), true);
    assert.equal(
      auditData.auditLogs.every((e) => e.impersonatedEmployee === false),
      true
    );

    // Immutability check: mutating returned logs does not mutate internal audit store
    auditData.auditLogs[0].outcome = 'tampered';
    const recheckLogs = await srv.delegationStore.getAuditLogs(COMPANY_A);
    assert.notEqual(recheckLogs[0].outcome, 'tampered');
  } finally {
    await srv.close();
  }
});

test('SaaS Security 13–15: Auth failures (401), token revocation, forged companyId (403), and un-delegated Firestore membership fail-closed', async () => {
  // Real RS256 cryptographic signature & revocation test
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const validJwt = signTestJwt({
    privateKey,
    kid: 'test-kid-1',
    aud: INTENDED_FIREBASE_PROJECT_ID,
    iss: `https://securetoken.google.com/${INTENDED_FIREBASE_PROJECT_ID}`,
    sub: 'uid_verified_1',
    email: 'verified@alpha.test',
    emailVerified: true,
    exp: nowSec + 600,
    iat: nowSec - 10,
  });

  const verified = await verifyFirebaseBearerToken(`Bearer ${validJwt}`, {
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    certsOverride: { 'test-kid-1': publicKey },
    nowMs: () => nowSec * 1000,
  });
  assert.equal(verified.uid, 'uid_verified_1');

  // Revoked token rejected by checkRevokedFn
  await assert.rejects(
    () =>
      verifyFirebaseBearerToken(`Bearer ${validJwt}`, {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        certsOverride: { 'test-kid-1': publicKey },
        nowMs: () => nowSec * 1000,
        checkRevokedFn: async () => {
          throw new Error('Firebase ID token has been revoked.');
        },
      }),
    /revoked/
  );

  // Tampered payload rejected
  const jwtParts = validJwt.split('.');
  const tamperedJwt = `${jwtParts[0]}.${jwtParts[1]}.tampered_sig`;
  await assert.rejects(
    () =>
      verifyFirebaseBearerToken(`Bearer ${tamperedJwt}`, {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        certsOverride: { 'test-kid-1': publicKey },
        nowMs: () => nowSec * 1000,
      }),
    /signature/
  );

  let revokedMode = false;
  const srv = await startSaaSSecurityServer({
    checkRevokedFn: async (token) => {
      if (revokedMode && token === 'token_admin_a') {
        throw new Error('Token revoked');
      }
    },
  });

  try {
    // 13. Missing auth token returns 401
    const unauthPlatform = await fetch(`${srv.baseUrl}/api/platform/companies`);
    assert.equal(unauthPlatform.status, 401);

    const unauthAgent = await fetch(
      `${srv.baseUrl}/api/agents/governance?companyId=${COMPANY_A}`
    );
    assert.equal(unauthAgent.status, 401);

    // 14. Invalid & revoked token returns 401
    const invalidToken = await fetch(`${srv.baseUrl}/api/platform/companies`, {
      headers: { Authorization: 'Bearer not_a_valid_token' },
    });
    assert.equal(invalidToken.status, 401);

    revokedMode = true;
    const revokedToken = await fetch(`${srv.baseUrl}/api/platform/companies`, {
      headers: { Authorization: 'Bearer token_admin_a' },
    });
    assert.equal(revokedToken.status, 401);
    revokedMode = false;

    // 15. Client-forged companyId cannot bypass tenant checks
    const forgedTask = await fetch(`${srv.baseUrl}/api/agents/tasks/record`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_B,
        task: {
          id: 'forged_task_1',
          companyId: COMPANY_B,
          assignedAgentId: 'follow_up',
          status: 'completed',
        },
      }),
    });
    assert.equal(forgedTask.status, 403);
    assert.equal(
      ((await forgedTask.json()) as { code: string }).code,
      'TENANT_ISOLATION_VIOLATION'
    );

    const forgedDelegation = await fetch(
      `${srv.baseUrl}/api/platform/delegations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_admin_a',
        },
        body: JSON.stringify({
          companyId: COMPANY_B,
          delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
          delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
          authorizedCategories: ['crm_leads'],
          permissionScope: 'READ_ONLY',
          businessJustification: 'Forged cross-tenant delegation',
          expiresAt: new Date(srv.getNow() + 60_000).toISOString(),
        }),
      }
    );
    assert.equal(forgedDelegation.status, 403);
    assert.equal(
      ((await forgedDelegation.json()) as { code: string }).code,
      'TENANT_ISOLATION_VIOLATION'
    );

    // Direct call to resolveCallerMembershipFromFirestore denies super_admin without delegationStore
    const { db: superOnlyDb } = createMockAdminFirestore({
      'superAdmins/uid_platform_owner': {
        uid: 'uid_platform_owner',
        email: 'owner@smartsales.platform',
      },
    });
    await assert.rejects(
      () =>
        resolveCallerMembershipFromFirestore({
          projectId: INTENDED_FIREBASE_PROJECT_ID,
          identity: {
            uid: 'uid_platform_owner',
            email: 'owner@smartsales.platform',
            emailVerified: true,
            rawToken: 'tok',
          },
          requestedCompanyId: COMPANY_A,
          firestoreClient: superOnlyDb,
        }),
      /DELEGATION_REQUIRED/
    );
  } finally {
    await srv.close();
  }
});

test('SaaS Security 16 & Cloud Run Hardening: Admin SDK ID/path validation, IAM probe, Helmet, APP_URL CORS, /healthz, /api 404 & alignment independence', async () => {
  // 16. Admin SDK rejects path traversal / invalid IDs before accessing Firestore
  assert.throws(() => assertValidFirestoreId('../other_company', 'companyId'));
  assert.throws(() => assertValidFirestoreId('comp/subdoc', 'companyId'));
  assert.throws(() => assertValidFirestoreId('', 'docId'));

  const adapter = new AdminSdkGovernancePersistenceAdapter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
    firestoreClient: {
      doc: () => {
        throw new Error('Should not be reached on invalid ID');
      },
      collection: () => ({
        where: () => ({} as never),
        orderBy: () => ({} as never),
        limit: () => ({} as never),
        get: async () => ({ docs: [] }),
      }),
      collectionGroup: () => ({} as never),
      runTransaction: async () => {
        throw new Error('Unexpected tx');
      },
      batch: () => ({
        set: () => {},
        create: () => {},
        commit: async () => {},
      }),
    },
  });

  const stopBad = await adapter.getEmergencyStopState({
    companyId: '../escape_tenant',
    uid: 'uid_1',
    fullName: 'Bad',
    role: 'company_admin',
    bearerToken: 'tok',
    correlationId: 'cor_1',
  });
  assert.equal(stopBad.verified, false);
  assert.equal(stopBad.state.emergencyStop, true);
  assert.match(stopBad.error || '', /INVALID_FIRESTORE_ID/);

  // Non-mutating IAM probe reports permission denied cleanly
  const probeDenied = await probeAdminFirestoreAccess({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: {
      doc: () => ({} as never),
      collection: () => ({
        where: () => ({} as never),
        orderBy: () => ({} as never),
        limit: () => ({
          where: () => ({} as never),
          orderBy: () => ({} as never),
          limit: () => ({} as never),
          get: async () => {
            throw new Error('7 PERMISSION_DENIED');
          },
        }),
        get: async () => ({ docs: [] }),
      }),
      collectionGroup: () => ({} as never),
      runTransaction: async () => {
        throw new Error('Unused');
      },
      batch: () => ({} as never),
    },
  });
  assert.equal(probeDenied.ok, false);
  assert.match(probeDenied.error || '', /PERMISSION_DENIED/);

  // Alignment never falls back to firebase-applet-config.json (ultra-calculus-01w5c)
  const prevBackend = process.env.FIREBASE_PROJECT_ID;
  const prevClient = process.env.VITE_FIREBASE_PROJECT_ID;
  const prevClientOverride = process.env.CLIENT_FIREBASE_PROJECT_ID;
  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'smartsales-dist-'));
  fs.writeFileSync(path.join(tmpDist, 'index.html'), '<html><body>ok</body></html>');

  try {
    process.env.FIREBASE_PROJECT_ID = INTENDED_FIREBASE_PROJECT_ID;
    delete process.env.VITE_FIREBASE_PROJECT_ID;
    delete process.env.CLIENT_FIREBASE_PROJECT_ID;
    const report = validateFirebaseProjectAlignment();
    assert.notEqual(report.clientProjectId, 'ultra-calculus-01w5c');
  } finally {
    if (prevBackend === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = prevBackend;
    if (prevClient === undefined) delete process.env.VITE_FIREBASE_PROJECT_ID;
    else process.env.VITE_FIREBASE_PROJECT_ID = prevClient;
    if (prevClientOverride === undefined) delete process.env.CLIENT_FIREBASE_PROJECT_ID;
    else process.env.CLIENT_FIREBASE_PROJECT_ID = prevClientOverride;
  }

  // Express Hardening: /healthz, Helmet, APP_URL CORS, /api/* 404, SPA fallback
  const srv = await startSaaSSecurityServer({
    isProduction: true,
    appUrl: 'https://smartsales-app.run.app',
    distDir: tmpDist,
  });

  try {
    // /healthz returns 200 { status: 'ok' } without secrets
    const healthz = await fetch(`${srv.baseUrl}/healthz`);
    assert.equal(healthz.status, 200);
    const hzBody = (await healthz.json()) as Record<string, unknown>;
    assert.deepEqual(hzBody, { status: 'ok' });
    assert.equal(healthz.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      healthz.headers.get('cross-origin-opener-policy'),
      'same-origin-allow-popups'
    );
    assert.equal(Boolean(healthz.headers.get('content-security-policy')), true);

    // CORS allows APP_URL origin (without wildcard '*') and blocks unknown Origin
    const allowedOriginRes = await fetch(`${srv.baseUrl}/api/agents/health`, {
      headers: { Origin: 'https://smartsales-app.run.app' },
    });
    assert.equal(allowedOriginRes.status, 200);
    assert.equal(
      allowedOriginRes.headers.get('access-control-allow-origin'),
      'https://smartsales-app.run.app'
    );

    const evilOriginRes = await fetch(`${srv.baseUrl}/api/agents/health`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    assert.equal(evilOriginRes.status, 403);
    assert.equal(
      evilOriginRes.headers.get('access-control-allow-origin'),
      null
    );

    // Unmatched /api/* returns JSON 404 instead of SPA index.html
    const api404 = await fetch(`${srv.baseUrl}/api/does-not-exist`);
    assert.equal(api404.status, 404);
    assert.equal(((await api404.json()) as { code: string }).code, 'NOT_FOUND');

    // Non-API route serves SPA index.html
    const spaRes = await fetch(`${srv.baseUrl}/dashboard`);
    assert.equal(spaRes.status, 200);
    assert.match(await spaRes.text(), /<html><body>ok<\/body><\/html>/);

    // Graceful shutdown flips /healthz to 503 immediately
    srv.readiness.markShuttingDown();
    const shuttingDownHealthz = await fetch(`${srv.baseUrl}/healthz`);
    assert.equal(shuttingDownHealthz.status, 503);
  } finally {
    await srv.close();
    fs.rmSync(tmpDist, { recursive: true, force: true });
  }
});

function createMockAdminFirestore(
  seed: Record<string, Record<string, unknown>> = {}
): {
  db: AdminFirestoreLike;
  rawDocs: Map<string, Record<string, unknown>>;
  setFailure: (err: Error | null) => void;
} {
  const docs = new Map<string, Record<string, unknown>>(
    Object.entries(seed).map(([k, v]) => [k, { ...v }])
  );
  const versions = new Map<string, number>();
  for (const key of docs.keys()) {
    versions.set(key, 1);
  }
  const bumpVersion = (key: string) => {
    versions.set(key, (versions.get(key) ?? 0) + 1);
  };

  let simulatedError: Error | null = null;
  const checkFailure = () => {
    if (simulatedError) throw simulatedError;
  };

  const normalizeComparable = (val: unknown): number | string | boolean | null => {
    if (val instanceof Timestamp) return val.toMillis();
    if (val && typeof val === 'object' && typeof (val as { toMillis?: () => number }).toMillis === 'function') {
      return (val as { toMillis: () => number }).toMillis();
    }
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return val;
    }
    return null;
  };

  const buildQuery = (
    matchFn: (docPath: string) => boolean,
    filters: Array<{
      field: string;
      op: '==' | 'in' | '<' | '<=' | '>' | '>=';
      value: unknown;
    }> = [],
    orders: Array<{ field: string; dir: 'asc' | 'desc' }> = [],
    limitCount?: number
  ): AdminQueryLike => ({
    where: (field, op, value) =>
      buildQuery(matchFn, [...filters, { field, op, value }], orders, limitCount),
    orderBy: (field, dir = 'asc') =>
      buildQuery(matchFn, filters, [...orders, { field, dir }], limitCount),
    limit: (n) => buildQuery(matchFn, filters, orders, n),
    get: async () => {
      checkFailure();
      let matched = Array.from(docs.entries())
        .filter(([p]) => matchFn(p))
        .map(([p, d]) => ({
          id: p.split('/').pop() ?? p,
          data: { ...d },
        }));

      for (const f of filters) {
        matched = matched.filter(({ data }) => {
          const val = data[f.field];
          if (f.op === '==') return val === f.value;
          if (f.op === 'in' && Array.isArray(f.value)) return f.value.includes(val);
          const av = normalizeComparable(val);
          const bv = normalizeComparable(f.value);
          if (av === null || bv === null) return false;
          if (f.op === '<') return av < bv;
          if (f.op === '<=') return av <= bv;
          if (f.op === '>') return av > bv;
          if (f.op === '>=') return av >= bv;
          return false;
        });
      }

      for (const o of orders) {
        matched.sort((a, b) => {
          const av = normalizeComparable(a.data[o.field]);
          const bv = normalizeComparable(b.data[o.field]);
          if (av === bv) return 0;
          if (av === null) return 1;
          if (bv === null) return -1;
          const cmp = av < bv ? -1 : 1;
          return o.dir === 'desc' ? -cmp : cmp;
        });
      }

      if (typeof limitCount === 'number') {
        matched = matched.slice(0, limitCount);
      }

      return {
        docs: matched.map((item) => ({
          exists: true,
          id: item.id,
          data: () => ({ ...item.data }),
        })),
      };
    },
  });

  const makeRef = (docPath: string): AdminDocRefLike => ({
    id: docPath.split('/').pop() ?? docPath,
    path: docPath,
    get: async (): Promise<AdminDocSnapshotLike> => {
      checkFailure();
      const found = docs.get(docPath);
      return {
        exists: Boolean(found),
        id: docPath.split('/').pop() ?? docPath,
        data: () => (found ? { ...found } : undefined),
      };
    },
    set: async (data, options) => {
      checkFailure();
      const existing = options?.merge ? docs.get(docPath) ?? {} : {};
      docs.set(docPath, { ...existing, ...data });
      bumpVersion(docPath);
    },
    create: async (data) => {
      checkFailure();
      if (docs.has(docPath)) {
        const err = new Error(`ALREADY_EXISTS: ${docPath}`) as Error & {
          code?: number;
        };
        err.code = 6;
        throw err;
      }
      docs.set(docPath, { ...data });
      bumpVersion(docPath);
    },
    delete: async () => {
      checkFailure();
      docs.delete(docPath);
      bumpVersion(docPath);
    },
  });

  const db: AdminFirestoreLike = {
    doc: (docPath) => makeRef(docPath),
    collection: (collectionPath) => {
      const prefix = `${collectionPath}/`;
      const depth = collectionPath.split('/').length + 1;
      return buildQuery(
        (p) => p.startsWith(prefix) && p.split('/').length === depth
      );
    },
    collectionGroup: (collectionId) =>
      buildQuery((p) => {
        const parts = p.split('/');
        return parts.length >= 2 && parts[parts.length - 2] === collectionId;
      }),
    runTransaction: async <T>(fn: (tx: import('./adminGovernancePersistence.ts').AdminTransactionLike) => Promise<T>) => {
      const maxAttempts = 8;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        checkFailure();
        const readVersions = new Map<string, number>();
        const ops: Array<() => void> = [];
        const tx: import('./adminGovernancePersistence.ts').AdminTransactionLike = {
          get: async (ref) => {
            checkFailure();
            // Microtask yield makes concurrent burst calls interleave realistically for OCC testing
            await Promise.resolve();
            readVersions.set(ref.path, versions.get(ref.path) ?? 0);
            return ref.get();
          },
          set: (ref, data, options) => {
            ops.push(() => {
              const existing = options?.merge ? docs.get(ref.path) ?? {} : {};
              docs.set(ref.path, { ...existing, ...data });
              bumpVersion(ref.path);
            });
          },
          create: (ref, data) => {
            ops.push(() => {
              if (docs.has(ref.path)) {
                const err = new Error(`ALREADY_EXISTS: ${ref.path}`) as Error & {
                  code?: number;
                };
                err.code = 6;
                throw err;
              }
              docs.set(ref.path, { ...data });
              bumpVersion(ref.path);
            });
          },
        };
        const result = await fn(tx);
        let conflicted = false;
        for (const [readPath, ver] of readVersions.entries()) {
          if ((versions.get(readPath) ?? 0) !== ver) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) {
          if (attempt === maxAttempts) {
            throw new Error('10 ABORTED: Transaction contention limit exceeded.');
          }
          continue;
        }
        for (const op of ops) op();
        return result;
      }
      throw new Error('Transaction failed unexpectedly.');
    },
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (ref, data, options) => {
          ops.push(() => {
            const existing = options?.merge ? docs.get(ref.path) ?? {} : {};
            docs.set(ref.path, { ...existing, ...data });
            bumpVersion(ref.path);
          });
        },
        create: (ref, data) => {
          ops.push(() => {
            if (docs.has(ref.path)) {
              const err = new Error(`ALREADY_EXISTS: ${ref.path}`) as Error & {
                code?: number;
              };
              err.code = 6;
              throw err;
            }
            docs.set(ref.path, { ...data });
            bumpVersion(ref.path);
          });
        },
        delete: (ref) => {
          ops.push(() => {
            docs.delete(ref.path);
            bumpVersion(ref.path);
          });
        },
        commit: async () => {
          checkFailure();
          for (const op of ops) op();
        },
      };
    },
  };

  return {
    db,
    rawDocs: docs,
    setFailure: (err: Error | null) => {
      simulatedError = err;
    },
  };
}

test('Phase 6 Option 1: AdminSdkPlatformDelegationStore uses native Timestamps, enforces immediate revocation & cross-tenant isolation, and protects execution grants durably', async () => {
  let currentNow = 1_775_000_000_000;
  const nowMs = () => currentNow;

  const { db, rawDocs } = createMockAdminFirestore({
    [`superAdmins/${ACTORS.token_platform_owner.uid}`]: {
      uid: ACTORS.token_platform_owner.uid,
      email: ACTORS.token_platform_owner.email,
    },
    [`companies/${COMPANY_A}`]: {
      id: COMPANY_A,
      name: 'Alpha Logistics',
      domain: 'alpha.test',
      ownerId: ACTORS.token_admin_a.uid,
      plan: 'enterprise',
      accountStatus: 'active',
      createdAt: Timestamp.fromMillis(1_770_000_000_000),
      updatedAt: Timestamp.fromMillis(1_770_000_000_000),
    },
    [`companies/${COMPANY_A}/users/${ACTORS.token_admin_a.uid}`]: {
      uid: ACTORS.token_admin_a.uid,
      companyId: COMPANY_A,
      fullName: ACTORS.token_admin_a.fullName,
      email: ACTORS.token_admin_a.email,
      role: 'company_admin',
    },
    [`companies/${COMPANY_A}/leads/lead_a_1`]: {
      id: 'lead_a_1',
      companyId: COMPANY_A,
      fullName: 'Alpha Lead One',
      assignedTo: ACTORS.token_rep_a1.uid,
      createdBy: ACTORS.token_admin_a.uid,
    },
    [`companies/${COMPANY_B}`]: {
      id: COMPANY_B,
      name: 'Beta Manufacturing',
      domain: 'beta.test',
      ownerId: ACTORS.token_admin_b.uid,
      plan: 'growth',
      accountStatus: 'active',
      createdAt: Timestamp.fromMillis(1_770_000_100_000),
      updatedAt: Timestamp.fromMillis(1_770_000_100_000),
    },
    [`companies/${COMPANY_B}/users/${ACTORS.token_admin_b.uid}`]: {
      uid: ACTORS.token_admin_b.uid,
      companyId: COMPANY_B,
      fullName: ACTORS.token_admin_b.fullName,
      email: ACTORS.token_admin_b.email,
      role: 'company_admin',
    },
    [`platformSubscriptions/${COMPANY_A}`]: {
      companyId: COMPANY_A,
      name: 'Alpha Logistics',
      plan: 'enterprise',
      accountStatus: 'active',
      createdAt: Timestamp.fromMillis(1_770_000_000_000),
    },
  });

  const storeInstanceA = new AdminSdkPlatformDelegationStore({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });
  const storeInstanceB = new AdminSdkPlatformDelegationStore({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });

  assert.equal(storeInstanceA.isDurable(), true);

  // 1. Grant created via instance A stores native Firestore Timestamps
  const grant = await storeInstanceA.createDelegation({
    companyId: COMPANY_A,
    grantedByUid: ACTORS.token_admin_a.uid,
    grantedByName: ACTORS.token_admin_a.fullName,
    grantedByEmail: ACTORS.token_admin_a.email,
    grantedByRole: 'company_admin',
    delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
    delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
    authorizedCategories: ['crm_leads', 'agent_approvals', 'agent_governance'],
    permissionScope: 'READ_WRITE',
    businessJustification: 'Phase 6 durable delegation verification',
    expiresAt: new Date(currentNow + 3_600_000).toISOString(),
  });

  const storedGrant = rawDocs.get(
    `companies/${COMPANY_A}/platformDelegations/${grant.id}`
  );
  assert.ok(storedGrant);
  assert.equal(storedGrant.createdAt instanceof Timestamp, true);
  assert.equal(storedGrant.startsAt instanceof Timestamp, true);
  assert.equal(storedGrant.expiresAt instanceof Timestamp, true);
  assert.equal(storedGrant.updatedAt instanceof Timestamp, true);
  assert.equal(storedGrant.revokedAt, null);

  // 2. Non-cached cross-instance authorization succeeds when active
  const authOk = await storeInstanceB.authorizeDelegatedAccess({
    delegationId: grant.id,
    actorUid: ACTORS.token_platform_owner.uid,
    actorEmail: ACTORS.token_platform_owner.email,
    isPlatformOwner: true,
    targetCompanyId: COMPANY_A,
    targetCompanyExists: true,
    resourceCategory: 'crm_leads',
    operation: 'read',
  });
  assert.equal(authOk.allowed, true);

  // 3. Cross-tenant revocation attempt from Company B Admin is rejected with TENANT_ISOLATION_VIOLATION
  await assert.rejects(
    () =>
      storeInstanceB.revokeDelegation({
        delegationId: grant.id,
        companyId: COMPANY_B,
        actorUid: ACTORS.token_admin_b.uid,
        actorEmail: ACTORS.token_admin_b.email,
        actorRole: 'company_admin',
        reason: 'Cross-tenant hijack attempt',
      }),
    /TENANT_ISOLATION_VIOLATION/
  );

  // 4. Option 1 Backend Admin SDK membership & lead access succeed even when Client REST API denies (403)
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), {
      status: 403,
    });
  }) as typeof fetch;

  try {
    const ownerIdentity: VerifiedCallerIdentity = {
      uid: ACTORS.token_platform_owner.uid,
      email: ACTORS.token_platform_owner.email,
      emailVerified: true,
      rawToken: 'tok_owner',
    };
    const membership = await resolveCallerMembershipFromFirestore({
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      identity: ownerIdentity,
      requestedCompanyId: COMPANY_A,
      delegationId: grant.id,
      delegationStore: storeInstanceB,
      resourceCategory: 'crm_leads',
      operation: 'read',
      firestoreClient: db,
    });
    assert.equal(membership.isSuperAdmin, true);
    assert.equal(membership.delegated, true);
    assert.equal(membership.companyId, COMPANY_A);

    const leadAccess = await verifyLeadAccessFromFirestore({
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      identity: ownerIdentity,
      membership,
      leadId: 'lead_a_1',
      firestoreClient: db,
    });
    assert.equal(leadAccess.accessible, true);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 5. Revoke on instance A -> instance B sees immediate revocation (no stale cache)
  const revoked = await storeInstanceA.revokeDelegation({
    delegationId: grant.id,
    companyId: COMPANY_A,
    actorUid: ACTORS.token_admin_a.uid,
    actorEmail: ACTORS.token_admin_a.email,
    actorRole: 'company_admin',
    reason: 'Immediate revoke test',
  });
  assert.equal(revoked.status, 'revoked');

  const storedRevoked = rawDocs.get(
    `companies/${COMPANY_A}/platformDelegations/${grant.id}`
  );
  assert.equal(storedRevoked?.revokedAt instanceof Timestamp, true);

  const authAfterRevoke = await storeInstanceB.authorizeDelegatedAccess({
    delegationId: grant.id,
    actorUid: ACTORS.token_platform_owner.uid,
    actorEmail: ACTORS.token_platform_owner.email,
    isPlatformOwner: true,
    targetCompanyId: COMPANY_A,
    targetCompanyExists: true,
    resourceCategory: 'crm_leads',
    operation: 'read',
  });
  assert.equal(authAfterRevoke.allowed, false);
  assert.equal(authAfterRevoke.code, 'DELEGATION_REVOKED');

  // Cannot reactivate a revoked delegation
  await assert.rejects(
    () =>
      storeInstanceA.modifyDelegation({
        delegationId: grant.id,
        companyId: COMPANY_A,
        actorUid: ACTORS.token_admin_a.uid,
        actorEmail: ACTORS.token_admin_a.email,
        actorRole: 'company_admin',
        businessJustification: 'Attempting invalid reactivation',
        expiresAt: new Date(currentNow + 7_200_000).toISOString(),
      }),
    /revoked delegation/i
  );

  // 6. Platform company listing returns non-PII platform metadata only
  const listedCompanies = await listPlatformCompaniesViaAdminSdk({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
  });
  assert.equal(listedCompanies.length >= 1, true);
  assert.equal(listedCompanies.some((c) => c.id === COMPANY_A), true);
  assert.equal('leads' in listedCompanies[0], false);

  // 7. Durable execution grant single-use replay guard across two app instances sharing Firestore
  const sharedPersistenceA = new AdminSdkGovernancePersistenceAdapter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });
  const sharedPersistenceB = new AdminSdkGovernancePersistenceAdapter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });

  const verifyTokenFn = async (
    authHeader: string | undefined
  ): Promise<VerifiedCallerIdentity> => {
    const token = (authHeader ?? '').replace(/^Bearer\s+/i, '').trim();
    const actor = ACTORS[token];
    if (!actor) throw new Error('Invalid token');
    return {
      uid: actor.uid,
      email: actor.email,
      emailVerified: true,
      rawToken: token,
    };
  };

  const resolveMembership = async ({
    identity,
    requestedCompanyId,
  }: {
    identity: VerifiedCallerIdentity;
    requestedCompanyId?: string;
  }): Promise<ServerCallerMembership> => {
    const actor = ACTORS[identity.rawToken];
    if (!actor) throw new Error('Unknown actor');
    if (requestedCompanyId && requestedCompanyId !== actor.companyId) {
      throw new Error('Cross-company access denied');
    }
    return {
      uid: actor.uid,
      companyId: actor.companyId,
      role: actor.role,
      fullName: actor.fullName,
      isSuperAdmin: false,
    };
  };

  const hmacSecret = 'sec_phase6_shared_replay_secret_0123456789abcdefghij';
  const appA = await createProductionApp({
    isProduction: true,
    appUrl: 'https://smartsales.example.com',
    mountFrontend: false,
    delegationStore: storeInstanceA,
    agentOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      enableFirestoreGovernance: true,
      hmacSecret,
      nowMs,
      persistenceAdapter: sharedPersistenceA,
      verifyTokenFn,
      resolveMembershipFn: resolveMembership,
      companyExistsFn: async (cid) => cid === COMPANY_A,
      verifyLeadAccessFn: async () => ({ accessible: true }),
    },
  });
  const appB = await createProductionApp({
    isProduction: true,
    appUrl: 'https://smartsales.example.com',
    mountFrontend: false,
    delegationStore: storeInstanceB,
    agentOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      enableFirestoreGovernance: true,
      hmacSecret,
      nowMs,
      persistenceAdapter: sharedPersistenceB,
      verifyTokenFn,
      resolveMembershipFn: resolveMembership,
      companyExistsFn: async (cid) => cid === COMPANY_A,
      verifyLeadAccessFn: async () => ({ accessible: true }),
    },
  });

  const srvA = await new Promise<import('node:http').Server>((res) => {
    const s = appA.app.listen(0, '127.0.0.1', () => res(s));
  });
  const srvB = await new Promise<import('node:http').Server>((res) => {
    const s = appB.app.listen(0, '127.0.0.1', () => res(s));
  });

  try {
    const portA = (srvA.address() as import('node:net').AddressInfo).port;
    const portB = (srvB.address() as import('node:net').AddressInfo).port;
    const urlA = `http://127.0.0.1:${portA}`;
    const urlB = `http://127.0.0.1:${portB}`;

    const approvalPayload = {
      kind: 'create_internal_note' as const,
      leadId: 'lead_a_1',
      note: 'Durable single-use check',
    };

    const regRes = await fetch(`${urlA}/api/agents/approvals/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        approval: {
          id: 'apr_phase6_1',
          taskId: 'task_phase6_1',
          agentId: 'follow_up',
          payload: approvalPayload,
        },
      }),
    });
    assert.equal(regRes.status, 200);
    const regData = (await regRes.json()) as { payloadHash: string };
    assert.ok(regData.payloadHash);

    const decRes = await fetch(
      `${urlA}/api/agents/approvals/apr_phase6_1/authorize`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token_admin_a',
        },
        body: JSON.stringify({
          companyId: COMPANY_A,
          decision: 'approve',
          payload: approvalPayload,
          payloadHash: regData.payloadHash,
        }),
      }
    );
    assert.equal(decRes.status, 200);
    const decData = (await decRes.json()) as {
      executionGrant: string;
    };
    assert.ok(decData.executionGrant);

    // First verification succeeds on Instance A
    const verifyFirst = await fetch(`${urlA}/api/agents/grants/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        approvalId: 'apr_phase6_1',
        grant: decData.executionGrant,
        payloadHash: regData.payloadHash,
      }),
    });
    assert.equal(verifyFirst.status, 200);

    // Second verification on completely separate Instance B fails with 409 APPROVAL_REPLAY
    const verifyReplay = await fetch(`${urlB}/api/agents/grants/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        approvalId: 'apr_phase6_1',
        grant: decData.executionGrant,
        payloadHash: regData.payloadHash,
      }),
    });
    assert.equal(verifyReplay.status, 409);
    assert.equal(
      ((await verifyReplay.json()) as { code: string }).code,
      'APPROVAL_REPLAY'
    );
  } finally {
    await new Promise<void>((res) => srvA.close(() => res()));
    await new Promise<void>((res) => srvB.close(() => res()));
  }
});

test('Phase 6.2 Task 1: FirestoreRateLimiter enforces atomic concurrent burst, cross-instance quota, window expiry, cleanup, zero-PII buckets, and fail-closed outage handling', async () => {
  let now = 1_780_000_000_000; // Clean window boundary
  const nowMs = () => now;
  const { db, rawDocs, setFailure } = createMockAdminFirestore();

  const limiterA = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });
  const limiterB = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });

  assert.equal(limiterA.isDurable(), true);

  // 1. Atomic concurrent burst under OCC contention (10 simultaneous requests, limit=3 -> exactly 3 allowed)
  const burstResults = await Promise.all(
    Array.from({ length: 10 }, () =>
      limiterA.checkAndConsume({
        scope: 'agent_api',
        action: 'agent_synth',
        uid: 'uid_rep_a1',
        maxRequests: 3,
        windowMs: 60_000,
      })
    )
  );
  const allowedBurst = burstResults.filter((r) => r.allowed);
  const deniedBurst = burstResults.filter((r) => !r.allowed && !r.unavailable);
  assert.equal(allowedBurst.length, 3);
  assert.equal(deniedBurst.length, 7);

  // 2. Bucket contains hashed actor UID & TTL Timestamp; NEVER raw UID or email/tokens
  const { bucketId, actorUidHash } = buildRateLimitBucketKey({
    scope: 'agent_api',
    action: 'agent_synth',
    uid: 'uid_rep_a1',
    tenantScope: 'uid_scoped',
    windowMs: 60_000,
    windowStartMs: Math.floor(now / 60_000) * 60_000,
  });
  const storedBucket = rawDocs.get(`${RATE_LIMIT_BUCKETS_PATH}/${bucketId}`);
  assert.ok(storedBucket);
  assert.equal(storedBucket.count, 3);
  assert.equal(storedBucket.actorUidHash, actorUidHash);
  assert.equal(JSON.stringify(storedBucket).includes('uid_rep_a1'), false);
  assert.equal(storedBucket.expiresAt instanceof Timestamp, true);
  assert.equal(storedBucket.updatedAt instanceof Timestamp, true);

  // 3. Separate instance B shares the exhausted bucket and blocks immediately
  const blockedOnB = await limiterB.checkAndConsume({
    scope: 'agent_api',
    action: 'agent_synth',
    uid: 'uid_rep_a1',
    maxRequests: 3,
    windowMs: 60_000,
  });
  assert.equal(blockedOnB.allowed, false);
  assert.equal(blockedOnB.unavailable, false);
  assert.equal(blockedOnB.remaining, 0);

  // 4. Rolling forward to the next window grants fresh quota
  now += 60_000;
  const freshWindow = await limiterB.checkAndConsume({
    scope: 'agent_api',
    action: 'agent_synth',
    uid: 'uid_rep_a1',
    maxRequests: 3,
    windowMs: 60_000,
  });
  assert.equal(freshWindow.allowed, true);
  assert.equal(freshWindow.count, 1);

  // 5. Bounded cleanup removes only expired buckets past retention grace, keeping active bucket
  now += 20 * 60_000;
  const activeFresh = await limiterA.checkAndConsume({
    scope: 'platform_api',
    action: 'platform_companies_read',
    uid: 'uid_platform_owner',
    maxRequests: 5,
    windowMs: 60_000,
  });
  assert.equal(activeFresh.allowed, true);
  const deletedCount = await limiterA.cleanupExpiredBuckets({ maxDelete: 50 });
  assert.equal(deletedCount, 2);
  assert.equal(rawDocs.size, 1);

  // 6. Store outage / missing ADC fails closed (allowed=false, unavailable=true)
  setFailure(new Error('Could not load the default credentials'));
  const outageDecision = await limiterA.checkAndConsume({
    scope: 'platform_api',
    action: 'platform_delegation_write',
    uid: 'uid_admin_a',
    maxRequests: 20,
  });
  assert.equal(outageDecision.allowed, false);
  assert.equal(outageDecision.unavailable, true);
  assert.match(outageDecision.error || '', /ADC/i);
  setFailure(null);
});

test('Phase 6.2 Tasks 1 & 2: Cross-instance HTTP rate limiting on /api/agents & /api/platform, outage 503 fail-closed, and zero Client REST fallback', async () => {
  let now = 1_781_000_000_000;
  const nowMs = () => now;
  const { db, rawDocs, setFailure } = createMockAdminFirestore({
    [`superAdmins/${ACTORS.token_platform_owner.uid}`]: {
      uid: ACTORS.token_platform_owner.uid,
      email: ACTORS.token_platform_owner.email,
    },
    [`userDirectory/${ACTORS.token_admin_a.uid}`]: {
      uid: ACTORS.token_admin_a.uid,
      companyId: COMPANY_A,
      role: 'company_admin',
    },
    [`companies/${COMPANY_A}`]: {
      id: COMPANY_A,
      name: 'Alpha Logistics',
      ownerId: ACTORS.token_admin_a.uid,
      createdAt: Timestamp.fromMillis(now),
      updatedAt: Timestamp.fromMillis(now),
    },
    [`companies/${COMPANY_A}/users/${ACTORS.token_admin_a.uid}`]: {
      uid: ACTORS.token_admin_a.uid,
      companyId: COMPANY_A,
      fullName: ACTORS.token_admin_a.fullName,
      email: ACTORS.token_admin_a.email,
      role: 'company_admin',
    },
    [`companies/${COMPANY_A}/leads/lead_a_1`]: {
      id: 'lead_a_1',
      companyId: COMPANY_A,
      assignedTo: ACTORS.token_rep_a1.uid,
      createdBy: ACTORS.token_admin_a.uid,
    },
  });

  // 1. Verify Admin SDK authorization NEVER silently falls back to Client REST fetchFirestoreDocument
  const origFetch = globalThis.fetch;
  let unexpectedRestCall = false;
  globalThis.fetch = (async () => {
    unexpectedRestCall = true;
    throw new Error('Client REST fetch must never be called');
  }) as typeof fetch;

  try {
    setFailure(new Error('Could not load the default credentials'));
    await assert.rejects(
      () =>
        resolveCallerMembershipFromFirestore({
          projectId: INTENDED_FIREBASE_PROJECT_ID,
          identity: {
            uid: ACTORS.token_admin_a.uid,
            email: ACTORS.token_admin_a.email,
            emailVerified: true,
            rawToken: 'should_never_be_sent_to_rest',
          },
          requestedCompanyId: COMPANY_A,
          firestoreClient: db,
        }),
      /ADMIN_SDK_UNAVAILABLE/
    );

    const leadRes = await verifyLeadAccessFromFirestore({
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      identity: {
        uid: ACTORS.token_admin_a.uid,
        email: ACTORS.token_admin_a.email,
        emailVerified: true,
        rawToken: 'should_never_be_sent_to_rest',
      },
      membership: {
        uid: ACTORS.token_admin_a.uid,
        companyId: COMPANY_A,
        role: 'company_admin',
        fullName: ACTORS.token_admin_a.fullName,
        isSuperAdmin: false,
      },
      leadId: 'lead_a_1',
      firestoreClient: db,
    });
    assert.equal(leadRes.accessible, false);
    assert.match(leadRes.reason || '', /ADMIN_SDK_UNAVAILABLE/);
    assert.equal(unexpectedRestCall, false);
  } finally {
    setFailure(null);
    globalThis.fetch = origFetch;
  }

  // 2. Two independent Express app instances sharing durable Firestore rate limiter
  const verifyTokenFn = async (
    authHeader: string | undefined
  ): Promise<VerifiedCallerIdentity> => {
    const token = (authHeader ?? '').replace(/^Bearer\s+/i, '').trim();
    const actor = ACTORS[token];
    if (!actor) throw new Error('Invalid token');
    return {
      uid: actor.uid,
      email: actor.email,
      emailVerified: true,
      rawToken: token,
    };
  };

  const rateLimiterA = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });
  const rateLimiterB = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    firestoreClient: db,
    nowMs,
  });

  const makeInstance = async (limiter: FirestoreRateLimiter) => {
    const built = await createProductionApp({
      isProduction: true,
      appUrl: 'https://smartsales.example.com',
      mountFrontend: false,
      firestoreClient: db,
      rateLimiter: limiter,
      agentOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        hmacSecret: 'sec_phase62_rate_limit_key_0123456789abcdefghij',
        nowMs,
        synthesizeRateLimitPerMinute: 2,
        rateLimitMaxPerMinute: 4,
        verifyTokenFn,
        synthesizeFn: async () => ({
          executiveBrief: 'Grounded brief.',
          riskInsights: [],
          coachingSuggestions: [],
          confidenceNote: 'Verified.',
        }),
      },
      platformOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        nowMs,
        rateLimitMaxPerMinute: 3,
        delegationWriteRateLimitPerMinute: 2,
        verifyTokenFn,
      },
    });
    built.readiness.markReady();
    const srv = await new Promise<import('node:http').Server>((res) => {
      const s = built.app.listen(0, '127.0.0.1', () => res(s));
    });
    const port = (srv.address() as import('node:net').AddressInfo).port;
    return {
      url: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((res) => srv.close(() => res())),
    };
  };

  const instA = await makeInstance(rateLimiterA);
  const instB = await makeInstance(rateLimiterB);

  try {
    // /api/agents/synthesize quota = 2 across BOTH instances, even if client spoofs X-Forwarded-For / companyId
    const synth1 = await fetch(`${instA.url}/api/agents/synthesize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
        'X-Forwarded-For': '198.51.100.1',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        agentId: 'sales_manager',
        objective: 'Review pipeline',
      }),
    });
    assert.equal(synth1.status, 200);
    assert.equal(synth1.headers.get('x-ratelimit-remaining'), '1');

    const synth2 = await fetch(`${instB.url}/api/agents/synthesize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
        'X-Forwarded-For': '203.0.113.99',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        agentId: 'sales_manager',
        objective: 'Review pipeline',
      }),
    });
    assert.equal(synth2.status, 200);
    assert.equal(synth2.headers.get('x-ratelimit-remaining'), '0');

    const synth3 = await fetch(`${instA.url}/api/agents/synthesize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
        'X-Forwarded-For': '192.0.2.55',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        agentId: 'sales_manager',
        objective: 'Review pipeline',
      }),
    });
    assert.equal(synth3.status, 429);
    assert.equal(((await synth3.json()) as { code: string }).code, 'RATE_LIMITED');
    assert.ok(synth3.headers.get('retry-after'));

    // /api/platform/companies & /api/platform/delegations quota across instances
    const platHealth = await fetch(`${instA.url}/api/platform/health`, {
      headers: { Authorization: 'Bearer token_platform_owner' },
    });
    assert.equal(platHealth.status, 200);
    assert.equal(
      ((await platHealth.json()) as { durableRateLimiting: boolean })
        .durableRateLimiting,
      true
    );

    const write1 = await fetch(`${instA.url}/api/platform/delegations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
        delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
        authorizedCategories: ['crm_leads'],
        permissionScope: 'READ_ONLY',
        businessJustification: 'Cross-instance quota check 1',
        expiresAt: new Date(now + 3_600_000).toISOString(),
      }),
    });
    assert.equal(write1.status, 201);

    const write2 = await fetch(`${instB.url}/api/platform/delegations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
        delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
        authorizedCategories: ['crm_leads'],
        permissionScope: 'READ_ONLY',
        businessJustification: 'Cross-instance quota check 2',
        expiresAt: new Date(now + 3_600_000).toISOString(),
      }),
    });
    assert.equal(write2.status, 201);

    const write3Blocked = await fetch(`${instA.url}/api/platform/delegations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token_admin_a',
      },
      body: JSON.stringify({
        companyId: COMPANY_A,
        delegatedPlatformOwnerUid: ACTORS.token_platform_owner.uid,
        delegatedPlatformOwnerEmail: ACTORS.token_platform_owner.email,
        authorizedCategories: ['crm_leads'],
        permissionScope: 'READ_ONLY',
        businessJustification: 'Should be rate limited on 3rd write',
        expiresAt: new Date(now + 3_600_000).toISOString(),
      }),
    });
    assert.equal(write3Blocked.status, 429);
    assert.equal(
      ((await write3Blocked.json()) as { code: string }).code,
      'RATE_LIMITED'
    );

    // Rate limiter outage returns HTTP 503 fail-closed on both /api/agents and /api/platform
    setFailure(new Error('14 UNAVAILABLE: Simulated Firestore outage.'));
    const agentOutage = await fetch(`${instB.url}/api/agents/governance`, {
      headers: { Authorization: 'Bearer token_admin_a' },
    });
    assert.equal(agentOutage.status, 503);
    assert.equal(
      ((await agentOutage.json()) as { code: string }).code,
      'RATE_LIMITER_UNAVAILABLE'
    );

    const platformOutage = await fetch(`${instB.url}/api/platform/companies`, {
      headers: { Authorization: 'Bearer token_platform_owner' },
    });
    assert.equal(platformOutage.status, 503);
    assert.equal(
      ((await platformOutage.json()) as { code: string }).code,
      'RATE_LIMITER_UNAVAILABLE'
    );

    assert.ok(rawDocs.size > 0);
  } finally {
    setFailure(null);
    await instA.close();
    await instB.close();
  }
});

test('Durable rate limiter: classifies missing config, ADC, PERMISSION_DENIED, NOT_FOUND, contention retries, and preserves projectId when client config is absent', async () => {
  const now = 1_782_000_000_000;

  // 1. Missing FIREBASE_PROJECT_ID fails closed with explicit config message
  const missingProjectLimiter = new FirestoreRateLimiter({
    projectId: '',
    nowMs: () => now,
  });
  const missingProjDecision = await missingProjectLimiter.checkAndConsume({
    scope: 'agent_api',
    action: 'agent_gov',
    uid: 'uid_admin_a',
    maxRequests: 10,
  });
  assert.equal(missingProjDecision.allowed, false);
  assert.equal(missingProjDecision.unavailable, true);
  assert.match(missingProjDecision.error || '', /FIREBASE_PROJECT_ID is not configured/);

  // 2. Permission denied (7 PERMISSION_DENIED) fails closed without retrying and surfaces IAM error
  let txAttempts = 0;
  const makeFixedErrorDb = (errToThrow: Error): AdminFirestoreLike => ({
    doc: (docPath: string) => ({
      id: docPath.split('/').pop() ?? docPath,
      path: docPath,
      get: async () => ({ exists: false, id: 'x', data: () => undefined }),
      set: async () => {},
      create: async () => {},
    }),
    collection: () => ({
      where: () => ({} as never),
      orderBy: () => ({} as never),
      limit: () => ({} as never),
      get: async () => ({ docs: [] }),
    }),
    collectionGroup: () => ({} as never),
    runTransaction: async () => {
      txAttempts += 1;
      throw errToThrow;
    },
    batch: () => ({
      set: () => {},
      create: () => {},
      commit: async () => {},
    }),
  });

  const permErr = Object.assign(new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.'), {
    code: 7,
  });
  const permLimiter = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    nowMs: () => now,
    sleepFn: async () => {},
    firestoreClient: makeFixedErrorDb(permErr),
  });
  const permDecision = await permLimiter.checkAndConsume({
    scope: 'agent_api',
    action: 'agent_gov',
    uid: 'uid_admin_a',
    maxRequests: 10,
  });
  assert.equal(txAttempts, 1, 'PERMISSION_DENIED must never retry');
  assert.equal(permDecision.allowed, false);
  assert.equal(permDecision.unavailable, true);
  assert.match(permDecision.error || '', /permission denied/i);

  // 3. NOT_FOUND / missing database fails closed clearly
  txAttempts = 0;
  const notFoundErr = Object.assign(new Error('5 NOT_FOUND: The database (default) does not exist for project smart-6caa7'), {
    code: 5,
  });
  const notFoundLimiter = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    nowMs: () => now,
    sleepFn: async () => {},
    firestoreClient: makeFixedErrorDb(notFoundErr),
  });
  const notFoundDecision = await notFoundLimiter.checkAndConsume({
    scope: 'platform_api',
    action: 'platform_companies_read',
    uid: 'uid_platform_owner',
    maxRequests: 10,
  });
  assert.equal(txAttempts, 1);
  assert.equal(notFoundDecision.allowed, false);
  assert.equal(notFoundDecision.unavailable, true);
  assert.match(notFoundDecision.error || '', /database not found/i);

  // 4. Concurrent requests hitting transient 10 ABORTED contention succeed atomically via bounded retries
  const { db: baseDb } = createMockAdminFirestore();
  let remainingContentionFailures = 3;
  let totalTxCalls = 0;
  const serializedChain = { current: Promise.resolve() };
  const contendedDb: AdminFirestoreLike = {
    doc: (p) => baseDb.doc(p),
    collection: (p) => baseDb.collection(p),
    collectionGroup: (c) => baseDb.collectionGroup(c),
    batch: () => baseDb.batch(),
    runTransaction: async <T>(fn: (tx: AdminTransactionLike) => Promise<T>): Promise<T> => {
      totalTxCalls += 1;
      if (remainingContentionFailures > 0) {
        remainingContentionFailures -= 1;
        throw Object.assign(new Error('10 ABORTED: Too much contention on these documents.'), {
          code: 10,
        });
      }
      // Serialize underlying mock tx commits to model Firestore OCC serialization under concurrency
      const next = serializedChain.current.then(() => baseDb.runTransaction<T>(fn));
      serializedChain.current = next.then(
        () => {},
        () => {}
      );
      return next;
    },
  };

  const contendedLimiter = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    nowMs: () => now,
    sleepFn: async () => {},
    firestoreClient: contendedDb,
  });
  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      contendedLimiter.checkAndConsume({
        scope: 'agent_api',
        action: 'agent_gov',
        uid: 'uid_rep_a1',
        maxRequests: 4,
      })
    )
  );
  assert.equal(concurrentResults.filter((r) => r.unavailable).length, 0);
  assert.equal(concurrentResults.filter((r) => r.allowed).length, 4);
  assert.equal(concurrentResults.filter((r) => !r.allowed && !r.unavailable).length, 1);
  assert.ok(totalTxCalls >= 8);

  // 5. Persistent contention exceeding max retries fails closed with contention message
  txAttempts = 0;
  const abortedErr = Object.assign(new Error('10 ABORTED: Contention persisted.'), {
    code: 10,
  });
  const persistentContentionLimiter = new FirestoreRateLimiter({
    projectId: INTENDED_FIREBASE_PROJECT_ID,
    nowMs: () => now,
    sleepFn: async () => {},
    firestoreClient: makeFixedErrorDb(abortedErr),
  });
  const persistentDecision = await persistentContentionLimiter.checkAndConsume({
    scope: 'agent_api',
    action: 'agent_gov',
    uid: 'uid_rep_a1',
    maxRequests: 10,
  });
  assert.equal(txAttempts, 5, 'Should attempt initial run plus 4 bounded contention retries');
  assert.equal(persistentDecision.allowed, false);
  assert.equal(persistentDecision.unavailable, true);
  assert.match(persistentDecision.error || '', /contention/i);

  // 6. HTTP 503 surfaces permission-denied error cleanly on Express router
  const builtPerm = await createProductionApp({
    isProduction: true,
    appUrl: 'https://smartsales.example.com',
    mountFrontend: false,
    firestoreClient: makeFixedErrorDb(permErr),
    rateLimiter: permLimiter,
    agentOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      hmacSecret: 'sec_perm_test_0123456789abcdefghijklmnopqrstuvwxyz',
      nowMs: () => now,
      verifyTokenFn: async () => ({
        uid: 'uid_admin_a',
        email: 'admin@alpha.test',
        emailVerified: true,
        rawToken: 'tok',
      }),
    },
  });
  builtPerm.readiness.markReady();
  const permSrv = await new Promise<import('node:http').Server>((res) => {
    const s = builtPerm.app.listen(0, '127.0.0.1', () => res(s));
  });
  try {
    const port = (permSrv.address() as import('node:net').AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/agents/governance`, {
      headers: { Authorization: 'Bearer tok' },
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code: string; error: string };
    assert.equal(body.code, 'RATE_LIMITER_UNAVAILABLE');
    assert.match(body.error, /permission denied/i);
  } finally {
    await new Promise<void>((res) => permSrv.close(() => res()));
  }

  // 7. createProductionApp preserves smart-6caa7 on FirestoreRateLimiter when dist/ is missing and VITE_FIREBASE_PROJECT_ID is unset,
  //    but fails closed (empty projectId) when an explicit conflicting clientProjectId is present.
  const prevBackend = process.env.FIREBASE_PROJECT_ID;
  const prevClient = process.env.VITE_FIREBASE_PROJECT_ID;
  const prevClientOverride = process.env.CLIENT_FIREBASE_PROJECT_ID;
  const nonexistentDist = path.join(os.tmpdir(), `nonexistent-dist-${Date.now()}`);
  try {
    process.env.FIREBASE_PROJECT_ID = INTENDED_FIREBASE_PROJECT_ID;
    delete process.env.VITE_FIREBASE_PROJECT_ID;
    delete process.env.CLIENT_FIREBASE_PROJECT_ID;

    const missingDistApp = await createProductionApp({
      isProduction: true,
      mountFrontend: true,
      distDir: nonexistentDist,
    });
    assert.equal(missingDistApp.rateLimiter instanceof FirestoreRateLimiter, true);
    assert.equal(
      (missingDistApp.rateLimiter as FirestoreRateLimiter).getProjectId(),
      INTENDED_FIREBASE_PROJECT_ID
    );

    const wrongBackendApp = await createProductionApp({
      isProduction: true,
      mountFrontend: false,
      agentOptions: {
        projectId: 'ultra-calculus-01w5c',
        clientProjectId: 'ultra-calculus-01w5c',
        enforceIntendedProject: true,
      },
    });
    assert.equal(wrongBackendApp.rateLimiter instanceof FirestoreRateLimiter, true);
    assert.equal(
      (wrongBackendApp.rateLimiter as FirestoreRateLimiter).getProjectId(),
      ''
    );
  } finally {
    if (prevBackend === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = prevBackend;
    if (prevClient === undefined) delete process.env.VITE_FIREBASE_PROJECT_ID;
    else process.env.VITE_FIREBASE_PROJECT_ID = prevClient;
    if (prevClientOverride === undefined) delete process.env.CLIENT_FIREBASE_PROJECT_ID;
    else process.env.CLIENT_FIREBASE_PROJECT_ID = prevClientOverride;
  }
});

