import type { UserRole } from '../../types/crm.ts';
import type { AgentId } from '../../types/agents.ts';
import type { EnterpriseAgentId } from '../../types/enterprise.ts';

// Permission identities are stored per company in Firestore, so this union is
// wider than the agents the product offers today: 'sales_intelligence' remains
// a valid stored identity (it backs the analytics/briefing permissions) even
// though the AI Workspace no longer offers it as a conversational agent.
export type UnifiedAgentId = AgentId | EnterpriseAgentId | 'sales_intelligence';

export type SalesRepAgentPolicyMode =
  | 'allow_scoped'
  | 'explicit_only'
  | 'deny_by_default';

export type AgentAccessScope = 'company' | 'own' | 'none';

export type AgentPermissionGrantSource =
  | 'role_company_scope'
  | 'role_default_scoped'
  | 'company_admin_grant'
  | 'delegated_platform_owner'
  | 'denied';

export interface UnifiedAgentAuthMeta {
  id: UnifiedAgentId;
  name: string;
  domain: 'orchestration' | 'enterprise';
  salesRepDefault: SalesRepAgentPolicyMode;
  allowRepExplicitGrant: boolean;
  managerialOnly: boolean;
  description: string;
}

export interface RepAgentPermissionOverride {
  allowedAgents: UnifiedAgentId[];
  revokedAgents: UnifiedAgentId[];
}

export interface CompanyAgentPermissionPolicy {
  companyId: string;
  schemaVersion: 1;
  salesRepEnabledAgents: UnifiedAgentId[];
  repOverrides: Record<string, RepAgentPermissionOverride>;
  policyVersion: number;
  updatedByUid: string;
  updatedByName: string;
  updatedAt: string;
}

export interface EffectiveAgentPermissions {
  companyId: string;
  uid: string;
  role: UserRole;
  scope: AgentAccessScope;
  allowedAgents: Record<UnifiedAgentId, boolean>;
  grantSource: Record<UnifiedAgentId, AgentPermissionGrantSource>;
  canConfigureAgentPolicies: boolean;
  canManageAgentPermissions: boolean;
  canRunMultiAgentDealReview: boolean;
}

export const ALL_UNIFIED_AGENT_IDS: readonly UnifiedAgentId[] = [
  'lead_research',
  'lead_qualification',
  'follow_up',
  'sales_coaching',
  'revenue_intelligence',
  'pipeline_management',
  'sales_manager',
  'sales_marketing_copilot',
  'sales_intelligence',
  'meeting_coordinator',
] as const;

export const UNIFIED_AGENT_AUTH_MATRIX: Record<
  UnifiedAgentId,
  UnifiedAgentAuthMeta
> = {
  lead_research: {
    id: 'lead_research',
    name: 'Lead Research Agent',
    domain: 'orchestration',
    salesRepDefault: 'allow_scoped',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Allowed for Sales Reps on their own/assigned leads by default; company-wide for managers and admins.',
  },
  lead_qualification: {
    id: 'lead_qualification',
    name: 'Lead Qualification Agent',
    domain: 'orchestration',
    salesRepDefault: 'explicit_only',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Requires explicit Company Admin permission for Sales Reps (scoped to own leads).',
  },
  follow_up: {
    id: 'follow_up',
    name: 'Follow-Up Agent',
    domain: 'orchestration',
    salesRepDefault: 'explicit_only',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Requires explicit Company Admin permission for Sales Reps (scoped to own leads/follow-ups).',
  },
  sales_coaching: {
    id: 'sales_coaching',
    name: 'Sales Coaching Agent',
    domain: 'orchestration',
    salesRepDefault: 'explicit_only',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Requires explicit Company Admin permission for Sales Reps (scoped strictly to own metrics).',
  },
  revenue_intelligence: {
    id: 'revenue_intelligence',
    name: 'Revenue Intelligence Agent',
    domain: 'orchestration',
    salesRepDefault: 'explicit_only',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Requires explicit Company Admin permission for Sales Reps (scoped strictly to own deals).',
  },
  pipeline_management: {
    id: 'pipeline_management',
    name: 'Pipeline Management Agent',
    domain: 'orchestration',
    salesRepDefault: 'deny_by_default',
    allowRepExplicitGrant: false,
    managerialOnly: true,
    description:
      'Managerial pipeline operations and lead reassignment (Company Admin & Sales Manager only).',
  },
  sales_manager: {
    id: 'sales_manager',
    name: 'Sales Manager Agent',
    domain: 'orchestration',
    salesRepDefault: 'deny_by_default',
    allowRepExplicitGrant: false,
    managerialOnly: true,
    description:
      'Executive team briefing and multi-agent deal orchestration (Company Admin & Sales Manager only).',
  },
  sales_marketing_copilot: {
    id: 'sales_marketing_copilot',
    name: 'Sales & Marketing AI Assistant',
    domain: 'enterprise',
    salesRepDefault: 'explicit_only',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Conversational Sales AI & Marketing Copilot; requires explicit Company Admin grant for Sales Reps.',
  },
  sales_intelligence: {
    id: 'sales_intelligence',
    name: 'Sales Intelligence & Reporting Agent',
    domain: 'enterprise',
    salesRepDefault: 'explicit_only',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Executive reporting, NL CRM query, and briefings; requires explicit Company Admin grant for Sales Reps (scoped to own metrics).',
  },
  meeting_coordinator: {
    id: 'meeting_coordinator',
    name: 'Meeting Scheduler Agent',
    domain: 'enterprise',
    salesRepDefault: 'deny_by_default',
    allowRepExplicitGrant: true,
    managerialOnly: false,
    description:
      'Denied by default for Sales Reps; only accessible to Sales Reps if explicitly granted by Company Admin (own meetings only).',
  },
};

export const GRANTABLE_SALES_REP_AGENT_IDS: readonly UnifiedAgentId[] =
  ALL_UNIFIED_AGENT_IDS.filter(
    (id) => UNIFIED_AGENT_AUTH_MATRIX[id].allowRepExplicitGrant
  );

export function isUnifiedAgentId(value: unknown): value is UnifiedAgentId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(UNIFIED_AGENT_AUTH_MATRIX, value)
  );
}

export function isOrchestrationAgentId(value: unknown): value is AgentId {
  return (
    isUnifiedAgentId(value) &&
    UNIFIED_AGENT_AUTH_MATRIX[value].domain === 'orchestration'
  );
}

export function buildDefaultCompanyAgentPermissionPolicy(
  companyId: string,
  nowIso = new Date().toISOString()
): CompanyAgentPermissionPolicy {
  return {
    companyId,
    schemaVersion: 1,
    salesRepEnabledAgents: ['lead_research'],
    repOverrides: {},
    policyVersion: 1,
    updatedByUid: 'system_default',
    updatedByName: 'Default Company RBAC Policy',
    updatedAt: nowIso,
  };
}

function dedupeGrantableAgentIds(values: unknown): UnifiedAgentId[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<UnifiedAgentId>();
  for (const item of values) {
    if (
      isUnifiedAgentId(item) &&
      UNIFIED_AGENT_AUTH_MATRIX[item].allowRepExplicitGrant
    ) {
      seen.add(item);
    }
  }
  return Array.from(seen);
}

function dedupeRevokableAgentIds(values: unknown): UnifiedAgentId[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<UnifiedAgentId>();
  for (const item of values) {
    if (isUnifiedAgentId(item)) {
      seen.add(item);
    }
  }
  return Array.from(seen);
}

export function normalizeCompanyAgentPermissionPolicy(
  companyId: string,
  raw: unknown
): CompanyAgentPermissionPolicy {
  const defaults = buildDefaultCompanyAgentPermissionPolicy(companyId);
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const hasEnabledField = Array.isArray(obj.salesRepEnabledAgents);
  const enabledAgents = hasEnabledField
    ? dedupeGrantableAgentIds(obj.salesRepEnabledAgents)
    : defaults.salesRepEnabledAgents;

  const repOverrides: Record<string, RepAgentPermissionOverride> = {};
  if (obj.repOverrides && typeof obj.repOverrides === 'object') {
    for (const [uid, entry] of Object.entries(
      obj.repOverrides as Record<string, unknown>
    )) {
      const cleanUid = uid.trim();
      if (!cleanUid || !entry || typeof entry !== 'object') continue;
      const entryObj = entry as Record<string, unknown>;
      const allowedAgents = dedupeGrantableAgentIds(entryObj.allowedAgents);
      const revokedAgents = dedupeRevokableAgentIds(entryObj.revokedAgents);
      if (allowedAgents.length > 0 || revokedAgents.length > 0) {
        repOverrides[cleanUid] = { allowedAgents, revokedAgents };
      }
    }
  }

  return {
    companyId,
    schemaVersion: 1,
    salesRepEnabledAgents: enabledAgents,
    repOverrides,
    policyVersion:
      typeof obj.policyVersion === 'number' &&
      Number.isFinite(obj.policyVersion) &&
      obj.policyVersion >= 1
        ? Math.floor(obj.policyVersion)
        : 1,
    updatedByUid:
      typeof obj.updatedByUid === 'string' && obj.updatedByUid.trim()
        ? obj.updatedByUid.trim()
        : defaults.updatedByUid,
    updatedByName:
      typeof obj.updatedByName === 'string' && obj.updatedByName.trim()
        ? obj.updatedByName.trim()
        : defaults.updatedByName,
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : defaults.updatedAt,
  };
}

export function validateCompanyAgentPermissionUpdate(params: {
  companyId: string;
  current: CompanyAgentPermissionPolicy;
  updates: unknown;
  actorUid: string;
  actorName: string;
  nowIso?: string;
}):
  | { valid: true; nextPolicy: CompanyAgentPermissionPolicy }
  | { valid: false; error: string } {
  const { companyId, current, updates, actorUid, actorName } = params;
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    return { valid: false, error: 'updates object is required.' };
  }
  const obj = updates as Record<string, unknown>;

  let nextSalesRepEnabled = [...current.salesRepEnabledAgents];
  if (obj.salesRepEnabledAgents !== undefined) {
    if (!Array.isArray(obj.salesRepEnabledAgents)) {
      return {
        valid: false,
        error: 'salesRepEnabledAgents must be an array of agent IDs.',
      };
    }
    const nextSet = new Set<UnifiedAgentId>();
    for (const rawId of obj.salesRepEnabledAgents) {
      if (!isUnifiedAgentId(rawId)) {
        return {
          valid: false,
          error: `Unknown agentId "${String(rawId)}" in salesRepEnabledAgents.`,
        };
      }
      if (!UNIFIED_AGENT_AUTH_MATRIX[rawId].allowRepExplicitGrant) {
        return {
          valid: false,
          error: `Agent "${UNIFIED_AGENT_AUTH_MATRIX[rawId].name}" is managerial-only and cannot be granted to Sales Representatives.`,
        };
      }
      nextSet.add(rawId);
    }
    nextSalesRepEnabled = Array.from(nextSet);
  }

  let nextOverrides: Record<string, RepAgentPermissionOverride> = {
    ...current.repOverrides,
  };
  if (obj.repOverrides !== undefined) {
    if (
      !obj.repOverrides ||
      typeof obj.repOverrides !== 'object' ||
      Array.isArray(obj.repOverrides)
    ) {
      return {
        valid: false,
        error: 'repOverrides must be a map of uid -> { allowedAgents, revokedAgents }.',
      };
    }
    const validatedOverrides: Record<string, RepAgentPermissionOverride> = {};
    for (const [uidKey, rawEntry] of Object.entries(
      obj.repOverrides as Record<string, unknown>
    )) {
      const uid = uidKey.trim();
      if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
        return { valid: false, error: `Invalid member UID "${uidKey}" in repOverrides.` };
      }
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        return {
          valid: false,
          error: `Invalid override entry for user "${uid}".`,
        };
      }
      const entryObj = rawEntry as Record<string, unknown>;
      const allowedInput = entryObj.allowedAgents ?? [];
      const revokedInput = entryObj.revokedAgents ?? [];
      if (!Array.isArray(allowedInput) || !Array.isArray(revokedInput)) {
        return {
          valid: false,
          error: `allowedAgents and revokedAgents must be arrays for user "${uid}".`,
        };
      }
      const allowedSet = new Set<UnifiedAgentId>();
      for (const rawId of allowedInput) {
        if (!isUnifiedAgentId(rawId)) {
          return {
            valid: false,
            error: `Unknown agentId "${String(rawId)}" in repOverrides["${uid}"].allowedAgents.`,
          };
        }
        if (!UNIFIED_AGENT_AUTH_MATRIX[rawId].allowRepExplicitGrant) {
          return {
            valid: false,
            error: `Agent "${UNIFIED_AGENT_AUTH_MATRIX[rawId].name}" is managerial-only and cannot be granted to Sales Representatives.`,
          };
        }
        allowedSet.add(rawId);
      }
      const revokedSet = new Set<UnifiedAgentId>();
      for (const rawId of revokedInput) {
        if (!isUnifiedAgentId(rawId)) {
          return {
            valid: false,
            error: `Unknown agentId "${String(rawId)}" in repOverrides["${uid}"].revokedAgents.`,
          };
        }
        revokedSet.add(rawId);
        allowedSet.delete(rawId);
      }
      if (allowedSet.size > 0 || revokedSet.size > 0) {
        validatedOverrides[uid] = {
          allowedAgents: Array.from(allowedSet),
          revokedAgents: Array.from(revokedSet),
        };
      }
    }
    nextOverrides = validatedOverrides;
  }

  return {
    valid: true,
    nextPolicy: {
      companyId,
      schemaVersion: 1,
      salesRepEnabledAgents: nextSalesRepEnabled,
      repOverrides: nextOverrides,
      policyVersion: current.policyVersion + 1,
      updatedByUid: actorUid,
      updatedByName: actorName,
      updatedAt: params.nowIso ?? new Date().toISOString(),
    },
  };
}

export interface AgentAuthorizationCheckParams {
  uid: string;
  role: UserRole;
  companyId: string;
  targetCompanyId?: string;
  isSuperAdmin?: boolean;
  delegated?: boolean;
  agentId: UnifiedAgentId;
  policy?: CompanyAgentPermissionPolicy | null;
}

export interface AgentAuthorizationDecision {
  allowed: boolean;
  scope: AgentAccessScope;
  source: AgentPermissionGrantSource;
  code?: 'PERMISSION_DENIED' | 'TENANT_ISOLATION_VIOLATION' | 'DELEGATION_REQUIRED';
  reason: string;
}

export function authorizeAgentAccess(
  params: AgentAuthorizationCheckParams
): AgentAuthorizationDecision {
  const {
    uid,
    role,
    companyId,
    targetCompanyId,
    isSuperAdmin,
    delegated,
    agentId,
    policy,
  } = params;
  const meta = UNIFIED_AGENT_AUTH_MATRIX[agentId];
  if (!meta) {
    return {
      allowed: false,
      scope: 'none',
      source: 'denied',
      code: 'PERMISSION_DENIED',
      reason: `Unknown agent "${String(agentId)}".`,
    };
  }

  if (!uid || !companyId) {
    return {
      allowed: false,
      scope: 'none',
      source: 'denied',
      code: role === 'super_admin' || isSuperAdmin ? 'DELEGATION_REQUIRED' : 'TENANT_ISOLATION_VIOLATION',
      reason:
        role === 'super_admin' || isSuperAdmin
          ? 'Platform Owner does not hold automatic tenant agent access without an active company delegation.'
          : 'Verified company membership is required for AI agent access.',
    };
  }

  if (targetCompanyId && targetCompanyId !== companyId) {
    return {
      allowed: false,
      scope: 'none',
      source: 'denied',
      code: 'TENANT_ISOLATION_VIOLATION',
      reason: 'Cross-company AI agent access is denied.',
    };
  }

  // Platform Owner (super_admin) NEVER bypasses authorization and NEVER accesses tenant agents without explicit delegation.
  if (role === 'super_admin' || isSuperAdmin) {
    if (!delegated) {
      return {
        allowed: false,
        scope: 'none',
        source: 'denied',
        code: 'DELEGATION_REQUIRED',
        reason:
          'Platform Owner requires an explicit, active, company-scoped delegation grant to access tenant AI agents.',
      };
    }
    return {
      allowed: true,
      scope: 'company',
      source: 'delegated_platform_owner',
      reason: `Authorized via active company-scoped delegation for "${meta.name}".`,
    };
  }

  if (role === 'company_admin' || role === 'sales_manager') {
    return {
      allowed: true,
      scope: 'company',
      source: 'role_company_scope',
      reason: `Authorized by ${role} company scope for "${meta.name}".`,
    };
  }

  if (role === 'sales_rep') {
    if (!meta.allowRepExplicitGrant || meta.managerialOnly) {
      return {
        allowed: false,
        scope: 'none',
        source: 'denied',
        code: 'PERMISSION_DENIED',
        reason: `"${meta.name}" is restricted to Company Admins and Sales Managers.`,
      };
    }

    const effectivePolicy =
      policy && policy.companyId === companyId
        ? policy
        : buildDefaultCompanyAgentPermissionPolicy(companyId);
    const repOverride = effectivePolicy.repOverrides[uid];

    if (repOverride?.revokedAgents.includes(agentId)) {
      return {
        allowed: false,
        scope: 'none',
        source: 'denied',
        code: 'PERMISSION_DENIED',
        reason: `Access to "${meta.name}" has been explicitly revoked by your Company Admin.`,
      };
    }

    if (repOverride?.allowedAgents.includes(agentId)) {
      return {
        allowed: true,
        scope: 'own',
        source: 'company_admin_grant',
        reason: `Explicitly permitted for your account by Company Admin (scoped to own records).`,
      };
    }

    if (effectivePolicy.salesRepEnabledAgents.includes(agentId)) {
      const source: AgentPermissionGrantSource =
        meta.salesRepDefault === 'allow_scoped' &&
        !repOverride?.revokedAgents.includes(agentId)
          ? 'role_default_scoped'
          : 'company_admin_grant';
      return {
        allowed: true,
        scope: 'own',
        source,
        reason:
          source === 'role_default_scoped'
            ? `Permitted by default for Sales Representatives within your own lead scope.`
            : `Enabled for Sales Representatives by Company Admin policy (scoped to own records).`,
      };
    }

    return {
      allowed: false,
      scope: 'none',
      source: 'denied',
      code: 'PERMISSION_DENIED',
      reason: `Sales Representatives require explicit Company Admin permission to access "${meta.name}".`,
    };
  }

  return {
    allowed: false,
    scope: 'none',
    source: 'denied',
    code: 'PERMISSION_DENIED',
    reason: `Role "${String(role)}" is not authorized for "${meta.name}".`,
  };
}

export function computeEffectiveAgentPermissions(params: {
  uid: string;
  role: UserRole;
  companyId: string;
  isSuperAdmin?: boolean;
  delegated?: boolean;
  policy?: CompanyAgentPermissionPolicy | null;
}): EffectiveAgentPermissions {
  const allowedAgents = {} as Record<UnifiedAgentId, boolean>;
  const grantSource = {} as Record<UnifiedAgentId, AgentPermissionGrantSource>;
  let highestScope: AgentAccessScope = 'none';

  for (const agentId of ALL_UNIFIED_AGENT_IDS) {
    const decision = authorizeAgentAccess({
      uid: params.uid,
      role: params.role,
      companyId: params.companyId,
      isSuperAdmin: params.isSuperAdmin,
      delegated: params.delegated,
      agentId,
      policy: params.policy,
    });
    allowedAgents[agentId] = decision.allowed;
    grantSource[agentId] = decision.source;
    if (decision.scope === 'company') {
      highestScope = 'company';
    } else if (decision.scope === 'own' && highestScope === 'none') {
      highestScope = 'own';
    }
  }

  const isTenantAdmin =
    !params.isSuperAdmin && params.role === 'company_admin';
  const isTenantManager =
    !params.isSuperAdmin && params.role === 'sales_manager';
  const isDelegatedOwner = Boolean(
    (params.isSuperAdmin || params.role === 'super_admin') && params.delegated
  );

  return {
    companyId: params.companyId,
    uid: params.uid,
    role: params.role,
    scope: highestScope,
    allowedAgents,
    grantSource,
    canConfigureAgentPolicies:
      isTenantAdmin || isTenantManager || isDelegatedOwner,
    canManageAgentPermissions: isTenantAdmin,
    canRunMultiAgentDealReview: allowedAgents.sales_manager,
  };
}
