import type { FollowUp, Lead, TeamMember, UserRole } from '../types/crm.ts';

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  company_admin: 'Company Admin',
  sales_manager: 'Sales Manager',
  sales_rep: 'Sales Representative',
};

export function canViewAllCompanyLeads(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canCreateLead(_role: UserRole): boolean {
  return true;
}

export function canEditLead(role: UserRole, uid: string, lead: Lead): boolean {
  if (canViewAllCompanyLeads(role)) return true;
  return lead.assignedTo === uid || lead.createdBy === uid;
}

export function canAssignLead(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canDeleteLead(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canManageTeam(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canEditMemberRole(
  actorRole: UserRole,
  actorUid: string,
  targetMember: TeamMember
): boolean {
  if (actorUid === targetMember.uid) return false;
  return actorRole === 'super_admin' || actorRole === 'company_admin';
}

export function canManageSettings(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin';
}

export function canToggleFollowUp(
  role: UserRole,
  uid: string,
  followUp: FollowUp
): boolean {
  if (canViewAllCompanyLeads(role)) return true;
  return followUp.assignedTo === uid || followUp.createdBy === uid;
}

export function canViewWorkflows(_role: UserRole): boolean {
  return true;
}

export function canManageWorkflows(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canViewIntegrations(_role: UserRole): boolean {
  return true;
}

export function canManageIntegrations(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canApproveBidirectionalSync(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin';
}

export function canViewMarketplace(_role: UserRole): boolean {
  return true;
}

export function canManageCompanyExtensions(role: UserRole): boolean {
  return role === 'super_admin' || role === 'company_admin' || role === 'sales_manager';
}

export function canManagePlatformMarketplace(role: UserRole): boolean {
  return role === 'super_admin';
}

import type {
  CompanyAgentPermissionPolicy,
  EffectiveAgentPermissions,
  UnifiedAgentId,
} from './agents/agentAuthorization.ts';
import { authorizeAgentAccess } from './agents/agentAuthorization.ts';

export function canRunAgents(
  role: UserRole,
  options?: {
    uid?: string;
    companyId?: string;
    agentId?: UnifiedAgentId;
    policy?: CompanyAgentPermissionPolicy | null;
    effectivePermissions?: EffectiveAgentPermissions | null;
    delegated?: boolean;
  }
): boolean {
  if (role === 'super_admin' && !options?.delegated) {
    return false;
  }
  if (options?.agentId) {
    if (options.effectivePermissions) {
      return Boolean(options.effectivePermissions.allowedAgents[options.agentId]);
    }
    if (options.uid && options.companyId) {
      return authorizeAgentAccess({
        uid: options.uid,
        role,
        companyId: options.companyId,
        isSuperAdmin: role === 'super_admin',
        delegated: options.delegated,
        agentId: options.agentId,
        policy: options.policy,
      }).allowed;
    }
    return false;
  }
  return (
    role === 'company_admin' ||
    role === 'sales_manager' ||
    role === 'sales_rep' ||
    (role === 'super_admin' && Boolean(options?.delegated))
  );
}

export function canConfigureAgents(role: UserRole, delegated = false): boolean {
  if (role === 'super_admin') {
    return delegated === true;
  }
  return role === 'company_admin' || role === 'sales_manager';
}

export function canApproveAgentAction(params: {
  role: UserRole;
  uid: string;
  actionKind:
    | 'create_internal_follow_up'
    | 'create_internal_note'
    | 'recommend_lead_assignment'
    | 'recommend_priority_change'
    | 'recommend_qualification_status'
    | 'generate_communication_draft';
  lead?: Lead | null;
}): boolean {
  const { role, uid, actionKind, lead } = params;
  if (actionKind === 'recommend_lead_assignment') {
    return canAssignLead(role);
  }
  if (canViewAllCompanyLeads(role)) {
    return true;
  }
  if (!lead) return false;
  return canEditLead(role, uid, lead);
}
