import type {
  ActivityEvent,
  FollowUp,
  Lead,
  LeadSource,
  LeadStatus,
  TeamMember,
  UserRole,
} from '../types/crm.ts';
import type { LeadIntelligence } from '../types/intelligence.ts';
import type {
  AnalyticsScope,
  LeadSourceIntelligence,
  LeadSourceMetric,
  ManagementInsight,
  MonthlyRevenueBudgetPoint,
  PerformanceEvaluationInput,
  PerformanceIntelligenceReport,
  PerformanceSummaryMetrics,
  PipelineBottleneck,
  PipelineIntelligence,
  PipelineStageMetric,
  RepPerformanceMetric,
  RevenueIntelligence,
  TrendDirection,
} from '../types/performanceIntelligence.ts';
import { canViewAllCompanyLeads } from './permissions.ts';

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

const ALL_STAGES: LeadStatus[] = [
  'New',
  'Contacted',
  'Qualified',
  'Negotiation',
  'Won',
  'Lost',
];

const ACTIVE_STAGES: LeadStatus[] = [
  'New',
  'Contacted',
  'Qualified',
  'Negotiation',
];

const ALL_SOURCES: LeadSource[] = [
  'Inbound Web',
  'LinkedIn',
  'Partner Referral',
  'Outbound',
  'Product Trial',
];

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTH_NAMES_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function monthLabelFor(index: number): string {
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  return (isRtl ? MONTH_NAMES_AR : MONTH_NAMES)[index] ?? '';
}

export const REVENUE_LIMITATION_SUMMARY =
  'Lead records store estimated lead budgets only—no verified closed deal amount or closing date fields exist in Firestore. Budget figures represent estimated lead budgets, not confirmed closed revenue.';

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

function isSubstantiveActivity(activity: ActivityEvent): boolean {
  if (
    activity.type === 'call' ||
    activity.type === 'meeting' ||
    activity.type === 'follow_up'
  ) {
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

function emptyStatusCounts(): Record<LeadStatus, number> {
  return {
    New: 0,
    Contacted: 0,
    Qualified: 0,
    Negotiation: 0,
    Won: 0,
    Lost: 0,
  };
}

function computeAvgHoursToFirstContact(
  leads: Lead[],
  activitiesByLead: Map<string, ActivityEvent[]>
): { avgHours: number | null; sampleSize: number } {
  let totalHours = 0;
  let sampleSize = 0;

  for (const lead of leads) {
    const createdMs = parseDateMs(lead.createdAt);
    if (createdMs === null) continue;

    const leadActs = activitiesByLead.get(lead.id) ?? [];
    let earliestContactMs: number | null = null;

    for (const act of leadActs) {
      if (!isSubstantiveActivity(act)) continue;
      const actMs = parseDateMs(act.createdAt);
      if (actMs !== null && actMs >= createdMs) {
        earliestContactMs =
          earliestContactMs === null ? actMs : Math.min(earliestContactMs, actMs);
      }
    }

    if (earliestContactMs === null && lead.lastContactAt) {
      const lastMs = parseDateMs(lead.lastContactAt);
      if (lastMs !== null && lastMs >= createdMs) {
        earliestContactMs = lastMs;
      }
    }

    if (earliestContactMs !== null) {
      totalHours += Math.max(0, (earliestContactMs - createdMs) / MS_PER_HOUR);
      sampleSize += 1;
    }
  }

  if (sampleSize === 0) {
    return { avgHours: null, sampleSize: 0 };
  }

  return {
    avgHours: Math.round((totalHours / sampleSize) * 10) / 10,
    sampleSize,
  };
}

function computeRepWindowTrend(
  repLeads: Lead[],
  referenceDate: Date
): {
  trendDirection: TrendDirection;
  trendDetail: string;
  recentPeriodWinRate: number | null;
  previousPeriodWinRate: number | null;
} {
  const refMs = referenceDate.getTime();
  const recentStartMs = refMs - 30 * MS_PER_DAY;
  const previousStartMs = refMs - 60 * MS_PER_DAY;

  const recentLeads = repLeads.filter((l) => {
    const ms = parseDateMs(l.createdAt);
    return ms !== null && ms >= recentStartMs && ms <= refMs;
  });

  const previousLeads = repLeads.filter((l) => {
    const ms = parseDateMs(l.createdAt);
    return ms !== null && ms >= previousStartMs && ms < recentStartMs;
  });

  const recentRate =
    recentLeads.length > 0
      ? Math.round(
          (recentLeads.filter((l) => l.status === 'Won').length /
            recentLeads.length) *
            100
        )
      : null;

  const previousRate =
    previousLeads.length > 0
      ? Math.round(
          (previousLeads.filter((l) => l.status === 'Won').length /
            previousLeads.length) *
            100
        )
      : null;

  if (recentLeads.length < 2 || previousLeads.length < 2) {
    return {
      trendDirection: 'insufficient_data',
      trendDetail: 'Requires 2+ leads in both current and prior 30-day windows',
      recentPeriodWinRate: recentRate,
      previousPeriodWinRate: previousRate,
    };
  }

  const delta = (recentRate ?? 0) - (previousRate ?? 0);
  if (delta >= 5) {
    return {
      trendDirection: 'improving',
      trendDetail: `Conversion rose from ${previousRate}% to ${recentRate}% (30d vs prior 30d)`,
      recentPeriodWinRate: recentRate,
      previousPeriodWinRate: previousRate,
    };
  }
  if (delta <= -5) {
    return {
      trendDirection: 'declining',
      trendDetail: `Conversion dipped from ${previousRate}% to ${recentRate}% (30d vs prior 30d)`,
      recentPeriodWinRate: recentRate,
      previousPeriodWinRate: previousRate,
    };
  }
  return {
    trendDirection: 'stable',
    trendDetail: `Conversion steady at ${recentRate}% vs ${previousRate}% prior 30d`,
    recentPeriodWinRate: recentRate,
    previousPeriodWinRate: previousRate,
  };
}

export function computeTeamPerformance(params: {
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  referenceDate: Date;
}): RepPerformanceMetric[] {
  const { leads, activities, followUps, teamMembers, referenceDate } = params;
  const todayKey = toLocalDateKey(referenceDate);

  const activitiesByLead = new Map<string, ActivityEvent[]>();
  for (const act of activities) {
    const arr = activitiesByLead.get(act.leadId);
    if (arr) arr.push(act);
    else activitiesByLead.set(act.leadId, [act]);
  }

  return teamMembers.map((member) => {
    const repLeads = leads.filter((l) => l.assignedTo === member.uid);
    const leadsByStatus = emptyStatusCounts();
    let estimatedWonBudget = 0;
    let estimatedPipelineBudget = 0;

    for (const lead of repLeads) {
      leadsByStatus[lead.status] = (leadsByStatus[lead.status] ?? 0) + 1;
      if (lead.status === 'Won') {
        estimatedWonBudget += Math.max(0, Number(lead.budget) || 0);
      } else if (lead.status !== 'Lost') {
        estimatedPipelineBudget += Math.max(0, Number(lead.budget) || 0);
      }
    }

    const wonLeads = leadsByStatus.Won;
    const lostLeads = leadsByStatus.Lost;
    const activeLeads = repLeads.length - wonLeads - lostLeads;

    const completedActivities = activities.filter(
      (a) => a.createdBy === member.uid && isSubstantiveActivity(a)
    ).length;

    const repFollowUps = followUps.filter((f) => f.assignedTo === member.uid);
    const completedFollowUps = repFollowUps.filter((f) => f.completed).length;
    const overdueFollowUps = repFollowUps.filter(
      (f) => !f.completed && Boolean(f.dueDate) && f.dueDate < todayKey
    ).length;

    const followUpCompletionRate =
      repFollowUps.length > 0
        ? Math.round((completedFollowUps / repFollowUps.length) * 100)
        : null;

    const conversionRate =
      repLeads.length > 0
        ? Math.round((wonLeads / repLeads.length) * 100)
        : null;

    const contactTiming = computeAvgHoursToFirstContact(repLeads, activitiesByLead);
    const trend = computeRepWindowTrend(repLeads, referenceDate);

    return {
      uid: member.uid,
      fullName: member.fullName,
      role: member.role,
      region: member.region,
      avatarUrl: member.avatarUrl,
      initials: member.initials,
      totalAssignedLeads: repLeads.length,
      activeLeads,
      leadsByStatus,
      wonLeads,
      lostLeads,
      completedActivities,
      totalFollowUps: repFollowUps.length,
      completedFollowUps,
      overdueFollowUps,
      followUpCompletionRate,
      conversionRate,
      avgHoursToFirstContact: contactTiming.avgHours,
      firstContactSampleSize: contactTiming.sampleSize,
      estimatedWonBudget,
      estimatedPipelineBudget,
      profileQuota: Math.max(0, Number(member.quota) || 0),
      profileClosedRevenue: Math.max(0, Number(member.closedRevenue) || 0),
      trendDirection: trend.trendDirection,
      trendDetail: trend.trendDetail,
      recentPeriodWinRate: trend.recentPeriodWinRate,
      previousPeriodWinRate: trend.previousPeriodWinRate,
    };
  });
}

export function computePipelineIntelligence(params: {
  leads: Lead[];
  activities: ActivityEvent[];
  referenceDate: Date;
}): PipelineIntelligence {
  const { leads, activities, referenceDate } = params;
  const nowMs = referenceDate.getTime();

  const statusChangesByLead = new Map<string, ActivityEvent[]>();
  for (const act of activities) {
    if (act.type !== 'status_change') continue;
    const arr = statusChangesByLead.get(act.leadId);
    if (arr) arr.push(act);
    else statusChangesByLead.set(act.leadId, [act]);
  }

  const stageBuckets = new Map<
    LeadStatus,
    {
      count: number;
      estimatedBudget: number;
      stuckCount: number;
      stuckEvaluatedCount: number;
    }
  >();
  for (const stage of ALL_STAGES) {
    stageBuckets.set(stage, {
      count: 0,
      estimatedBudget: 0,
      stuckCount: 0,
      stuckEvaluatedCount: 0,
    });
  }

  let stuckLeadsTotal = 0;
  let stuckEvaluatedLeadsTotal = 0;

  for (const lead of leads) {
    const bucket = stageBuckets.get(lead.status)!;
    bucket.count += 1;
    bucket.estimatedBudget += Math.max(0, Number(lead.budget) || 0);

    if (lead.status !== 'Won' && lead.status !== 'Lost') {
      const leadChanges = (statusChangesByLead.get(lead.id) ?? [])
        .filter((a) => a.newStatus === lead.status)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      let stageEnteredMs: number | null = null;
      if (leadChanges.length > 0) {
        stageEnteredMs = parseDateMs(leadChanges[0].createdAt);
      } else if (lead.status === 'New') {
        stageEnteredMs = parseDateMs(lead.createdAt);
      }

      if (stageEnteredMs !== null) {
        bucket.stuckEvaluatedCount += 1;
        stuckEvaluatedLeadsTotal += 1;
        const daysInStage = Math.floor((nowMs - stageEnteredMs) / MS_PER_DAY);
        const stuckThreshold = lead.status === 'Negotiation' ? 7 : 14;
        if (daysInStage >= stuckThreshold) {
          bucket.stuckCount += 1;
          stuckLeadsTotal += 1;
        }
      }
    }
  }

  const totalLeads = leads.length;
  const stages: PipelineStageMetric[] = ALL_STAGES.map((stage) => {
    const b = stageBuckets.get(stage)!;
    return {
      stage,
      count: b.count,
      sharePercent: totalLeads > 0 ? Math.round((b.count / totalLeads) * 100) : 0,
      estimatedBudget: b.estimatedBudget,
      stuckCount: b.stuckCount,
      stuckEvaluatedCount: b.stuckEvaluatedCount,
    };
  });

  const wonLeads = stageBuckets.get('Won')!.count;
  const lostLeads = stageBuckets.get('Lost')!.count;
  const qualifiedLeads = stageBuckets.get('Qualified')!.count;
  const negotiationLeads = stageBuckets.get('Negotiation')!.count;
  const totalActiveLeads = totalLeads - wonLeads - lostLeads;

  let highestConcentrationStage: LeadStatus | null = null;
  let maxActiveCount = 0;
  for (const stage of ACTIVE_STAGES) {
    const count = stageBuckets.get(stage)!.count;
    if (count > maxActiveCount) {
      maxActiveCount = count;
      highestConcentrationStage = stage;
    }
  }

  const bottlenecks: PipelineBottleneck[] = [];
  for (const stage of ACTIVE_STAGES) {
    const b = stageBuckets.get(stage)!;
    if (b.count === 0) continue;

    const activeShare =
      totalActiveLeads > 0 ? Math.round((b.count / totalActiveLeads) * 100) : 0;

    if (b.stuckCount > 0) {
      const threshold = stage === 'Negotiation' ? 7 : 14;
      bottlenecks.push({
        stage,
        reason: `${b.stuckCount} of ${b.stuckEvaluatedCount} tracked ${stage} lead${b.stuckEvaluatedCount === 1 ? '' : 's'} stalled for ${threshold}+ days`,
        i18nKey: 'perf.bottleneckStuck',
        i18nParams: { stuck: b.stuckCount, evaluated: b.stuckEvaluatedCount, threshold },
        leadCount: b.count,
        stuckCount: b.stuckCount,
      });
    } else if (totalActiveLeads >= 3 && activeShare >= 45) {
      bottlenecks.push({
        stage,
        reason: `${activeShare}% of active pipeline (${b.count} of ${totalActiveLeads} leads) is concentrated in ${stage}`,
        i18nKey: 'perf.bottleneckConcentration',
        i18nParams: { share: activeShare, count: b.count, total: totalActiveLeads },
        leadCount: b.count,
        stuckCount: 0,
      });
    }
  }

  return {
    totalLeads,
    totalActiveLeads,
    qualifiedLeads,
    negotiationLeads,
    wonLeads,
    lostLeads,
    stages,
    stuckLeadsTotal,
    stuckEvaluatedLeadsTotal,
    hasSufficientStageHistory: stuckEvaluatedLeadsTotal > 0,
    highestConcentrationStage,
    bottlenecks,
  };
}

export function computeLeadSourceIntelligence(
  leads: Lead[]
): LeadSourceIntelligence {
  const sources: LeadSourceMetric[] = ALL_SOURCES.map((source) => {
    const rows = leads.filter((l) => l.source === source);
    const statusDistribution = emptyStatusCounts();
    let estimatedWonBudget = 0;
    let estimatedPipelineBudget = 0;

    for (const lead of rows) {
      statusDistribution[lead.status] = (statusDistribution[lead.status] ?? 0) + 1;
      const budget = Math.max(0, Number(lead.budget) || 0);
      if (lead.status === 'Won') {
        estimatedWonBudget += budget;
      } else if (lead.status !== 'Lost') {
        estimatedPipelineBudget += budget;
      }
    }

    const totalLeads = rows.length;
    const wonLeads = statusDistribution.Won;
    const lostLeads = statusDistribution.Lost;
    const activeLeads = totalLeads - wonLeads - lostLeads;
    const qualifiedLeads =
      statusDistribution.Qualified + statusDistribution.Negotiation + wonLeads;

    const conversionRate =
      totalLeads > 0 ? Math.round((wonLeads / totalLeads) * 100) : null;
    const qualificationRate =
      totalLeads > 0 ? Math.round((qualifiedLeads / totalLeads) * 100) : null;

    let qualityVerdict: LeadSourceMetric['qualityVerdict'];
    if (totalLeads < 2) {
      qualityVerdict = 'Insufficient Data';
    } else if (
      totalLeads >= 3 &&
      (conversionRate ?? 0) < 10 &&
      (qualificationRate ?? 0) < 40
    ) {
      qualityVerdict = 'High Volume / Low Conversion';
    } else if (
      (conversionRate ?? 0) >= 20 ||
      (wonLeads >= 1 && (qualificationRate ?? 0) >= 50)
    ) {
      qualityVerdict = 'Strong Performer';
    } else {
      qualityVerdict = 'Developing';
    }

    return {
      source,
      totalLeads,
      qualifiedLeads,
      wonLeads,
      lostLeads,
      activeLeads,
      conversionRate,
      qualificationRate,
      estimatedWonBudget,
      estimatedPipelineBudget,
      statusDistribution,
      qualityVerdict,
    };
  }).sort((a, b) => {
    if (b.wonLeads !== a.wonLeads) return b.wonLeads - a.wonLeads;
    return b.totalLeads - a.totalLeads;
  });

  const qualifyingForTop = sources.filter(
    (s) => s.totalLeads >= 2 && s.wonLeads >= 1
  );
  qualifyingForTop.sort(
    (a, b) => (b.conversionRate ?? 0) - (a.conversionRate ?? 0)
  );

  return {
    sources,
    topConvertingSource: qualifyingForTop[0]?.source ?? null,
    highVolumeLowConversionSources: sources
      .filter((s) => s.qualityVerdict === 'High Volume / Low Conversion')
      .map((s) => s.source),
  };
}

export function computeRevenueIntelligence(params: {
  leads: Lead[];
  teamMembers: TeamMember[];
  referenceDate: Date;
  monthsBack?: number;
}): RevenueIntelligence {
  const { leads, teamMembers, referenceDate, monthsBack = 8 } = params;

  let estimatedWonBudget = 0;
  let estimatedActivePipelineBudget = 0;
  let estimatedLostBudget = 0;
  let leadsWithBudgetCount = 0;
  let leadsMissingBudgetCount = 0;
  let wonCount = 0;
  let lostCount = 0;

  for (const lead of leads) {
    const budget = Math.max(0, Number(lead.budget) || 0);
    if (budget > 0) leadsWithBudgetCount += 1;
    else leadsMissingBudgetCount += 1;

    if (lead.status === 'Won') {
      wonCount += 1;
      estimatedWonBudget += budget;
    } else if (lead.status === 'Lost') {
      lostCount += 1;
      estimatedLostBudget += budget;
    } else {
      estimatedActivePipelineBudget += budget;
    }
  }

  const totalLeads = leads.length;
  const budgetCoveragePercent =
    totalLeads > 0 ? Math.round((leadsWithBudgetCount / totalLeads) * 100) : 0;

  const decidedCount = wonCount + lostCount;
  const decidedWinRate =
    decidedCount > 0 ? Math.round((wonCount / decidedCount) * 100) : null;
  const overallLeadToWonRate =
    totalLeads > 0 ? Math.round((wonCount / totalLeads) * 100) : null;

  const profileRecordedClosedRevenueTotal = teamMembers.reduce(
    (sum, m) => sum + Math.max(0, Number(m.closedRevenue) || 0),
    0
  );

  const buckets = new Map<string, MonthlyRevenueBudgetPoint>();
  for (let i = monthsBack - 1; i >= 0; i -= 1) {
    const d = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth() - i,
      1
    );
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    buckets.set(key, {
      monthKey: key,
      monthLabel: monthLabelFor(d.getMonth()),
      leadsCreated: 0,
      qualifiedLeads: 0,
      wonLeads: 0,
      lostLeads: 0,
      estimatedWonBudget: 0,
      estimatedPipelineBudgetCreated: 0,
      conversionRate: null,
    });
  }

  const distinctMonthsWithLeads = new Set<string>();
  for (const lead of leads) {
    const ms = parseDateMs(lead.createdAt);
    if (ms === null) continue;
    const dt = new Date(ms);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    distinctMonthsWithLeads.add(key);

    const bucket = buckets.get(key);
    if (!bucket) continue;

    const budget = Math.max(0, Number(lead.budget) || 0);
    bucket.leadsCreated += 1;
    bucket.estimatedPipelineBudgetCreated += budget;

    if (['Qualified', 'Negotiation', 'Won'].includes(lead.status)) {
      bucket.qualifiedLeads += 1;
    }
    if (lead.status === 'Won') {
      bucket.wonLeads += 1;
      bucket.estimatedWonBudget += budget;
    } else if (lead.status === 'Lost') {
      bucket.lostLeads += 1;
    }
  }

  const monthlyTrends = Array.from(buckets.values()).map((b) => ({
    ...b,
    conversionRate:
      b.leadsCreated > 0
        ? Math.round((b.wonLeads / b.leadsCreated) * 100)
        : null,
  }));

  const historicalMonthsCount = distinctMonthsWithLeads.size;

  return {
    hasActualDealValues: false,
    hasClosingDates: false,
    limitationSummary: REVENUE_LIMITATION_SUMMARY,
    estimatedWonBudget,
    estimatedActivePipelineBudget,
    estimatedLostBudget,
    leadsWithBudgetCount,
    leadsMissingBudgetCount,
    budgetCoveragePercent,
    profileRecordedClosedRevenueTotal,
    wonCount,
    lostCount,
    decidedWinRate,
    overallLeadToWonRate,
    hasHistoricalTrends: historicalMonthsCount >= 2,
    historicalMonthsCount,
    monthlyTrends,
  };
}

export function generateManagementInsights(params: {
  scope: AnalyticsScope;
  leads: Lead[];
  summary: PerformanceSummaryMetrics;
  teamPerformance: RepPerformanceMetric[];
  pipeline: PipelineIntelligence;
  leadSources: LeadSourceIntelligence;
  revenue: RevenueIntelligence;
  intelligenceMap: Map<string, LeadIntelligence>;
}): ManagementInsight[] {
  const {
    scope,
    leads,
    teamPerformance,
    pipeline,
    leadSources,
    revenue,
    intelligenceMap,
  } = params;

  const insights: ManagementInsight[] = [];

  if (leads.length === 0) {
    return insights;
  }

  // 1. Overdue Follow-ups per Rep (company) or personal
  const overdueReps = teamPerformance
    .filter((rep) => rep.overdueFollowUps >= 2)
    .sort((a, b) => b.overdueFollowUps - a.overdueFollowUps);

  if (overdueReps.length > 0) {
    const topRep = overdueReps[0];
    const totalOverdueAcrossFlagged = overdueReps.reduce(
      (s, r) => s + r.overdueFollowUps,
      0
    );
    insights.push({
      id: 'insight-overdue-reps',
      title:
        scope === 'company'
          ? `Overdue follow-ups concentrated with ${topRep.fullName}`
          : 'Multiple overdue follow-ups require immediate outreach',
      whatDataShows:
        scope === 'company'
          ? `${overdueReps.length} team member${overdueReps.length === 1 ? '' : 's'} currently ${overdueReps.length === 1 ? 'has' : 'have'} 2+ overdue follow-ups, led by ${topRep.fullName} with ${topRep.overdueFollowUps} overdue task${topRep.overdueFollowUps === 1 ? '' : 's'}.`
          : `You have ${topRep.overdueFollowUps} uncompleted follow-up tasks past their scheduled due date.`,
      whyItMatters:
        'Delayed follow-ups increase prospect drop-off and lower conversion momentum on active opportunities.',
      recommendedAction:
        scope === 'company'
          ? `Review ${topRep.fullName}'s follow-up queue and redistribute or clear overdue tasks during daily pipeline review.`
          : 'Prioritize clearing overdue calls and demos before initiating new outbound outreach.',
      supportingMetrics: [
        `${totalOverdueAcrossFlagged} overdue task(s)`,
        `${topRep.fullName}: ${topRep.overdueFollowUps} overdue`,
        topRep.followUpCompletionRate !== null
          ? `Completion rate: ${topRep.followUpCompletionRate}%`
          : 'Completion rate: N/A',
      ],
      i18nKey: scope === 'company' ? 'ins.overdueReps' : 'ins.overduePersonal',
      i18nParams: {
        members: overdueReps.length,
        name: topRep.fullName,
        count: topRep.overdueFollowUps,
        total: totalOverdueAcrossFlagged,
        rate: topRep.followUpCompletionRate !== null ? topRep.followUpCompletionRate + '%' : '—',
      },
      severity: topRep.overdueFollowUps >= 3 ? 'critical' : 'warning',
      category: 'team',
    });
  }

  // 2. Leads Accumulating or Stalled in Negotiation
  const negStage = pipeline.stages.find((s) => s.stage === 'Negotiation');
  const negShareActive =
    pipeline.totalActiveLeads > 0
      ? Math.round((pipeline.negotiationLeads / pipeline.totalActiveLeads) * 100)
      : 0;
  if (
    negStage &&
    (negStage.stuckCount > 0 ||
      (pipeline.negotiationLeads >= 2 && negShareActive >= 35))
  ) {
    insights.push({
      id: 'insight-negotiation-bottleneck',
      title: 'Late-stage accumulation in Negotiation',
      whatDataShows:
        negStage.stuckCount > 0
          ? `${negStage.stuckCount} of ${negStage.stuckEvaluatedCount} tracked Negotiation lead(s) have remained in Negotiation for 7+ days (${pipeline.negotiationLeads} total in stage).`
          : `${pipeline.negotiationLeads} leads (${negShareActive}% of active pipeline) are currently sitting in Negotiation.`,
      whyItMatters:
        'Deals stalling in Negotiation typically reflect unresolved commercial terms, procurement friction, or missing executive alignment.',
      recommendedAction:
        'Audit each Negotiation deal for a confirmed next follow-up date and engage sales leadership on stalled commercial reviews.',
      supportingMetrics: [
        `${pipeline.negotiationLeads} Negotiation leads`,
        `${negShareActive}% of active pipeline`,
        ...(negStage.stuckEvaluatedCount > 0
          ? [`${negStage.stuckCount} stalled 7+ days`]
          : []),
      ],
      i18nKey: negStage.stuckCount > 0 ? 'ins.negotiationStuck' : 'ins.negotiationShare',
      i18nParams: {
        stuck: negStage.stuckCount,
        evaluated: negStage.stuckEvaluatedCount,
        total: pipeline.negotiationLeads,
        share: negShareActive,
      },
      severity: negStage.stuckCount > 0 ? 'critical' : 'warning',
      category: 'pipeline',
    });
  }

  // 3. High-Volume / Low-Conversion Sources
  const lowConvSources = leadSources.sources.filter(
    (s) => s.qualityVerdict === 'High Volume / Low Conversion'
  );
  if (lowConvSources.length > 0) {
    const worst = lowConvSources[0];
    insights.push({
      id: 'insight-source-mismatch',
      title: `${worst.source} generates volume with low conversion`,
      whatDataShows: `${worst.source} produced ${worst.totalLeads} leads but only ${worst.wonLeads} Won (${worst.conversionRate ?? 0}% conversion, ${worst.qualificationRate ?? 0}% qualified+).`,
      whyItMatters:
        'High lead volume without downstream qualification consumes rep capacity without proportional pipeline progress.',
      recommendedAction:
        'Tighten qualification criteria for this channel and compare messaging against higher-converting sources.',
      supportingMetrics: [
        `${worst.totalLeads} leads`,
        `${worst.wonLeads} Won (${worst.conversionRate ?? 0}%)`,
        `${worst.qualifiedLeads} Qualified+ (${worst.qualificationRate ?? 0}%)`,
      ],
      i18nKey: 'ins.sourceMismatch',
      i18nParams: {
        source: worst.source,
        leads: worst.totalLeads,
        won: worst.wonLeads,
        conv: worst.conversionRate ?? 0,
        qual: worst.qualifiedLeads,
        qualRate: worst.qualificationRate ?? 0,
      },
      severity: 'warning',
      category: 'source',
    });
  }

  // 4. Historical Conversion Rate Decline (when 2+ active months have >= 3 leads)
  const activeMonths = revenue.monthlyTrends.filter((m) => m.leadsCreated >= 2);
  if (activeMonths.length >= 2) {
    const prev = activeMonths[activeMonths.length - 2];
    const curr = activeMonths[activeMonths.length - 1];
    if (
      prev.conversionRate !== null &&
      curr.conversionRate !== null &&
      prev.conversionRate - curr.conversionRate >= 10
    ) {
      insights.push({
        id: 'insight-declining-conversion',
        title: 'Monthly lead conversion rate declined',
        whatDataShows: `Conversion from lead creation to Won dropped from ${prev.conversionRate}% in ${prev.monthLabel} (${prev.wonLeads}/${prev.leadsCreated}) to ${curr.conversionRate}% in ${curr.monthLabel} (${curr.wonLeads}/${curr.leadsCreated}).`,
        whyItMatters:
          'Recent cohorts may be newer, or qualification and follow-up discipline may be slipping across active stages.',
        recommendedAction:
          'Compare recent-cohort contact speed and follow-up completion against prior months before adjusting pipeline forecasts.',
        supportingMetrics: [
          `${prev.monthLabel}: ${prev.conversionRate}% (${prev.wonLeads}/${prev.leadsCreated})`,
          `${curr.monthLabel}: ${curr.conversionRate}% (${curr.wonLeads}/${curr.leadsCreated})`,
        ],
      i18nKey: 'ins.decliningConversion',
      i18nParams: {
        prevRate: prev.conversionRate,
        prevMonth: prev.monthLabel,
        prevWon: prev.wonLeads,
        prevLeads: prev.leadsCreated,
        currRate: curr.conversionRate,
        currMonth: curr.monthLabel,
        currWon: curr.wonLeads,
        currLeads: curr.leadsCreated,
      },
        severity: 'warning',
        category: 'revenue',
      });
    }
  }

  // 5. Rep Improving / Declining Trend (company scope)
  if (scope === 'company') {
    const decliningReps = teamPerformance.filter(
      (r) => r.trendDirection === 'declining'
    );
    const improvingReps = teamPerformance.filter(
      (r) => r.trendDirection === 'improving'
    );

    if (decliningReps.length > 0) {
      const rep = decliningReps[0];
      insights.push({
        id: 'insight-rep-declining',
        title: `Conversion trend softening for ${rep.fullName}`,
        whatDataShows: `${rep.fullName}'s 30-day cohort conversion moved from ${rep.previousPeriodWinRate}% to ${rep.recentPeriodWinRate}%.`,
        whyItMatters:
          'Early coaching on active deals helps reverse conversion drops before quarter-end targets are affected.',
        recommendedAction:
          'Schedule a 1:1 pipeline inspection with this rep focusing on Qualification-to-Negotiation progression.',
        supportingMetrics: [
          `Prior 30d: ${rep.previousPeriodWinRate}%`,
          `Recent 30d: ${rep.recentPeriodWinRate}%`,
          `${rep.activeLeads} active leads`,
        ],
        i18nKey: 'ins.repDeclining',
        i18nParams: { name: rep.fullName, prev: rep.previousPeriodWinRate ?? '—', curr: rep.recentPeriodWinRate ?? '—', active: rep.activeLeads },
        severity: 'warning',
        category: 'team',
      });
    } else if (improvingReps.length > 0) {
      const rep = improvingReps[0];
      insights.push({
        id: 'insight-rep-improving',
        title: `Positive conversion momentum from ${rep.fullName}`,
        whatDataShows: `${rep.fullName}'s 30-day cohort conversion improved from ${rep.previousPeriodWinRate}% to ${rep.recentPeriodWinRate}%.`,
        whyItMatters:
          'Understanding what drove higher conversion can inform playbooks for the wider sales team.',
        recommendedAction:
          'Review winning outreach and discovery patterns from this rep during team enablement.',
        supportingMetrics: [
          `Prior 30d: ${rep.previousPeriodWinRate}%`,
          `Recent 30d: ${rep.recentPeriodWinRate}%`,
          `${rep.completedActivities} logged activities`,
        ],
        i18nKey: 'ins.repImproving',
        i18nParams: { name: rep.fullName, prev: rep.previousPeriodWinRate ?? '—', curr: rep.recentPeriodWinRate ?? '—', activities: rep.completedActivities },
        severity: 'positive',
        category: 'team',
      });
    }
  }

  // 6. Leads Requiring Manager Intervention (from Lead Intelligence Engine)
  const interventionLeads = leads.filter(
    (l) => intelligenceMap.get(l.id)?.needsManagerIntervention
  );
  if (interventionLeads.length > 0) {
    const unassignedCount = interventionLeads.filter((l) => !l.assignedTo).length;
    insights.push({
      id: 'insight-manager-intervention',
      title: `${interventionLeads.length} active lead${interventionLeads.length === 1 ? '' : 's'} flagged for manager intervention`,
      whatDataShows: `${interventionLeads.length} active opportunity${interventionLeads.length === 1 ? ' meets' : 's meet'} intervention criteria (${unassignedCount} unassigned, plus high-value at-risk or 3+ day overdue items).`,
      whyItMatters:
        'Unassigned or stalled high-priority opportunities carry immediate risk of lost revenue if left without escalation.',
      recommendedAction:
        'Open the Manager Attention queue on the Leads page to assign owners and resolve overdue escalations.',
      supportingMetrics: [
        `${interventionLeads.length} flagged leads`,
        `${unassignedCount} unassigned`,
      ],
      severity: 'critical',
      category: 'intervention',
      i18nKey: 'ins.managerIntervention',
      i18nParams: { count: interventionLeads.length, unassigned: unassignedCount },
    });
  }

  // 7. Budget Data Completeness Advisory
  if (revenue.leadsMissingBudgetCount > 0 && leads.length >= 2) {
    insights.push({
      id: 'insight-budget-coverage',
      title: 'Incomplete budget data limits pipeline valuation accuracy',
      whatDataShows: `${revenue.leadsMissingBudgetCount} of ${leads.length} leads (${100 - revenue.budgetCoveragePercent}%) have a $0 or missing budget estimate.`,
      whyItMatters:
        'Missing lead budgets understate active pipeline estimates and prevent reliable deal-size prioritization.',
      recommendedAction:
        'Require reps to capture an estimated budget during Qualification before advancing leads to Negotiation.',
      supportingMetrics: [
        `Budget coverage: ${revenue.budgetCoveragePercent}%`,
        `${revenue.leadsMissingBudgetCount} missing budget`,
      ],
      severity: 'info',
      category: 'revenue',
      i18nKey: 'ins.budgetCoverage',
      i18nParams: { missing: revenue.leadsMissingBudgetCount, total: leads.length, percent: 100 - revenue.budgetCoveragePercent },
    });
  }

  return insights;
}

export function evaluatePerformanceIntelligence(
  input: PerformanceEvaluationInput
): PerformanceIntelligenceReport {
  const {
    leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    viewerUid,
    viewerRole,
    referenceDate = new Date(),
  } = input;

  const isCompanyScope = canViewAllCompanyLeads(viewerRole);
  const scope: AnalyticsScope = isCompanyScope ? 'company' : 'personal';

  // Enforce strict RBAC scoping even at the calculation layer
  const scopedLeads = isCompanyScope
    ? leads
    : leads.filter(
        (l) => l.assignedTo === viewerUid || l.createdBy === viewerUid
      );

  const scopedLeadIds = new Set(scopedLeads.map((l) => l.id));

  const scopedActivities = isCompanyScope
    ? activities
    : activities.filter(
        (a) =>
          scopedLeadIds.has(a.leadId) ||
          a.createdBy === viewerUid ||
          a.leadAssignedTo === viewerUid
      );

  const scopedFollowUps = isCompanyScope
    ? followUps
    : followUps.filter(
        (f) =>
          scopedLeadIds.has(f.leadId) ||
          f.assignedTo === viewerUid ||
          f.createdBy === viewerUid
      );

  const scopedMembers = isCompanyScope
    ? teamMembers
    : teamMembers.filter((m) => m.uid === viewerUid);

  const todayKey = toLocalDateKey(referenceDate);

  const activitiesByLead = new Map<string, ActivityEvent[]>();
  for (const act of scopedActivities) {
    const arr = activitiesByLead.get(act.leadId);
    if (arr) arr.push(act);
    else activitiesByLead.set(act.leadId, [act]);
  }

  const teamPerformance = computeTeamPerformance({
    leads: scopedLeads,
    activities: scopedActivities,
    followUps: scopedFollowUps,
    teamMembers: scopedMembers,
    referenceDate,
  });

  const pipeline = computePipelineIntelligence({
    leads: scopedLeads,
    activities: scopedActivities,
    referenceDate,
  });

  const leadSources = computeLeadSourceIntelligence(scopedLeads);

  const revenue = computeRevenueIntelligence({
    leads: scopedLeads,
    teamMembers: scopedMembers,
    referenceDate,
  });

  const completedActivities = scopedActivities.filter(isSubstantiveActivity).length;
  const completedFollowUps = scopedFollowUps.filter((f) => f.completed).length;
  const overdueFollowUps = scopedFollowUps.filter(
    (f) => !f.completed && Boolean(f.dueDate) && f.dueDate < todayKey
  ).length;
  const followUpCompletionRate =
    scopedFollowUps.length > 0
      ? Math.round((completedFollowUps / scopedFollowUps.length) * 100)
      : null;

  const contactTiming = computeAvgHoursToFirstContact(
    scopedLeads,
    activitiesByLead
  );

  const summary: PerformanceSummaryMetrics = {
    scope,
    totalLeads: scopedLeads.length,
    activeLeads: pipeline.totalActiveLeads,
    wonLeads: pipeline.wonLeads,
    lostLeads: pipeline.lostLeads,
    completedActivities,
    totalFollowUps: scopedFollowUps.length,
    completedFollowUps,
    overdueFollowUps,
    followUpCompletionRate,
    overallConversionRate: revenue.overallLeadToWonRate,
    decidedWinRate: revenue.decidedWinRate,
    avgHoursToFirstContact: contactTiming.avgHours,
    firstContactSampleSize: contactTiming.sampleSize,
  };

  const insights = generateManagementInsights({
    scope,
    leads: scopedLeads,
    summary,
    teamPerformance,
    pipeline,
    leadSources,
    revenue,
    intelligenceMap,
  });

  return {
    scope,
    generatedAt: referenceDate.toISOString(),
    methodologyNote:
      'Deterministic business-rule analytics computed directly from live Firestore leads, activities, follow-ups, and team records.',
    summary,
    teamPerformance,
    pipeline,
    leadSources,
    revenue,
    insights,
  };
}
