import type {
  ActivityEvent,
  FollowUp,
  Lead,
  LeadSource,
  LeadStatus,
  TeamMember,
  UserRole,
} from './crm.ts';
import type { LeadIntelligence } from './intelligence.ts';

export type AnalyticsScope = 'company' | 'personal';

export type TrendDirection = 'improving' | 'declining' | 'stable' | 'insufficient_data';

export interface RepPerformanceMetric {
  uid: string;
  fullName: string;
  role: UserRole;
  region: string;
  avatarUrl: string;
  initials: string;
  totalAssignedLeads: number;
  activeLeads: number;
  leadsByStatus: Record<LeadStatus, number>;
  wonLeads: number;
  lostLeads: number;
  completedActivities: number;
  totalFollowUps: number;
  completedFollowUps: number;
  overdueFollowUps: number;
  followUpCompletionRate: number | null;
  conversionRate: number | null;
  avgHoursToFirstContact: number | null;
  firstContactSampleSize: number;
  estimatedWonBudget: number;
  estimatedPipelineBudget: number;
  profileQuota: number;
  profileClosedRevenue: number;
  trendDirection: TrendDirection;
  trendDetail: string;
  recentPeriodWinRate: number | null;
  previousPeriodWinRate: number | null;
}

export interface PipelineStageMetric {
  stage: LeadStatus;
  count: number;
  sharePercent: number;
  estimatedBudget: number;
  stuckCount: number;
  stuckEvaluatedCount: number;
}

export interface PipelineBottleneck {
  stage: LeadStatus;
  reason: string;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
  leadCount: number;
  stuckCount: number;
}

export interface PipelineIntelligence {
  totalLeads: number;
  totalActiveLeads: number;
  qualifiedLeads: number;
  negotiationLeads: number;
  wonLeads: number;
  lostLeads: number;
  stages: PipelineStageMetric[];
  stuckLeadsTotal: number;
  stuckEvaluatedLeadsTotal: number;
  hasSufficientStageHistory: boolean;
  highestConcentrationStage: LeadStatus | null;
  bottlenecks: PipelineBottleneck[];
}

export interface LeadSourceMetric {
  source: LeadSource;
  totalLeads: number;
  qualifiedLeads: number;
  wonLeads: number;
  lostLeads: number;
  activeLeads: number;
  conversionRate: number | null;
  qualificationRate: number | null;
  estimatedWonBudget: number;
  estimatedPipelineBudget: number;
  statusDistribution: Record<LeadStatus, number>;
  qualityVerdict: 'Strong Performer' | 'High Volume / Low Conversion' | 'Developing' | 'Insufficient Data';
}

export interface LeadSourceIntelligence {
  sources: LeadSourceMetric[];
  topConvertingSource: LeadSource | null;
  highVolumeLowConversionSources: LeadSource[];
}

export interface MonthlyRevenueBudgetPoint {
  monthKey: string;
  monthLabel: string;
  leadsCreated: number;
  qualifiedLeads: number;
  wonLeads: number;
  lostLeads: number;
  estimatedWonBudget: number;
  estimatedPipelineBudgetCreated: number;
  conversionRate: number | null;
}

export interface RevenueIntelligence {
  hasActualDealValues: false;
  hasClosingDates: false;
  limitationSummary: string;
  estimatedWonBudget: number;
  estimatedActivePipelineBudget: number;
  estimatedLostBudget: number;
  leadsWithBudgetCount: number;
  leadsMissingBudgetCount: number;
  budgetCoveragePercent: number;
  profileRecordedClosedRevenueTotal: number;
  wonCount: number;
  lostCount: number;
  decidedWinRate: number | null;
  overallLeadToWonRate: number | null;
  hasHistoricalTrends: boolean;
  historicalMonthsCount: number;
  monthlyTrends: MonthlyRevenueBudgetPoint[];
}

export type InsightSeverity = 'critical' | 'warning' | 'positive' | 'info';
export type InsightCategory = 'team' | 'pipeline' | 'source' | 'revenue' | 'intervention';

export interface ManagementInsight {
  id: string;
  title: string;
  whatDataShows: string;
  whyItMatters: string;
  recommendedAction: string;
  supportingMetrics: string[];
  severity: InsightSeverity;
  category: InsightCategory;
  i18nKey?: string;
  i18nParams?: Record<string, string | number>;
}

export interface PerformanceSummaryMetrics {
  scope: AnalyticsScope;
  totalLeads: number;
  activeLeads: number;
  wonLeads: number;
  lostLeads: number;
  completedActivities: number;
  totalFollowUps: number;
  completedFollowUps: number;
  overdueFollowUps: number;
  followUpCompletionRate: number | null;
  overallConversionRate: number | null;
  decidedWinRate: number | null;
  avgHoursToFirstContact: number | null;
  firstContactSampleSize: number;
}

export interface PerformanceIntelligenceReport {
  scope: AnalyticsScope;
  generatedAt: string;
  methodologyNote: string;
  summary: PerformanceSummaryMetrics;
  teamPerformance: RepPerformanceMetric[];
  pipeline: PipelineIntelligence;
  leadSources: LeadSourceIntelligence;
  revenue: RevenueIntelligence;
  insights: ManagementInsight[];
}

export interface PerformanceEvaluationInput {
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligenceMap: Map<string, LeadIntelligence>;
  viewerUid: string;
  viewerRole: UserRole;
  referenceDate?: Date;
}

/**
 * Future extension point for AI-augmented executive commentary and anomaly analysis.
 * Phase 2 operates strictly via deterministic rules over verified Firestore records.
 */
export interface PerformanceIntelligenceEnhancer {
  readonly id: string;
  enhanceReport(
    baseline: PerformanceIntelligenceReport,
    context: PerformanceEvaluationInput
  ): Promise<PerformanceIntelligenceReport>;
}
