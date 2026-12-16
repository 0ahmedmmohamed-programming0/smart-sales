import type {
  ActivityEvent,
  FollowUp,
  Lead,
  TeamMember,
  UserRole,
} from '../../types/crm.ts';
import { AgentSecurityError } from '../../types/agents.ts';
import type {
  AgentConfigRecord,
  AgentId,
  AgentProposedActionPayload,
  AgentRuntimeDataBundle,
  AgentToolCallLog,
  AgentToolDefinition,
  AgentToolId,
} from '../../types/agents.ts';
import { canAssignLead, canEditLead, canViewAllCompanyLeads } from '../permissions.ts';
import { authorizeAgentAccess } from './agentAuthorization.ts';
import type { CompanyAgentPermissionPolicy } from './agentAuthorization.ts';
import { AGENT_DEFINITIONS } from './agentCatalog.ts';
import { canonicalJsonStringify, sha256Hex } from './hash.ts';
import { inspectAndSanitizeUntrustedText } from './promptGuard.ts';

export const AGENT_TOOL_REGISTRY: Record<AgentToolId, AgentToolDefinition> = {
  get_lead_details: {
    id: 'get_lead_details',
    name: 'Retrieve Lead Details',
    description:
      'Read authorized lead records and Phase 1 scores strictly within the active companyId and user RBAC scope.',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{ leadId?: string }',
    outputSchemaSummary: 'Lead[] scoped to companyId and viewer role',
    requiredMinRole: 'sales_rep',
    validationRules: ['companyId === runtime.companyId', 'RBAC ownership filter for sales_rep'],
  },
  get_lead_activities: {
    id: 'get_lead_activities',
    name: 'Retrieve Lead Activities',
    description: 'Read logged calls, meetings, notes, and stage updates for accessible leads.',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{ leadId?: string }',
    outputSchemaSummary: 'ActivityEvent[] filtered to accessible lead IDs',
    requiredMinRole: 'sales_rep',
    validationRules: ['leadId must belong to authorized lead set'],
  },
  get_follow_ups: {
    id: 'get_follow_ups',
    name: 'Retrieve Follow-ups',
    description: 'Read upcoming, completed, and overdue follow-up tasks for accessible leads.',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{ leadId?: string }',
    outputSchemaSummary: 'FollowUp[] filtered to accessible lead IDs',
    requiredMinRole: 'sales_rep',
    validationRules: ['companyId === runtime.companyId'],
  },
  analyze_pipeline_data: {
    id: 'analyze_pipeline_data',
    name: 'Analyze Pipeline & Risk Data',
    description: 'Inspect stage distribution, stalled deals, and Phase 6 predictive risk indicators.',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{}',
    outputSchemaSummary: 'Stage counts, overdue alerts, predictive risk report',
    requiredMinRole: 'sales_rep',
    validationRules: ['Predictive report already scoped by viewerUid/viewerRole'],
  },
  analyze_team_performance: {
    id: 'analyze_team_performance',
    name: 'Analyze Team & Rep Performance',
    description: 'Inspect Phase 2 conversion, activity cadence, and rep quota metrics (company-wide for managers, own row for reps).',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{}',
    outputSchemaSummary: 'PerformanceIntelligenceReport',
    requiredMinRole: 'sales_rep',
    validationRules: ['Reps only observe own rep performance row'],
  },
  generate_report: {
    id: 'generate_report',
    name: 'Generate Structured Briefing Report',
    description: 'Compile verified CRM facts and statistical metrics into an executive briefing payload.',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{ topic: string }',
    outputSchemaSummary: 'Structured summary findings with explicit sourceRefs',
    requiredMinRole: 'sales_rep',
    validationRules: ['Must distinguish verified facts from statistical estimates'],
  },
  get_approved_integrations: {
    id: 'get_approved_integrations',
    name: 'Retrieve Approved Integration Metadata',
    description: 'Read non-secret connection status and external sync provenance (never OAuth tokens or API keys).',
    classification: 'read',
    requiresApprovalAtOrBelow: 4,
    companyScoped: true,
    inputSchemaSummary: '{ leadId?: string }',
    outputSchemaSummary: 'Connection statuses & lead provenance metadata',
    requiredMinRole: 'sales_rep',
    validationRules: ['Zero secret or token access'],
  },
  create_internal_follow_up: {
    id: 'create_internal_follow_up',
    name: 'Create Internal Follow-up Task',
    description: 'Schedule a real follow-up task in Cloud Firestore via activitiesService.',
    classification: 'internal_write',
    requiresApprovalAtOrBelow: 2,
    companyScoped: true,
    inputSchemaSummary: '{ leadId, type, priority, title, dueDate, dueTime }',
    outputSchemaSummary: '{ followUpId: string }',
    requiredMinRole: 'sales_rep',
    validationRules: ['canEditLead(viewerRole, viewerUid, lead)', 'Valid dueDate YYYY-MM-DD', 'Non-empty sanitized title'],
  },
  create_internal_note: {
    id: 'create_internal_note',
    name: 'Create Internal CRM Note',
    description: 'Append an internal activity note on a lead in Cloud Firestore without altering customer contact timestamps.',
    classification: 'internal_write',
    requiresApprovalAtOrBelow: 2,
    companyScoped: true,
    inputSchemaSummary: '{ leadId, summary }',
    outputSchemaSummary: '{ activityId: string }',
    requiredMinRole: 'sales_rep',
    validationRules: ['canEditLead(viewerRole, viewerUid, lead)', 'Summary length 1..2000'],
  },
  recommend_lead_assignment: {
    id: 'recommend_lead_assignment',
    name: 'Assign / Reassign Lead Owner',
    description: 'Recommend or apply lead owner reassignment (requires manager/admin role and approval unless explicitly pre-authorized).',
    classification: 'sensitive_write',
    requiresApprovalAtOrBelow: 3,
    companyScoped: true,
    inputSchemaSummary: '{ leadId, targetAssigneeUid }',
    outputSchemaSummary: 'Updated lead assignment + activity audit log',
    requiredMinRole: 'sales_manager',
    validationRules: ['canAssignLead(viewerRole)', 'Target assignee must belong to same companyId'],
  },
  recommend_priority_change: {
    id: 'recommend_priority_change',
    name: 'Recommend Lead Priority Change',
    description: 'Propose updating lead priority (Low / Normal / High) subject to user permission and approval.',
    classification: 'sensitive_write',
    requiresApprovalAtOrBelow: 'always',
    companyScoped: true,
    inputSchemaSummary: '{ leadId, targetPriority }',
    outputSchemaSummary: 'Updated lead priority in Firestore',
    requiredMinRole: 'sales_rep',
    validationRules: ['canEditLead(viewerRole, viewerUid, lead)'],
  },
  recommend_qualification_status: {
    id: 'recommend_qualification_status',
    name: 'Recommend Qualification Stage Update',
    description: 'Propose moving lead to Qualified/Contacted/Lost—strictly requires explicit human approval.',
    classification: 'sensitive_write',
    requiresApprovalAtOrBelow: 'always',
    companyScoped: true,
    inputSchemaSummary: '{ leadId, targetStatus }',
    outputSchemaSummary: 'Updated lead status in Firestore',
    requiredMinRole: 'sales_rep',
    validationRules: ['Always requires human approval', 'canEditLead(viewerRole, viewerUid, lead)'],
  },
  generate_communication_draft: {
    id: 'generate_communication_draft',
    name: 'Generate Outreach Draft',
    description: 'Draft an email or call script for human review; external delivery always requires explicit user action.',
    classification: 'external_draft',
    requiresApprovalAtOrBelow: 'always',
    companyScoped: true,
    inputSchemaSummary: '{ leadId, channel, subject, body }',
    outputSchemaSummary: 'Review-ready draft text (never auto-sent)',
    requiredMinRole: 'sales_rep',
    validationRules: ['Never auto-transmits external emails/SMS'],
  },
};

export interface ScopedAgentContext {
  companyId: string;
  viewerUid: string;
  viewerRole: AgentRuntimeDataBundle['viewerRole'];
  isCompanyWide: boolean;
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
}

export function computeApprovalPayloadHash(
  payload: AgentProposedActionPayload
): string {
  return sha256Hex(canonicalJsonStringify(payload));
}

const VALID_PRIORITIES = new Set(['Low', 'Normal', 'High']);
const VALID_LEAD_STATUSES = new Set([
  'New',
  'Contacted',
  'Qualified',
  'Proposal',
  'Negotiation',
  'Won',
  'Lost',
]);
const VALID_FOLLOW_UP_TYPES = new Set([
  'Call',
  'Email',
  'Meeting',
  'Demo',
  'Follow-up',
  'Contract',
]);

export function validateProposedActionPayload(params: {
  payload: AgentProposedActionPayload;
  scoped: ScopedAgentContext;
  viewerRole: UserRole;
  viewerUid: string;
}): { valid: boolean; reason?: string; lead?: Lead } {
  const { payload, scoped, viewerRole, viewerUid } = params;

  if (!payload || !payload.kind || !payload.leadId) {
    return { valid: false, reason: 'Action payload is missing required kind or leadId.' };
  }

  const lead = scoped.leads.find(
    (l) => l.id === payload.leadId && l.companyId === scoped.companyId
  );
  if (!lead) {
    return {
      valid: false,
      reason: 'Target lead does not exist within your authorized company scope.',
    };
  }

  if (payload.kind === 'recommend_lead_assignment') {
    if (!canAssignLead(viewerRole)) {
      return {
        valid: false,
        reason: `Role "${viewerRole}" cannot reassign lead ownership.`,
      };
    }
    if (!payload.targetAssigneeUid) {
      return { valid: false, reason: 'Missing targetAssigneeUid for assignment.' };
    }
    const validMember = scoped.teamMembers.some(
      (m) => m.uid === payload.targetAssigneeUid && m.companyId === scoped.companyId
    );
    if (!validMember) {
      return {
        valid: false,
        reason: 'Target assignee does not belong to the active company workspace.',
      };
    }
    return { valid: true, lead };
  }

  if (!canEditLead(viewerRole, viewerUid, lead)) {
    return {
      valid: false,
      reason: 'You do not have permission to modify this lead.',
    };
  }

  if (payload.kind === 'create_internal_follow_up') {
    const title = inspectAndSanitizeUntrustedText(
      payload.followUpTitle || payload.summary,
      200
    ).sanitizedText;
    if (!title) {
      return { valid: false, reason: 'Follow-up title cannot be empty.' };
    }
    if (payload.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(payload.dueDate)) {
      return { valid: false, reason: 'Follow-up dueDate must use YYYY-MM-DD format.' };
    }
    if (payload.followUpType && !VALID_FOLLOW_UP_TYPES.has(payload.followUpType)) {
      return { valid: false, reason: 'Unsupported followUpType.' };
    }
    if (payload.followUpPriority && !VALID_PRIORITIES.has(payload.followUpPriority)) {
      return { valid: false, reason: 'Unsupported followUpPriority.' };
    }
    if (payload.assignedToUid) {
      const memberOk =
        payload.assignedToUid === viewerUid ||
        scoped.teamMembers.some(
          (m) => m.uid === payload.assignedToUid && m.companyId === scoped.companyId
        );
      if (!memberOk) {
        return { valid: false, reason: 'Follow-up assignee must belong to the active company.' };
      }
    }
    return { valid: true, lead };
  }

  if (payload.kind === 'create_internal_note') {
    const note = inspectAndSanitizeUntrustedText(
      payload.noteText || payload.summary,
      2000
    ).sanitizedText;
    if (!note) {
      return { valid: false, reason: 'Internal CRM note text cannot be empty.' };
    }
    return { valid: true, lead };
  }

  if (payload.kind === 'recommend_priority_change') {
    if (!payload.targetPriority || !VALID_PRIORITIES.has(payload.targetPriority)) {
      return { valid: false, reason: 'Invalid targetPriority value.' };
    }
    return { valid: true, lead };
  }

  if (payload.kind === 'recommend_qualification_status') {
    if (!payload.targetStatus || !VALID_LEAD_STATUSES.has(payload.targetStatus)) {
      return { valid: false, reason: 'Invalid targetStatus value.' };
    }
    return { valid: true, lead };
  }

  if (payload.kind === 'generate_communication_draft') {
    if (!payload.draftBody || payload.draftBody.trim().length === 0) {
      return { valid: false, reason: 'Communication draft body cannot be empty.' };
    }
    return { valid: true, lead };
  }

  return { valid: false, reason: 'Unsupported action kind.' };
}

export function buildScopedAgentContext(
  runtime: AgentRuntimeDataBundle
): ScopedAgentContext {
  if (!runtime.companyId || !runtime.viewerUid) {
    throw new AgentSecurityError({
      code: 'TENANT_ISOLATION_VIOLATION',
      message: 'Active companyId and authenticated user UID are required for agent execution.',
    });
  }

  const isCompanyWide = canViewAllCompanyLeads(runtime.viewerRole);
  const companyLeads = runtime.leads.filter((l) => l.companyId === runtime.companyId);
  const scopedLeads = isCompanyWide
    ? companyLeads
    : companyLeads.filter(
        (l) => l.assignedTo === runtime.viewerUid || l.createdBy === runtime.viewerUid
      );
  const scopedLeadIds = new Set(scopedLeads.map((l) => l.id));

  const scopedActivities = runtime.activities.filter(
    (a) => a.companyId === runtime.companyId && scopedLeadIds.has(a.leadId)
  );
  const scopedFollowUps = runtime.followUps.filter(
    (f) => f.companyId === runtime.companyId && scopedLeadIds.has(f.leadId)
  );
  const scopedTeam = runtime.teamMembers.filter((m) => m.companyId === runtime.companyId);

  return {
    companyId: runtime.companyId,
    viewerUid: runtime.viewerUid,
    viewerRole: runtime.viewerRole,
    isCompanyWide,
    leads: scopedLeads,
    activities: scopedActivities,
    followUps: scopedFollowUps,
    teamMembers: scopedTeam,
  };
}

export function createAuthorizedToolRunner(params: {
  agentId: AgentId;
  config: AgentConfigRecord;
  runtime: AgentRuntimeDataBundle;
  scoped: ScopedAgentContext;
  toolLogs: AgentToolCallLog[];
  permissionPolicy?: CompanyAgentPermissionPolicy | null;
  delegated?: boolean;
}) {
  const { agentId, config, runtime, scoped, toolLogs, permissionPolicy, delegated } = params;
  const def = AGENT_DEFINITIONS[agentId];

  const assertAuthorized = (toolId: AgentToolId): AgentToolDefinition => {
    const started = Date.now();
    const agentAuth = authorizeAgentAccess({
      uid: runtime.viewerUid,
      role: runtime.viewerRole,
      companyId: runtime.companyId,
      targetCompanyId: scoped.companyId,
      isSuperAdmin: runtime.viewerRole === 'super_admin',
      delegated,
      agentId,
      policy: permissionPolicy,
    });
    if (!agentAuth.allowed) {
      throw new AgentSecurityError({
        code:
          agentAuth.code === 'TENANT_ISOLATION_VIOLATION'
            ? 'TENANT_ISOLATION_VIOLATION'
            : 'PERMISSION_DENIED',
        agentId,
        message: agentAuth.reason,
      });
    }

    const tool = AGENT_TOOL_REGISTRY[toolId];
    if (!tool) {
      throw new AgentSecurityError({
        code: 'VALIDATION_ERROR',
        agentId,
        message: `Unknown tool "${toolId}".`,
      });
    }

    if (!def.allowedTools.includes(toolId)) {
      toolLogs.push({
        id: `tlog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        agentId,
        toolId,
        classification: tool.classification,
        status: 'denied',
        durationMs: Date.now() - started,
        summary: `Blocked tool "${toolId}" not declared on agent "${def.name}".`,
        error: 'Tool not in agent allowedTools boundary.',
        timestamp: new Date().toISOString(),
      });
      throw new AgentSecurityError({
        code: 'PERMISSION_DENIED',
        agentId,
        message: `Agent "${def.name}" is not authorized to invoke tool "${toolId}".`,
      });
    }

    if (!config.enabledTools.includes(toolId)) {
      toolLogs.push({
        id: `tlog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        agentId,
        toolId,
        classification: tool.classification,
        status: 'denied',
        durationMs: Date.now() - started,
        summary: `Tool "${toolId}" disabled in workspace configuration.`,
        error: 'Tool disabled by administrator.',
        timestamp: new Date().toISOString(),
      });
      throw new AgentSecurityError({
        code: 'PERMISSION_DENIED',
        agentId,
        message: `Tool "${toolId}" has been revoked for "${def.name}".`,
      });
    }

    if (tool.requiredMinRole === 'sales_manager' && !canAssignLead(runtime.viewerRole)) {
      toolLogs.push({
        id: `tlog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        agentId,
        toolId,
        classification: tool.classification,
        status: 'denied',
        durationMs: Date.now() - started,
        summary: `User role "${runtime.viewerRole}" lacks permission for "${toolId}".`,
        error: 'Insufficient RBAC role.',
        timestamp: new Date().toISOString(),
      });
      throw new AgentSecurityError({
        code: 'PERMISSION_DENIED',
        agentId,
        message: `Your role (${runtime.viewerRole}) cannot execute "${tool.name}".`,
      });
    }

    return tool;
  };

  const logSuccess = (
    toolId: AgentToolId,
    classification: AgentToolDefinition['classification'],
    startedAt: number,
    summary: string
  ) => {
    toolLogs.push({
      id: `tlog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      agentId,
      toolId,
      classification,
      status: 'succeeded',
      durationMs: Math.max(0, Date.now() - startedAt),
      summary,
      timestamp: new Date().toISOString(),
    });
  };

  return {
    getLeadDetails(leadId?: string): Lead[] {
      const started = Date.now();
      const tool = assertAuthorized('get_lead_details');
      const result = leadId
        ? scoped.leads.filter((l) => l.id === leadId)
        : scoped.leads;
      if (leadId && result.length === 0) {
        const existsElsewhere = runtime.leads.some((l) => l.id === leadId);
        if (existsElsewhere) {
          throw new AgentSecurityError({
            code: 'TENANT_ISOLATION_VIOLATION',
            agentId,
            message: 'Requested lead is outside your company or RBAC ownership scope.',
          });
        }
      }
      logSuccess(
        'get_lead_details',
        tool.classification,
        started,
        `Retrieved ${result.length} authorized lead record(s).`
      );
      return result.map((l) => ({ ...l }));
    },

    getLeadActivities(leadId?: string): ActivityEvent[] {
      const started = Date.now();
      const tool = assertAuthorized('get_lead_activities');
      if (leadId && !scoped.leads.some((l) => l.id === leadId)) {
        const existsElsewhere = runtime.leads.some((l) => l.id === leadId);
        if (existsElsewhere) {
          throw new AgentSecurityError({
            code: 'TENANT_ISOLATION_VIOLATION',
            agentId,
            message: 'Requested lead activities are outside your company or RBAC scope.',
          });
        }
      }
      const result = leadId
        ? scoped.activities.filter((a) => a.leadId === leadId)
        : scoped.activities;
      logSuccess(
        'get_lead_activities',
        tool.classification,
        started,
        `Retrieved ${result.length} activity event(s).`
      );
      return result.map((a) => ({ ...a }));
    },

    getFollowUps(leadId?: string): FollowUp[] {
      const started = Date.now();
      const tool = assertAuthorized('get_follow_ups');
      if (leadId && !scoped.leads.some((l) => l.id === leadId)) {
        const existsElsewhere = runtime.leads.some((l) => l.id === leadId);
        if (existsElsewhere) {
          throw new AgentSecurityError({
            code: 'TENANT_ISOLATION_VIOLATION',
            agentId,
            message: 'Requested follow-ups are outside your company or RBAC scope.',
          });
        }
      }
      const result = leadId
        ? scoped.followUps.filter((f) => f.leadId === leadId)
        : scoped.followUps;
      logSuccess(
        'get_follow_ups',
        tool.classification,
        started,
        `Retrieved ${result.length} follow-up record(s).`
      );
      return result.map((f) => ({ ...f }));
    },

    analyzePipelineData() {
      const started = Date.now();
      const tool = assertAuthorized('analyze_pipeline_data');
      logSuccess(
        'analyze_pipeline_data',
        tool.classification,
        started,
        `Analyzed ${scoped.leads.length} lead(s) and predictive risk indicators.`
      );
      return {
        performance: runtime.performanceReport,
        predictive: runtime.predictiveReport,
        intelligenceMap: runtime.intelligenceMap,
      };
    },

    analyzeTeamPerformance() {
      const started = Date.now();
      const tool = assertAuthorized('analyze_team_performance');
      logSuccess(
        'analyze_team_performance',
        tool.classification,
        started,
        `Evaluated ${runtime.performanceReport.teamPerformance.length} authorized rep metric row(s).`
      );
      return runtime.performanceReport;
    },

    generateReport(topic: string): { topic: string; generatedAt: string } {
      const started = Date.now();
      const tool = assertAuthorized('generate_report');
      const safeTopic = inspectAndSanitizeUntrustedText(topic, 140).sanitizedText || 'Briefing';
      logSuccess(
        'generate_report',
        tool.classification,
        started,
        `Generated structured report for "${safeTopic}".`
      );
      return { topic: safeTopic, generatedAt: new Date().toISOString() };
    },

    getApprovedIntegrations(leadId?: string) {
      const started = Date.now();
      const tool = assertAuthorized('get_approved_integrations');
      const sheetsStatus =
        runtime.integrationConnections?.google_sheets?.status ?? 'Disconnected';
      const provenance =
        leadId && scoped.leads.some((l) => l.id === leadId)
          ? runtime.provenanceMap?.get(leadId) ?? null
          : null;
      logSuccess(
        'get_approved_integrations',
        tool.classification,
        started,
        `Checked approved integration status (Google Sheets: ${sheetsStatus}).`
      );
      return {
        googleSheetsStatus: sheetsStatus,
        leadProvenance: provenance ? { ...provenance } : null,
      };
    },

    canUserEditLead(lead: Lead): boolean {
      return (
        lead.companyId === scoped.companyId &&
        canEditLead(runtime.viewerRole, runtime.viewerUid, lead)
      );
    },
  };
}
