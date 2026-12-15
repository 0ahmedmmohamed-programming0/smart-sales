import {
  type ActivityEvent,
  type FollowUp,
  type FollowUpPriority,
  type FollowUpType,
  type Lead,
  type LeadPriority,
  type LeadStatus,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from './crm.ts';
import { type LeadIntelligence } from './intelligence.ts';
import {
  type ExternalLeadProvenance,
  type IntegrationConnectionState,
  type IntegrationProviderId,
} from './integrations.ts';
import { type PerformanceIntelligenceReport } from './performanceIntelligence.ts';
import { type PredictiveIntelligenceReport } from './predictive.ts';

export type AgentId =
  | 'lead_research'
  | 'lead_qualification'
  | 'follow_up'
  | 'sales_coaching'
  | 'pipeline_management'
  | 'revenue_intelligence'
  | 'sales_manager';

export type AutonomyLevel = 1 | 2 | 3 | 4;

export type AgentOperationalStatus = 'active' | 'paused' | 'emergency_stopped';

export type AgentTaskStatus =
  | 'pending'
  | 'running'
  | 'waiting_for_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type AgentEngineMode = 'deterministic' | 'hybrid_gemini';

export type AgentFactBasis =
  | 'verified_crm_data'
  | 'statistical_estimate'
  | 'ai_synthesis';

export type AgentToolId =
  | 'get_lead_details'
  | 'get_lead_activities'
  | 'get_follow_ups'
  | 'analyze_pipeline_data'
  | 'analyze_team_performance'
  | 'generate_report'
  | 'get_approved_integrations'
  | 'create_internal_follow_up'
  | 'create_internal_note'
  | 'recommend_lead_assignment'
  | 'recommend_priority_change'
  | 'recommend_qualification_status'
  | 'generate_communication_draft';

export type AgentToolClassification =
  | 'read'
  | 'internal_write'
  | 'sensitive_write'
  | 'external_draft';

export interface AgentToolDefinition {
  id: AgentToolId;
  name: string;
  description: string;
  classification: AgentToolClassification;
  requiresApprovalAtOrBelow: AutonomyLevel | 'always';
  companyScoped: boolean;
  inputSchemaSummary: string;
  outputSchemaSummary: string;
  requiredMinRole: UserRole;
  validationRules: string[];
}

export interface AgentToolCallLog {
  id: string;
  agentId: AgentId;
  toolId: AgentToolId;
  classification: AgentToolClassification;
  status: 'succeeded' | 'denied' | 'failed';
  durationMs: number;
  summary: string;
  error?: string;
  timestamp: string;
}

export interface AgentDefinition {
  id: AgentId;
  name: string;
  shortTitle: string;
  description: string;
  specialty: string;
  objectives: string[];
  allowedTools: AgentToolId[];
  defaultAutonomyLevel: AutonomyLevel;
  maxAutonomyLevel: AutonomyLevel;
  executionLimits: {
    maxDurationMs: number;
    maxSteps: number;
    maxRetries: number;
    maxAutoWritesPerTask: number;
  };
  alwaysRequiresApprovalTools: AgentToolId[];
  inputContract: string;
  outputContract: string;
}

export interface AgentConfigRecord {
  companyId: string;
  agentId: AgentId;
  status: 'active' | 'paused';
  autonomyLevel: AutonomyLevel;
  enabledTools: AgentToolId[];
  autoExecuteInternalTools: AgentToolId[];
  allowPreAuthorizedAssignment: boolean;
  policyAuthority: 'server_authoritative' | 'client_clamped_safe_mode';
  policyVersion?: number;
  updatedByUid: string;
  updatedByName: string;
  updatedAt: string;
}

export interface AgentPolicyChangeEntry {
  id: string;
  companyId: string;
  agentId: AgentId;
  policyVersion: number;
  previousVersion: number;
  status: 'active' | 'paused';
  autonomyLevel: AutonomyLevel;
  enabledTools: AgentToolId[];
  autoExecuteInternalTools: AgentToolId[];
  allowPreAuthorizedAssignment: boolean;
  changedByUid: string;
  changedByName: string;
  changedAt: string;
  correlationId: string;
  summary: string;
}

export interface AgentFinding {
  id: string;
  title: string;
  detail: string;
  severity: 'info' | 'opportunity' | 'warning' | 'critical';
  factBasis: AgentFactBasis;
  sourceRefs: string[];
  leadId?: string;
}

export type AgentProposedActionKind =
  | 'create_internal_follow_up'
  | 'create_internal_note'
  | 'recommend_lead_assignment'
  | 'recommend_priority_change'
  | 'recommend_qualification_status'
  | 'generate_communication_draft';

export interface AgentProposedActionPayload {
  kind: AgentProposedActionKind;
  leadId: string;
  leadName: string;
  summary: string;
  rationale: string;
  requiresExplicitApproval: boolean;
  sensitiveReason?: string;
  followUpType?: FollowUpType;
  followUpPriority?: FollowUpPriority;
  followUpTitle?: string;
  dueDate?: string;
  dueTime?: string;
  assignedToUid?: string;
  noteText?: string;
  targetAssigneeUid?: string;
  targetAssigneeName?: string;
  targetPriority?: LeadPriority;
  targetStatus?: LeadStatus;
  draftChannel?: 'Email' | 'Call Script';
  draftSubject?: string;
  draftBody?: string;
}

export type AgentApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'revoked'
  | 'expired'
  | 'executed'
  | 'failed';

export interface AgentApprovalItem {
  id: string;
  companyId: string;
  taskId: string;
  agentId: AgentId;
  agentName: string;
  payload: AgentProposedActionPayload;
  payloadHash: string;
  status: AgentApprovalStatus;
  requestedByUid: string;
  requestedByName: string;
  requestedAt: string;
  expiresAt: string;
  serverRegistered: boolean;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  revokedByUid?: string;
  revokedAt?: string;
  executionAttempts?: number;
  committedWriteId?: string;
  executionResult?: string;
  error?: string;
  updatedAt?: string;
}

export interface AgentHandoffRecord {
  id: string;
  stepIndex: number;
  fromAgentId: AgentId | 'orchestrator';
  toAgentId: AgentId;
  objective: string;
  status: 'completed' | 'failed' | 'skipped' | 'cancelled';
  durationMs: number;
  findingsCount: number;
  summary: string;
}

export interface AgentExecutionOutput {
  agentId: AgentId;
  summary: string;
  findings: AgentFinding[];
  proposedActions: AgentProposedActionPayload[];
  toolCalls: AgentToolCallLog[];
  limitations: string[];
  promptInjectionSignals: string[];
  confidenceNote: string;
  targetLeadId?: string;
}

export interface AgentTaskRecord {
  id: string;
  companyId: string;
  workflowType: 'single_agent' | 'multi_agent_deal_review';
  assignedAgentId: AgentId;
  objective: string;
  targetLeadId?: string;
  targetLeadName?: string;
  priority: 'Low' | 'Normal' | 'High';
  status: AgentTaskStatus;
  engineModeRequested: AgentEngineMode;
  engineModeExecuted: AgentEngineMode;
  autonomyLevelApplied: AutonomyLevel;
  idempotencyKey: string;
  createdByUid: string;
  createdByName: string;
  createdByRole: UserRole;
  createdAt: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  progressPercent: number;
  retryCount: number;
  maxDepthReached: number;
  handoffs: AgentHandoffRecord[];
  toolCalls: AgentToolCallLog[];
  findings: AgentFinding[];
  resultSummary: string;
  aiSynthesis?: {
    provider: 'gemini-4-hydrogen';
    executiveBrief: string;
    riskInsights: string[];
    coachingSuggestions: string[];
    communicationDraftSubject?: string;
    communicationDraftBody?: string;
    confidenceNote: string;
  };
  aiSynthesisError?: string;
  limitations: string[];
  promptInjectionDetected: boolean;
  promptInjectionDetails: string[];
  approvalIds: string[];
  autoExecutedSummaries: string[];
  committedWritesCount: number;
  interruptedReason?: string;
  requiresRecoveryReview?: boolean;
  updatedAt?: string;
  failureReason?: string;
}

export interface AgentMemoryEntry {
  id: string;
  companyId: string;
  agentId: AgentId;
  visibilityScope: 'company' | 'personal';
  ownerUid: string;
  leadId?: string;
  title: string;
  content: string;
  factBasis: AgentFactBasis;
  sourceRefs: string[];
  storageLabel: 'browser_local_memory';
  createdAt: string;
  expiresAt: string;
}

export interface AgentAuditEntry {
  id: string;
  companyId: string;
  correlationId?: string;
  taskId?: string;
  agentId?: AgentId;
  toolName?: AgentToolId;
  actionClassification?: AgentToolClassification | 'governance' | 'security';
  approvalId?: string;
  executionResult?: string;
  failureReason?: string;
  origin: 'server_security_audit' | 'client_operational_log';
  action:
    | 'task_started'
    | 'task_completed'
    | 'task_failed'
    | 'task_cancelled'
    | 'task_interrupted'
    | 'action_auto_executed'
    | 'approval_requested'
    | 'approval_approved'
    | 'approval_rejected'
    | 'approval_revoked'
    | 'approval_expired'
    | 'config_updated'
    | 'emergency_stop_enabled'
    | 'emergency_stop_cleared'
    | 'memory_purged'
    | 'security_blocked'
    | 'permission_denied'
    | 'cross_tenant_denied'
    | 'storage_integrity_alert'
    | 'persistence_failed';
  details: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAt: string;
}

export interface AgentStorageDiagnostics {
  schemaVersion: number;
  persistenceMode: 'browser_local_cache_only';
  browserStorageAvailable: boolean;
  quotaExceeded: boolean;
  corruptionDetected: boolean;
  tamperingDetected: boolean;
  migratedFromVersion?: number;
  warningMessage?: string;
}

export interface AgentStoreState {
  schemaVersion: number;
  companyId: string;
  emergencyStop: boolean;
  emergencyStopReason?: string;
  emergencyStoppedByName?: string;
  emergencyStoppedAt?: string;
  configs: Record<AgentId, AgentConfigRecord>;
  tasks: AgentTaskRecord[];
  approvals: AgentApprovalItem[];
  memory: AgentMemoryEntry[];
  auditLogs: AgentAuditEntry[];
  diagnostics?: AgentStorageDiagnostics;
}

export class AgentSecurityError extends Error {
  readonly code:
    | 'PERMISSION_DENIED'
    | 'TENANT_ISOLATION_VIOLATION'
    | 'EMERGENCY_STOPPED'
    | 'AGENT_PAUSED'
    | 'SELF_MODIFICATION_BLOCKED'
    | 'LOOP_GUARD_TRIGGERED'
    | 'DUPLICATE_TASK'
    | 'APPROVAL_EXPIRED'
    | 'APPROVAL_TAMPERED'
    | 'APPROVAL_REPLAY'
    | 'APPROVAL_REVOKED'
    | 'BACKEND_UNAVAILABLE'
    | 'DURABLE_PERSISTENCE_UNAVAILABLE'
    | 'SCHEMA_APPROVAL_REQUIRED'
    | 'PROJECT_MISMATCH'
    | 'HMAC_SECRET_UNAVAILABLE'
    | 'RATE_LIMITED'
    | 'VALIDATION_ERROR';
  readonly agentId?: AgentId;

  constructor(params: {
    code: AgentSecurityError['code'];
    message: string;
    agentId?: AgentId;
  }) {
    super(params.message);
    this.name = 'AgentSecurityError';
    this.code = params.code;
    this.agentId = params.agentId;
  }
}

export interface AgentRuntimeDataBundle {
  companyId: string;
  viewerUid: string;
  viewerName: string;
  viewerRole: UserRole;
  currency: WorkspaceSettings['currency'];
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligenceMap: Map<string, LeadIntelligence>;
  performanceReport: PerformanceIntelligenceReport;
  predictiveReport: PredictiveIntelligenceReport;
  integrationConnections?: Partial<
    Record<IntegrationProviderId, IntegrationConnectionState>
  >;
  provenanceMap?: Map<string, ExternalLeadProvenance>;
  referenceDate?: Date;
}

export interface AgentWriteActionHandlers {
  onCreateFollowUp?: (params: {
    lead: Lead;
    assignedTo: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    title: string;
    dueDate: string;
    dueTime: string;
  }) => Promise<string>;
  onCreateInternalNote?: (params: {
    lead: Lead;
    summary: string;
  }) => Promise<string>;
  onAssignLead?: (params: {
    lead: Lead;
    newAssigneeUid: string;
    newAssigneeName: string;
  }) => Promise<void>;
  onUpdateLeadPriority?: (params: {
    lead: Lead;
    priority: LeadPriority;
  }) => Promise<void>;
  onChangeLeadStatus?: (params: {
    lead: Lead;
    newStatus: LeadStatus;
  }) => Promise<void>;
}

export interface AgentSystemHealthReport {
  checked: boolean;
  trustedBackendAvailable: boolean;
  agentExecutionAvailable: boolean;
  geminiConfigured: boolean;
  model: string;
  permissionValidationMode: 'firebase_id_token_plus_firestore_membership' | 'unavailable';
  persistenceMode:
    | 'firestore_durable_plus_client_cache'
    | 'server_memory_ephemeral_plus_client_cache'
    | 'client_cache_only';
  durableCloudPersistenceAvailable: boolean;
  schemaApprovalRequired?: boolean;
  firebaseProjectId?: string | null;
  intendedFirebaseProjectId?: string;
  clientFirebaseProjectId?: string | null;
  projectAligned?: boolean;
  projectMismatchReason?: string;
  adminSdkAvailable?: boolean;
  hmacSecretConfigured?: boolean;
  firebaseConfigured?: boolean;
  backendFirestoreConnectivity?: 'verified' | 'schema_approval_required' | 'unavailable';
  lastPersistenceSuccessAt?: string;
  lastPersistenceError?: string;
  emergencyStopStateSource?:
    | 'firestore_verified'
    | 'server_memory_unverified_schema'
    | 'unavailable';
  autonomousWritesPermitted?: boolean;
  emergencyStopActive: boolean;
  serverTimestamp?: string;
}

export interface AgentTaskQueryFilters {
  companyId: string;
  agentId?: AgentId;
  status?: AgentTaskStatus;
  taskId?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  cursor?: string;
}

export interface AgentTaskHistoryPage {
  items: AgentTaskRecord[];
  nextCursor?: string;
  totalMatched: number;
  persistenceSource: 'firestore_durable' | 'server_memory_ephemeral';
}

export interface AgentServerGovernanceClient {
  checkEmergencyStop(companyId: string): Promise<{
    verified: boolean;
    emergencyStop: boolean;
    reason?: string;
  }>;
  authorizeAutonomousWrite(params: {
    companyId: string;
    taskId: string;
    agentId: AgentId;
    toolId: AgentToolId;
    leadId: string;
    payloadHash: string;
  }): Promise<{
    authorized: boolean;
    executionGrant?: string;
    effectiveAutonomyLevel?: AutonomyLevel;
    errorCode?: AgentSecurityError['code'];
    reason?: string;
  }>;
  registerApproval(approval: AgentApprovalItem): Promise<{
    registered: boolean;
    reason?: string;
  }>;
  authorizeApprovalExecution(params: {
    companyId: string;
    approvalId: string;
    decision: 'approve' | 'reject';
    payload: AgentProposedActionPayload;
    payloadHash: string;
  }): Promise<{
    authorized: boolean;
    executionGrant?: string;
    errorCode?: AgentSecurityError['code'];
    reason?: string;
  }>;
  markApprovalExecutionOutcome?(params: {
    companyId: string;
    approvalId: string;
    outcome: 'executed' | 'failed';
    committedWriteId?: string;
    error?: string;
  }): Promise<void>;
  revokeApproval(params: {
    companyId: string;
    approvalId: string;
  }): Promise<{
    revoked: boolean;
    reason?: string;
  }>;
  recordTaskSnapshot?(task: AgentTaskRecord): Promise<void>;
}
