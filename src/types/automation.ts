import {
  type ActivityEvent,
  type FollowUp,
  type FollowUpPriority,
  type FollowUpType,
  type Lead,
  type LeadPriority,
  type LeadSource,
  type LeadStatus,
  type NavRoute,
  type TeamMember,
  type UserRole,
} from './crm.ts';
import { type LeadIntelligence } from './intelligence.ts';

export type WorkflowTriggerType =
  | 'lead_created'
  | 'lead_status_changed'
  | 'lead_assigned'
  | 'lead_priority_changed'
  | 'follow_up_created'
  | 'follow_up_due'
  | 'follow_up_overdue'
  | 'activity_created'
  | 'lead_won'
  | 'lead_lost';

export type TriggerDeliveryMode = 'event' | 'session_scan';

export type WorkflowConditionField =
  | 'status'
  | 'priority'
  | 'source'
  | 'assignedTo'
  | 'interestedProduct'
  | 'budget'
  | 'followUpStatus'
  | 'daysSinceLastContact';

export type WorkflowConditionOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'greater_than'
  | 'greater_or_equal'
  | 'less_than'
  | 'is_empty'
  | 'is_not_empty'
  | 'is_null';

export type WorkflowConditionLogic = 'AND' | 'OR';

export interface WorkflowCondition {
  id: string;
  field: WorkflowConditionField;
  operator: WorkflowConditionOperator;
  value: string;
}

export type WorkflowActionType =
  | 'create_follow_up'
  | 'assign_lead'
  | 'change_priority'
  | 'create_note'
  | 'create_notification'
  | 'escalate_overdue_follow_up'
  | 'recommend_next_best_action';

export type NotificationRecipientScope = 'managers' | 'assignee' | 'all';

export interface WorkflowActionConfig {
  id: string;
  type: WorkflowActionType;
  // For create_follow_up
  followUpType?: FollowUpType;
  followUpPriority?: FollowUpPriority;
  followUpTitle?: string;
  dueInDays?: number;
  dueTime?: string;
  // For assign_lead
  targetRepUid?: string;
  // For change_priority
  targetPriority?: LeadPriority;
  // For create_note
  noteText?: string;
  // For create_notification / escalate_overdue_follow_up
  notificationTitle?: string;
  notificationMessage?: string;
  notificationScope?: NotificationRecipientScope;
}

export interface WorkflowRule {
  id: string;
  companyId: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: WorkflowTriggerType;
  conditionLogic: WorkflowConditionLogic;
  conditions: WorkflowCondition[];
  actions: WorkflowActionConfig[];
  templateId?: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  category: 'Lead Response' | 'Follow-up Governance' | 'Priority Routing' | 'Pipeline Progression';
  summary: string;
  trigger: WorkflowTriggerType;
  conditionLogic: WorkflowConditionLogic;
  conditions: Omit<WorkflowCondition, 'id'>[];
  actions: Omit<WorkflowActionConfig, 'id'>[];
}

export type WorkflowExecutionStatus = 'success' | 'partial' | 'failed' | 'blocked';

export interface WorkflowActionExecutionResult {
  actionId: string;
  actionType: WorkflowActionType;
  status: 'executed' | 'skipped' | 'failed' | 'blocked';
  message: string;
}

export interface WorkflowExecutionRecord {
  id: string;
  companyId: string;
  workflowId: string;
  workflowName: string;
  trigger: WorkflowTriggerType;
  dedupeKey: string;
  leadId: string;
  leadName: string;
  leadAssignedTo: string;
  leadCreatedBy: string;
  followUpId?: string;
  actorUid: string;
  actorName: string;
  status: WorkflowExecutionStatus;
  summary: string;
  errorMessage?: string;
  actionResults: WorkflowActionExecutionResult[];
  executedAt: string;
}

export interface AutomationNotification {
  id: string;
  companyId: string;
  workflowId: string;
  workflowName: string;
  leadId?: string;
  title: string;
  detail: string;
  recipientScope: NotificationRecipientScope;
  targetUid?: string;
  targetRoute: NavRoute;
  createdAt: string;
}

export interface ConditionEvaluationDetail {
  conditionId: string;
  field: WorkflowConditionField;
  operator: WorkflowConditionOperator;
  expectedValue: string;
  actualValue: string;
  passed: boolean;
  explanation: string;
}

export interface WorkflowDryRunActionPreview {
  actionId: string;
  actionType: WorkflowActionType;
  wouldExecute: boolean;
  permissionAllowed: boolean;
  previewSummary: string;
  blockedReason?: string;
}

export interface WorkflowDryRunResult {
  workflowName: string;
  trigger: WorkflowTriggerType;
  triggerMatchesContext: boolean;
  conditionsPassed: boolean;
  conditionResults: ConditionEvaluationDetail[];
  actionPreviews: WorkflowDryRunActionPreview[];
  overallStatus: 'would_execute' | 'conditions_not_met' | 'permission_blocked' | 'no_actions';
}

export interface WorkflowEventContext {
  trigger: WorkflowTriggerType;
  companyId: string;
  lead: Lead;
  followUp?: FollowUp;
  activity?: ActivityEvent;
  previousStatus?: LeadStatus;
  previousPriority?: LeadPriority;
  previousAssignedTo?: string;
  dedupeSuffix?: string;
  isAutomatedOrigin?: boolean;
  allActivities: ActivityEvent[];
  allFollowUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligence?: LeadIntelligence;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  referenceDate?: Date;
}

export interface AutomationDashboardMetrics {
  totalWorkflows: number;
  activeWorkflows: number;
  disabledWorkflows: number;
  totalExecutions: number;
  successfulExecutions: number;
  partialExecutions: number;
  failedExecutions: number;
  blockedExecutions: number;
  workflowsRequiringAttention: Array<{
    workflow: WorkflowRule;
    reason: string;
  }>;
  recentExecutions: WorkflowExecutionRecord[];
}

export interface WorkflowStoreState {
  workflows: WorkflowRule[];
  executions: WorkflowExecutionRecord[];
  processedDedupeKeys: string[];
  notifications: AutomationNotification[];
}

export type LeadStageValue = LeadStatus;
export type LeadSourceValue = LeadSource;
export type LeadPriorityValue = LeadPriority;
