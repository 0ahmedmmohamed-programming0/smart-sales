import type { LeadPriority, LeadSource, LeadStatus, UserRole } from './crm.ts';

export type EnterpriseAgentId =
  | 'follow_up'
  | 'meeting_coordinator'
  | 'sales_marketing_copilot';

export type SupportedLanguage = 'en' | 'ar';

export type MeetingType =
  | 'discovery'
  | 'demo'
  | 'proposal_review'
  | 'negotiation'
  | 'internal_sync'
  | 'follow_up';

export type MeetingStatus =
  | 'scheduled'
  | 'completed'
  | 'cancelled'
  | 'no_show'
  | 'rescheduled';

export type MeetingAttendanceStatus = 'pending' | 'attended' | 'no_show' | 'partial';

export interface MeetingParticipant {
  uid?: string;
  name: string;
  email: string;
  kind: 'employee' | 'lead' | 'external';
  rsvpStatus?: 'invited' | 'accepted' | 'declined' | 'pending';
}

export interface MeetingOutcome {
  attendance: MeetingAttendanceStatus;
  summary: string;
  keyDecisions: string[];
  nextSteps: string[];
  followUpCreatedId?: string;
  recordedByUid: string;
  recordedByName: string;
  recordedAt: string;
}

export interface MeetingRecord {
  id: string;
  companyId: string;
  title: string;
  description: string;
  meetingType: MeetingType;
  status: MeetingStatus;
  startAtIso: string;
  endAtIso: string;
  durationMinutes: number;
  timezone: string;
  locationOrLink: string;
  leadId?: string;
  leadName?: string;
  organizerUid: string;
  organizerName: string;
  organizerEmail: string;
  assignedEmployeeUid: string;
  assignedEmployeeName: string;
  participants: MeetingParticipant[];
  icsUid: string;
  sequence: number;
  emailDeliveryStatus: 'not_requested' | 'queued' | 'sent' | 'failed' | 'skipped_not_connected';
  lastEmailError?: string;
  outcome?: MeetingOutcome;
  sourceLanguage?: SupportedLanguage;
  createdByUid: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingConflictInfo {
  hasConflict: boolean;
  conflictingMeetings: Array<{
    id: string;
    title: string;
    startAtIso: string;
    endAtIso: string;
    conflictingParticipants: string[];
  }>;
  suggestedSlots: Array<{
    startAtIso: string;
    endAtIso: string;
    label: string;
  }>;
}

export interface ParsedMeetingDraft {
  title: string;
  description: string;
  meetingType: MeetingType;
  startAtIso: string;
  durationMinutes: number;
  timezone: string;
  locationOrLink: string;
  matchedLeadId?: string;
  matchedLeadName?: string;
  matchedEmployeeUid?: string;
  matchedEmployeeName?: string;
  participants: MeetingParticipant[];
  language: SupportedLanguage;
  confidenceNote: string;
  warnings: string[];
}

export interface GmailIntegrationStatus {
  oauthConfigured: boolean;
  connected: boolean;
  status: 'not_configured' | 'disconnected' | 'connected' | 'reconnect_required' | 'error';
  connectedEmail: string | null;
  emailVerified: boolean;
  scopes: string[];
  connectedByName: string | null;
  connectedAt: string | null;
  lastRefreshAt: string | null;
  lastError: string | null;
  missingEnvVars: string[];
  redirectUri: string;
}

export type EmailQueueStatus =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'skipped_not_connected';

export interface EmailQueueRecord {
  id: string;
  idempotencyKey: string;
  companyId: string;
  meetingId: string;
  eventType: 'invite' | 'update' | 'cancel' | 'reminder';
  toEmails: string[];
  subject: string;
  status: EmailQueueStatus;
  attempts: number;
  maxAttempts: number;
  gmailMessageId?: string;
  lastError?: string;
  createdByUid: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
}

export type CopilotFactLabel = 'measured' | 'estimated' | 'recommendation';

export interface CopilotStructuredMetric {
  label: string;
  value: string;
  basis: CopilotFactLabel;
  detail?: string;
}

export interface CopilotStructuredTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface CopilotStructuredChart {
  title: string;
  subtitle?: string;
  bars: Array<{
    label: string;
    value: number;
    displayValue: string;
  }>;
}

export interface CopilotProposedAction {
  id: string;
  kind: 'create_follow_up' | 'schedule_meeting' | 'create_lead_note';
  label: string;
  summary: string;
  requiresConfirmation: true;
  payload: Record<string, unknown>;
  executed?: boolean;
  executionResult?: string;
}

export interface CopilotMessage {
  id: string;
  conversationId: string;
  companyId: string;
  agentId: EnterpriseAgentId;
  role: 'user' | 'assistant';
  content: string;
  language: SupportedLanguage;
  createdAt: string;
  authorUid: string;
  authorName: string;
  metrics?: CopilotStructuredMetric[];
  tables?: CopilotStructuredTable[];
  chart?: CopilotStructuredChart;
  suggestedFollowUps?: string[];
  proposedActions?: CopilotProposedAction[];
  toolsUsed?: string[];
  dataLimitations?: string[];
}

export interface CopilotConversation {
  id: string;
  companyId: string;
  agentId: EnterpriseAgentId;
  title: string;
  createdByUid: string;
  createdByName: string;
  language: SupportedLanguage;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

export type ReportingPeriodPreset = 'today' | '7d' | '30d' | '90d' | 'custom';

export interface ExplainableInsight {
  keyPrefix?: string;
  params?: Record<string, string | number>;
  id: string;
  title: string;
  severity: 'info' | 'warning' | 'critical' | 'positive';
  whatHappened: string;
  whyItHappened: string;
  supportingMetrics: string[];
  managementAttention: string;
  recommendedNextAction: string;
  basis: CopilotFactLabel;
}

export interface EnterpriseEmployeeReportRow {
  uid: string;
  fullName: string;
  role: UserRole;
  region: string;
  totalLeads: number;
  activeLeads: number;
  wonLeads: number;
  lostLeads: number;
  winRate: number | null;
  estimatedWonBudget: number;
  pipelineBudget: number;
  activitiesLogged: number;
  meetingsHeld: number;
  overdueFollowUps: number;
  avgResponseHours: number | null;
  trend: 'improving' | 'declining' | 'stable' | 'insufficient_data';
}

export interface EnterpriseIntelligenceReport {
  companyId: string;
  period: ReportingPeriodPreset;
  startDateIso: string;
  endDateIso: string;
  generatedAt: string;
  timezone: string;
  summary: {
    totalLeads: number;
    newLeadsInPeriod: number;
    activePipelineCount: number;
    wonCount: number;
    lostCount: number;
    conversionRate: number | null;
    estimatedPipelineBudget: number;
    estimatedWonBudget: number;
    overdueFollowUps: number;
    uncontactedHighPriorityLeads: number;
    meetingsInPeriod: number;
    activitiesInPeriod: number;
  };
  stageDistribution: Array<{
    stage: LeadStatus;
    count: number;
    estimatedBudget: number;
    sharePercent: number;
  }>;
  sourcePerformance: Array<{
    source: LeadSource;
    count: number;
    wonCount: number;
    winRate: number | null;
    estimatedBudget: number;
  }>;
  employees: EnterpriseEmployeeReportRow[];
  insights: ExplainableInsight[];
  bottlenecks: Array<{
    stage: LeadStatus;
    leadCount: number;
    stalledCount: number;
    detail: string;
  }>;
  forecastingNotice: string;
}

export interface BriefingTextItem {
  key: string;
  params?: Record<string, string | number>;
}

export interface DailySalesBriefing {
  companyId: string;
  dateKey: string;
  timezone: string;
  generatedAt: string;
  headline: string;
  aiNarrative?: string;
  metrics: {
    newLeadsToday: number;
    activitiesToday: number;
    pendingFollowUps: number;
    overdueFollowUps: number;
    upcomingMeetingsCount: number;
    uncontactedHighPriorityCount: number;
  };
  upcomingMeetings: Array<{
    id: string;
    title: string;
    startAtIso: string;
    leadName?: string;
    assignedEmployeeName: string;
    status: MeetingStatus;
  }>;
  employeeHighlights: Array<{
    uid: string;
    fullName: string;
    summary: string;
    summaryItem?: BriefingTextItem;
    tone: 'positive' | 'attention';
  }>;
  opportunities: string[];
  warnings: string[];
  nextActions: string[];
  headlineItem?: BriefingTextItem;
  warningItems?: BriefingTextItem[];
  nextActionItems?: BriefingTextItem[];
  opportunityItems?: BriefingTextItem[];
}

export type AlertSeverity = 'info' | 'warning' | 'critical';

export type AlertCategory =
  | 'overdue_follow_up'
  | 'uncontacted_high_priority'
  | 'performance_decline'
  | 'missed_commitment'
  | 'upcoming_meeting'
  | 'pipeline_risk';

export interface SmartAlert {
  id: string;
  dedupeKey: string;
  companyId: string;
  category: AlertCategory;
  severity: AlertSeverity;
  title: string;
  detail: string;
  targetRoute: 'overview' | 'leads' | 'meetings' | 'analytics' | 'team';
  relatedLeadId?: string;
  relatedMeetingId?: string;
  targetUid?: string;
  read: boolean;
  readByUids: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AlertPreferences {
  overdueFollowUps: boolean;
  uncontactedHighPriority: boolean;
  performanceDecline: boolean;
  upcomingMeetings: boolean;
  pipelineRisk: boolean;
  inAppBanner: boolean;
}

export interface EnterpriseWorkspaceConfig {
  companyId: string;
  timezone: string;
  alertPreferences: AlertPreferences;
  updatedByUid?: string;
  updatedAt: string;
}

export interface NlCrmQueryFilterSpec {
  collection: 'leads' | 'followUps' | 'meetings';
  status?: LeadStatus[];
  priority?: LeadPriority[];
  source?: LeadSource[];
  assignedToUid?: string;
  minBudget?: number;
  maxBudget?: number;
  overdueOnly?: boolean;
  unassignedOnly?: boolean;
  searchTerm?: string;
  limit: number;
  sortBy: 'createdAt' | 'updatedAt' | 'budget';
  sortDir: 'asc' | 'desc';
  explanation: string;
}

export interface NlCrmQueryResponse {
  queryText: string;
  filterSpec: NlCrmQueryFilterSpec;
  totalMatched: number;
  limitApplied: number;
  offset: number;
  hasMore: boolean;
  records: Array<Record<string, unknown>>;
  executedAt: string;
}

export interface EnterpriseAuditEntry {
  id: string;
  companyId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  category: 'meeting' | 'gmail' | 'copilot' | 'intelligence' | 'alerts' | 'settings';
  action: string;
  details: string;
  targetId?: string;
  createdAt: string;
}
