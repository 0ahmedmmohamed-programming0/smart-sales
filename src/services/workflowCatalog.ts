import {
  type WorkflowActionType,
  type WorkflowConditionField,
  type WorkflowConditionOperator,
  type WorkflowTemplate,
  type WorkflowTriggerType,
} from '../types/automation.ts';

export interface TriggerMeta {
  id: WorkflowTriggerType;
  label: string;
  description: string;
  mode: 'event' | 'session_scan';
  modeLabel: string;
}

export const WORKFLOW_TRIGGERS: TriggerMeta[] = [
  {
    id: 'lead_created',
    label: 'Lead Created',
    description: 'Fires when a new lead is created in Firestore during an active session.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'lead_status_changed',
    label: 'Lead Status Changed',
    description: 'Fires when a lead moves from one pipeline stage to another.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'lead_assigned',
    label: 'Lead Assigned',
    description: 'Fires when a lead is assigned or reassigned to a sales representative.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'lead_priority_changed',
    label: 'Lead Priority Changed',
    description: 'Fires when a lead priority changes between Low, Normal, and High.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'follow_up_created',
    label: 'Follow-up Created',
    description: 'Fires when a new follow-up task is scheduled for a lead.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'follow_up_due',
    label: 'Follow-up Due',
    description: 'Evaluated in active sessions when an uncompleted follow-up is due today.',
    mode: 'session_scan',
    modeLabel: 'Session scan',
  },
  {
    id: 'follow_up_overdue',
    label: 'Follow-up Overdue',
    description: 'Evaluated in active sessions when an uncompleted follow-up is past its due date.',
    mode: 'session_scan',
    modeLabel: 'Session scan',
  },
  {
    id: 'activity_created',
    label: 'Activity Created',
    description: 'Fires when a call, meeting, or user note is logged on a lead.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'lead_won',
    label: 'Lead Marked as Won',
    description: 'Fires when a lead status transitions to Won.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
  {
    id: 'lead_lost',
    label: 'Lead Marked as Lost',
    description: 'Fires when a lead status transitions to Lost.',
    mode: 'event',
    modeLabel: 'Real-time event',
  },
];

export const TRIGGER_META_MAP: Record<WorkflowTriggerType, TriggerMeta> =
  Object.fromEntries(WORKFLOW_TRIGGERS.map((t) => [t.id, t])) as Record<
    WorkflowTriggerType,
    TriggerMeta
  >;

export interface ConditionFieldMeta {
  id: WorkflowConditionField;
  label: string;
  valueType: 'enum' | 'rep' | 'text' | 'number';
  operators: Array<{ id: WorkflowConditionOperator; label: string }>;
  options?: string[];
  placeholder?: string;
}

export const WORKFLOW_CONDITION_FIELDS: ConditionFieldMeta[] = [
  {
    id: 'status',
    label: 'Lead Status',
    valueType: 'enum',
    operators: [
      { id: 'equals', label: 'equals' },
      { id: 'not_equals', label: 'does not equal' },
    ],
    options: ['New', 'Contacted', 'Qualified', 'Negotiation', 'Won', 'Lost'],
  },
  {
    id: 'priority',
    label: 'Lead Priority',
    valueType: 'enum',
    operators: [
      { id: 'equals', label: 'equals' },
      { id: 'not_equals', label: 'does not equal' },
    ],
    options: ['High', 'Normal', 'Low'],
  },
  {
    id: 'source',
    label: 'Lead Source',
    valueType: 'enum',
    operators: [
      { id: 'equals', label: 'equals' },
      { id: 'not_equals', label: 'does not equal' },
    ],
    options: [
      'Inbound Web',
      'LinkedIn',
      'Partner Referral',
      'Outbound',
      'Product Trial',
    ],
  },
  {
    id: 'assignedTo',
    label: 'Assigned Sales Rep',
    valueType: 'rep',
    operators: [
      { id: 'equals', label: 'is' },
      { id: 'not_equals', label: 'is not' },
      { id: 'is_empty', label: 'is unassigned' },
      { id: 'is_not_empty', label: 'is assigned' },
    ],
  },
  {
    id: 'interestedProduct',
    label: 'Interested Product',
    valueType: 'text',
    operators: [
      { id: 'contains', label: 'contains' },
      { id: 'equals', label: 'equals' },
      { id: 'is_not_empty', label: 'is specified' },
      { id: 'is_empty', label: 'is missing' },
    ],
    placeholder: 'e.g. Enterprise Suite',
  },
  {
    id: 'budget',
    label: 'Estimated Budget',
    valueType: 'number',
    operators: [
      { id: 'greater_or_equal', label: 'is at least' },
      { id: 'greater_than', label: 'is greater than' },
      { id: 'less_than', label: 'is less than' },
      { id: 'equals', label: 'equals' },
    ],
    placeholder: '25000',
  },
  {
    id: 'followUpStatus',
    label: 'Follow-up Status',
    valueType: 'enum',
    operators: [
      { id: 'equals', label: 'is' },
      { id: 'not_equals', label: 'is not' },
    ],
    options: ['On Track', 'Due Soon', 'Overdue', 'Unscheduled', 'Closed'],
  },
  {
    id: 'daysSinceLastContact',
    label: 'Days Since Last Contact',
    valueType: 'number',
    operators: [
      { id: 'greater_or_equal', label: 'is at least (days)' },
      { id: 'less_than', label: 'is fewer than (days)' },
      { id: 'is_null', label: 'never contacted' },
    ],
    placeholder: '7',
  },
];

export const CONDITION_FIELD_MAP: Record<WorkflowConditionField, ConditionFieldMeta> =
  Object.fromEntries(WORKFLOW_CONDITION_FIELDS.map((f) => [f.id, f])) as Record<
    WorkflowConditionField,
    ConditionFieldMeta
  >;

export interface ActionMeta {
  id: WorkflowActionType;
  label: string;
  description: string;
  requiresManagerRole: boolean;
}

export const WORKFLOW_ACTIONS: ActionMeta[] = [
  {
    id: 'create_follow_up',
    label: 'Create Follow-up Task',
    description: 'Schedules a follow-up in Firestore linked to the lead and assignee.',
    requiresManagerRole: false,
  },
  {
    id: 'assign_lead',
    label: 'Assign Lead to Rep',
    description: 'Assigns the lead to an authorized company team member in Firestore.',
    requiresManagerRole: true,
  },
  {
    id: 'change_priority',
    label: 'Change Lead Priority',
    description: 'Updates the lead priority (Low, Normal, High) in Firestore.',
    requiresManagerRole: false,
  },
  {
    id: 'create_note',
    label: 'Create Internal Note',
    description: 'Appends an internal [Workflow] note activity without altering last contact date.',
    requiresManagerRole: false,
  },
  {
    id: 'create_notification',
    label: 'Generate In-App Notification',
    description: 'Creates an actionable in-app alert in the Topbar notification center.',
    requiresManagerRole: false,
  },
  {
    id: 'escalate_overdue_follow_up',
    label: 'Escalate Overdue Follow-up to Manager',
    description: 'Notifies authorized managers and records an internal escalation note on the lead.',
    requiresManagerRole: false,
  },
  {
    id: 'recommend_next_best_action',
    label: 'Recommend Next Best Action',
    description: 'Evaluates Lead Intelligence and surfaces the recommended next action in-app.',
    requiresManagerRole: false,
  },
];

export const WORKFLOW_ACTION_MAP: Record<WorkflowActionType, ActionMeta> =
  Object.fromEntries(WORKFLOW_ACTIONS.map((a) => [a.id, a])) as Record<
    WorkflowActionType,
    ActionMeta
  >;

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'tpl_new_lead_response',
    name: 'New Lead Response',
    category: 'Lead Response',
    summary:
      'When a new lead is created, recommend an immediate discovery call and schedule an initial follow-up task.',
    trigger: 'lead_created',
    conditionLogic: 'AND',
    conditions: [{ field: 'status', operator: 'equals', value: 'New' }],
    actions: [
      {
        type: 'recommend_next_best_action',
        notificationScope: 'assignee',
      },
      {
        type: 'create_follow_up',
        followUpType: 'Call',
        followUpPriority: 'Normal',
        followUpTitle: 'Initial discovery outreach call',
        dueInDays: 1,
        dueTime: '10:00 AM',
      },
    ],
  },
  {
    id: 'tpl_overdue_escalation',
    name: 'Overdue Follow-up Escalation',
    category: 'Follow-up Governance',
    summary:
      'When a follow-up becomes overdue in an active session, identify the rep and escalate to an authorized sales manager.',
    trigger: 'follow_up_overdue',
    conditionLogic: 'AND',
    conditions: [
      { field: 'followUpStatus', operator: 'equals', value: 'Overdue' },
    ],
    actions: [
      {
        type: 'escalate_overdue_follow_up',
        notificationTitle: 'Overdue follow-up requires manager attention',
        notificationMessage:
          'Follow-up task is overdue. Review rep workload and clear next steps.',
        notificationScope: 'managers',
      },
    ],
  },
  {
    id: 'tpl_high_priority_lead',
    name: 'High-Priority Lead Fast Track',
    category: 'Priority Routing',
    summary:
      'When a High-priority lead enters the CRM, recommend immediate outreach, schedule a same-day call, and alert managers.',
    trigger: 'lead_created',
    conditionLogic: 'AND',
    conditions: [{ field: 'priority', operator: 'equals', value: 'High' }],
    actions: [
      {
        type: 'recommend_next_best_action',
        notificationScope: 'all',
      },
      {
        type: 'create_follow_up',
        followUpType: 'Call',
        followUpPriority: 'High',
        followUpTitle: 'High-priority immediate response call',
        dueInDays: 0,
        dueTime: '02:00 PM',
      },
      {
        type: 'create_notification',
        notificationTitle: 'High-priority lead created',
        notificationMessage:
          'A High-priority opportunity was created and queued for immediate outreach.',
        notificationScope: 'managers',
      },
    ],
  },
  {
    id: 'tpl_negotiation_followup',
    name: 'Negotiation Follow-up Governance',
    category: 'Pipeline Progression',
    summary:
      'When a lead moves into Negotiation, recommend scheduling a closing meeting or proposal review and optionally schedule a proposal task.',
    trigger: 'lead_status_changed',
    conditionLogic: 'AND',
    conditions: [{ field: 'status', operator: 'equals', value: 'Negotiation' }],
    actions: [
      {
        type: 'recommend_next_best_action',
        notificationScope: 'assignee',
      },
      {
        type: 'create_follow_up',
        followUpType: 'Proposal',
        followUpPriority: 'High',
        followUpTitle: 'Proposal review & closing terms check-in',
        dueInDays: 2,
        dueTime: '11:00 AM',
      },
    ],
  },
];
