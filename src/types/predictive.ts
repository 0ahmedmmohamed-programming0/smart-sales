import { type LeadSource, type LeadStatus } from './crm.ts';

export type DataSufficiencyLevel =
  | 'High Data Support'
  | 'Moderate Data Support'
  | 'Low Data Support'
  | 'Insufficient Data';

export type ConversionPredictionBand =
  | 'High Likelihood'
  | 'Moderate Likelihood'
  | 'Low Likelihood'
  | 'Insufficient Historical Data';

export type SalesRiskCategory =
  | 'Low Risk'
  | 'Moderate Risk'
  | 'Elevated Risk'
  | 'Critical Loss Risk';

export type DemandTrendDirection =
  | 'increasing'
  | 'decreasing'
  | 'stable'
  | 'insufficient_history';

export interface PredictiveFactor {
  id: string;
  label: string;
  impact: 'positive' | 'negative' | 'neutral';
  detail: string;
  weightContribution?: number;
}

export interface PredictiveEvidenceMeta {
  dataPeriodUsed: string;
  modelMethod: string;
  confidenceLabel: DataSufficiencyLevel;
  confidenceRationale: string;
}

export interface LeadConversionPrediction extends PredictiveEvidenceMeta {
  leadId: string;
  /**
   * Calibrated statistical probability (0-1) from the regularized logistic model.
   * Null when historical closed outcomes are insufficient to fit both Won and Lost classes.
   */
  predictedProbability: number | null;
  /**
   * Percentage representation (0-100), or null when uncalibrated/insufficient data.
   */
  predictedProbabilityPercent: number | null;
  /**
   * Raw historical Won / Closed base rate (0-100) shown strictly as experimental context
   * when closed samples exist but are below statistical modeling thresholds.
   */
  historicalBaseWinRatePercent: number | null;
  category: ConversionPredictionBand;
  isStatisticalModelValidated: boolean;
  isExperimentalBaseline: boolean;
  supportingFactors: PredictiveFactor[];
  recommendedNextAction: string;
  /**
   * Explicitly records that this probability is separate from Phase 1's heuristic lead score.
   */
  distinctFromHeuristicScore: true;
}

export interface LeadRiskPrediction extends PredictiveEvidenceMeta {
  leadId: string;
  riskScore: number; // 0-100 behavioral & historical risk index
  riskCategory: SalesRiskCategory;
  inactivityDays: number;
  overdueFollowUpCount: number;
  stageDwellDays: number;
  stageDwellSource: 'status_change_activity' | 'lead_created_fallback';
  supportingFactors: PredictiveFactor[];
  recommendedIntervention: string;
  /**
   * Invariant guarantee: predictive risk detection never mutates lead status to Lost.
   */
  autoMarkedLost: false;
}

export interface CalibrationBucket {
  rangeLabel: string;
  minProb: number;
  maxProb: number;
  sampleCount: number;
  avgPredictedPercent: number | null;
  observedWinRatePercent: number | null;
}

export interface TimeValidationMetrics {
  validationAvailable: boolean;
  unavailableReason: string | null;
  splitTimestamp: string | null;
  trainSampleCount: number;
  trainWonCount: number;
  trainLostCount: number;
  validationSampleCount: number;
  validationWonCount: number;
  validationLostCount: number;
  brierScore: number | null;
  mae: number | null;
  precision: number | null;
  recall: number | null;
  f1Score: number | null;
  rocAuc: number | null;
  calibrationBuckets: CalibrationBucket[];
}

export interface DataQualityDiagnostics {
  totalAccessibleLeads: number;
  activeLeadCount: number;
  closedLeadCount: number;
  wonLeadCount: number;
  lostLeadCount: number;
  historicalSpanDays: number;
  distinctCalendarMonths: number;
  closedWithExplicitStageHistoryCount: number;
  missingBudgetCount: number;
  missingLastContactCount: number;
  unassignedActiveCount: number;
  classBalanceRatio: number | null; // minority / total closed (0 - 0.5)
  classImbalanceWarning: string | null;
  leakagePreventionNotes: string[];
}

export interface PredictiveModelConfig {
  minClosedForModel: number;
  minPerClassForModel: number;
  moderateSupportThreshold: number;
  highSupportThreshold: number;
  chronologicalSplitRatio: number;
  l2Regularization: number;
  learningRate: number;
  iterations: number;
}

export interface PredictiveModelMetadata {
  modelId: string;
  modelName: string;
  retrainingMode: 'on_demand_client_empirical';
  automatedRetrainingActive: boolean;
  futureBackendAdapterNote: string;
  sufficiency: DataSufficiencyLevel;
  sufficiencyReason: string;
  dataPeriodStart: string | null;
  dataPeriodEnd: string | null;
  diagnostics: DataQualityDiagnostics;
  validation: TimeValidationMetrics;
  featureImportance: Array<{
    featureKey: string;
    label: string;
    weight: number;
    direction: 'increases_win_odds' | 'decreases_win_odds' | 'neutral';
  }>;
}

export interface ExperimentalPipelineBudgetForecast {
  available: boolean;
  unavailableReason: string | null;
  isExperimentalEstimate: true;
  confirmedRevenueDisclaimer: string;
  activePipelineBudgetTotal: number;
  leadsWithBudgetCount: number;
  expectedBudgetWeightedByConversion: number | null;
  uncertaintyLowBudget: number | null;
  uncertaintyHighBudget: number | null;
  horizonLabel: string;
  confidenceLabel: DataSufficiencyLevel;
  supportingFactors: string[];
}

export interface RevenueForecastReport {
  confirmedRevenueForecastSupported: false;
  confirmedRevenueStatus: 'Insufficient Data / Schema Limitation';
  missingSchemaFields: string[];
  limitationExplanation: string;
  experimentalPipelineBudgetForecast: ExperimentalPipelineBudgetForecast;
}

export interface SourceDemandTrend {
  source: LeadSource;
  totalLeads: number;
  recentPeriodLeads: number;
  earlierPeriodLeads: number;
  changePercent: number | null;
  historicalWinRatePercent: number | null;
  closedSampleSize: number;
}

export interface WorkloadConcentrationMetric {
  repUid: string;
  repName: string;
  activeLeadCount: number;
  overdueFollowUpCount: number;
  shareOfActiveLeadsPercent: number;
  workloadStatus: 'Balanced' | 'High Load' | 'Underutilized';
}

export interface DemandTrendReport {
  direction: DemandTrendDirection;
  confidenceLabel: DataSufficiencyLevel;
  dataPeriodUsed: string;
  monthlyVolumeSeries: Array<{
    month: string;
    leadCount: number;
    wonCount: number;
    lostCount: number;
    trailing3MoAvg: number | null;
  }>;
  nextMonthProjectedLeads: {
    available: boolean;
    expected: number | null;
    low: number | null;
    high: number | null;
    method: string;
    unavailableReason: string | null;
  };
  sourceTrends: SourceDemandTrend[];
  pipelineStageDistribution: Array<{
    stage: LeadStatus;
    count: number;
    sharePercent: number;
  }>;
  workloadTrends: WorkloadConcentrationMetric[];
  trendObservations: string[];
  nonCausationNotice: string;
}

export interface PredictiveModelTrainerAdapter {
  readonly adapterId: string;
  readonly executesInBrowser: boolean;
  describeCapability(): string;
}

export interface PredictiveIntelligenceReport {
  generatedAt: string;
  companyId: string;
  scope: 'company' | 'rep';
  modelMetadata: PredictiveModelMetadata;
  conversionPredictionsMap: Map<string, LeadConversionPrediction>;
  riskPredictionsMap: Map<string, LeadRiskPrediction>;
  topConversionOpportunities: LeadConversionPrediction[];
  highestRiskLeads: LeadRiskPrediction[];
  revenueForecast: RevenueForecastReport;
  demandTrends: DemandTrendReport;
}
