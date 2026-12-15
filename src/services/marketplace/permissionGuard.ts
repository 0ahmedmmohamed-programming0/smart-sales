import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type LeadStatus,
  type UserRole,
  type WorkspaceSettings,
} from '../../types/crm.ts';
import { type LeadIntelligence } from '../../types/intelligence.ts';
import {
  type ExternalLeadProvenance,
  type IntegrationConnectionState,
  type IntegrationProviderId,
} from '../../types/integrations.ts';
import {
  type ExtensionPermission,
  type ExtensionSdkContext,
  type ExtensionSdkCreateFollowUpInput,
  ExtensionSecurityError,
  type InstalledExtensionRecord,
  type PlatformExtensionGovernance,
} from '../../types/marketplace.ts';
import { type PerformanceIntelligenceReport } from '../../types/performanceIntelligence.ts';
import { type PredictiveIntelligenceReport } from '../../types/predictive.ts';
import { canEditLead, canViewAllCompanyLeads } from '../permissions.ts';

export interface PermissionDescriptor {
  id: ExtensionPermission;
  label: string;
  riskTier: 'read' | 'write';
  description: string;
}

export const PERMISSION_DESCRIPTORS: Record<ExtensionPermission, PermissionDescriptor> = {
  'leads:read': {
    id: 'leads:read',
    label: 'Read Authorized Leads',
    riskTier: 'read',
    description:
      'View lead names, statuses, sources, and estimated budgets within your company and RBAC role.',
  },
  'activities:read': {
    id: 'activities:read',
    label: 'Read Lead Activities',
    riskTier: 'read',
    description:
      'Inspect recorded calls, meetings, notes, and stage-change events on accessible leads.',
  },
  'pipeline:read': {
    id: 'pipeline:read',
    label: 'Read Pipeline Stages & Follow-ups',
    riskTier: 'read',
    description:
      'Inspect stage distributions and follow-up schedules for accessible leads.',
  },
  'analytics:read': {
    id: 'analytics:read',
    label: 'Read Performance Summaries',
    riskTier: 'read',
    description:
      'Access aggregated company/personal conversion rates and budget totals.',
  },
  'intelligence:read': {
    id: 'intelligence:read',
    label: 'Read Lead Intelligence Scores',
    riskTier: 'read',
    description:
      'Read Phase 1 rule-based priority scores, temperatures, and next best action metadata.',
  },
  'predictive:read': {
    id: 'predictive:read',
    label: 'Read Predictive Forecasts & Risk',
    riskTier: 'read',
    description:
      'Access Phase 6 statistical conversion estimates, risk scores, and data sufficiency flags.',
  },
  'followups:create': {
    id: 'followups:create',
    label: 'Create Follow-up Tasks',
    riskTier: 'write',
    description:
      'Schedule new follow-up tasks on leads you are authorized to edit via Firestore rules.',
  },
  'leads:update_permitted': {
    id: 'leads:update_permitted',
    label: 'Update Permitted Lead Fields',
    riskTier: 'write',
    description:
      'Update non-privileged lead fields subject to user RBAC ownership and Firestore rules.',
  },
  'integrations:read': {
    id: 'integrations:read',
    label: 'Read Integration Provenance',
    riskTier: 'read',
    description:
      'View high-level connection statuses and external sync provenance (never OAuth tokens or secrets).',
  },
  'automation:subscribe': {
    id: 'automation:subscribe',
    label: 'Receive Approved Workflow Context',
    riskTier: 'read',
    description:
      'Receive anonymized stage-velocity signals compatible with Smart Sales automation hooks.',
  },
};

export interface CreateScopedSdkParams {
  companyId: string;
  viewerUid: string;
  viewerRole: UserRole;
  currency: WorkspaceSettings['currency'];
  installation: InstalledExtensionRecord;
  governance: PlatformExtensionGovernance;
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  intelligenceMap: Map<string, LeadIntelligence>;
  performanceReport: PerformanceIntelligenceReport;
  predictiveReport: PredictiveIntelligenceReport;
  integrationConnections?: Partial<Record<IntegrationProviderId, IntegrationConnectionState>>;
  provenanceMap?: Map<string, ExternalLeadProvenance>;
  onScheduleFollowUp?: (params: {
    lead: Lead;
    assignedTo: string;
    type: ExtensionSdkCreateFollowUpInput['type'];
    priority: ExtensionSdkCreateFollowUpInput['priority'];
    title: string;
    dueDate: string;
    dueTime: string;
  }) => Promise<string>;
}

const ALL_STAGES: LeadStatus[] = [
  'New',
  'Contacted',
  'Qualified',
  'Negotiation',
  'Won',
  'Lost',
];

export function createScopedExtensionSdkContext(
  params: CreateScopedSdkParams
): ExtensionSdkContext {
  const {
    companyId,
    viewerUid,
    viewerRole,
    currency,
    installation,
    governance,
    leads,
    activities,
    followUps,
    intelligenceMap,
    performanceReport,
    predictiveReport,
    integrationConnections,
    provenanceMap,
    onScheduleFollowUp,
  } = params;

  const extId = installation.extensionId;

  if (!companyId || installation.companyId !== companyId) {
    throw new ExtensionSecurityError({
      code: 'TENANT_ISOLATION_VIOLATION',
      extensionId: extId,
      message: 'Extension installation does not belong to the active company workspace.',
    });
  }

  if (governance.approvalStatus !== 'approved') {
    throw new ExtensionSecurityError({
      code: 'PLATFORM_BLOCKED',
      extensionId: extId,
      message: `Extension "${extId}" is blocked at the platform level (${governance.approvalStatus}).`,
    });
  }

  if (!installation.enabled) {
    throw new ExtensionSecurityError({
      code: 'EXTENSION_DISABLED',
      extensionId: extId,
      message: `Extension "${extId}" is currently disabled for this workspace.`,
    });
  }

  const effectivePermissions = new Set<ExtensionPermission>(
    installation.grantedPermissions.filter(
      (p) => !installation.revokedPermissions.includes(p)
    )
  );

  const requirePermission = (perm: ExtensionPermission) => {
    if (!effectivePermissions.has(perm)) {
      throw new ExtensionSecurityError({
        code: 'PERMISSION_DENIED',
        extensionId: extId,
        message: `Extension "${extId}" lacks required permission "${perm}".`,
      });
    }
  };

  // Pre-scope all data strictly to companyId + viewer RBAC
  const hasCompanyWideRead = canViewAllCompanyLeads(viewerRole);
  const scopedLeads = leads.filter(
    (l) =>
      l.companyId === companyId &&
      (hasCompanyWideRead || l.assignedTo === viewerUid || l.createdBy === viewerUid)
  );
  const scopedLeadIds = new Set(scopedLeads.map((l) => l.id));

  const scopedActivities = activities.filter(
    (a) => a.companyId === companyId && scopedLeadIds.has(a.leadId)
  );
  const scopedFollowUps = followUps.filter(
    (f) => f.companyId === companyId && scopedLeadIds.has(f.leadId)
  );

  const frozenConfig = Object.freeze({ ...installation.config });

  return {
    extensionId: extId,
    companyId,
    viewerUid,
    viewerRole,
    currency,
    grantedPermissions: Object.freeze(Array.from(effectivePermissions)),
    config: frozenConfig,

    hasPermission(permission: ExtensionPermission): boolean {
      return effectivePermissions.has(permission);
    },

    getLeads(): Lead[] {
      requirePermission('leads:read');
      return scopedLeads.map((l) => ({ ...l }));
    },

    getActivities(leadId?: string): ActivityEvent[] {
      requirePermission('activities:read');
      const source = leadId
        ? scopedActivities.filter((a) => a.leadId === leadId)
        : scopedActivities;
      return source.map((a) => ({ ...a }));
    },

    getFollowUps(leadId?: string): FollowUp[] {
      requirePermission('pipeline:read');
      const source = leadId
        ? scopedFollowUps.filter((f) => f.leadId === leadId)
        : scopedFollowUps;
      return source.map((f) => ({ ...f }));
    },

    getPipelineCounts(): Record<LeadStatus, number> {
      requirePermission('pipeline:read');
      const counts = {
        New: 0,
        Contacted: 0,
        Qualified: 0,
        Negotiation: 0,
        Won: 0,
        Lost: 0,
      } as Record<LeadStatus, number>;
      for (const stage of ALL_STAGES) {
        counts[stage] = 0;
      }
      for (const lead of scopedLeads) {
        counts[lead.status] += 1;
      }
      return counts;
    },

    getIntelligenceMap(): Map<string, LeadIntelligence> {
      requirePermission('intelligence:read');
      const out = new Map<string, LeadIntelligence>();
      for (const lead of scopedLeads) {
        const intel = intelligenceMap.get(lead.id);
        if (intel) out.set(lead.id, intel);
      }
      return out;
    },

    getPredictiveReport(): PredictiveIntelligenceReport {
      requirePermission('predictive:read');
      return predictiveReport;
    },

    getPerformanceSummary(): PerformanceIntelligenceReport['summary'] {
      requirePermission('analytics:read');
      return { ...performanceReport.summary };
    },

    getIntegrationStatusSummary() {
      requirePermission('integrations:read');
      const statuses: Partial<
        Record<IntegrationProviderId, IntegrationConnectionState['status']>
      > = {};
      if (integrationConnections) {
        for (const [id, conn] of Object.entries(integrationConnections)) {
          if (conn && conn.companyId === companyId) {
            statuses[id as IntegrationProviderId] = conn.status;
          }
        }
      }
      const scopedProvenance = new Map<string, ExternalLeadProvenance>();
      if (provenanceMap) {
        for (const [leadId, prov] of provenanceMap.entries()) {
          if (prov.companyId === companyId && scopedLeadIds.has(leadId)) {
            scopedProvenance.set(leadId, { ...prov });
          }
        }
      }
      return {
        googleSheetsConnected: statuses.google_sheets === 'Connected',
        syncedLeadsCount: scopedProvenance.size,
        connections: statuses,
        provenanceByLeadId: scopedProvenance,
      };
    },

    async createFollowUp(input: ExtensionSdkCreateFollowUpInput): Promise<string> {
      requirePermission('followups:create');
      if (!onScheduleFollowUp) {
        throw new ExtensionSecurityError({
          code: 'BACKEND_REQUIRED',
          extensionId: extId,
          message: 'Follow-up scheduling handler is unavailable in this context.',
        });
      }
      const targetLead = scopedLeads.find((l) => l.id === input.leadId);
      if (!targetLead) {
        throw new ExtensionSecurityError({
          code: 'TENANT_ISOLATION_VIOLATION',
          extensionId: extId,
          message: 'Target lead is outside your company or authorized scope.',
        });
      }
      if (!canEditLead(viewerRole, viewerUid, targetLead)) {
        throw new ExtensionSecurityError({
          code: 'PERMISSION_DENIED',
          extensionId: extId,
          message: 'Current user role does not allow creating follow-ups on this lead.',
        });
      }
      const cleanTitle = input.title.trim().slice(0, 180);
      if (!cleanTitle) {
        throw new ExtensionSecurityError({
          code: 'VALIDATION_ERROR',
          extensionId: extId,
          message: 'Follow-up title cannot be empty.',
        });
      }
      return onScheduleFollowUp({
        lead: targetLead,
        assignedTo: targetLead.assignedTo || viewerUid,
        type: input.type,
        priority: input.priority,
        title: cleanTitle,
        dueDate: input.dueDate,
        dueTime: input.dueTime,
      });
    },
  };
}
