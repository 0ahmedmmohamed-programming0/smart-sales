import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type NavRoute,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from './crm.ts';
import { type AutomationDashboardMetrics } from './automation.ts';
import {
  type LeadIntelligence,
  type LeadTemperature,
  type RecommendedActionType,
} from './intelligence.ts';
import { type PerformanceIntelligenceReport } from './performanceIntelligence.ts';

export type AssistantAnalysisOrigin = 'rule_based_engine' | 'llm_augmented';

export type AssistantIntentCategory =
  | 'daily_priorities'
  | 'sales_decline_diagnostics'
  | 'team_overdue_followups'
  | 'team_performance'
  | 'lead_source_analysis'
  | 'pipeline_risks'
  | 'manager_intervention'
  | 'weekly_focus'
  | 'executive_summary'
  | 'conversion_improvement'
  | 'revenue_analysis'
  | 'automation_overview'
  | 'lead_lookup'
  | 'follow_up_drilldown'
  | 'unauthorized_scope'
  | 'unsupported';

export type AssistantMetricTone = 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose';

export interface AssistantMetricCard {
  label: string;
  value: string;
  detail?: string;
  tone?: AssistantMetricTone;
}

export interface AssistantChartBar {
  label: string;
  value: number;
  displayValue: string;
  tone?: AssistantMetricTone;
}

export interface AssistantChartData {
  title: string;
  subtitle?: string;
  bars: AssistantChartBar[];
}

export interface AssistantTableRow {
  cells: string[];
  leadId?: string;
}

export interface AssistantTableData {
  title: string;
  columns: string[];
  rows: AssistantTableRow[];
}

export type AssistantRecommendationPriority = 'Critical' | 'High' | 'Medium' | 'Low';

export type AssistantExecutableAction =
  | {
      kind: 'lead_action';
      label: string;
      leadId: string;
      leadName: string;
      actionType: RecommendedActionType;
      requiresConfirmation: boolean;
      confirmationPrompt?: string;
    }
  | {
      kind: 'filter_leads';
      label: string;
      temperature?: LeadTemperature | 'All';
      interventionOnly?: boolean;
      requiresConfirmation: false;
    }
  | {
      kind: 'navigate_route';
      label: string;
      route: NavRoute;
      requiresConfirmation: false;
    };

export interface AssistantRecommendation {
  id: string;
  action: string;
  reason: string;
  supportingData: string;
  priority: AssistantRecommendationPriority;
  executableAction?: AssistantExecutableAction;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  analysisOrigin: AssistantAnalysisOrigin;
  intent?: AssistantIntentCategory;
  scopeLabel?: string;
  factsSummary?: string[];
  limitations?: string[];
  metrics?: AssistantMetricCard[];
  chart?: AssistantChartData;
  table?: AssistantTableData;
  recommendations?: AssistantRecommendation[];
  suggestedFollowUps?: string[];
  referencedLeadIds?: string[];
}

export interface AssistantConversationTurn {
  role: 'user' | 'assistant';
  content: string;
  intent?: AssistantIntentCategory;
  referencedLeadIds?: string[];
}

export interface SalesAssistantQueryInput {
  question: string;
  companyId: string;
  viewerUid: string;
  viewerRole: UserRole;
  viewerName: string;
  currency: WorkspaceSettings['currency'];
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligenceMap: Map<string, LeadIntelligence>;
  performanceReport: PerformanceIntelligenceReport;
  automationMetrics?: AutomationDashboardMetrics;
  history?: AssistantConversationTurn[];
  referenceDate?: Date;
}

export interface SalesAssistantResponse {
  answer: string;
  analysisOrigin: AssistantAnalysisOrigin;
  intent: AssistantIntentCategory;
  scopeLabel: string;
  factsSummary: string[];
  limitations: string[];
  metrics: AssistantMetricCard[];
  chart?: AssistantChartData;
  table?: AssistantTableData;
  recommendations: AssistantRecommendation[];
  suggestedFollowUps: string[];
  referencedLeadIds: string[];
}

/**
 * Extension point for connecting a genuine server-side LLM analyst endpoint later
 * (e.g. via a secure backend /api/assistant route using server credentials).
 * Current implementation operates strictly via the deterministic Sales Intelligence Query Engine.
 */
export interface SalesAssistantProvider {
  readonly id: string;
  readonly origin: AssistantAnalysisOrigin;
  analyzeQuestion(input: SalesAssistantQueryInput): Promise<SalesAssistantResponse>;
}
