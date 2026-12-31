import type {
  ActivityEvent,
  FollowUp,
  Lead,
  LeadPriority,
  LeadSource,
  LeadStatus,
  UserRole,
} from './crm.ts';

export type LeadTemperature = 'Hot Lead' | 'Warm Lead' | 'Cold Lead' | 'At Risk';

export type FollowUpHealthStatus =
  | 'On Track'
  | 'Due Soon'
  | 'Overdue'
  | 'Unscheduled'
  | 'Closed';

export type RecommendationPriority =
  | 'Critical'
  | 'High'
  | 'Medium'
  | 'Low'
  | 'None';

export type RecommendedActionType =
  | 'log_call'
  | 'log_meeting'
  | 'schedule_follow_up'
  | 'assign_rep'
  | 'edit_lead'
  | 'open_details';

export interface ScoreFactor {
  id: string;
  label: string;
  detail: string;
  points: number;
  maxPoints: number;
  impact: 'positive' | 'neutral' | 'negative';
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
  detailI18nKey?: string;
  detailI18nParams?: Record<string, string | number>;
  detailExtraI18nKey?: string;
  detailExtraI18nParams?: Record<string, string | number>;
  detailItemsI18n?: Array<{ i18nKey: string; i18nParams?: Record<string, string | number> }>;
}

export interface FollowUpHealth {
  status: FollowUpHealthStatus;
  label: string;
  detail: string;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
  detailI18nKey?: string;
  detailI18nParams?: Record<string, string | number>;
  nextDueAt: string | null;
  overdueDays: number;
  pendingCount: number;
  completedCount: number;
}

export interface NextBestAction {
  action: string;
  reason: string;
  priority: RecommendationPriority;
  actionType: RecommendedActionType | null;
  actionLabel: string | null;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
}

export interface LeadIntelligence {
  leadId: string;
  score: number;
  temperature: LeadTemperature;
  temperatureI18nKey?: string;
  disclaimerI18nKey?: string;
  isClosed: boolean;
  scoringMethod: 'deterministic_rule_engine_v1';
  disclaimer: string;
  factors: ScoreFactor[];
  riskReasons: string[];
  followUpHealth: FollowUpHealth;
  nextBestAction: NextBestAction;
  needsManagerIntervention: boolean;
  interventionReasons: string[];
  interventionReasonItems?: Array<{ i18nKey: string; i18nParams?: Record<string, string | number> }>;
  salesPriorityRank: number;
}

export interface LeadScoringConfig {
  stageWeights: Record<LeadStatus, number>;
  priorityWeights: Record<LeadPriority, number>;
  sourceWeights: Record<LeadSource, number>;
  budgetTiers: Array<{ min: number; points: number; label: string }>;
  productSpecifiedPoints: number;
  notesDocumentedPoints: number;
  notesMinLength: number;
  recencyTiers: Array<{ maxDays: number; points: number; label: string }>;
  activityDepthTiers: Array<{ minCount: number; points: number; label: string }>;
  followUpHealthPoints: {
    onTrack: number;
    dueSoon: number;
    unscheduled: number;
    overduePenalty: number;
    severeOverduePenalty: number;
    severeOverdueDays: number;
  };
  stalenessThresholds: {
    uncontactedNewLeadDays: number;
    uncontactedHighPriorityNewLeadDays: number;
    staleActiveContactDays: number;
    lateStageStaleDays: number;
    unassignedGraceDays: number;
    dueSoonDays: number;
    highValueBudgetThreshold: number;
    managerInterventionOverdueDays: number;
  };
  temperatureThresholds: {
    hotMinScore: number;
    warmMinScore: number;
  };
  lostLeadScoreCap: number;
}

export interface DashboardIntelligenceSummary {
  hotLeadsCount: number;
  warmLeadsCount: number;
  coldLeadsCount: number;
  atRiskLeadsCount: number;
  overdueFollowUpsCount: number;
  overdueFollowUpLeadsCount: number;
  managerInterventionCount: number;
  evaluatedActiveLeadsCount: number;
}

export interface LeadEvaluationInput {
  lead: Lead;
  activities: ActivityEvent[];
  followUps: FollowUp[];
  referenceDate?: Date;
}

/**
 * Extension point for future AI-backed intelligence enhancers.
 * Current phase uses deterministic rule-based scoring without external LLM calls.
 */
export interface LeadIntelligenceEnhancer {
  readonly id: string;
  enhanceLeadIntelligence(
    lead: Lead,
    baseline: LeadIntelligence,
    context: { activities: ActivityEvent[]; followUps: FollowUp[]; viewerRole: UserRole }
  ): Promise<LeadIntelligence>;
}
