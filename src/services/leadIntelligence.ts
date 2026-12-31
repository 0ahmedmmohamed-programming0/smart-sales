import type { ActivityEvent, FollowUp, Lead } from '../types/crm.ts';
import type {
  DashboardIntelligenceSummary,
  FollowUpHealth,
  LeadEvaluationInput,
  LeadIntelligence,
  LeadScoringConfig,
  LeadTemperature,
  NextBestAction,
  ScoreFactor,
} from '../types/intelligence.ts';

export const BUDGET_TIER_KEY: Record<number, string> = {
  20: 'leadDetail.budgetTier.enterprise',
  15: 'leadDetail.budgetTier.mid',
  10: 'leadDetail.budgetTier.standard',
  5: 'leadDetail.budgetTier.initial',
};

const SCORING_DISCLAIMER =
  'Rule-based prioritization score (0–100) derived from recorded CRM attributes and activity logs. Not a statistically validated conversion probability.';

export const DEFAULT_LEAD_SCORING_CONFIG: LeadScoringConfig = {
  stageWeights: {
    New: 10,
    Contacted: 14,
    Qualified: 22,
    Negotiation: 28,
    Won: 28,
    Lost: 0,
  },
  priorityWeights: {
    High: 12,
    Normal: 7,
    Low: 2,
  },
  sourceWeights: {
    'Product Trial': 12,
    'Partner Referral': 11,
    'Inbound Web': 10,
    LinkedIn: 7,
    Outbound: 5,
  },
  budgetTiers: [
    { min: 50000, points: 20, label: 'Enterprise budget ($50k+)' },
    { min: 20000, points: 15, label: 'Mid-market budget ($20k–$49k)' },
    { min: 5000, points: 10, label: 'Standard budget ($5k–$19k)' },
    { min: 1, points: 5, label: 'Initial budget indicated' },
  ],
  productSpecifiedPoints: 5,
  notesDocumentedPoints: 3,
  notesMinLength: 20,
  recencyTiers: [
    { maxDays: 3, points: 7, label: 'Contacted within 3 days' },
    { maxDays: 7, points: 5, label: 'Contacted within 7 days' },
    { maxDays: 14, points: 2, label: 'Contacted within 14 days' },
  ],
  activityDepthTiers: [
    { minCount: 3, points: 5, label: 'Strong engagement (3+ interactions)' },
    { minCount: 1, points: 3, label: 'Initial engagement (1–2 interactions)' },
  ],
  followUpHealthPoints: {
    onTrack: 8,
    dueSoon: 6,
    unscheduled: 0,
    overduePenalty: -10,
    severeOverduePenalty: -5,
    severeOverdueDays: 3,
  },
  stalenessThresholds: {
    uncontactedNewLeadDays: 5,
    uncontactedHighPriorityNewLeadDays: 3,
    staleActiveContactDays: 14,
    lateStageStaleDays: 7,
    unassignedGraceDays: 2,
    dueSoonDays: 2,
    highValueBudgetThreshold: 25000,
    managerInterventionOverdueDays: 3,
  },
  temperatureThresholds: {
    hotMinScore: 70,
    warmMinScore: 40,
  },
  lostLeadScoreCap: 25,
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseDateMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const normalized = value.length === 10 ? `${value}T00:00:00` : value;
  const ms = new Date(normalized).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateKeyStartMs(dateKey: string): number | null {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
}

function daysBetween(olderMs: number, newerMs: number): number {
  return Math.max(0, Math.floor((newerMs - olderMs) / MS_PER_DAY));
}

function isSubstantiveInteraction(activity: ActivityEvent): boolean {
  if (activity.type === 'call' || activity.type === 'meeting' || activity.type === 'follow_up') {
    return true;
  }
  if (activity.type === 'note') {
    const summary = activity.summary.trim();
    if (
      summary.startsWith('Lead created in stage ') ||
      summary.startsWith('Assigned lead to ') ||
      summary.startsWith('[Workflow')
    ) {
      return false;
    }
    return summary.length > 0;
  }
  return false;
}

export function computeFollowUpHealth(
  lead: Lead,
  leadFollowUps: FollowUp[],
  referenceDate: Date = new Date(),
  config: LeadScoringConfig = DEFAULT_LEAD_SCORING_CONFIG
): FollowUpHealth {
  const pending = leadFollowUps
    .filter((f) => !f.completed)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const completed = leadFollowUps.filter((f) => f.completed);

  if (lead.status === 'Won' || lead.status === 'Lost') {
    return {
      status: 'Closed',
      label: `Closed (${lead.status})`,
      i18nKey: 'leadDetail.h.closed',
      i18nParams: { status: lead.status },
      detailI18nKey: pending.length > 0 ? 'leadDetail.hd.closedOpen' : 'leadDetail.hd.closedMarked',
      detailI18nParams: pending.length > 0 ? { n: pending.length } : { status: lead.status },
      detail:
        pending.length > 0
          ? `${pending.length} open follow-up task(s) remain on a closed lead`
          : `Lead is marked ${lead.status}`,
      nextDueAt: pending[0]?.dueDate ?? lead.nextFollowUpAt,
      overdueDays: 0,
      pendingCount: pending.length,
      completedCount: completed.length,
    };
  }

  const todayKey = toLocalDateKey(referenceDate);
  const todayStartMs = parseDateKeyStartMs(todayKey)!;

  let effectiveDueKey: string | null = null;
  let effectiveDueLabel: string | null = null;

  if (pending.length > 0) {
    effectiveDueKey = pending[0].dueDate;
    effectiveDueLabel = pending[0].dueTime
      ? `${pending[0].dueDate} · ${pending[0].dueTime}`
      : pending[0].dueDate;
  } else if (lead.nextFollowUpAt && leadFollowUps.length === 0) {
    // Fallback to lead.nextFollowUpAt only when no followUp sub-records exist
    const nextMs = parseDateMs(lead.nextFollowUpAt);
    if (nextMs !== null) {
      effectiveDueKey = toLocalDateKey(new Date(nextMs));
      effectiveDueLabel = effectiveDueKey;
    }
  } else if (lead.nextFollowUpAt && completed.length > 0) {
    // If all follow-up records are completed, only use lead.nextFollowUpAt if it is strictly after the latest completed due date
    const nextMs = parseDateMs(lead.nextFollowUpAt);
    const latestCompletedMs = completed
      .map((f) => parseDateMs(f.dueAt) ?? parseDateKeyStartMs(f.dueDate) ?? 0)
      .reduce((max, val) => Math.max(max, val), 0);
    if (nextMs !== null && nextMs > latestCompletedMs + MS_PER_DAY) {
      effectiveDueKey = toLocalDateKey(new Date(nextMs));
      effectiveDueLabel = effectiveDueKey;
    }
  }

  if (!effectiveDueKey) {
    return {
      status: 'Unscheduled',
      label: 'No Follow-up',
      i18nKey: 'leadDetail.h.none',
      detailI18nKey: completed.length > 0 ? 'leadDetail.hd.allDone' : 'leadDetail.hd.noneScheduled',
      detailI18nParams: { n: completed.length },
      detail:
        completed.length > 0
          ? `All ${completed.length} previous follow-up(s) completed; none scheduled next`
          : 'No follow-up task scheduled yet',
      nextDueAt: null,
      overdueDays: 0,
      pendingCount: 0,
      completedCount: completed.length,
    };
  }

  const dueStartMs = parseDateKeyStartMs(effectiveDueKey);
  if (dueStartMs === null) {
    return {
      status: 'Unscheduled',
      label: 'No Follow-up',
      i18nKey: 'leadDetail.h.none',
      detailI18nKey: 'leadDetail.hd.dateUnavailable',
      detail: 'Follow-up date unavailable',
      nextDueAt: null,
      overdueDays: 0,
      pendingCount: pending.length,
      completedCount: completed.length,
    };
  }

  const dayDiff = Math.round((dueStartMs - todayStartMs) / MS_PER_DAY);

  if (dayDiff < 0) {
    const overdueDays = Math.abs(dayDiff);
    return {
      status: 'Overdue',
      label: `Overdue ${overdueDays}d`,
      i18nKey: 'leadDetail.h.overdue',
      i18nParams: { d: overdueDays },
      detailI18nKey: 'leadDetail.hd.overdue',
      detailI18nParams: { due: effectiveDueLabel ?? '', d: overdueDays },
      detail: `Scheduled follow-up (${effectiveDueLabel}) is ${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue`,
      nextDueAt: effectiveDueKey,
      overdueDays,
      pendingCount: pending.length > 0 ? pending.length : 1,
      completedCount: completed.length,
    };
  }

  if (dayDiff === 0) {
    return {
      status: 'Due Soon',
      label: 'Due Today',
      i18nKey: 'leadDetail.h.today',
      detailI18nKey: 'leadDetail.hd.today',
      detailI18nParams: { due: effectiveDueLabel ?? '' },
      detail: `Follow-up scheduled for today (${effectiveDueLabel})`,
      nextDueAt: effectiveDueKey,
      overdueDays: 0,
      pendingCount: pending.length > 0 ? pending.length : 1,
      completedCount: completed.length,
    };
  }

  if (dayDiff <= config.stalenessThresholds.dueSoonDays) {
    return {
      status: 'Due Soon',
      label: `Due in ${dayDiff}d`,
      i18nKey: 'leadDetail.h.dueIn',
      i18nParams: { d: dayDiff },
      detailI18nKey: 'leadDetail.hd.dueIn',
      detailI18nParams: { d: dayDiff, due: effectiveDueLabel ?? '' },
      detail: `Follow-up scheduled in ${dayDiff} day${dayDiff === 1 ? '' : 's'} (${effectiveDueLabel})`,
      nextDueAt: effectiveDueKey,
      overdueDays: 0,
      pendingCount: pending.length > 0 ? pending.length : 1,
      completedCount: completed.length,
    };
  }

  return {
    status: 'On Track',
    label: 'On Track',
    i18nKey: 'leadDetail.h.onTrack',
    detailI18nKey: 'leadDetail.hd.onTrack',
    detailI18nParams: { due: effectiveDueLabel ?? '', d: dayDiff },
    detail: `Next follow-up scheduled for ${effectiveDueLabel} (${dayDiff}d away)`,
    nextDueAt: effectiveDueKey,
    overdueDays: 0,
    pendingCount: pending.length > 0 ? pending.length : 1,
    completedCount: completed.length,
  };
}

export function determineNextBestAction(params: {
  lead: Lead;
  followUpHealth: FollowUpHealth;
  substantiveActivitiesCount: number;
  daysSinceLastContact: number | null;
  config?: LeadScoringConfig;
}): NextBestAction {
  const {
    lead,
    followUpHealth,
    substantiveActivitiesCount,
    daysSinceLastContact,
    config = DEFAULT_LEAD_SCORING_CONFIG,
  } = params;

  if (lead.status === 'Won') {
    return {
      action: 'No active sales action required',
      reason: 'Lead is marked Won. Keep record for onboarding handoff and revenue reporting.',
      i18nKey: 'nba.won',
      priority: 'None',
      actionType: null,
      actionLabel: null,
    };
  }

  if (lead.status === 'Lost') {
    return {
      action: 'No active sales action required',
      reason: 'Lead is marked Lost. Avoid outreach unless the prospect initiates re-engagement.',
      i18nKey: 'nba.lost',
      priority: 'None',
      actionType: null,
      actionLabel: null,
    };
  }

  if (!lead.assignedTo) {
    return {
      action: 'Assign a sales representative',
      reason: 'Lead has no assigned owner yet, increasing response delay risk.',
      i18nKey: 'nba.unassigned',
      priority: 'High',
      actionType: 'assign_rep',
      actionLabel: 'Assign Rep',
    };
  }

  if (followUpHealth.status === 'Overdue') {
    return {
      action: 'Follow up immediately',
      reason: `Scheduled follow-up is overdue by ${followUpHealth.overdueDays} day${followUpHealth.overdueDays === 1 ? '' : 's'}.`,
      i18nKey: 'nba.overdue',
      i18nParams: { days: followUpHealth.overdueDays },
      priority: 'Critical',
      actionType: 'log_call',
      actionLabel: 'Log Call',
    };
  }

  const neverContacted =
    daysSinceLastContact === null && substantiveActivitiesCount === 0;

  if (lead.status === 'New' && neverContacted) {
    const isUrgent =
      lead.priority === 'High' ||
      lead.budget >= config.stalenessThresholds.highValueBudgetThreshold;
    return {
      action: 'Call lead for initial discovery',
      reason: 'New lead has no recorded contact or outreach activity yet.',
      i18nKey: 'nba.noActivity',
      priority: isUrgent ? 'Critical' : 'High',
      actionType: 'log_call',
      actionLabel: 'Log Call',
    };
  }

  if (lead.status === 'Negotiation') {
    if (followUpHealth.status === 'Unscheduled') {
      return {
        action: 'Schedule closing meeting or proposal review',
        reason: 'Lead is in Negotiation stage without a scheduled follow-up.',
      i18nKey: 'nba.negotiationNoFollowUp',
        priority: 'Critical',
        actionType: 'schedule_follow_up',
        actionLabel: 'Schedule Follow-up',
      };
    }
    if (daysSinceLastContact !== null && daysSinceLastContact >= 5) {
      return {
        action: 'Log proposal check-in or stakeholder meeting',
        reason: `Negotiation deal has had no logged touchpoint in ${daysSinceLastContact} days.`,
      i18nKey: 'nba.negotiationStale',
      i18nParams: { days: daysSinceLastContact },
        priority: 'High',
        actionType: 'log_meeting',
        actionLabel: 'Log Meeting',
      };
    }
    return {
      action: 'Send proposal update or advance closing terms',
      reason: 'Negotiation stage is active with a scheduled follow-up on track.',
      i18nKey: 'nba.negotiationOnTrack',
      priority: 'Medium',
      actionType: 'log_meeting',
      actionLabel: 'Log Meeting',
    };
  }

  if (followUpHealth.status === 'Unscheduled') {
    return {
      action:
        lead.status === 'Qualified'
          ? 'Create a follow-up for demo or proposal'
          : 'Create a follow-up task',
      reason: `Lead is in ${lead.status} stage with no upcoming follow-up scheduled.`,
      i18nKey: 'nba.statusNoFollowUp',
      i18nParams: { stage: lead.status },
      priority: lead.status === 'Qualified' || lead.priority === 'High' ? 'High' : 'Medium',
      actionType: 'schedule_follow_up',
      actionLabel: 'Schedule Follow-up',
    };
  }

  if (
    daysSinceLastContact !== null &&
    daysSinceLastContact > config.stalenessThresholds.lateStageStaleDays
  ) {
    return {
      action: 'Follow up to re-engage prospect',
      reason: `Last logged contact was ${daysSinceLastContact} days ago in ${lead.status} stage.`,
      i18nKey: 'nba.staleContact',
      i18nParams: { days: daysSinceLastContact, stage: lead.status },
      priority: 'High',
      actionType: 'log_call',
      actionLabel: 'Log Call',
    };
  }

  if (lead.budget <= 0 || lead.notes.trim().length === 0) {
    return {
      action: 'Complete budget and qualification notes',
      reason: 'Missing budget or qualification notes limits accurate deal prioritization.',
      i18nKey: 'nba.missingBudget',
      priority: 'Low',
      actionType: 'edit_lead',
      actionLabel: 'Edit Lead',
    };
  }

  return {
    action: 'Prepare for scheduled follow-up',
    reason: followUpHealth.detail,
    priority: 'Low',
    actionType: 'open_details',
    actionLabel: 'Inspect Lead',
  };
}

export function evaluateLeadIntelligence(
  input: LeadEvaluationInput,
  config: LeadScoringConfig = DEFAULT_LEAD_SCORING_CONFIG
): LeadIntelligence {
  const { lead, activities, followUps, referenceDate = new Date() } = input;
  const nowMs = referenceDate.getTime();

  const leadActivities = activities.filter((a) => a.leadId === lead.id);
  const substantiveActivities = leadActivities.filter(isSubstantiveInteraction);
  const leadFollowUps = followUps.filter((f) => f.leadId === lead.id);

  const followUpHealth = computeFollowUpHealth(
    lead,
    leadFollowUps,
    referenceDate,
    config
  );

  const createdMs = parseDateMs(lead.createdAt) ?? nowMs;
  const updatedMs = parseDateMs(lead.updatedAt) ?? createdMs;
  const ageDays = daysBetween(createdMs, nowMs);

  // Determine most recent contact timestamp from lead.lastContactAt or substantive activities
  const lastContactMsFromLead = parseDateMs(lead.lastContactAt);
  const latestActivityMs = substantiveActivities.reduce<number | null>((latest, act) => {
    const ms = parseDateMs(act.createdAt);
    if (ms === null) return latest;
    return latest === null ? ms : Math.max(latest, ms);
  }, null);

  const effectiveLastContactMs =
    lastContactMsFromLead !== null && latestActivityMs !== null
      ? Math.max(lastContactMsFromLead, latestActivityMs)
      : lastContactMsFromLead ?? latestActivityMs;

  const daysSinceLastContact =
    effectiveLastContactMs !== null ? daysBetween(effectiveLastContactMs, nowMs) : null;
  const daysSinceUpdate = daysBetween(updatedMs, nowMs);

  const factors: ScoreFactor[] = [];
  let rawScore = 0;

  // 1. Pipeline Stage (max 28)
  const stagePoints = config.stageWeights[lead.status] ?? 0;
  rawScore += stagePoints;
  factors.push({
    id: 'stage',
    label: `Stage: ${lead.status}`,
    i18nKey: 'leadDetail.f.stage',
    i18nParams: { status: lead.status },
    detailI18nKey: lead.status === 'Lost' ? 'leadDetail.fd.stageLost' : 'leadDetail.fd.stagePts',
    detailI18nParams: { points: stagePoints, max: 28 },
    detail:
      lead.status === 'Lost'
        ? 'Closed-lost stage receives 0 stage points'
        : `Pipeline stage contributes ${stagePoints} of 28 points`,
    points: stagePoints,
    maxPoints: 28,
    impact: stagePoints >= 20 ? 'positive' : stagePoints > 0 ? 'neutral' : 'negative',
  });

  // 2. Budget (max 20)
  const numericBudget = Math.max(0, Number(lead.budget) || 0);
  const matchedBudgetTier = config.budgetTiers.find((t) => numericBudget >= t.min);
  const budgetPoints = matchedBudgetTier ? matchedBudgetTier.points : 0;
  rawScore += budgetPoints;
  factors.push({
    id: 'budget',
    label: numericBudget > 0 ? `Budget: ${numericBudget.toLocaleString('en-US')}` : 'Budget: Not set',
    i18nKey: numericBudget > 0 ? 'leadDetail.f.budget' : 'leadDetail.f.budgetUnset',
    i18nParams: { amount: numericBudget.toLocaleString('en-US') },
    detailI18nKey: matchedBudgetTier ? BUDGET_TIER_KEY[matchedBudgetTier.points] : 'leadDetail.fd.budgetNone',
    detail: matchedBudgetTier
      ? matchedBudgetTier.label
      : 'No deal budget recorded yet',
    points: budgetPoints,
    maxPoints: 20,
    impact: budgetPoints >= 15 ? 'positive' : budgetPoints > 0 ? 'neutral' : 'neutral',
  });

  // 3. Priority (max 12)
  const priorityPoints = config.priorityWeights[lead.priority] ?? 0;
  rawScore += priorityPoints;
  factors.push({
    id: 'priority',
    label: `Priority: ${lead.priority}`,
    i18nKey: 'leadDetail.f.priority',
    i18nParams: { priority: lead.priority },
    detailI18nKey: 'leadDetail.fd.priorityPts',
    detailI18nParams: { points: priorityPoints, max: 12 },
    detail: `Lead priority level contributes ${priorityPoints} of 12 points`,
    points: priorityPoints,
    maxPoints: 12,
    impact: lead.priority === 'High' ? 'positive' : 'neutral',
  });

  // 4. Source (max 12)
  const sourcePoints = config.sourceWeights[lead.source] ?? 5;
  rawScore += sourcePoints;
  factors.push({
    id: 'source',
    label: `Source: ${lead.source}`,
    i18nKey: 'leadDetail.f.source',
    i18nParams: { source: lead.source },
    detailI18nKey: 'leadDetail.fd.sourcePts',
    detailI18nParams: { points: sourcePoints, max: 12 },
    detail: `Origin channel weight contributes ${sourcePoints} of 12 points`,
    points: sourcePoints,
    maxPoints: 12,
    impact: sourcePoints >= 10 ? 'positive' : 'neutral',
  });

  // 5. Product & Qualification Notes (max 8)
  const hasProduct = lead.interestedProduct.trim().length > 0;
  const hasNotes = lead.notes.trim().length >= config.notesMinLength;
  const fitPoints =
    (hasProduct ? config.productSpecifiedPoints : 0) +
    (hasNotes ? config.notesDocumentedPoints : 0);
  rawScore += fitPoints;
  factors.push({
    id: 'qualification',
    label: 'Product & Qualification Context',
    i18nKey: 'leadDetail.f.qualification',
    detailI18nKey:
      hasProduct && hasNotes
        ? 'leadDetail.fd.qualBoth'
        : hasProduct
          ? 'leadDetail.fd.qualProduct'
          : hasNotes
            ? 'leadDetail.fd.qualNotes'
            : 'leadDetail.fd.qualNone',
    detailI18nParams: { product: lead.interestedProduct.trim() },
    detail:
      hasProduct && hasNotes
        ? `Interested product (${lead.interestedProduct.trim()}) and qualification notes recorded`
        : hasProduct
          ? `Product (${lead.interestedProduct.trim()}) set; detailed qualification notes missing`
          : hasNotes
            ? 'Qualification notes recorded; interested product not specified'
            : 'Interested product and qualification notes not recorded yet',
    points: fitPoints,
    maxPoints: 8,
    impact: fitPoints >= 5 ? 'positive' : 'neutral',
  });

  // 6. Recency & Interaction Depth (max 12)
  let recencyPoints = 0;
  let recencyDetail = 'No customer contact recorded yet';
  if (daysSinceLastContact !== null) {
    const tier = config.recencyTiers.find((t) => daysSinceLastContact <= t.maxDays);
    if (tier) {
      recencyPoints = tier.points;
      recencyDetail = `${tier.label} (${daysSinceLastContact}d ago)`;
    } else {
      recencyDetail = `Last contact was ${daysSinceLastContact} days ago`;
    }
  }
  const activityTier = config.activityDepthTiers.find(
    (t) => substantiveActivities.length >= t.minCount
  );
  const activityPoints = activityTier ? activityTier.points : 0;
  const engagementPoints = recencyPoints + activityPoints;
  rawScore += engagementPoints;
  factors.push({
    id: 'engagement',
    label: 'Engagement & Contact Recency',
    i18nKey: 'leadDetail.f.engagement',
    detailI18nKey: daysSinceLastContact === null ? 'leadDetail.fd.engNone' : 'leadDetail.fd.engOld',
    detailI18nParams: { days: daysSinceLastContact ?? 0 },
    detailExtraI18nKey: 'leadDetail.fd.count',
    detailExtraI18nParams: { count: substantiveActivities.length },
    detail: `${recencyDetail}; ${substantiveActivities.length} logged interaction${substantiveActivities.length === 1 ? '' : 's'}`,
    points: engagementPoints,
    maxPoints: 12,
    impact:
      engagementPoints >= 8
        ? 'positive'
        : engagementPoints === 0 && lead.status !== 'New' && lead.status !== 'Lost'
          ? 'negative'
          : 'neutral',
  });

  // 7. Follow-up Health (max 8 or penalty)
  const isClosed = lead.status === 'Won' || lead.status === 'Lost';
  let followUpPoints = 0;
  let followUpImpact: ScoreFactor['impact'] = 'neutral';

  if (lead.status === 'Won') {
    followUpPoints = config.followUpHealthPoints.onTrack;
    followUpImpact = 'positive';
  } else if (lead.status === 'Lost') {
    followUpPoints = 0;
    followUpImpact = 'neutral';
  } else if (followUpHealth.status === 'On Track') {
    followUpPoints = config.followUpHealthPoints.onTrack;
    followUpImpact = 'positive';
  } else if (followUpHealth.status === 'Due Soon') {
    followUpPoints = config.followUpHealthPoints.dueSoon;
    followUpImpact = 'positive';
  } else if (followUpHealth.status === 'Overdue') {
    followUpPoints =
      config.followUpHealthPoints.overduePenalty +
      (followUpHealth.overdueDays >= config.followUpHealthPoints.severeOverdueDays
        ? config.followUpHealthPoints.severeOverduePenalty
        : 0);
    followUpImpact = 'negative';
  } else {
    followUpPoints = config.followUpHealthPoints.unscheduled;
    followUpImpact = 'neutral';
  }

  rawScore += followUpPoints;
  factors.push({
    id: 'follow-up',
    label: `Follow-up Health: ${followUpHealth.label}`,
    detail: followUpHealth.detail,
    points: followUpPoints,
    maxPoints: 8,
    impact: followUpImpact,
  });

  // 8. Risk & Staleness Evaluation (active leads only)
  const riskReasons: string[] = [];
  let stalenessPenalty = 0;

  if (!isClosed) {
    if (followUpHealth.status === 'Overdue') {
      riskReasons.push(
        `Follow-up overdue by ${followUpHealth.overdueDays} day${followUpHealth.overdueDays === 1 ? '' : 's'}`
      );
    }

    if (!lead.assignedTo && (ageDays >= config.stalenessThresholds.unassignedGraceDays || lead.priority === 'High')) {
      riskReasons.push('Active lead has no assigned sales representative');
      stalenessPenalty -= 4;
    }

    const uncontactedThreshold =
      lead.priority === 'High'
        ? config.stalenessThresholds.uncontactedHighPriorityNewLeadDays
        : config.stalenessThresholds.uncontactedNewLeadDays;

    if (
      lead.status === 'New' &&
      daysSinceLastContact === null &&
      ageDays >= uncontactedThreshold
    ) {
      riskReasons.push(`New lead uncontacted for ${ageDays} days`);
      stalenessPenalty -= 6;
    }

    if (
      (lead.status === 'Qualified' || lead.status === 'Negotiation') &&
      ((daysSinceLastContact !== null &&
        daysSinceLastContact >= config.stalenessThresholds.lateStageStaleDays) ||
        (daysSinceLastContact === null &&
          ageDays >= config.stalenessThresholds.lateStageStaleDays &&
          daysSinceUpdate >= config.stalenessThresholds.lateStageStaleDays))
    ) {
      const staleDays = daysSinceLastContact ?? ageDays;
      riskReasons.push(
        `${lead.status} stage lead has no recent contact for ${staleDays} days`
      );
      stalenessPenalty -= 8;
    } else if (
      daysSinceLastContact !== null &&
      daysSinceLastContact >= config.stalenessThresholds.staleActiveContactDays
    ) {
      riskReasons.push(`No contact logged in ${daysSinceLastContact} days`);
      stalenessPenalty -= 8;
    }

    if (
      lead.status === 'Negotiation' &&
      followUpHealth.status === 'Unscheduled' &&
      (daysSinceLastContact === null || daysSinceLastContact >= 3)
    ) {
      riskReasons.push('Negotiation deal has no scheduled next follow-up');
      stalenessPenalty -= 5;
    }

    const RISK_FIXED: Record<string, string> = {
    'Active lead has no assigned sales representative': 'leadDetail.mom.unassigned',
    'Negotiation deal has no scheduled next follow-up': 'leadDetail.mom.negotiationNoFollowUp',
  };
  const riskReasonItems: { i18nKey: string; i18nParams?: Record<string, string | number> }[] = riskReasons
    .map((r): { i18nKey: string; i18nParams?: Record<string, string | number> } => {
      if (RISK_FIXED[r]) return { i18nKey: RISK_FIXED[r] };
      const m1 = /^Follow-up overdue by (\d+) days?$/.exec(r);
      if (m1) return { i18nKey: 'leadDetail.mom.overdue', i18nParams: { d: Number(m1[1]) } };
      const m2 = /^New lead uncontacted for (\d+) days$/.exec(r);
      if (m2) return { i18nKey: 'leadDetail.mom.uncontacted', i18nParams: { d: Number(m2[1]) } };
      const m3 = /^(.+) stage lead has no recent contact for (\d+) days$/.exec(r);
      if (m3) return { i18nKey: 'leadDetail.mom.noRecent', i18nParams: { stage: m3[1], d: Number(m3[2]) } };
      const m4 = /^No contact logged in (\d+) days$/.exec(r);
      if (m4) return { i18nKey: 'leadDetail.mom.noContact', i18nParams: { d: Number(m4[1]) } };
      return { i18nKey: '' };
    })
    .filter((x) => x.i18nKey);

  if (stalenessPenalty < 0) {
      rawScore += stalenessPenalty;
      factors.push({
        id: 'staleness',
        label: 'Pipeline Momentum Risk',
        i18nKey: 'leadDetail.f.momentum',
        detailItemsI18n: riskReasonItems,
        detail: riskReasons.join(' · '),
        points: stalenessPenalty,
        maxPoints: 0,
        impact: 'negative',
      });
    }
  }

  let finalScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  if (lead.status === 'Lost') {
    finalScore = Math.min(finalScore, config.lostLeadScoreCap);
    factors.push({
      id: 'lost-cap',
      label: 'Closed-Lost Normalization',
      detail: `Score capped at ${config.lostLeadScoreCap} because lead is marked Lost`,
      points: 0,
      maxPoints: 0,
      impact: 'neutral',
    });
  }

  // Classification into the 4 canonical categories
  let temperature: LeadTemperature;
  if (lead.status === 'Lost') {
    temperature = 'Cold Lead';
  } else if (lead.status === 'Won') {
    temperature =
      finalScore >= config.temperatureThresholds.hotMinScore ? 'Hot Lead' : 'Warm Lead';
  } else if (riskReasons.length > 0) {
    temperature = 'At Risk';
  } else if (finalScore >= config.temperatureThresholds.hotMinScore) {
    temperature = 'Hot Lead';
  } else if (finalScore >= config.temperatureThresholds.warmMinScore) {
    temperature = 'Warm Lead';
  } else {
    temperature = 'Cold Lead';
  }

  const temperatureI18nKey =
    temperature === 'At Risk'
      ? 'leadDetail.temp.atRisk'
      : temperature === 'Hot Lead'
        ? 'leadDetail.temp.hot'
        : temperature === 'Warm Lead'
          ? 'leadDetail.temp.warm'
          : 'leadDetail.temp.cold';

  const nextBestAction = determineNextBestAction({
    lead,
    followUpHealth,
    substantiveActivitiesCount: substantiveActivities.length,
    daysSinceLastContact,
    config,
  });

  // Manager intervention flags (strictly real-data conditions on active leads)
  const interventionReasons: string[] = [];
  const interventionReasonItems: { i18nKey: string; i18nParams?: Record<string, string | number> }[] = [];
  if (!isClosed) {
    if (!lead.assignedTo) {
      interventionReasons.push('Unassigned lead requires owner assignment');
      interventionReasonItems.push({ i18nKey: 'leadDetail.int.unassigned' });
    }
    if (
      followUpHealth.status === 'Overdue' &&
      followUpHealth.overdueDays >= config.stalenessThresholds.managerInterventionOverdueDays
    ) {
      interventionReasons.push(
        `Follow-up overdue by ${followUpHealth.overdueDays} days`
      );
      interventionReasonItems.push({
        i18nKey: 'leadDetail.int.overdue',
        i18nParams: { d: followUpHealth.overdueDays },
      });
    }
    if (
      temperature === 'At Risk' &&
      (lead.priority === 'High' ||
        numericBudget >= config.stalenessThresholds.highValueBudgetThreshold)
    ) {
      interventionReasons.push(
        lead.priority === 'High'
          ? 'High-priority opportunity is At Risk'
          : 'High-value opportunity is At Risk'
      );
      interventionReasonItems.push({
        i18nKey:
          lead.priority === 'High'
            ? 'leadDetail.int.highPriority'
            : 'leadDetail.int.highValue',
      });
    }
    if (
      lead.status === 'Negotiation' &&
      ((daysSinceLastContact !== null &&
        daysSinceLastContact >= config.stalenessThresholds.staleActiveContactDays) ||
        (daysSinceLastContact === null &&
          ageDays >= config.stalenessThresholds.staleActiveContactDays))
    ) {
      interventionReasons.push('Negotiation stage deal stalled 14+ days');
      interventionReasonItems.push({ i18nKey: 'leadDetail.int.negotiationStalled' });
    }
  }

  const priorityRankMap = {
    Critical: 4000,
    High: 3000,
    Medium: 2000,
    Low: 1000,
    None: 0,
  } as const;

  const tempBoost =
    temperature === 'At Risk'
      ? 500
      : temperature === 'Hot Lead'
        ? 350
        : temperature === 'Warm Lead'
          ? 150
          : 0;

  const salesPriorityRank = isClosed
    ? (lead.status === 'Won' ? 100 : 0) + finalScore
    : priorityRankMap[nextBestAction.priority] + tempBoost + finalScore;

  return {
    leadId: lead.id,
    score: finalScore,
    temperature,
    temperatureI18nKey,
    isClosed,
    scoringMethod: 'deterministic_rule_engine_v1',
    disclaimer: SCORING_DISCLAIMER,
    disclaimerI18nKey: 'leadDetail.disclaimer',
    factors,
    riskReasons,
    followUpHealth,
    nextBestAction,
    needsManagerIntervention: interventionReasons.length > 0,
    interventionReasons,
    interventionReasonItems,
    salesPriorityRank,
  };
}

export function evaluateLeadsMap(
  leads: Lead[],
  activities: ActivityEvent[],
  followUps: FollowUp[],
  referenceDate: Date = new Date(),
  config: LeadScoringConfig = DEFAULT_LEAD_SCORING_CONFIG
): Map<string, LeadIntelligence> {
  // Group activities & followUps by leadId once for O(L + A + F) performance
  const activitiesByLead = new Map<string, ActivityEvent[]>();
  for (const act of activities) {
    const arr = activitiesByLead.get(act.leadId);
    if (arr) arr.push(act);
    else activitiesByLead.set(act.leadId, [act]);
  }

  const followUpsByLead = new Map<string, FollowUp[]>();
  for (const fu of followUps) {
    const arr = followUpsByLead.get(fu.leadId);
    if (arr) arr.push(fu);
    else followUpsByLead.set(fu.leadId, [fu]);
  }

  const result = new Map<string, LeadIntelligence>();
  for (const lead of leads) {
    result.set(
      lead.id,
      evaluateLeadIntelligence(
        {
          lead,
          activities: activitiesByLead.get(lead.id) ?? [],
          followUps: followUpsByLead.get(lead.id) ?? [],
          referenceDate,
        },
        config
      )
    );
  }
  return result;
}

export function computeDashboardIntelligenceSummary(
  leads: Lead[],
  intelligenceMap: Map<string, LeadIntelligence>,
  followUps: FollowUp[],
  referenceDate: Date = new Date()
): DashboardIntelligenceSummary {
  let hotLeadsCount = 0;
  let warmLeadsCount = 0;
  let coldLeadsCount = 0;
  let atRiskLeadsCount = 0;
  let managerInterventionCount = 0;
  let evaluatedActiveLeadsCount = 0;
  let overdueFollowUpLeadsCount = 0;

  for (const lead of leads) {
    const intel = intelligenceMap.get(lead.id);
    if (!intel) continue;
    if (!intel.isClosed) {
      evaluatedActiveLeadsCount += 1;
      if (intel.temperature === 'Hot Lead') hotLeadsCount += 1;
      else if (intel.temperature === 'Warm Lead') warmLeadsCount += 1;
      else if (intel.temperature === 'Cold Lead') coldLeadsCount += 1;
      else if (intel.temperature === 'At Risk') atRiskLeadsCount += 1;

      if (intel.needsManagerIntervention) managerInterventionCount += 1;
      if (intel.followUpHealth.status === 'Overdue') overdueFollowUpLeadsCount += 1;
    }
  }

  // Count actual uncompleted overdue follow-up tasks from Firestore followUps
  const todayKey = toLocalDateKey(referenceDate);
  const taskOverdueCount = followUps.filter(
    (f) => !f.completed && Boolean(f.dueDate) && f.dueDate < todayKey
  ).length;

  // Include leads whose legacy nextFollowUpAt is overdue even if no followUp doc exists
  const overdueFollowUpsCount = Math.max(taskOverdueCount, overdueFollowUpLeadsCount);

  return {
    hotLeadsCount,
    warmLeadsCount,
    coldLeadsCount,
    atRiskLeadsCount,
    overdueFollowUpsCount,
    overdueFollowUpLeadsCount,
    managerInterventionCount,
    evaluatedActiveLeadsCount,
  };
}
