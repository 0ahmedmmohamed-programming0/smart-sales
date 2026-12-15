import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type LeadSource,
  type LeadStatus,
  type TeamMember,
  type UserRole,
} from '../types/crm.ts';
import {
  type CalibrationBucket,
  type ConversionPredictionBand,
  type DataQualityDiagnostics,
  type DataSufficiencyLevel,
  type DemandTrendDirection,
  type DemandTrendReport,
  type ExperimentalPipelineBudgetForecast,
  type LeadConversionPrediction,
  type LeadRiskPrediction,
  type PredictiveFactor,
  type PredictiveIntelligenceReport,
  type PredictiveModelConfig,
  type PredictiveModelMetadata,
  type PredictiveModelTrainerAdapter,
  type RevenueForecastReport,
  type SalesRiskCategory,
  type SourceDemandTrend,
  type TimeValidationMetrics,
  type WorkloadConcentrationMetric,
} from '../types/predictive.ts';
import { canViewAllCompanyLeads } from './permissions.ts';

const ALL_SOURCES: LeadSource[] = [
  'Inbound Web',
  'LinkedIn',
  'Partner Referral',
  'Outbound',
  'Product Trial',
];

const ALL_STAGES: LeadStatus[] = [
  'New',
  'Contacted',
  'Qualified',
  'Negotiation',
  'Won',
  'Lost',
];

export const DEFAULT_PREDICTIVE_CONFIG: PredictiveModelConfig = {
  minClosedForModel: 10,
  minPerClassForModel: 3,
  moderateSupportThreshold: 25,
  highSupportThreshold: 60,
  chronologicalSplitRatio: 0.7,
  l2Regularization: 0.08,
  learningRate: 0.35,
  iterations: 260,
};

export const CLIENT_EMPIRICAL_TRAINER_ADAPTER: PredictiveModelTrainerAdapter = {
  adapterId: 'client_regularized_logistic_v1',
  executesInBrowser: true,
  describeCapability: () =>
    'On-demand L2-regularized empirical logistic scorer running locally on authorized Firestore snapshots. Designed behind PredictiveModelTrainerAdapter so future server-side retraining (Cloud Functions / Vertex AI) can swap weights without altering dashboard consumers.',
};

interface ClosedLeadRecord {
  lead: Lead;
  outcome: 1 | 0; // 1 = Won, 0 = Lost
  outcomeAtMs: number;
  outcomeAtIso: string;
  hasExplicitOutcomeTransition: boolean;
}

interface ExtractedFeatureSummary {
  vector: number[];
  preContactCount: number;
  preFollowUpCount: number;
  preCompletedCount: number;
  preOverdueCount: number;
  sourceRateInfo: {
    sourceWon: number;
    sourceTotal: number;
  };
}

interface LogisticModelArtifact {
  weights: number[]; // index 0 = bias, 1..N = features
  featureKeys: string[];
  featureLabels: string[];
  sourceStats: Map<LeadSource, { won: number; total: number }>;
  baseWonRate: number;
}

const FEATURE_SPEC: Array<{ key: string; label: string }> = [
  { key: 'highPriority', label: 'High Priority Tag' },
  { key: 'lowPriority', label: 'Low Priority Tag' },
  { key: 'hasBudget', label: 'Budget Disclosed (> 0)' },
  { key: 'logBudgetScaled', label: 'Estimated Budget Scale (log10)' },
  { key: 'hasProduct', label: 'Interested Product Recorded' },
  { key: 'hasAssignedRep', label: 'Assigned Sales Owner' },
  { key: 'engagementLevel', label: 'Pre-Outcome Contact Volume' },
  { key: 'followUpCompletionRatio', label: 'Follow-Up Completion Rate' },
  { key: 'overduePressureRatio', label: 'Overdue Follow-Up Ratio' },
  { key: 'sourceHistoricalLogOdds', label: 'Historical Source Win Log-Odds' },
];

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function sigmoid(z: number): number {
  if (z >= 25) return 0.999999;
  if (z <= -25) return 0.000001;
  return 1 / (1 + Math.exp(-z));
}

function logit(p: number): number {
  const safe = clamp(p, 0.02, 0.98);
  return Math.log(safe / (1 - safe));
}

function daysBetween(earlierMs: number, laterMs: number): number {
  if (laterMs <= earlierMs) return 0;
  return Math.floor((laterMs - earlierMs) / 86_400_000);
}

function formatMonthKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatDateSpan(startIso: string | null, endIso: string | null): string {
  if (!startIso || !endIso) return 'No historical date range available';
  return `${startIso.slice(0, 10)} to ${endIso.slice(0, 10)}`;
}

function buildSourceStats(records: ClosedLeadRecord[]): {
  sourceStats: Map<LeadSource, { won: number; total: number }>;
  baseWonRate: number;
} {
  const sourceStats = new Map<LeadSource, { won: number; total: number }>();
  for (const src of ALL_SOURCES) {
    sourceStats.set(src, { won: 0, total: 0 });
  }
  let won = 0;
  for (const rec of records) {
    won += rec.outcome;
    const entry = sourceStats.get(rec.lead.source) ?? { won: 0, total: 0 };
    entry.total += 1;
    entry.won += rec.outcome;
    sourceStats.set(rec.lead.source, entry);
  }
  const baseWonRate = records.length > 0 ? clamp(won / records.length, 0.05, 0.95) : 0.5;
  return { sourceStats, baseWonRate };
}

/**
 * Extracts strictly pre-cutoff features (asOfMs).
 * For closed leads, asOfMs is the outcome timestamp and terminal status_change events are ignored,
 * guaranteeing zero future data leakage from post-closure actions or final Won/Lost status.
 */
function extractLeakFreeFeatures(params: {
  lead: Lead;
  asOfMs: number;
  leadActivities: ActivityEvent[];
  leadFollowUps: FollowUp[];
  sourceStats: Map<LeadSource, { won: number; total: number }>;
  baseWonRate: number;
  excludeTerminalStatusTransitions: boolean;
}): ExtractedFeatureSummary {
  const {
    lead,
    asOfMs,
    leadActivities,
    leadFollowUps,
    sourceStats,
    baseWonRate,
    excludeTerminalStatusTransitions,
  } = params;

  let preContactCount = 0;
  for (const act of leadActivities) {
    const actMs = parseMs(act.createdAt);
    if (actMs === null || actMs >= asOfMs) continue;
    if (
      excludeTerminalStatusTransitions &&
      act.type === 'status_change' &&
      (act.newStatus === 'Won' || act.newStatus === 'Lost')
    ) {
      continue;
    }
    if (act.type === 'call' || act.type === 'meeting' || act.type === 'note') {
      preContactCount += 1;
    }
  }

  // Fallback signal only when no contact activities exist yet
  if (preContactCount === 0 && lead.lastContactAt) {
    const lastTouchMs = parseMs(lead.lastContactAt);
    if (lastTouchMs !== null && lastTouchMs < asOfMs) {
      preContactCount = 1;
    }
  }

  let preFollowUpCount = 0;
  let preCompletedCount = 0;
  let preOverdueCount = 0;

  for (const fu of leadFollowUps) {
    const createdMs = parseMs(fu.createdAt);
    if (createdMs !== null && createdMs >= asOfMs) continue;
    preFollowUpCount += 1;
    const completedMs = parseMs(fu.completedAt);
    const wasCompletedBeforeCutoff =
      fu.completed && (completedMs === null || completedMs < asOfMs);
    if (wasCompletedBeforeCutoff) {
      preCompletedCount += 1;
    } else {
      const dueMs = parseMs(fu.dueAt) ?? parseMs(`${fu.dueDate}T23:59:59Z`);
      if (dueMs !== null && dueMs < asOfMs) {
        preOverdueCount += 1;
      }
    }
  }

  const highPriority = lead.priority === 'High' ? 1 : 0;
  const lowPriority = lead.priority === 'Low' ? 1 : 0;
  const hasBudget = lead.budget > 0 ? 1 : 0;
  const logBudgetScaled =
    lead.budget > 0 ? clamp(Math.log10(lead.budget + 1) / 6, 0, 1) : 0;
  const hasProduct = lead.interestedProduct.trim().length > 0 ? 1 : 0;
  const hasAssignedRep = lead.assignedTo.trim().length > 0 ? 1 : 0;
  const engagementLevel = clamp(preContactCount / 4, 0, 1);
  const followUpCompletionRatio =
    preFollowUpCount > 0 ? preCompletedCount / preFollowUpCount : 0;
  const overduePressureRatio =
    preFollowUpCount > 0 ? preOverdueCount / preFollowUpCount : 0;

  const srcStat = sourceStats.get(lead.source) ?? { won: 0, total: 0 };
  const smoothedSrcProb = (srcStat.won + 2 * baseWonRate) / (srcStat.total + 2);
  const sourceHistoricalLogOdds = clamp(
    logit(smoothedSrcProb) - logit(baseWonRate),
    -1.5,
    1.5
  );

  return {
    vector: [
      highPriority,
      lowPriority,
      hasBudget,
      logBudgetScaled,
      hasProduct,
      hasAssignedRep,
      engagementLevel,
      followUpCompletionRatio,
      overduePressureRatio,
      sourceHistoricalLogOdds,
    ],
    preContactCount,
    preFollowUpCount,
    preCompletedCount,
    preOverdueCount,
    sourceRateInfo: {
      sourceWon: srcStat.won,
      sourceTotal: srcStat.total,
    },
  };
}

function trainLogisticModel(params: {
  trainRecords: ClosedLeadRecord[];
  activitiesByLead: Map<string, ActivityEvent[]>;
  followUpsByLead: Map<string, FollowUp[]>;
  config: PredictiveModelConfig;
}): LogisticModelArtifact {
  const { trainRecords, activitiesByLead, followUpsByLead, config } = params;
  const { sourceStats, baseWonRate } = buildSourceStats(trainRecords);
  const numFeatures = FEATURE_SPEC.length;

  // weights[0] = bias; weights[1..numFeatures] = feature weights
  const weights = new Array<number>(numFeatures + 1).fill(0);
  weights[0] = logit(baseWonRate);

  const samples = trainRecords.map((rec) => {
    const feat = extractLeakFreeFeatures({
      lead: rec.lead,
      asOfMs: rec.outcomeAtMs,
      leadActivities: activitiesByLead.get(rec.lead.id) ?? [],
      leadFollowUps: followUpsByLead.get(rec.lead.id) ?? [],
      sourceStats,
      baseWonRate,
      excludeTerminalStatusTransitions: true,
    });
    return { x: feat.vector, y: rec.outcome };
  });

  const n = samples.length;
  if (n > 0) {
    for (let iter = 0; iter < config.iterations; iter += 1) {
      const grads = new Array<number>(numFeatures + 1).fill(0);
      for (const sample of samples) {
        let z = weights[0];
        for (let j = 0; j < numFeatures; j += 1) {
          z += weights[j + 1] * sample.x[j];
        }
        const pred = sigmoid(z);
        const err = pred - sample.y;
        grads[0] += err;
        for (let j = 0; j < numFeatures; j += 1) {
          grads[j + 1] += err * sample.x[j];
        }
      }

      weights[0] -= config.learningRate * (grads[0] / n);
      for (let j = 0; j < numFeatures; j += 1) {
        const regTerm = config.l2Regularization * weights[j + 1];
        weights[j + 1] -= config.learningRate * (grads[j + 1] / n + regTerm);
      }
    }
  }

  return {
    weights,
    featureKeys: FEATURE_SPEC.map((f) => f.key),
    featureLabels: FEATURE_SPEC.map((f) => f.label),
    sourceStats,
    baseWonRate,
  };
}

function predictWithModel(
  artifact: LogisticModelArtifact,
  featureVector: number[]
): number {
  let z = artifact.weights[0];
  for (let i = 0; i < featureVector.length; i += 1) {
    z += (artifact.weights[i + 1] ?? 0) * featureVector[i];
  }
  return clamp(sigmoid(z), 0.02, 0.98);
}

function computeRocAuc(predictions: Array<{ prob: number; outcome: 1 | 0 }>): number | null {
  const positives = predictions.filter((p) => p.outcome === 1);
  const negatives = predictions.filter((p) => p.outcome === 0);
  if (positives.length === 0 || negatives.length === 0) return null;

  let wins = 0;
  let ties = 0;
  for (const pos of positives) {
    for (const neg of negatives) {
      if (pos.prob > neg.prob) wins += 1;
      else if (pos.prob === neg.prob) ties += 1;
    }
  }
  return Number(((wins + 0.5 * ties) / (positives.length * negatives.length)).toFixed(3));
}

function buildCalibrationBuckets(
  predictions: Array<{ prob: number; outcome: 1 | 0 }>
): CalibrationBucket[] {
  const defs = [
    { rangeLabel: '0–25%', minProb: 0, maxProb: 0.25 },
    { rangeLabel: '25–50%', minProb: 0.25, maxProb: 0.5 },
    { rangeLabel: '50–75%', minProb: 0.5, maxProb: 0.75 },
    { rangeLabel: '75–100%', minProb: 0.75, maxProb: 1.01 },
  ];

  return defs.map((def) => {
    const items = predictions.filter(
      (p) => p.prob >= def.minProb && p.prob < def.maxProb
    );
    if (items.length === 0) {
      return {
        rangeLabel: def.rangeLabel,
        minProb: def.minProb,
        maxProb: Math.min(1, def.maxProb),
        sampleCount: 0,
        avgPredictedPercent: null,
        observedWinRatePercent: null,
      };
    }
    const meanProb = items.reduce((s, i) => s + i.prob, 0) / items.length;
    const winRate = items.reduce((s, i) => s + i.outcome, 0) / items.length;
    return {
      rangeLabel: def.rangeLabel,
      minProb: def.minProb,
      maxProb: Math.min(1, def.maxProb),
      sampleCount: items.length,
      avgPredictedPercent: Math.round(meanProb * 100),
      observedWinRatePercent: Math.round(winRate * 100),
    };
  });
}

function runTimeBasedValidation(params: {
  closedChronological: ClosedLeadRecord[];
  activitiesByLead: Map<string, ActivityEvent[]>;
  followUpsByLead: Map<string, FollowUp[]>;
  config: PredictiveModelConfig;
}): TimeValidationMetrics {
  const { closedChronological, activitiesByLead, followUpsByLead, config } = params;
  const emptyBuckets = buildCalibrationBuckets([]);

  if (closedChronological.length < config.minClosedForModel) {
    return {
      validationAvailable: false,
      unavailableReason: `Chronological validation requires at least ${config.minClosedForModel} closed Won/Lost leads (${closedChronological.length} available).`,
      splitTimestamp: null,
      trainSampleCount: 0,
      trainWonCount: 0,
      trainLostCount: 0,
      validationSampleCount: 0,
      validationWonCount: 0,
      validationLostCount: 0,
      brierScore: null,
      mae: null,
      precision: null,
      recall: null,
      f1Score: null,
      rocAuc: null,
      calibrationBuckets: emptyBuckets,
    };
  }

  const totalWon = closedChronological.filter((r) => r.outcome === 1).length;
  const totalLost = closedChronological.length - totalWon;
  if (totalWon < config.minPerClassForModel || totalLost < config.minPerClassForModel) {
    return {
      validationAvailable: false,
      unavailableReason: `Both Won and Lost classes require at least ${config.minPerClassForModel} historical outcomes (currently ${totalWon} Won, ${totalLost} Lost).`,
      splitTimestamp: null,
      trainSampleCount: 0,
      trainWonCount: totalWon,
      trainLostCount: totalLost,
      validationSampleCount: 0,
      validationWonCount: 0,
      validationLostCount: 0,
      brierScore: null,
      mae: null,
      precision: null,
      recall: null,
      f1Score: null,
      rocAuc: null,
      calibrationBuckets: emptyBuckets,
    };
  }

  const firstMs = closedChronological[0].outcomeAtMs;
  const lastMs = closedChronological[closedChronological.length - 1].outcomeAtMs;
  if (lastMs <= firstMs) {
    return {
      validationAvailable: false,
      unavailableReason:
        'Closed outcomes share identical timestamps; chronological train/validation splitting requires distinct outcome dates.',
      splitTimestamp: null,
      trainSampleCount: 0,
      trainWonCount: totalWon,
      trainLostCount: totalLost,
      validationSampleCount: 0,
      validationWonCount: 0,
      validationLostCount: 0,
      brierScore: null,
      mae: null,
      precision: null,
      recall: null,
      f1Score: null,
      rocAuc: null,
      calibrationBuckets: emptyBuckets,
    };
  }

  const splitIndex = Math.min(
    closedChronological.length - 3,
    Math.max(7, Math.floor(closedChronological.length * config.chronologicalSplitRatio))
  );
  const trainSet = closedChronological.slice(0, splitIndex);
  const valSet = closedChronological.slice(splitIndex);

  const trainWon = trainSet.filter((r) => r.outcome === 1).length;
  const trainLost = trainSet.length - trainWon;
  const valWon = valSet.filter((r) => r.outcome === 1).length;
  const valLost = valSet.length - valWon;
  const splitTimestamp = valSet[0]?.outcomeAtIso ?? null;

  if (trainWon === 0 || trainLost === 0) {
    return {
      validationAvailable: false,
      unavailableReason:
        'Earlier training cohort contains only a single outcome class; cannot fit chronological classifier without both Won and Lost examples in the training window.',
      splitTimestamp,
      trainSampleCount: trainSet.length,
      trainWonCount: trainWon,
      trainLostCount: trainLost,
      validationSampleCount: valSet.length,
      validationWonCount: valWon,
      validationLostCount: valLost,
      brierScore: null,
      mae: null,
      precision: null,
      recall: null,
      f1Score: null,
      rocAuc: null,
      calibrationBuckets: emptyBuckets,
    };
  }

  const trainArtifact = trainLogisticModel({
    trainRecords: trainSet,
    activitiesByLead,
    followUpsByLead,
    config,
  });

  const valPredictions = valSet.map((rec) => {
    const feat = extractLeakFreeFeatures({
      lead: rec.lead,
      asOfMs: rec.outcomeAtMs,
      leadActivities: activitiesByLead.get(rec.lead.id) ?? [],
      leadFollowUps: followUpsByLead.get(rec.lead.id) ?? [],
      sourceStats: trainArtifact.sourceStats,
      baseWonRate: trainArtifact.baseWonRate,
      excludeTerminalStatusTransitions: true,
    });
    const prob = predictWithModel(trainArtifact, feat.vector);
    return { prob, outcome: rec.outcome };
  });

  const nVal = valPredictions.length;
  const brierScore = Number(
    (
      valPredictions.reduce((sum, p) => sum + (p.prob - p.outcome) ** 2, 0) /
      nVal
    ).toFixed(3)
  );
  const mae = Number(
    (
      valPredictions.reduce((sum, p) => sum + Math.abs(p.prob - p.outcome), 0) /
      nVal
    ).toFixed(3)
  );

  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const item of valPredictions) {
    const predPositive = item.prob >= 0.5;
    if (predPositive && item.outcome === 1) tp += 1;
    else if (predPositive && item.outcome === 0) fp += 1;
    else if (!predPositive && item.outcome === 1) fn += 1;
  }

  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(3)) : null;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(3)) : null;
  const f1Score =
    precision !== null && recall !== null && precision + recall > 0
      ? Number(((2 * precision * recall) / (precision + recall)).toFixed(3))
      : null;

  const rocAuc = computeRocAuc(valPredictions);
  const calibrationBuckets = buildCalibrationBuckets(valPredictions);

  return {
    validationAvailable: true,
    unavailableReason:
      rocAuc === null
        ? 'Validation slice contains only one outcome class; ROC-AUC is unavailable until both Won and Lost outcomes occur in the holdout window.'
        : null,
    splitTimestamp,
    trainSampleCount: trainSet.length,
    trainWonCount: trainWon,
    trainLostCount: trainLost,
    validationSampleCount: valSet.length,
    validationWonCount: valWon,
    validationLostCount: valLost,
    brierScore,
    mae,
    precision,
    recall,
    f1Score,
    rocAuc,
    calibrationBuckets,
  };
}

function determineDataSufficiency(params: {
  closedCount: number;
  wonCount: number;
  lostCount: number;
  spanDays: number;
  validation: TimeValidationMetrics;
  config: PredictiveModelConfig;
}): { level: DataSufficiencyLevel; reason: string } {
  const { closedCount, wonCount, lostCount, spanDays, validation, config } = params;

  if (
    closedCount < config.minClosedForModel ||
    wonCount < config.minPerClassForModel ||
    lostCount < config.minPerClassForModel
  ) {
    return {
      level: 'Insufficient Data',
      reason: `Requires >= ${config.minClosedForModel} closed outcomes with >= ${config.minPerClassForModel} Won and >= ${config.minPerClassForModel} Lost leads (found ${closedCount} closed: ${wonCount} Won, ${lostCount} Lost).`,
    };
  }

  if (
    closedCount >= config.highSupportThreshold &&
    wonCount >= 10 &&
    lostCount >= 10 &&
    spanDays >= 14 &&
    validation.validationAvailable &&
    validation.rocAuc !== null
  ) {
    return {
      level: 'High Data Support',
      reason: `Supported by ${closedCount} historical outcomes (${wonCount} Won, ${lostCount} Lost) over ${spanDays} days with verified out-of-time validation (ROC-AUC ${validation.rocAuc}).`,
    };
  }

  if (
    closedCount >= config.moderateSupportThreshold &&
    wonCount >= 5 &&
    lostCount >= 5 &&
    validation.validationAvailable
  ) {
    return {
      level: 'Moderate Data Support',
      reason: `Supported by ${closedCount} historical outcomes (${wonCount} Won, ${lostCount} Lost) with chronological out-of-time validation (${validation.validationSampleCount} holdout records).`,
    };
  }

  return {
    level: 'Low Data Support',
    reason: `Limited historical sample (${closedCount} closed outcomes: ${wonCount} Won, ${lostCount} Lost). Treat probabilities as directional estimates rather than high-certainty forecasts.`,
  };
}

function classifyConversionBand(prob: number | null): ConversionPredictionBand {
  if (prob === null) return 'Insufficient Historical Data';
  if (prob >= 0.65) return 'High Likelihood';
  if (prob >= 0.4) return 'Moderate Likelihood';
  return 'Low Likelihood';
}

function classifyRiskCategory(score: number): SalesRiskCategory {
  if (score >= 75) return 'Critical Loss Risk';
  if (score >= 50) return 'Elevated Risk';
  if (score >= 25) return 'Moderate Risk';
  return 'Low Risk';
}

export interface EvaluatePredictiveIntelligenceInput {
  companyId: string;
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  viewerUid: string;
  viewerRole: UserRole;
  referenceDate?: Date;
  config?: Partial<PredictiveModelConfig>;
}

export function evaluatePredictiveIntelligence(
  input: EvaluatePredictiveIntelligenceInput
): PredictiveIntelligenceReport {
  const referenceDate = input.referenceDate ?? new Date();
  const referenceMs = referenceDate.getTime();
  const referenceIso = referenceDate.toISOString();
  const config: PredictiveModelConfig = {
    ...DEFAULT_PREDICTIVE_CONFIG,
    ...input.config,
  };

  const hasCompanyScope = canViewAllCompanyLeads(input.viewerRole);
  const scope: 'company' | 'rep' = hasCompanyScope ? 'company' : 'rep';

  // 1. Strict tenant isolation + RBAC scoping
  const companyLeads = input.companyId
    ? input.leads.filter((l) => l.companyId === input.companyId)
    : [];

  const accessibleLeads = hasCompanyScope
    ? companyLeads
    : companyLeads.filter(
        (l) => l.assignedTo === input.viewerUid || l.createdBy === input.viewerUid
      );

  const accessibleLeadIds = new Set(accessibleLeads.map((l) => l.id));

  const accessibleActivities = input.activities.filter(
    (a) =>
      (!input.companyId || a.companyId === input.companyId) &&
      accessibleLeadIds.has(a.leadId)
  );
  const accessibleFollowUps = input.followUps.filter(
    (f) =>
      (!input.companyId || f.companyId === input.companyId) &&
      accessibleLeadIds.has(f.leadId)
  );
  const companyMembers = input.teamMembers.filter(
    (m) => !input.companyId || m.companyId === input.companyId
  );

  // 2. O(A + F) pre-indexing by leadId for fast execution on large datasets
  const activitiesByLead = new Map<string, ActivityEvent[]>();
  for (const act of accessibleActivities) {
    const arr = activitiesByLead.get(act.leadId);
    if (arr) arr.push(act);
    else activitiesByLead.set(act.leadId, [act]);
  }

  const followUpsByLead = new Map<string, FollowUp[]>();
  for (const fu of accessibleFollowUps) {
    const arr = followUpsByLead.get(fu.leadId);
    if (arr) arr.push(fu);
    else followUpsByLead.set(fu.leadId, [fu]);
  }

  // 3. Separate Active vs Closed leads and resolve historical outcome timestamps
  const activeLeads: Lead[] = [];
  const closedRecords: ClosedLeadRecord[] = [];
  let closedWithExplicitStageHistoryCount = 0;

  let earliestLeadMs: number | null = null;
  let latestLeadMs: number | null = null;
  let missingBudgetCount = 0;
  let missingLastContactCount = 0;
  let unassignedActiveCount = 0;
  const distinctMonths = new Set<string>();

  for (const lead of accessibleLeads) {
    const createdMs = parseMs(lead.createdAt);
    if (createdMs !== null) {
      earliestLeadMs =
        earliestLeadMs === null ? createdMs : Math.min(earliestLeadMs, createdMs);
      latestLeadMs =
        latestLeadMs === null ? createdMs : Math.max(latestLeadMs, createdMs);
      distinctMonths.add(formatMonthKey(createdMs));
    }
    if (!lead.budget || lead.budget <= 0) missingBudgetCount += 1;
    if (!lead.lastContactAt) missingLastContactCount += 1;

    if (lead.status === 'Won' || lead.status === 'Lost') {
      const leadActs = activitiesByLead.get(lead.id) ?? [];
      const matchingTransitions = leadActs
        .filter((a) => a.type === 'status_change' && a.newStatus === lead.status)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      let outcomeAtIso = lead.updatedAt || lead.createdAt || referenceIso;
      let hasExplicit = false;
      if (matchingTransitions.length > 0) {
        outcomeAtIso = matchingTransitions[0].createdAt;
        hasExplicit = true;
        closedWithExplicitStageHistoryCount += 1;
      }

      const outcomeAtMs = parseMs(outcomeAtIso) ?? referenceMs;
      closedRecords.push({
        lead,
        outcome: lead.status === 'Won' ? 1 : 0,
        outcomeAtMs,
        outcomeAtIso,
        hasExplicitOutcomeTransition: hasExplicit,
      });
    } else {
      activeLeads.push(lead);
      if (!lead.assignedTo) unassignedActiveCount += 1;
    }
  }

  closedRecords.sort((a, b) => {
    if (a.outcomeAtMs !== b.outcomeAtMs) return a.outcomeAtMs - b.outcomeAtMs;
    return a.lead.id.localeCompare(b.lead.id);
  });

  const wonCount = closedRecords.filter((r) => r.outcome === 1).length;
  const lostCount = closedRecords.length - wonCount;
  const closedCount = closedRecords.length;

  const spanDays =
    earliestLeadMs !== null && latestLeadMs !== null
      ? daysBetween(earliestLeadMs, Math.max(latestLeadMs, referenceMs))
      : 0;
  const dataPeriodStart =
    earliestLeadMs !== null ? new Date(earliestLeadMs).toISOString() : null;
  const dataPeriodEnd = referenceIso;
  const dataPeriodUsed =
    dataPeriodStart !== null
      ? formatDateSpan(dataPeriodStart, dataPeriodEnd)
      : 'No lead history available';

  const minorityCount = Math.min(wonCount, lostCount);
  const classBalanceRatio =
    closedCount > 0 ? Number((minorityCount / closedCount).toFixed(2)) : null;

  let classImbalanceWarning: string | null = null;
  if (closedCount > 0 && (wonCount === 0 || lostCount === 0)) {
    classImbalanceWarning =
      'Only a single outcome class exists in closed leads; binary conversion discrimination cannot be calibrated.';
  } else if (classBalanceRatio !== null && classBalanceRatio < 0.2) {
    classImbalanceWarning = `Severe outcome class imbalance detected (minority class is ${Math.round(
      classBalanceRatio * 100
    )}% of closed outcomes).`;
  }

  const diagnostics: DataQualityDiagnostics = {
    totalAccessibleLeads: accessibleLeads.length,
    activeLeadCount: activeLeads.length,
    closedLeadCount: closedCount,
    wonLeadCount: wonCount,
    lostLeadCount: lostCount,
    historicalSpanDays: spanDays,
    distinctCalendarMonths: distinctMonths.size,
    closedWithExplicitStageHistoryCount,
    missingBudgetCount,
    missingLastContactCount,
    unassignedActiveCount,
    classBalanceRatio,
    classImbalanceWarning,
    leakagePreventionNotes: [
      'Closed outcomes are trained solely on intake attributes and activities/follow-ups recorded strictly prior to each lead outcome timestamp.',
      'Terminal Won/Lost status flags and post-outcome status_change transitions are excluded during training feature extraction.',
      'Source historical log-odds are computed strictly inside the earlier chronological training fold before evaluating holdout outcomes.',
    ],
  };

  // 4. Time-based validation + Sufficiency evaluation
  const validation = runTimeBasedValidation({
    closedChronological: closedRecords,
    activitiesByLead,
    followUpsByLead,
    config,
  });

  const sufficiencyResult = determineDataSufficiency({
    closedCount,
    wonCount,
    lostCount,
    spanDays,
    validation,
    config,
  });

  const canRunStatisticalModel =
    closedCount >= config.minClosedForModel &&
    wonCount >= config.minPerClassForModel &&
    lostCount >= config.minPerClassForModel;

  const fullArtifact = canRunStatisticalModel
    ? trainLogisticModel({
        trainRecords: closedRecords,
        activitiesByLead,
        followUpsByLead,
        config,
      })
    : null;

  const historicalBaseWinRatePercent =
    closedCount > 0 ? Math.round((wonCount / closedCount) * 100) : null;

  const featureImportance = fullArtifact
    ? FEATURE_SPEC.map((spec, idx) => {
        const w = Number((fullArtifact.weights[idx + 1] ?? 0).toFixed(3));
        return {
          featureKey: spec.key,
          label: spec.label,
          weight: w,
          direction:
            w > 0.05
              ? ('increases_win_odds' as const)
              : w < -0.05
                ? ('decreases_win_odds' as const)
                : ('neutral' as const),
        };
      }).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    : [];

  const modelMetadata: PredictiveModelMetadata = {
    modelId: CLIENT_EMPIRICAL_TRAINER_ADAPTER.adapterId,
    modelName: 'Regularized Empirical Logistic Conversion Scorer',
    retrainingMode: 'on_demand_client_empirical',
    automatedRetrainingActive: false,
    futureBackendAdapterNote: CLIENT_EMPIRICAL_TRAINER_ADAPTER.describeCapability(),
    sufficiency: sufficiencyResult.level,
    sufficiencyReason: sufficiencyResult.reason,
    dataPeriodStart,
    dataPeriodEnd,
    diagnostics,
    validation,
    featureImportance,
  };

  // 5. Compute Lead Conversion Predictions & Sales Risk Predictions
  const conversionPredictionsMap = new Map<string, LeadConversionPrediction>();
  const riskPredictionsMap = new Map<string, LeadRiskPrediction>();

  const { sourceStats: allClosedSourceStats, baseWonRate: allClosedBaseRate } =
    buildSourceStats(closedRecords);

  // Average historical touch gap on Won leads for risk benchmarking (if >= 3 Won leads)
  const wonTouchCountAvg =
    wonCount >= 3
      ? closedRecords
          .filter((r) => r.outcome === 1)
          .reduce((sum, rec) => {
            const acts = (activitiesByLead.get(rec.lead.id) ?? []).filter(
              (a) =>
                (a.type === 'call' || a.type === 'meeting' || a.type === 'note') &&
                (parseMs(a.createdAt) ?? Infinity) < rec.outcomeAtMs
            );
            return sum + acts.length;
          }, 0) / wonCount
      : null;

  for (const lead of accessibleLeads) {
    const leadActs = activitiesByLead.get(lead.id) ?? [];
    const leadFollowUps = followUpsByLead.get(lead.id) ?? [];
    const isClosed = lead.status === 'Won' || lead.status === 'Lost';

    // --- A. Conversion Prediction ---
    if (isClosed) {
      conversionPredictionsMap.set(lead.id, {
        leadId: lead.id,
        predictedProbability: null,
        predictedProbabilityPercent: null,
        historicalBaseWinRatePercent,
        category: 'Insufficient Historical Data',
        isStatisticalModelValidated: false,
        isExperimentalBaseline: true,
        supportingFactors: [
          {
            id: 'closed_outcome',
            label: 'Terminal Outcome Reached',
            impact: lead.status === 'Won' ? 'positive' : 'negative',
            detail: `Lead is already closed as ${lead.status}. Active conversion prediction applies only to open pipeline opportunities.`,
          },
        ],
        recommendedNextAction:
          lead.status === 'Won'
            ? 'Review onboarding & post-sale records'
            : 'Archive outcome reason for future model calibration',
        dataPeriodUsed,
        modelMethod: 'Closed Outcome (Excluded from Active Prediction)',
        confidenceLabel: sufficiencyResult.level,
        confidenceRationale: `Lead is already in terminal stage "${lead.status}".`,
        distinctFromHeuristicScore: true,
      });
      continue;
    }

    const activeFeatures = extractLeakFreeFeatures({
      lead,
      asOfMs: referenceMs,
      leadActivities: leadActs,
      leadFollowUps,
      sourceStats: fullArtifact?.sourceStats ?? allClosedSourceStats,
      baseWonRate: fullArtifact?.baseWonRate ?? allClosedBaseRate,
      excludeTerminalStatusTransitions: false,
    });

    if (!fullArtifact) {
      const insufficientFactors: PredictiveFactor[] = [
        {
          id: 'insufficient_outcomes',
          label: 'Insufficient Closed Historical Outcomes',
          impact: 'neutral',
          detail: sufficiencyResult.reason,
        },
      ];
      if (historicalBaseWinRatePercent !== null) {
        insufficientFactors.push({
          id: 'raw_base_rate',
          label: 'Unvalidated Company Base Rate',
          impact: 'neutral',
          detail: `Observed ${wonCount} Won out of ${closedCount} closed leads (${historicalBaseWinRatePercent}% raw rate — too small for statistical calibration).`,
        });
      }

      conversionPredictionsMap.set(lead.id, {
        leadId: lead.id,
        predictedProbability: null,
        predictedProbabilityPercent: null,
        historicalBaseWinRatePercent,
        category: 'Insufficient Historical Data',
        isStatisticalModelValidated: false,
        isExperimentalBaseline: true,
        supportingFactors: insufficientFactors,
        recommendedNextAction: !lead.assignedTo
          ? 'Assign lead owner and log initial discovery call'
          : activeFeatures.preContactCount === 0
            ? 'Log first outreach activity to build interaction history'
            : 'Progress qualification and record outcome milestones when closed',
        dataPeriodUsed,
        modelMethod:
          'Statistical model inactive (insufficient historical Won/Lost data)',
        confidenceLabel: 'Insufficient Data',
        confidenceRationale: sufficiencyResult.reason,
        distinctFromHeuristicScore: true,
      });
    } else {
      const prob = predictWithModel(fullArtifact, activeFeatures.vector);
      const probPct = Math.round(prob * 100);
      const band = classifyConversionBand(prob);

      // Build explainable per-lead factor contributions
      const factorContributions: PredictiveFactor[] = FEATURE_SPEC.map((spec, idx) => {
        const contribution = (fullArtifact.weights[idx + 1] ?? 0) * activeFeatures.vector[idx];
        const impact: PredictiveFactor['impact'] =
          contribution > 0.04 ? 'positive' : contribution < -0.04 ? 'negative' : 'neutral';

        let detail = '';
        if (spec.key === 'sourceHistoricalLogOdds') {
          const { sourceWon, sourceTotal } = activeFeatures.sourceRateInfo;
          detail =
            sourceTotal > 0
              ? `Source "${lead.source}" converted ${sourceWon}/${sourceTotal} closed leads (${Math.round(
                  (sourceWon / sourceTotal) * 100
                )}% observed).`
              : `No closed outcomes recorded for "${lead.source}" yet; neutralized via smoothing.`;
        } else if (spec.key === 'engagementLevel') {
          detail = `${activeFeatures.preContactCount} logged pre-stage call/meeting/note interactions.`;
        } else if (spec.key === 'followUpCompletionRatio') {
          detail =
            activeFeatures.preFollowUpCount > 0
              ? `${activeFeatures.preCompletedCount}/${activeFeatures.preFollowUpCount} scheduled follow-ups completed.`
              : 'No follow-ups recorded for this lead yet.';
        } else if (spec.key === 'overduePressureRatio') {
          detail =
            activeFeatures.preOverdueCount > 0
              ? `${activeFeatures.preOverdueCount} overdue follow-up(s) currently weigh against historical win patterns.`
              : 'No overdue follow-up backlog.';
        } else if (spec.key === 'hasBudget' || spec.key === 'logBudgetScaled') {
          detail =
            lead.budget > 0
              ? `Estimated budget recorded (${lead.budget.toLocaleString('en-US')}).`
              : 'No estimated budget recorded.';
        } else if (spec.key === 'highPriority') {
          detail = lead.priority === 'High' ? 'Priority set to High.' : 'Priority not marked High.';
        } else if (spec.key === 'lowPriority') {
          detail = lead.priority === 'Low' ? 'Priority set to Low.' : 'Priority is Normal/High.';
        } else if (spec.key === 'hasAssignedRep') {
          detail = lead.assignedTo ? 'Sales representative assigned.' : 'Lead currently unassigned.';
        } else {
          detail = lead.interestedProduct
            ? `Product interest noted: ${lead.interestedProduct}.`
            : 'No interested product recorded.';
        }

        return {
          id: spec.key,
          label: spec.label,
          impact,
          detail,
          weightContribution: Number(contribution.toFixed(3)),
        };
      })
        .filter((f) => f.weightContribution !== 0 || f.id === 'sourceHistoricalLogOdds')
        .sort(
          (a, b) =>
            Math.abs(b.weightContribution ?? 0) - Math.abs(a.weightContribution ?? 0)
        )
        .slice(0, 4);

      const recommendedNextAction =
        activeFeatures.preOverdueCount > 0
          ? 'Resolve overdue follow-ups before advancing deal stage'
          : !lead.assignedTo
            ? 'Assign an owner to establish outreach accountability'
            : prob >= 0.65
              ? 'Prioritize stage progression toward proposal/closing'
              : activeFeatures.preContactCount === 0
                ? 'Schedule discovery call to validate buyer intent'
                : 'Deepen qualification around budget and decision timeline';

      conversionPredictionsMap.set(lead.id, {
        leadId: lead.id,
        predictedProbability: Number(prob.toFixed(3)),
        predictedProbabilityPercent: probPct,
        historicalBaseWinRatePercent,
        category: band,
        isStatisticalModelValidated:
          validation.validationAvailable && sufficiencyResult.level !== 'Low Data Support',
        isExperimentalBaseline: sufficiencyResult.level === 'Low Data Support',
        supportingFactors: factorContributions,
        recommendedNextAction,
        dataPeriodUsed,
        modelMethod:
          'L2-Regularized Empirical Logistic Model (trained on leak-free historical Won/Lost outcomes)',
        confidenceLabel: sufficiencyResult.level,
        confidenceRationale: sufficiencyResult.reason,
        distinctFromHeuristicScore: true,
      });
    }

    // --- B. Sales Risk Prediction (Active Leads Only) ---
    const lastTouchIso = lead.lastContactAt || lead.createdAt;
    const lastTouchMs = parseMs(lastTouchIso) ?? referenceMs;
    const inactivityDays = daysBetween(lastTouchMs, referenceMs);

    // Stage dwell: latest status_change into current status, else createdAt
    const currentStageEvents = leadActs
      .filter((a) => a.type === 'status_change' && a.newStatus === lead.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const stageStartMs =
      currentStageEvents.length > 0
        ? parseMs(currentStageEvents[0].createdAt) ?? (parseMs(lead.createdAt) ?? referenceMs)
        : parseMs(lead.createdAt) ?? referenceMs;
    const stageDwellSource =
      currentStageEvents.length > 0 ? 'status_change_activity' : 'lead_created_fallback';
    const stageDwellDays = daysBetween(stageStartMs, referenceMs);

    // Count incomplete overdue follow-ups
    let overdueFollowUpCount = 0;
    let maxOverdueDays = 0;
    let hasPendingFutureFollowUp = false;

    for (const fu of leadFollowUps) {
      if (fu.completed) continue;
      const dueMs = parseMs(fu.dueAt) ?? parseMs(`${fu.dueDate}T23:59:59Z`);
      if (dueMs !== null && dueMs < referenceMs) {
        overdueFollowUpCount += 1;
        maxOverdueDays = Math.max(maxOverdueDays, daysBetween(dueMs, referenceMs));
      } else {
        hasPendingFutureFollowUp = true;
      }
    }

    if (leadFollowUps.length === 0 && lead.nextFollowUpAt) {
      const nextMs = parseMs(lead.nextFollowUpAt);
      if (nextMs !== null && nextMs < referenceMs) {
        overdueFollowUpCount += 1;
        maxOverdueDays = Math.max(maxOverdueDays, daysBetween(nextMs, referenceMs));
      } else if (nextMs !== null) {
        hasPendingFutureFollowUp = true;
      }
    }

    let riskScore = 0;
    const riskFactors: PredictiveFactor[] = [];

    if (inactivityDays >= 21) {
      riskScore += 32;
      riskFactors.push({
        id: 'severe_inactivity',
        label: 'Severe Contact Inactivity',
        impact: 'negative',
        detail: `${inactivityDays} days elapsed since last recorded touch (${lead.lastContactAt ? 'lastContactAt' : 'createdAt fallback'}).`,
      });
    } else if (inactivityDays >= 10) {
      riskScore += 20;
      riskFactors.push({
        id: 'moderate_inactivity',
        label: 'Extended Contact Gap',
        impact: 'negative',
        detail: `${inactivityDays} days since last customer interaction.`,
      });
    } else if (inactivityDays >= 5) {
      riskScore += 8;
    }

    if (overdueFollowUpCount >= 2) {
      riskScore += 28;
      riskFactors.push({
        id: 'repeated_overdue',
        label: 'Repeated Overdue Follow-Ups',
        impact: 'negative',
        detail: `${overdueFollowUpCount} incomplete overdue follow-ups (oldest ${maxOverdueDays}d past due).`,
      });
    } else if (overdueFollowUpCount === 1) {
      riskScore += 18;
      riskFactors.push({
        id: 'single_overdue',
        label: 'Overdue Follow-Up Task',
        impact: 'negative',
        detail: `1 follow-up task is ${maxOverdueDays}d past due.`,
      });
    }

    if (stageDwellDays >= 21 && lead.status !== 'Negotiation') {
      riskScore += 18;
      riskFactors.push({
        id: 'prolonged_dwell',
        label: 'Prolonged Stage Dwell Time',
        impact: 'negative',
        detail: `Lead has remained in "${lead.status}" for ${stageDwellDays}d (${stageDwellSource === 'status_change_activity' ? 'verified stage transition timestamp' : 'approximated from lead creation date'}).`,
      });
    } else if (stageDwellDays >= 14 && lead.status === 'Negotiation') {
      riskScore += 16;
      riskFactors.push({
        id: 'stalled_negotiation',
        label: 'Stalled Late-Stage Negotiation',
        impact: 'negative',
        detail: `Negotiation stage open for ${stageDwellDays}d without closure.`,
      });
    }

    if (!lead.assignedTo) {
      riskScore += 14;
      riskFactors.push({
        id: 'unassigned_risk',
        label: 'Unassigned Ownership',
        impact: 'negative',
        detail: 'No sales representative is currently assigned to execute outreach.',
      });
    }

    if (!hasPendingFutureFollowUp && overdueFollowUpCount === 0) {
      riskScore += 10;
      riskFactors.push({
        id: 'no_next_step',
        label: 'No Scheduled Next Step',
        impact: 'negative',
        detail: 'Active opportunity has no upcoming follow-up scheduled.',
      });
    }

    const srcClosed = allClosedSourceStats.get(lead.source);
    if (srcClosed && srcClosed.total >= 3) {
      const srcLossRate = (srcClosed.total - srcClosed.won) / srcClosed.total;
      if (srcLossRate >= 0.6) {
        riskScore += 10;
        riskFactors.push({
          id: 'historical_source_loss',
          label: 'Elevated Historical Source Loss Rate',
          impact: 'negative',
          detail: `${Math.round(srcLossRate * 100)}% of historical "${lead.source}" closed leads (${srcClosed.total - srcClosed.won}/${srcClosed.total}) ended as Lost.`,
        });
      }
    }

    if (wonTouchCountAvg !== null && activeFeatures.preContactCount >= wonTouchCountAvg) {
      riskFactors.push({
        id: 'healthy_touch_cadence',
        label: 'Consistent Outreach Cadence',
        impact: 'positive',
        detail: `${activeFeatures.preContactCount} logged touch(es) meets/exceeds historical Won baseline (${wonTouchCountAvg.toFixed(1)} avg).`,
      });
    }

    if (riskFactors.length === 0) {
      riskFactors.push({
        id: 'nominal_risk',
        label: 'Healthy Pipeline Activity',
        impact: 'positive',
        detail: `Recent contact (${inactivityDays}d ago) with no overdue tasks or prolonged stall detected.`,
      });
    }

    riskScore = clamp(Math.round(riskScore), 0, 100);
    const riskCategory = classifyRiskCategory(riskScore);

    const recommendedIntervention = !lead.assignedTo
      ? 'Assign representative immediately to avoid unworked abandonment'
      : overdueFollowUpCount > 0
        ? 'Complete overdue follow-up task and re-confirm buyer timeline'
        : inactivityDays >= 14
          ? 'Re-engage decision maker or perform manager pipeline review (lead remains active — never auto-closed)'
          : !hasPendingFutureFollowUp
            ? 'Schedule concrete next follow-up milestone'
            : 'Maintain scheduled cadence';

    const riskConfidence: DataSufficiencyLevel =
      closedCount >= config.moderateSupportThreshold
        ? 'Moderate Data Support'
        : closedCount >= config.minClosedForModel
          ? 'Low Data Support'
          : 'Moderate Data Support'; // Operational behavioral signals (overdue tasks, inactivity) are directly observed in live CRM records even when closed outcome history is small

    riskPredictionsMap.set(lead.id, {
      leadId: lead.id,
      riskScore,
      riskCategory,
      inactivityDays,
      overdueFollowUpCount,
      stageDwellDays,
      stageDwellSource,
      supportingFactors: riskFactors.slice(0, 4),
      recommendedIntervention,
      dataPeriodUsed,
      modelMethod:
        'Observed Behavioral Risk Signals (inactivity, overdue follow-ups, stage dwell) + Historical Segment Loss Context',
      confidenceLabel:
        closedCount < config.minClosedForModel ? 'Low Data Support' : riskConfidence,
      confidenceRationale:
        closedCount < config.minClosedForModel
          ? 'Behavioral risk signals (overdue tasks, contact gap, dwell time) are directly observed from live CRM data; historical loss weighting is limited due to small closed sample.'
          : `Behavioral signals calibrated alongside ${closedCount} closed historical outcomes.`,
      autoMarkedLost: false,
    });
  }

  const topConversionOpportunities = Array.from(conversionPredictionsMap.values())
    .filter((p) => p.predictedProbability !== null)
    .sort((a, b) => (b.predictedProbability ?? 0) - (a.predictedProbability ?? 0))
    .slice(0, 8);

  const highestRiskLeads = Array.from(riskPredictionsMap.values())
    .sort((a, b) => b.riskScore - a.riskScore)
    .slice(0, 8);

  // 6. C. Revenue Forecasting (Honest Financial Schema Guard)
  const activePipelineBudgetTotal = activeLeads.reduce((s, l) => s + (l.budget || 0), 0);
  const leadsWithBudgetCount = activeLeads.filter((l) => l.budget > 0).length;

  let experimentalPipelineBudgetForecast: ExperimentalPipelineBudgetForecast;
  if (activeLeads.length === 0 || leadsWithBudgetCount === 0) {
    experimentalPipelineBudgetForecast = {
      available: false,
      unavailableReason:
        activeLeads.length === 0
          ? 'No active leads in scope to project pipeline budgets.'
          : 'Active leads have no estimated budgets (> 0) recorded.',
      isExperimentalEstimate: true,
      confirmedRevenueDisclaimer:
        'Experimental pipeline budget estimate only — NOT confirmed revenue.',
      activePipelineBudgetTotal,
      leadsWithBudgetCount,
      expectedBudgetWeightedByConversion: null,
      uncertaintyLowBudget: null,
      uncertaintyHighBudget: null,
      horizonLabel: 'Active Open Pipeline (No Verified Close Dates)',
      confidenceLabel: 'Insufficient Data',
      supportingFactors: [
        'Lead records contain no closedRevenue or expectedCloseDate schema fields.',
      ],
    };
  } else if (!fullArtifact) {
    experimentalPipelineBudgetForecast = {
      available: false,
      unavailableReason: `Probability-weighted pipeline projection requires at least ${config.minClosedForModel} closed Won/Lost outcomes (${closedCount} available).`,
      isExperimentalEstimate: true,
      confirmedRevenueDisclaimer:
        'Experimental pipeline budget estimate only — NOT confirmed revenue.',
      activePipelineBudgetTotal,
      leadsWithBudgetCount,
      expectedBudgetWeightedByConversion: null,
      uncertaintyLowBudget: null,
      uncertaintyHighBudget: null,
      horizonLabel: 'Active Open Pipeline (No Verified Close Dates)',
      confidenceLabel: 'Insufficient Data',
      supportingFactors: [
        `Active uncalibrated pipeline budget total: ${activePipelineBudgetTotal.toLocaleString('en-US')} across ${leadsWithBudgetCount} budgeted active leads.`,
        'Statistical conversion weights unavailable until sufficient Won/Lost outcomes exist.',
      ],
    };
  } else {
    let weightedSum = 0;
    for (const lead of activeLeads) {
      if (lead.budget <= 0) continue;
      const pred = conversionPredictionsMap.get(lead.id);
      const p = pred?.predictedProbability ?? allClosedBaseRate;
      weightedSum += lead.budget * p;
    }
    const errMargin = validation.mae !== null ? clamp(validation.mae, 0.1, 0.35) : 0.25;
    let lowSum = 0;
    let highSum = 0;
    for (const lead of activeLeads) {
      if (lead.budget <= 0) continue;
      const pred = conversionPredictionsMap.get(lead.id);
      const p = pred?.predictedProbability ?? allClosedBaseRate;
      lowSum += lead.budget * clamp(p - errMargin, 0.02, 0.98);
      highSum += lead.budget * clamp(p + errMargin, 0.02, 0.98);
    }

    experimentalPipelineBudgetForecast = {
      available: true,
      unavailableReason: null,
      isExperimentalEstimate: true,
      confirmedRevenueDisclaimer:
        'Experimental Estimated-Budget Pipeline Projection — calculated from lead.budget * statistical conversion probability. Not verified closed revenue and not tied to verified closing dates.',
      activePipelineBudgetTotal: Math.round(activePipelineBudgetTotal),
      leadsWithBudgetCount,
      expectedBudgetWeightedByConversion: Math.round(weightedSum),
      uncertaintyLowBudget: Math.round(lowSum),
      uncertaintyHighBudget: Math.round(highSum),
      horizonLabel: 'Current Open Pipeline (Unspecified Closing Horizon)',
      confidenceLabel: sufficiencyResult.level,
      supportingFactors: [
        `Weighted across ${leadsWithBudgetCount} active leads with estimated budgets totaling ${Math.round(
          activePipelineBudgetTotal
        ).toLocaleString('en-US')}.`,
        validation.mae !== null
          ? `Uncertainty band reflects out-of-time validation MAE (±${Math.round(
              validation.mae * 100
            )} probability pts).`
          : 'Uncertainty band uses conservative ±25 pt empirical interval (holdout validation unavailable).',
      ],
    };
  }

  const revenueForecast: RevenueForecastReport = {
    confirmedRevenueForecastSupported: false,
    confirmedRevenueStatus: 'Insufficient Data / Schema Limitation',
    missingSchemaFields: [
      'closedRevenue / actualContractValue (verified deal value)',
      'closedAt / actualCloseDate (authoritative closing timestamp)',
      'historical invoice or recognized revenue ledger',
    ],
    limitationExplanation:
      'Confirmed monthly/quarterly revenue forecasting is unavailable because Firestore lead records store estimated lead budgets only and lack verified closed deal amounts, closing dates, and billing records.',
    experimentalPipelineBudgetForecast,
  };

  // 7. D. Sales Demand & Trend Prediction
  const monthBuckets = new Map<
    string,
    { leadCount: number; wonCount: number; lostCount: number }
  >();
  for (const lead of accessibleLeads) {
    const ms = parseMs(lead.createdAt);
    if (ms === null) continue;
    const key = formatMonthKey(ms);
    const entry = monthBuckets.get(key) ?? { leadCount: 0, wonCount: 0, lostCount: 0 };
    entry.leadCount += 1;
    if (lead.status === 'Won') entry.wonCount += 1;
    if (lead.status === 'Lost') entry.lostCount += 1;
    monthBuckets.set(key, entry);
  }

  const sortedMonths = Array.from(monthBuckets.keys()).sort();
  const monthlyVolumeSeries = sortedMonths.map((month, idx) => {
    const cur = monthBuckets.get(month)!;
    let trailing3MoAvg: number | null = null;
    if (idx >= 2) {
      const avg =
        (monthBuckets.get(sortedMonths[idx - 2])!.leadCount +
          monthBuckets.get(sortedMonths[idx - 1])!.leadCount +
          cur.leadCount) /
        3;
      trailing3MoAvg = Number(avg.toFixed(1));
    }
    return {
      month,
      leadCount: cur.leadCount,
      wonCount: cur.wonCount,
      lostCount: cur.lostCount,
      trailing3MoAvg,
    };
  });

  let direction: DemandTrendDirection = 'insufficient_history';
  if (monthlyVolumeSeries.length >= 2) {
    const nM = monthlyVolumeSeries.length;
    const xMean = (nM - 1) / 2;
    const yMean =
      monthlyVolumeSeries.reduce((s, m) => s + m.leadCount, 0) / nM;
    let num = 0;
    let den = 0;
    for (let i = 0; i < nM; i += 1) {
      num += (i - xMean) * (monthlyVolumeSeries[i].leadCount - yMean);
      den += (i - xMean) ** 2;
    }
    const slope = den > 0 ? num / den : 0;
    const relativeSlope = yMean > 0 ? slope / yMean : 0;
    if (relativeSlope > 0.08) direction = 'increasing';
    else if (relativeSlope < -0.08) direction = 'decreasing';
    else direction = 'stable';
  }

  let nextMonthProjectedLeads: DemandTrendReport['nextMonthProjectedLeads'];
  if (monthlyVolumeSeries.length >= 3) {
    const nM = monthlyVolumeSeries.length;
    const xMean = (nM - 1) / 2;
    const yMean =
      monthlyVolumeSeries.reduce((s, m) => s + m.leadCount, 0) / nM;
    let num = 0;
    let den = 0;
    for (let i = 0; i < nM; i += 1) {
      num += (i - xMean) * (monthlyVolumeSeries[i].leadCount - yMean);
      den += (i - xMean) ** 2;
    }
    const slope = den > 0 ? num / den : 0;
    const intercept = yMean - slope * xMean;
    const linearPred = intercept + slope * nM;
    const lastTrailing =
      monthlyVolumeSeries[nM - 1].trailing3MoAvg ?? yMean;
    const expected = Math.max(0, Math.round(0.5 * linearPred + 0.5 * lastTrailing));

    const residuals = monthlyVolumeSeries.map((pt, idx) =>
      Math.abs(pt.leadCount - (intercept + slope * idx))
    );
    const meanAbsErr = Math.max(
      1,
      Math.round(residuals.reduce((s, r) => s + r, 0) / residuals.length)
    );

    nextMonthProjectedLeads = {
      available: true,
      expected,
      low: Math.max(0, expected - meanAbsErr),
      high: expected + meanAbsErr,
      method: 'Blend of OLS Monthly Trend & 3-Month Trailing Average',
      unavailableReason: null,
    };
  } else {
    nextMonthProjectedLeads = {
      available: false,
      expected: null,
      low: null,
      high: null,
      method: 'Unavailable (< 3 calendar months of lead history)',
      unavailableReason: `Requires lead records across at least 3 distinct calendar months (${monthlyVolumeSeries.length} observed).`,
    };
  }

  // Source demand trends (split chronologically at midpoint of accessible leads)
  const leadsWithCreatedMs = accessibleLeads
    .map((l) => ({ lead: l, ms: parseMs(l.createdAt) ?? 0 }))
    .sort((a, b) => a.ms - b.ms);
  const midIdx = Math.floor(leadsWithCreatedMs.length / 2);

  const sourceTrends: SourceDemandTrend[] = ALL_SOURCES.map((src) => {
    const total = accessibleLeads.filter((l) => l.source === src).length;
    const earlier =
      leadsWithCreatedMs.length >= 4
        ? leadsWithCreatedMs.slice(0, midIdx).filter((x) => x.lead.source === src).length
        : 0;
    const recent =
      leadsWithCreatedMs.length >= 4
        ? leadsWithCreatedMs.slice(midIdx).filter((x) => x.lead.source === src).length
        : total;
    const changePercent =
      earlier > 0 ? Math.round(((recent - earlier) / earlier) * 100) : null;
    const srcClosed = allClosedSourceStats.get(src) ?? { won: 0, total: 0 };
    const historicalWinRatePercent =
      srcClosed.total > 0
        ? Math.round((srcClosed.won / srcClosed.total) * 100)
        : null;
    return {
      source: src,
      totalLeads: total,
      recentPeriodLeads: recent,
      earlierPeriodLeads: earlier,
      changePercent,
      historicalWinRatePercent,
      closedSampleSize: srcClosed.total,
    };
  }).sort((a, b) => b.totalLeads - a.totalLeads);

  const pipelineStageDistribution = ALL_STAGES.map((stage) => {
    const count = accessibleLeads.filter((l) => l.status === stage).length;
    const sharePercent =
      accessibleLeads.length > 0
        ? Math.round((count / accessibleLeads.length) * 100)
        : 0;
    return { stage, count, sharePercent };
  });

  // Workload distribution across reps
  const repActiveCounts = new Map<string, { active: number; overdue: number }>();
  for (const m of companyMembers) {
    if (hasCompanyScope || m.uid === input.viewerUid) {
      repActiveCounts.set(m.uid, { active: 0, overdue: 0 });
    }
  }
  for (const lead of activeLeads) {
    const uid = lead.assignedTo || '__unassigned__';
    const cur = repActiveCounts.get(uid) ?? { active: 0, overdue: 0 };
    cur.active += 1;
    const risk = riskPredictionsMap.get(lead.id);
    if (risk) cur.overdue += risk.overdueFollowUpCount;
    repActiveCounts.set(uid, cur);
  }

  const assignedRepEntries = Array.from(repActiveCounts.entries()).filter(
    ([uid]) => uid !== '__unassigned__'
  );
  const meanActivePerRep =
    assignedRepEntries.length > 0
      ? assignedRepEntries.reduce((s, [, v]) => s + v.active, 0) /
        assignedRepEntries.length
      : 0;

  const workloadTrends: WorkloadConcentrationMetric[] = Array.from(
    repActiveCounts.entries()
  )
    .map(([uid, counts]) => {
      const member = companyMembers.find((m) => m.uid === uid);
      const repName =
        uid === '__unassigned__'
          ? 'Unassigned Queue'
          : member?.fullName ?? 'Team Member';
      const share =
        activeLeads.length > 0
          ? Math.round((counts.active / activeLeads.length) * 100)
          : 0;
      let workloadStatus: WorkloadConcentrationMetric['workloadStatus'] = 'Balanced';
      if (
        activeLeads.length >= 4 &&
        meanActivePerRep > 0 &&
        counts.active >= Math.max(4, meanActivePerRep * 1.5)
      ) {
        workloadStatus = 'High Load';
      } else if (
        activeLeads.length >= 4 &&
        meanActivePerRep >= 2 &&
        counts.active <= meanActivePerRep * 0.4
      ) {
        workloadStatus = 'Underutilized';
      }
      return {
        repUid: uid,
        repName,
        activeLeadCount: counts.active,
        overdueFollowUpCount: counts.overdue,
        shareOfActiveLeadsPercent: share,
        workloadStatus,
      };
    })
    .filter((w) => w.activeLeadCount > 0 || companyMembers.length <= 8)
    .sort((a, b) => b.activeLeadCount - a.activeLeadCount);

  const trendObservations: string[] = [];
  if (monthlyVolumeSeries.length < 2) {
    trendObservations.push(
      `Observed leads fall within ${monthlyVolumeSeries.length} calendar month; multi-month seasonality and demand shifts cannot be established yet.`
    );
  } else {
    trendObservations.push(
      `Monthly lead capture spans ${monthlyVolumeSeries.length} calendar months (${monthlyVolumeSeries[0].month} through ${monthlyVolumeSeries[monthlyVolumeSeries.length - 1].month}) with an overall "${direction}" trajectory.`
    );
  }
  if (unassignedActiveCount > 0) {
    trendObservations.push(
      `${unassignedActiveCount} active lead${unassignedActiveCount === 1 ? ' is' : 's are'} unassigned, increasing early-stage leakage risk.`
    );
  }
  const overloadedReps = workloadTrends.filter((w) => w.workloadStatus === 'High Load');
  if (overloadedReps.length > 0) {
    trendObservations.push(
      `Workload concentration observed: ${overloadedReps
        .map((r) => `${r.repName} (${r.activeLeadCount} active)`)
        .join(', ')} carries significantly above-average active volume.`
    );
  }

  const demandConfidence: DataSufficiencyLevel =
    monthlyVolumeSeries.length >= 6 && accessibleLeads.length >= 40
      ? 'High Data Support'
      : monthlyVolumeSeries.length >= 3 && accessibleLeads.length >= 15
        ? 'Moderate Data Support'
        : monthlyVolumeSeries.length >= 2
          ? 'Low Data Support'
          : 'Insufficient Data';

  const demandTrends: DemandTrendReport = {
    direction,
    confidenceLabel: demandConfidence,
    dataPeriodUsed,
    monthlyVolumeSeries,
    nextMonthProjectedLeads,
    sourceTrends,
    pipelineStageDistribution,
    workloadTrends,
    trendObservations,
    nonCausationNotice:
      'Trend indicators summarize observed historical volumes, channel mix, and workload correlations only; correlation does not prove causation.',
  };

  return {
    generatedAt: referenceIso,
    companyId: input.companyId,
    scope,
    modelMetadata,
    conversionPredictionsMap,
    riskPredictionsMap,
    topConversionOpportunities,
    highestRiskLeads,
    revenueForecast,
    demandTrends,
  };
}
