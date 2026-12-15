import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type LeadStatus,
  type TeamMember,
  type WorkspaceSettings,
} from '../types/crm.ts';
import {
  type AssistantChartData,
  type AssistantConversationTurn,
  type AssistantIntentCategory,
  type AssistantMetricCard,
  type AssistantRecommendation,
  type AssistantTableData,
  type SalesAssistantProvider,
  type SalesAssistantQueryInput,
  type SalesAssistantResponse,
} from '../types/assistant.ts';
import { type LeadIntelligence } from '../types/intelligence.ts';
import { type PerformanceIntelligenceReport } from '../types/performanceIntelligence.ts';
import { formatCurrency, formatShortDate } from '../utils/formatters.ts';
import { evaluateLeadsMap } from './leadIntelligence.ts';
import { canAssignLead, canViewAllCompanyLeads } from './permissions.ts';
import {
  REVENUE_LIMITATION_SUMMARY,
  evaluatePerformanceIntelligence,
} from './salesPerformanceIntelligence.ts';

const COMPANY_WIDE_REP_KEYWORDS = [
  'other rep',
  'other reps',
  'other sales rep',
  'teammate',
  'teammates',
  'all reps',
  'each rep',
  'compare rep',
  'which rep',
  'which sales rep',
  'which representative',
  'who has the most overdue',
  'team performance',
  'team workload',
  'my team',
  'all company leads',
  'company-wide',
  'everyone',
  'leaderboard',
];

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function includesAny(text: string, terms: string[]): boolean {
  return terms.some((t) => text.includes(t));
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getSuggestedPromptsForRole(role: SalesAssistantQueryInput['viewerRole']): string[] {
  if (!canViewAllCompanyLeads(role)) {
    return [
      "Analyze today's sales priorities.",
      'Which of my leads have overdue follow-ups?',
      'Why are my sales declining?',
      'Summarize my current pipeline and activity.',
      'What actions could improve my conversion rate?',
    ];
  }
  return [
    "Analyze today's sales priorities.",
    'Give me a team performance report.',
    'Identify our biggest pipeline risks.',
    'Analyze lead source performance.',
    'What should management focus on this week?',
  ];
}

function scopeInputs(input: SalesAssistantQueryInput): {
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligenceMap: Map<string, LeadIntelligence>;
  report: PerformanceIntelligenceReport;
  scopeLabel: string;
  isCompanyScope: boolean;
  refDate: Date;
} {
  const refDate = input.referenceDate ?? new Date();
  const isCompanyScope = canViewAllCompanyLeads(input.viewerRole);
  const scopeLabel = isCompanyScope ? 'Company Workspace' : 'Personal Rep Scope';

  // Strict multi-tenant isolation by companyId first
  const companyLeads = input.leads.filter((l) => l.companyId === input.companyId);
  const companyActivities = input.activities.filter(
    (a) => a.companyId === input.companyId
  );
  const companyFollowUps = input.followUps.filter(
    (f) => f.companyId === input.companyId
  );
  const companyMembers = input.teamMembers.filter(
    (m) => m.companyId === input.companyId
  );

  const scopedLeads = isCompanyScope
    ? companyLeads
    : companyLeads.filter(
        (l) => l.assignedTo === input.viewerUid || l.createdBy === input.viewerUid
      );
  const scopedLeadIds = new Set(scopedLeads.map((l) => l.id));

  const scopedActivities = isCompanyScope
    ? companyActivities
    : companyActivities.filter(
        (a) =>
          scopedLeadIds.has(a.leadId) ||
          a.createdBy === input.viewerUid ||
          a.leadAssignedTo === input.viewerUid
      );

  const scopedFollowUps = isCompanyScope
    ? companyFollowUps
    : companyFollowUps.filter(
        (f) =>
          scopedLeadIds.has(f.leadId) ||
          f.assignedTo === input.viewerUid ||
          f.createdBy === input.viewerUid
      );

  const scopedMembers = isCompanyScope
    ? companyMembers
    : companyMembers.filter((m) => m.uid === input.viewerUid);

  const intelligenceMap = evaluateLeadsMap(
    scopedLeads,
    scopedActivities,
    scopedFollowUps,
    refDate
  );

  const report = evaluatePerformanceIntelligence({
    leads: scopedLeads,
    activities: scopedActivities,
    followUps: scopedFollowUps,
    teamMembers: scopedMembers,
    intelligenceMap,
    viewerUid: input.viewerUid,
    viewerRole: input.viewerRole,
    referenceDate: refDate,
  });

  return {
    leads: scopedLeads,
    activities: scopedActivities,
    followUps: scopedFollowUps,
    teamMembers: scopedMembers,
    intelligenceMap,
    report,
    scopeLabel,
    isCompanyScope,
    refDate,
  };
}

function findMentionedLead(question: string, leads: Lead[]): Lead | null {
  const q = normalizeText(question);
  if (q.length < 3) return null;

  let bestMatch: Lead | null = null;
  let bestScore = 0;

  for (const lead of leads) {
    const name = normalizeText(lead.fullName);
    const account = normalizeText(lead.accountName);

    if (name.length >= 3 && q.includes(name) && name.length > bestScore) {
      bestMatch = lead;
      bestScore = name.length;
    }
    if (account.length >= 3 && q.includes(account) && account.length > bestScore) {
      bestMatch = lead;
      bestScore = account.length;
    }
  }
  return bestMatch;
}

function getLastAssistantTurn(
  history: AssistantConversationTurn[] | undefined
): AssistantConversationTurn | null {
  if (!history || history.length === 0) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'assistant') return history[i];
  }
  return null;
}

function isFollowUpQuestion(q: string, lastTurn: AssistantConversationTurn | null): boolean {
  if (!lastTurn) return false;
  const followUpSignals = [
    'which ones',
    'which of them',
    'those leads',
    'these leads',
    'the top one',
    'first one',
    'tell me more',
    'more detail',
    'more details',
    'break that down',
    'break it down',
    'what about their',
    'who owns them',
    'who is assigned',
    'how do we fix that',
    'how can we fix that',
    'what should i do next',
  ];
  if (includesAny(q, followUpSignals)) return true;
  if ((q === 'why' || q === 'why?' || q.startsWith('why is that')) && lastTurn.intent) {
    return true;
  }
  return false;
}

function classifyIntent(
  question: string,
  isCompanyScope: boolean,
  scopedLeads: Lead[],
  history?: AssistantConversationTurn[]
): {
  intent: AssistantIntentCategory;
  matchedLead: Lead | null;
  lastTurn: AssistantConversationTurn | null;
} {
  const q = normalizeText(question);
  const lastTurn = getLastAssistantTurn(history);

  // 1. Check unauthorized scope attempts for Sales Representatives
  if (!isCompanyScope && includesAny(q, COMPANY_WIDE_REP_KEYWORDS)) {
    return { intent: 'unauthorized_scope', matchedLead: null, lastTurn };
  }

  // 2. Specific lead lookup
  const matchedLead = findMentionedLead(q, scopedLeads);
  if (matchedLead) {
    return { intent: 'lead_lookup', matchedLead, lastTurn };
  }

  // 3. Context-aware follow-up drilldown
  if (isFollowUpQuestion(q, lastTurn)) {
    return { intent: 'follow_up_drilldown', matchedLead: null, lastTurn };
  }

  // 4. Primary business analyst intents
  if (
    includesAny(q, [
      'contact first',
      'call first',
      'priorit',
      'today',
      'hot lead',
      'at risk',
      'urgent',
      'most important leads',
    ])
  ) {
    return { intent: 'daily_priorities', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'declin',
      'drop',
      'sales down',
      'losing',
      'why are sales',
      'why did sales',
      'slump',
    ])
  ) {
    return { intent: 'sales_decline_diagnostics', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'most overdue',
      'overdue follow',
      'missed follow',
      'late follow',
      'overdue',
    ])
  ) {
    return { intent: 'team_overdue_followups', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'manager intervention',
      'intervention',
      'escalat',
      'require review',
      'need manager',
    ])
  ) {
    return { intent: 'manager_intervention', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'source',
      'channel',
      'marketing',
      'inbound',
      'outbound',
      'linkedin',
      'referral',
      'trial',
      'best conversions',
    ])
  ) {
    return { intent: 'lead_source_analysis', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'pipeline',
      'bottleneck',
      'stuck',
      'negotiation',
      'stage',
      'biggest problem',
      'biggest risk',
      'risk',
    ])
  ) {
    return { intent: 'pipeline_risks', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'team performance',
      'sales rep',
      'representative',
      'workload',
      'quota',
      'activity summary',
      'who is performing',
      'top performer',
    ])
  ) {
    return { intent: 'team_performance', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'this week',
      'focus on',
      'management focus',
      'sales team focus',
      'weekly',
      'action plan',
    ])
  ) {
    return { intent: 'weekly_focus', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'improve conversion',
      'conversion rate',
      'win rate',
      'increase conversion',
      'close more',
      'improve our',
    ])
  ) {
    return { intent: 'conversion_improvement', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'revenue',
      'deal value',
      'closed',
      'won value',
      'budget',
      'forecast',
      'how much money',
    ])
  ) {
    return { intent: 'revenue_analysis', matchedLead: null, lastTurn };
  }

  if (includesAny(q, ['automation', 'workflow', 'rule'])) {
    return { intent: 'automation_overview', matchedLead: null, lastTurn };
  }

  if (
    includesAny(q, [
      'summarize',
      'summary',
      'overview',
      'performance',
      'report',
      'status',
      'how are we doing',
      'leads',
      'follow-up',
      'follow up',
      'sales',
    ])
  ) {
    return { intent: 'executive_summary', matchedLead: null, lastTurn };
  }

  return { intent: 'unsupported', matchedLead: null, lastTurn };
}

function getOwnerName(uid: string, members: TeamMember[]): string {
  if (!uid) return 'Unassigned';
  return members.find((m) => m.uid === uid)?.fullName ?? 'Unknown Owner';
}

function buildLeadPriorityRows(
  leads: Lead[],
  intelligenceMap: Map<string, LeadIntelligence>,
  members: TeamMember[],
  currency: WorkspaceSettings['currency'],
  maxRows = 6
): { sortedLeads: Lead[]; table: AssistantTableData } {
  const sortedLeads = [...leads]
    .filter((l) => l.status !== 'Won' && l.status !== 'Lost')
    .sort((a, b) => {
      const ia = intelligenceMap.get(a.id);
      const ib = intelligenceMap.get(b.id);
      return (ib?.salesPriorityRank ?? 0) - (ia?.salesPriorityRank ?? 0);
    })
    .slice(0, maxRows);

  const table: AssistantTableData = {
    title: 'Prioritized Active Leads',
    columns: ['Lead', 'Stage', 'Temp & Score', 'Follow-Up Health', 'Owner', 'Est. Budget'],
    rows: sortedLeads.map((l) => {
      const intel = intelligenceMap.get(l.id);
      return {
        leadId: l.id,
        cells: [
          l.accountName ? `${l.fullName} (${l.accountName})` : l.fullName,
          l.status,
          intel ? `${intel.temperature} (${intel.score})` : '—',
          intel?.followUpHealth.label ?? 'Unknown',
          getOwnerName(l.assignedTo, members),
          l.budget > 0 ? formatCurrency(l.budget, currency) : 'Not set',
        ],
      };
    }),
  };

  return { sortedLeads, table };
}

function buildEmptyResponse(
  scopeLabel: string,
  intent: AssistantIntentCategory,
  extraLimitation?: string
): SalesAssistantResponse {
  const limitations = [
    '0 leads are currently recorded in your authorized scope.',
    ...(extraLimitation ? [extraLimitation] : []),
  ];

  return {
    answer:
      'There are currently no leads recorded in your authorized workspace scope, so sales metrics, pipeline risks, and conversion rates cannot be calculated yet. Add your first lead to unlock real-time intelligence.',
    analysisOrigin: 'rule_based_engine',
    intent,
    scopeLabel,
    factsSummary: [
      '0 leads, 0 pipeline stages, and 0 conversion outcomes exist in your visible scope.',
    ],
    limitations,
    metrics: [
      { label: 'Visible Leads', value: '0', tone: 'neutral' },
      { label: 'Active Pipeline', value: '0', tone: 'neutral' },
      { label: 'Overdue Follow-ups', value: '0', tone: 'neutral' },
      { label: 'Conversion Rate', value: 'N/A', detail: 'Requires lead records', tone: 'neutral' },
    ],
    recommendations: [
      {
        id: 'rec-empty-add-lead',
        action: 'Add your first lead record in SmartSales',
        reason: 'Lead intelligence, follow-up tracking, and pipeline diagnostics require active Firestore lead records.',
        supportingData: '0 leads currently visible in Firestore.',
        priority: 'High',
        executableAction: {
          kind: 'navigate_route',
          label: 'Go to Leads',
          route: 'leads',
          requiresConfirmation: false,
        },
      },
    ],
    suggestedFollowUps: [
      'How does SmartSales calculate Lead Intelligence scores?',
      'What data is needed for revenue trends?',
    ],
    referencedLeadIds: [],
  };
}

function buildLeadRecommendationAction(
  lead: Lead,
  intel: LeadIntelligence | undefined,
  viewerRole: SalesAssistantQueryInput['viewerRole']
): AssistantRecommendation['executableAction'] {
  if (!intel) {
    return {
      kind: 'lead_action',
      label: 'Inspect Lead',
      leadId: lead.id,
      leadName: lead.fullName,
      actionType: 'open_details',
      requiresConfirmation: false,
    };
  }

  const actionType = intel.nextBestAction.actionType ?? 'open_details';
  if (actionType === 'assign_rep' && !canAssignLead(viewerRole)) {
    return {
      kind: 'lead_action',
      label: 'Inspect Lead',
      leadId: lead.id,
      leadName: lead.fullName,
      actionType: 'open_details',
      requiresConfirmation: false,
    };
  }

  const mutating =
    actionType === 'log_call' ||
    actionType === 'log_meeting' ||
    actionType === 'schedule_follow_up' ||
    actionType === 'assign_rep' ||
    actionType === 'edit_lead';

  return {
    kind: 'lead_action',
    label: intel.nextBestAction.actionLabel ?? 'Inspect Lead',
    leadId: lead.id,
    leadName: lead.fullName,
    actionType,
    requiresConfirmation: mutating,
    ...(mutating
      ? {
          confirmationPrompt: `Open "${intel.nextBestAction.actionLabel ?? 'Action'}" workflow for ${lead.fullName}? No changes are saved until you submit in the drawer.`,
        }
      : {}),
  };
}

function answerDailyPriorities(params: {
  leads: Lead[];
  intelligenceMap: Map<string, LeadIntelligence>;
  teamMembers: TeamMember[];
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { leads, intelligenceMap, teamMembers, report, currency, viewerRole, scopeLabel } =
    params;

  const activeLeads = leads.filter((l) => l.status !== 'Won' && l.status !== 'Lost');
  if (activeLeads.length === 0) {
    return {
      answer: `All ${leads.length} lead(s) in your scope are already closed (Won: ${report.pipeline.wonLeads}, Lost: ${report.pipeline.lostLeads}). There are no active leads requiring contact today.`,
      analysisOrigin: 'rule_based_engine',
      intent: 'daily_priorities',
      scopeLabel,
      factsSummary: [
        `${leads.length} total leads are closed; 0 active leads remain in New, Contacted, Qualified, or Negotiation.`,
      ],
      limitations: [],
      metrics: [
        { label: 'Active Leads', value: '0', tone: 'neutral' },
        { label: 'Won Leads', value: String(report.pipeline.wonLeads), tone: 'emerald' },
        { label: 'Lost Leads', value: String(report.pipeline.lostLeads), tone: 'neutral' },
      ],
      recommendations: [],
      suggestedFollowUps: ['Summarize the current sales performance.', 'Analyze lead source performance.'],
      referencedLeadIds: [],
    };
  }

  const { sortedLeads, table } = buildLeadPriorityRows(
    activeLeads,
    intelligenceMap,
    teamMembers,
    currency,
    6
  );
  const topLead = sortedLeads[0];
  const topIntel = intelligenceMap.get(topLead.id);

  const overdueCount = activeLeads.filter(
    (l) => intelligenceMap.get(l.id)?.followUpHealth.status === 'Overdue'
  ).length;
  const hotCount = activeLeads.filter(
    (l) => intelligenceMap.get(l.id)?.temperature === 'Hot Lead'
  ).length;
  const atRiskCount = activeLeads.filter(
    (l) => intelligenceMap.get(l.id)?.temperature === 'At Risk'
  ).length;
  const uncontactedCount = activeLeads.filter(
    (l) => l.status === 'New' && !l.lastContactAt
  ).length;

  const topThreeText = sortedLeads
    .slice(0, 3)
    .map((l, idx) => {
      const i = intelligenceMap.get(l.id);
      return `${idx + 1}. ${l.fullName} (${l.status}, ${i?.temperature ?? 'N/A'}, score ${i?.score ?? 0}, ${i?.followUpHealth.label ?? 'Unknown'})`;
    })
    .join('; ');

  const recommendations: AssistantRecommendation[] = sortedLeads.slice(0, 3).map((l) => {
    const intel = intelligenceMap.get(l.id);
    return {
      id: `rec-prio-${l.id}`,
      action: `${intel?.nextBestAction.action ?? 'Review lead'}: ${l.fullName}`,
      reason: intel?.nextBestAction.reason ?? 'Ranked among highest priority active leads.',
      supportingData: `Stage: ${l.status} · Temperature: ${intel?.temperature ?? 'N/A'} (${intel?.score ?? 0}/100) · Follow-up: ${intel?.followUpHealth.label ?? 'Unknown'}`,
      priority:
        intel?.nextBestAction.priority === 'Critical' ||
        intel?.temperature === 'At Risk'
          ? 'Critical'
          : intel?.temperature === 'Hot Lead'
            ? 'High'
            : 'Medium',
      executableAction: buildLeadRecommendationAction(l, intel, viewerRole),
    };
  });

  return {
    answer: `Based on live lead scores, follow-up urgency, and contact recency across ${activeLeads.length} active leads, your top contact priorities today are: ${topThreeText}. ${overdueCount > 0 ? `${overdueCount} active lead(s) have overdue follow-ups and should be addressed immediately.` : 'No active leads currently have overdue follow-ups.'}`,
    analysisOrigin: 'rule_based_engine',
    intent: 'daily_priorities',
    scopeLabel,
    factsSummary: [
      `${activeLeads.length} active leads evaluated (${hotCount} Hot, ${atRiskCount} At Risk).`,
      `${overdueCount} active lead(s) have overdue follow-ups; ${uncontactedCount} New lead(s) have never been contacted.`,
      `Top-ranked lead: ${topLead.fullName} (${topIntel?.temperature}, score ${topIntel?.score ?? 0}/100).`,
    ],
    limitations: [
      'Priority ranking uses rule-based Lead Intelligence scores (0–100), not statistically validated conversion probabilities.',
    ],
    metrics: [
      { label: 'Active Leads', value: String(activeLeads.length), tone: 'blue' },
      { label: 'Hot Leads', value: String(hotCount), tone: 'emerald' },
      { label: 'At Risk Leads', value: String(atRiskCount), tone: atRiskCount > 0 ? 'rose' : 'neutral' },
      { label: 'Overdue Follow-ups', value: String(report.summary.overdueFollowUps), tone: report.summary.overdueFollowUps > 0 ? 'rose' : 'neutral' },
    ],
    table,
    recommendations,
    suggestedFollowUps: [
      'Which of those leads require manager intervention?',
      `Tell me more about ${topLead.fullName}.`,
      'What actions could improve our conversion rate?',
    ],
    referencedLeadIds: sortedLeads.map((l) => l.id),
  };
}

function answerSalesDeclineDiagnostics(params: {
  leads: Lead[];
  followUps: FollowUp[];
  intelligenceMap: Map<string, LeadIntelligence>;
  report: PerformanceIntelligenceReport;
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { leads, intelligenceMap, report, viewerRole, scopeLabel } = params;
  const { revenue, pipeline, summary, leadSources } = report;

  const overdueLeads = leads.filter(
    (l) => intelligenceMap.get(l.id)?.followUpHealth.status === 'Overdue'
  );
  const unscheduledLateStage = leads.filter(
    (l) =>
      (l.status === 'Qualified' || l.status === 'Negotiation') &&
      intelligenceMap.get(l.id)?.followUpHealth.status === 'Unscheduled'
  );
  const decliningReps = report.teamPerformance.filter(
    (r) => r.trendDirection === 'declining'
  );

  const factsSummary: string[] = [];
  const causes: string[] = [];
  const limitations: string[] = [revenue.limitationSummary];

  if (!revenue.hasHistoricalTrends) {
    limitations.push(
      `Only ${revenue.historicalMonthsCount} month(s) of lead creation history exist. Confirming whether sales are statistically declining across multiple months requires at least 2 months of historical data.`
    );
    factsSummary.push(
      `Insufficient multi-month timeline (${revenue.historicalMonthsCount} month observed) to verify a multi-month decline trend.`
    );
  } else if (revenue.monthlyTrends.length >= 2) {
    const latest = revenue.monthlyTrends[revenue.monthlyTrends.length - 1];
    const prev = revenue.monthlyTrends[revenue.monthlyTrends.length - 2];
    factsSummary.push(
      `Latest month (${latest.monthLabel}) conversion rate: ${latest.conversionRate !== null ? `${latest.conversionRate}%` : 'N/A'} vs previous month (${prev.monthLabel}): ${prev.conversionRate !== null ? `${prev.conversionRate}%` : 'N/A'}.`
    );
    if (
      latest.conversionRate !== null &&
      prev.conversionRate !== null &&
      latest.conversionRate < prev.conversionRate
    ) {
      causes.push(
        `Lead-to-Won conversion dipped from ${prev.conversionRate}% (${prev.monthLabel}) to ${latest.conversionRate}% (${latest.monthLabel})`
      );
    }
  }

  if (summary.overdueFollowUps > 0) {
    causes.push(
      `${summary.overdueFollowUps} overdue follow-up(s) across ${overdueLeads.length} lead(s)`
    );
    factsSummary.push(
      `${summary.overdueFollowUps} pending follow-up(s) are past due (${overdueLeads.length} impacted leads).`
    );
  }

  if (pipeline.stuckLeadsTotal > 0) {
    causes.push(`${pipeline.stuckLeadsTotal} active lead(s) stalled in their current stage`);
    factsSummary.push(
      `${pipeline.stuckLeadsTotal} lead(s) show extended inactivity or stagnation in pipeline stages.`
    );
  }

  if (unscheduledLateStage.length > 0) {
    causes.push(
      `${unscheduledLateStage.length} Qualified/Negotiation lead(s) have no scheduled follow-up`
    );
  }

  if (leadSources.highVolumeLowConversionSources.length > 0) {
    causes.push(
      `High-volume / low-conversion channel drag from ${leadSources.highVolumeLowConversionSources.join(', ')}`
    );
  }

  if (decliningReps.length > 0 && canViewAllCompanyLeads(viewerRole)) {
    factsSummary.push(
      `${decliningReps.length} representative(s) show declining recent win rates (${decliningReps.map((r) => r.fullName).join(', ')}).`
    );
  }

  const answer =
    causes.length > 0
      ? `Observed risk drivers in your current data: ${causes.join('; ')}. ${!revenue.hasHistoricalTrends ? 'Note that multi-month historical trend data is still limited, so these findings reflect active pipeline friction rather than a confirmed multi-quarter downturn.' : ''}`
      : `Current records do not show verified evidence of declining sales (Won: ${pipeline.wonLeads}, Lost: ${pipeline.lostLeads}, Overdue follow-ups: ${summary.overdueFollowUps}). ${!revenue.hasHistoricalTrends ? 'Only 1 month of data exists so far, so historical trend comparison is unavailable.' : ''}`;

  const recommendations: AssistantRecommendation[] = [];
  if (overdueLeads.length > 0) {
    const firstOverdue = overdueLeads[0];
    recommendations.push({
      id: 'rec-decline-overdue',
      action: 'Clear overdue follow-ups immediately',
      reason: 'Delayed follow-ups directly increase deal drop-off and lower win rates.',
      supportingData: `${summary.overdueFollowUps} overdue follow-up(s) affecting ${overdueLeads.length} lead(s).`,
      priority: 'Critical',
      executableAction: {
        kind: 'lead_action',
        label: `Follow up: ${firstOverdue.fullName}`,
        leadId: firstOverdue.id,
        leadName: firstOverdue.fullName,
        actionType: 'schedule_follow_up',
        requiresConfirmation: true,
        confirmationPrompt: `Open follow-up scheduler for ${firstOverdue.fullName}?`,
      },
    });
  }

  if (unscheduledLateStage.length > 0) {
    recommendations.push({
      id: 'rec-decline-unscheduled',
      action: 'Schedule next steps for unscheduled Qualified/Negotiation deals',
      reason: 'Late-stage opportunities without an assigned next touchpoint stall silently.',
      supportingData: `${unscheduledLateStage.length} Qualified or Negotiation lead(s) lack a pending follow-up.`,
      priority: 'High',
      executableAction: {
        kind: 'filter_leads',
        label: 'Inspect At-Risk Leads',
        temperature: 'At Risk',
        requiresConfirmation: false,
      },
    });
  }

  if (leadSources.highVolumeLowConversionSources.length > 0) {
    recommendations.push({
      id: 'rec-decline-sources',
      action: `Audit qualification criteria for ${leadSources.highVolumeLowConversionSources.join(', ')}`,
      reason: 'High lead volume with low conversion dilutes rep capacity away from high-intent prospects.',
      supportingData: `Sources flagged High Volume / Low Conversion: ${leadSources.highVolumeLowConversionSources.join(', ')}.`,
      priority: 'Medium',
      executableAction: {
        kind: 'navigate_route',
        label: 'Open Analytics',
        route: 'analytics',
        requiresConfirmation: false,
      },
    });
  }

  const chart: AssistantChartData | undefined = revenue.hasHistoricalTrends
    ? {
        title: 'Monthly Lead-to-Won Trend',
        subtitle: 'Calculated from lead creation timestamps and current Won status',
        bars: revenue.monthlyTrends.map((m) => ({
          label: m.monthLabel,
          value: m.conversionRate ?? 0,
          displayValue: m.conversionRate !== null ? `${m.conversionRate}%` : 'N/A',
          tone:
            m.conversionRate !== null && m.conversionRate >= 25
              ? 'emerald'
              : m.conversionRate !== null && m.conversionRate > 0
                ? 'amber'
                : 'neutral',
        })),
      }
    : undefined;

  return {
    answer,
    analysisOrigin: 'rule_based_engine',
    intent: 'sales_decline_diagnostics',
    scopeLabel,
    factsSummary:
      factsSummary.length > 0
        ? factsSummary
        : [
            `Decided win rate: ${revenue.decidedWinRate !== null ? `${revenue.decidedWinRate}%` : 'N/A'} (${pipeline.wonLeads} Won / ${pipeline.lostLeads} Lost).`,
          ],
    limitations,
    metrics: [
      {
        label: 'Decided Win Rate',
        value: revenue.decidedWinRate !== null ? `${revenue.decidedWinRate}%` : 'N/A',
        detail: `${pipeline.wonLeads} Won · ${pipeline.lostLeads} Lost`,
        tone: revenue.decidedWinRate !== null && revenue.decidedWinRate < 30 ? 'amber' : 'emerald',
      },
      {
        label: 'Overdue Follow-ups',
        value: String(summary.overdueFollowUps),
        tone: summary.overdueFollowUps > 0 ? 'rose' : 'neutral',
      },
      {
        label: 'Stuck Leads',
        value: String(pipeline.stuckLeadsTotal),
        tone: pipeline.stuckLeadsTotal > 0 ? 'amber' : 'neutral',
      },
      {
        label: 'Follow-up Completion',
        value:
          summary.followUpCompletionRate !== null
            ? `${summary.followUpCompletionRate}%`
            : 'N/A',
        tone: 'blue',
      },
    ],
    chart,
    recommendations,
    suggestedFollowUps: [
      'Which leads are overdue right now?',
      'Which lead sources generate the best conversions?',
      'What actions could improve our conversion rate?',
    ],
    referencedLeadIds: [...overdueLeads, ...unscheduledLateStage]
      .slice(0, 6)
      .map((l) => l.id),
  };
}

function answerTeamOverdueFollowUps(params: {
  report: PerformanceIntelligenceReport;
  followUps: FollowUp[];
  leads: Lead[];
  refDate: Date;
  scopeLabel: string;
  isCompanyScope: boolean;
}): SalesAssistantResponse {
  const { report, followUps, leads, refDate, scopeLabel, isCompanyScope } = params;
  const todayKey = toLocalDateKey(refDate);
  const overdueFollowUps = followUps.filter(
    (f) => !f.completed && Boolean(f.dueDate) && f.dueDate < todayKey
  );

  const sortedReps = [...report.teamPerformance].sort(
    (a, b) => b.overdueFollowUps - a.overdueFollowUps
  );
  const topOverdueRep = sortedReps[0];

  if (overdueFollowUps.length === 0) {
    return {
      answer: isCompanyScope
        ? 'No sales representative currently has overdue follow-ups. All pending scheduled follow-ups are on track or due today/later.'
        : 'You currently have 0 overdue follow-ups across your assigned leads.',
      analysisOrigin: 'rule_based_engine',
      intent: 'team_overdue_followups',
      scopeLabel,
      factsSummary: [
        `0 of ${followUps.length} total follow-ups are overdue as of ${todayKey}.`,
      ],
      limitations: [],
      metrics: [
        { label: 'Overdue Follow-ups', value: '0', tone: 'emerald' },
        {
          label: 'Completion Rate',
          value:
            report.summary.followUpCompletionRate !== null
              ? `${report.summary.followUpCompletionRate}%`
              : 'N/A',
          tone: 'blue',
        },
      ],
      recommendations: [],
      suggestedFollowUps: [
        'Analyze today\'s sales priorities.',
        'Identify our biggest pipeline risks.',
      ],
      referencedLeadIds: [],
    };
  }

  const answer =
    isCompanyScope && topOverdueRep
      ? `${topOverdueRep.fullName} has the most overdue follow-ups with ${topOverdueRep.overdueFollowUps} overdue task(s) (follow-up completion rate: ${topOverdueRep.followUpCompletionRate !== null ? `${topOverdueRep.followUpCompletionRate}%` : 'N/A'}). Company-wide, ${overdueFollowUps.length} follow-up(s) are overdue.`
      : `You currently have ${overdueFollowUps.length} overdue follow-up(s) across your visible leads.`;

  const table: AssistantTableData = {
    title: isCompanyScope ? 'Overdue Follow-Ups by Representative' : 'Your Overdue Follow-Ups',
    columns: isCompanyScope
      ? ['Representative', 'Overdue', 'Completed / Total', 'Completion Rate', 'Active Leads']
      : ['Follow-up', 'Lead', 'Type', 'Due Date', 'Priority'],
    rows: isCompanyScope
      ? sortedReps.map((r) => ({
          cells: [
            r.fullName,
            String(r.overdueFollowUps),
            `${r.completedFollowUps} / ${r.totalFollowUps}`,
            r.followUpCompletionRate !== null ? `${r.followUpCompletionRate}%` : 'N/A',
            String(r.activeLeads),
          ],
        }))
      : overdueFollowUps.slice(0, 8).map((f) => ({
          leadId: f.leadId,
          cells: [f.title, f.leadName, f.type, f.dueDate, f.priority],
        })),
  };

  const impactedLeadIds = Array.from(new Set(overdueFollowUps.map((f) => f.leadId)));
  const firstLead = leads.find((l) => l.id === impactedLeadIds[0]);

  return {
    answer,
    analysisOrigin: 'rule_based_engine',
    intent: 'team_overdue_followups',
    scopeLabel,
    factsSummary: [
      `${overdueFollowUps.length} overdue follow-up(s) detected before ${todayKey}.`,
      ...(isCompanyScope && topOverdueRep
        ? [
            `Highest overdue count: ${topOverdueRep.fullName} (${topOverdueRep.overdueFollowUps} overdue, ${topOverdueRep.activeLeads} active leads).`,
          ]
        : []),
    ],
    limitations: [],
    metrics: [
      { label: 'Total Overdue', value: String(overdueFollowUps.length), tone: 'rose' },
      ...(isCompanyScope && topOverdueRep
        ? [
            {
              label: 'Most Overdue Rep',
              value: topOverdueRep.fullName,
              detail: `${topOverdueRep.overdueFollowUps} overdue`,
              tone: 'amber' as const,
            },
          ]
        : []),
      {
        label: 'Completion Rate',
        value:
          report.summary.followUpCompletionRate !== null
            ? `${report.summary.followUpCompletionRate}%`
            : 'N/A',
        tone: 'blue',
      },
    ],
    chart: isCompanyScope
      ? {
          title: 'Overdue Follow-ups by Rep',
          bars: sortedReps.map((r) => ({
            label: r.fullName,
            value: r.overdueFollowUps,
            displayValue: String(r.overdueFollowUps),
            tone: r.overdueFollowUps > 0 ? 'rose' : 'emerald',
          })),
        }
      : undefined,
    table,
    recommendations: [
      {
        id: 'rec-overdue-clear',
        action: 'Review and clear overdue follow-ups in the Follow-ups queue',
        reason: 'Overdue tasks indicate active prospects waiting on promised outreach.',
        supportingData: `${overdueFollowUps.length} pending follow-up(s) past their scheduled due date.`,
        priority: 'Critical',
        executableAction: {
          kind: 'navigate_route',
          label: 'Open Follow-ups',
          route: 'follow-ups',
          requiresConfirmation: false,
        },
      },
      ...(firstLead
        ? [
            {
              id: `rec-overdue-lead-${firstLead.id}`,
              action: `Log immediate contact or reschedule ${firstLead.fullName}`,
              reason: 'Resolving the oldest overdue lead prevents stage stagnation.',
              supportingData: `Lead stage: ${firstLead.status}`,
              priority: 'High' as const,
              executableAction: {
                kind: 'lead_action' as const,
                label: `Log Call: ${firstLead.fullName}`,
                leadId: firstLead.id,
                leadName: firstLead.fullName,
                actionType: 'log_call' as const,
                requiresConfirmation: true,
                confirmationPrompt: `Open call log for ${firstLead.fullName}?`,
              },
            },
          ]
        : []),
    ],
    suggestedFollowUps: [
      'Which leads require manager intervention?',
      'Which ones are overdue?',
      'What should management focus on this week?',
    ],
    referencedLeadIds: impactedLeadIds.slice(0, 6),
  };
}

function answerTeamPerformance(params: {
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { report, currency, scopeLabel } = params;
  const reps = report.teamPerformance;

  if (reps.length === 0) {
    return {
      answer: 'No active team member profiles were found for this workspace scope.',
      analysisOrigin: 'rule_based_engine',
      intent: 'team_performance',
      scopeLabel,
      factsSummary: ['0 team members in scope.'],
      limitations: [],
      metrics: [],
      recommendations: [],
      suggestedFollowUps: ['Identify our biggest pipeline risks.'],
      referencedLeadIds: [],
    };
  }

  const sortedByActive = [...reps].sort(
    (a, b) => b.totalAssignedLeads - a.totalAssignedLeads
  );
  const busiest = sortedByActive[0];
  const highestWinRep = [...reps]
    .filter((r) => r.conversionRate !== null)
    .sort((a, b) => (b.conversionRate ?? 0) - (a.conversionRate ?? 0))[0];

  const totalAssigned = reps.reduce((s, r) => s + r.totalAssignedLeads, 0);
  const avgLoad = reps.length > 0 ? Math.round((totalAssigned / reps.length) * 10) / 10 : 0;
  const overloadedReps = reps.filter(
    (r) => r.activeLeads >= 5 && r.activeLeads > avgLoad * 1.5
  );

  const table: AssistantTableData = {
    title: 'Sales Representative Performance Matrix',
    columns: [
      'Rep',
      'Leads (Active)',
      'Won / Lost',
      'Win Rate',
      'Activities',
      'Overdue',
      'Est. Won Budget',
    ],
    rows: sortedByActive.map((r) => ({
      cells: [
        r.fullName,
        `${r.totalAssignedLeads} (${r.activeLeads})`,
        `${r.wonLeads} / ${r.lostLeads}`,
        r.conversionRate !== null ? `${r.conversionRate}%` : 'N/A',
        String(r.completedActivities),
        String(r.overdueFollowUps),
        formatCurrency(r.estimatedWonBudget, currency),
      ],
    })),
  };

  const recommendations: AssistantRecommendation[] = [];
  if (overloadedReps.length > 0) {
    recommendations.push({
      id: 'rec-team-balance',
      action: `Review workload distribution for ${overloadedReps.map((r) => r.fullName).join(', ')}`,
      reason: 'Uneven active lead volume can slow first-response times and elevate overdue rates.',
      supportingData: `Average load: ${avgLoad} leads/rep vs ${overloadedReps[0].fullName}: ${overloadedReps[0].activeLeads} active leads.`,
      priority: 'High',
      executableAction: {
        kind: 'navigate_route',
        label: 'Open Team Page',
        route: 'team',
        requiresConfirmation: false,
      },
    });
  }

  if (report.summary.overdueFollowUps > 0) {
    recommendations.push({
      id: 'rec-team-fu',
      action: 'Coach reps on overdue follow-up discipline',
      reason: 'Pending overdue tasks leave qualified leads unworked.',
      supportingData: `${report.summary.overdueFollowUps} overdue follow-up(s) across the team.`,
      priority: 'High',
      executableAction: {
        kind: 'navigate_route',
        label: 'View Follow-ups',
        route: 'follow-ups',
        requiresConfirmation: false,
      },
    });
  }

  return {
    answer: `Across ${reps.length} team member(s), ${totalAssigned} assigned leads are tracked with ${report.summary.completedActivities} substantive activities and ${report.summary.overdueFollowUps} overdue follow-up(s). ${highestWinRep ? `${highestWinRep.fullName} holds the highest decided win rate at ${highestWinRep.conversionRate}%.` : 'No decided (Won/Lost) conversion rates are calculable yet.'} ${busiest ? `${busiest.fullName} carries the largest workload (${busiest.totalAssignedLeads} total leads, ${busiest.activeLeads} active).` : ''}`,
    analysisOrigin: 'rule_based_engine',
    intent: 'team_performance',
    scopeLabel,
    factsSummary: [
      `${reps.length} team member(s) analyzed; ${totalAssigned} total assigned leads.`,
      `Team completion rate: ${report.summary.followUpCompletionRate !== null ? `${report.summary.followUpCompletionRate}%` : 'N/A'}.`,
      report.summary.avgHoursToFirstContact !== null
        ? `Average time to first contact: ${report.summary.avgHoursToFirstContact}h (${report.summary.firstContactSampleSize} lead sample).`
        : 'Average time to first contact cannot be computed yet (no contact timestamps recorded).',
    ],
    limitations: [
      report.revenue.limitationSummary,
      ...(report.summary.avgHoursToFirstContact === null
        ? ['Average time to first contact is unavailable until substantive outreach activities are logged.']
        : []),
    ],
    metrics: [
      { label: 'Team Members', value: String(reps.length), tone: 'neutral' },
      { label: 'Completed Activities', value: String(report.summary.completedActivities), tone: 'blue' },
      { label: 'Overdue Follow-ups', value: String(report.summary.overdueFollowUps), tone: report.summary.overdueFollowUps > 0 ? 'rose' : 'neutral' },
      {
        label: 'Avg First Contact',
        value:
          report.summary.avgHoursToFirstContact !== null
            ? `${report.summary.avgHoursToFirstContact}h`
            : 'N/A',
        tone: 'neutral',
      },
    ],
    chart: {
      title: 'Assigned Leads per Representative',
      bars: sortedByActive.map((r) => ({
        label: r.fullName,
        value: r.totalAssignedLeads,
        displayValue: `${r.totalAssignedLeads} (${r.wonLeads} Won)`,
        tone: r.overdueFollowUps > 0 ? 'amber' : 'blue',
      })),
    },
    table,
    recommendations,
    suggestedFollowUps: [
      'Which sales representative has the most overdue follow-ups?',
      'Which leads require manager intervention?',
      'What should management focus on this week?',
    ],
    referencedLeadIds: [],
  };
}

function answerLeadSourceAnalysis(params: {
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { report, currency, scopeLabel } = params;
  const activeSources = report.leadSources.sources.filter((s) => s.totalLeads > 0);
  const topSource = report.leadSources.topConvertingSource;
  const highVolLowConv = report.leadSources.highVolumeLowConversionSources;

  const sorted = [...activeSources].sort(
    (a, b) => (b.conversionRate ?? -1) - (a.conversionRate ?? -1)
  );

  const table: AssistantTableData = {
    title: 'Lead Source Performance Breakdown',
    columns: ['Source', 'Leads', 'Qualified+', 'Won / Lost', 'Win Rate', 'Verdict', 'Est. Won Budget'],
    rows: sorted.map((s) => ({
      cells: [
        s.source,
        String(s.totalLeads),
        String(s.qualifiedLeads),
        `${s.wonLeads} / ${s.lostLeads}`,
        s.conversionRate !== null ? `${s.conversionRate}%` : 'N/A',
        s.qualityVerdict,
        formatCurrency(s.estimatedWonBudget, currency),
      ],
    })),
  };

  const answer =
    activeSources.length === 0
      ? 'No lead sources have recorded leads yet.'
      : `${topSource ? `${topSource} leads all channels in decided conversion quality` : 'No lead source has enough decided (Won/Lost) outcomes yet to determine a top-converting channel'}. ${highVolLowConv.length > 0 ? `${highVolLowConv.join(', ')} show high lead volume with low conversion rates, indicating lead qualification gaps rather than healthy sales growth.` : 'No source is currently flagged for high volume with poor conversion.'}`;

  const recommendations: AssistantRecommendation[] = [];
  if (topSource) {
    const meta = activeSources.find((s) => s.source === topSource)!;
    recommendations.push({
      id: 'rec-src-top',
      action: `Prioritize rapid response and capacity for ${topSource}`,
      reason: `${topSource} demonstrates the strongest qualification and conversion outcomes in your workspace.`,
      supportingData: `${meta.wonLeads} Won, ${meta.qualifiedLeads} Qualified+ out of ${meta.totalLeads} total leads.`,
      priority: 'High',
      executableAction: {
        kind: 'navigate_route',
        label: 'Inspect Leads',
        route: 'leads',
        requiresConfirmation: false,
      },
    });
  }
  if (highVolLowConv.length > 0) {
    recommendations.push({
      id: 'rec-src-audit',
      action: `Tighten intake qualification for ${highVolLowConv.join(', ')}`,
      reason: 'High lead volume without Won outcomes consumes rep follow-up capacity.',
      supportingData: `Flagged as High Volume / Low Conversion.`,
      priority: 'Medium',
      executableAction: {
        kind: 'navigate_route',
        label: 'View Analytics',
        route: 'analytics',
        requiresConfirmation: false,
      },
    });
  }

  return {
    answer,
    analysisOrigin: 'rule_based_engine',
    intent: 'lead_source_analysis',
    scopeLabel,
    factsSummary: [
      `${activeSources.length} lead source(s) contain recorded leads.`,
      ...(topSource
        ? [`Top converting source: ${topSource}.`]
        : ['No source currently meets the minimum decided-lead threshold for conversion ranking.']),
    ],
    limitations: [
      'Conversion rates are evaluated strictly from decided outcomes (Won vs Lost); volume alone is never treated as channel success.',
      report.revenue.limitationSummary,
    ],
    metrics: [
      { label: 'Active Sources', value: String(activeSources.length), tone: 'blue' },
      { label: 'Top Converting', value: topSource ?? 'Insufficient Data', tone: topSource ? 'emerald' : 'neutral' },
      {
        label: 'Low-Conv Warnings',
        value: String(highVolLowConv.length),
        tone: highVolLowConv.length > 0 ? 'amber' : 'neutral',
      },
    ],
    chart: {
      title: 'Leads & Won Count by Source',
      bars: sorted.map((s) => ({
        label: s.source,
        value: s.totalLeads,
        displayValue: `${s.totalLeads} leads (${s.wonLeads} Won)`,
        tone: s.qualityVerdict === 'Strong Performer' ? 'emerald' : s.qualityVerdict === 'High Volume / Low Conversion' ? 'amber' : 'blue',
      })),
    },
    table,
    recommendations,
    suggestedFollowUps: [
      'Identify our biggest pipeline risks.',
      'What actions could improve our conversion rate?',
    ],
    referencedLeadIds: [],
  };
}

function answerPipelineRisks(params: {
  leads: Lead[];
  intelligenceMap: Map<string, LeadIntelligence>;
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { leads, intelligenceMap, report, currency, viewerRole, scopeLabel } = params;
  const { pipeline } = report;

  const atRiskLeads = leads
    .filter((l) => intelligenceMap.get(l.id)?.temperature === 'At Risk')
    .sort(
      (a, b) =>
        (intelligenceMap.get(b.id)?.salesPriorityRank ?? 0) -
        (intelligenceMap.get(a.id)?.salesPriorityRank ?? 0)
    );

  const negotiationLeads = leads.filter((l) => l.status === 'Negotiation');
  const bottleneckText =
    pipeline.bottlenecks.length > 0
      ? pipeline.bottlenecks.map((b) => `${b.stage}: ${b.reason}`).join(' | ')
      : 'No severe single-stage bottleneck threshold triggered.';

  const table: AssistantTableData = {
    title: 'Pipeline Stage Concentration & Stagnation',
    columns: ['Stage', 'Lead Count', 'Share %', 'Stuck Count', 'Est. Budget'],
    rows: pipeline.stages.map((s) => ({
      cells: [
        s.stage,
        String(s.count),
        `${s.sharePercent}%`,
        pipeline.hasSufficientStageHistory ? String(s.stuckCount) : 'Insufficient history',
        formatCurrency(s.estimatedBudget, currency),
      ],
    })),
  };

  const recommendations: AssistantRecommendation[] = [];
  if (atRiskLeads.length > 0) {
    const topRisk = atRiskLeads[0];
    recommendations.push({
      id: 'rec-pipe-atrisk',
      action: `Unblock ${atRiskLeads.length} At-Risk lead(s) starting with ${topRisk.fullName}`,
      reason: intelligenceMap.get(topRisk.id)?.riskReasons[0] ?? 'Marked At Risk by Lead Intelligence.',
      supportingData: `${atRiskLeads.length} lead(s) classified At Risk.`,
      priority: 'Critical',
      executableAction: buildLeadRecommendationAction(
        topRisk,
        intelligenceMap.get(topRisk.id),
        viewerRole
      ),
    });
  }
  if (pipeline.bottlenecks.length > 0) {
    recommendations.push({
      id: 'rec-pipe-bottleneck',
      action: `Review ${pipeline.bottlenecks[0].stage} stage progression`,
      reason: pipeline.bottlenecks[0].reason,
      supportingData: `${pipeline.bottlenecks[0].leadCount} leads in ${pipeline.bottlenecks[0].stage}.`,
      priority: 'High',
      executableAction: {
        kind: 'navigate_route',
        label: 'Open Sales Pipeline',
        route: 'pipeline',
        requiresConfirmation: false,
      },
    });
  }

  return {
    answer: `Your pipeline contains ${pipeline.totalActiveLeads} active leads (${pipeline.qualifiedLeads} Qualified, ${pipeline.negotiationLeads} in Negotiation), with ${atRiskLeads.length} lead(s) flagged At Risk. Highest concentration stage: ${pipeline.highestConcentrationStage ?? 'None'}. ${bottleneckText}`,
    analysisOrigin: 'rule_based_engine',
    intent: 'pipeline_risks',
    scopeLabel,
    factsSummary: [
      `Active pipeline: ${pipeline.totalActiveLeads} leads (${negotiationLeads.length} in Negotiation).`,
      `${atRiskLeads.length} lead(s) classified At Risk; ${report.summary.overdueFollowUps} overdue follow-up(s).`,
      ...(pipeline.hasSufficientStageHistory
        ? [`${pipeline.stuckLeadsTotal} stuck lead(s) detected across ${pipeline.stuckEvaluatedLeadsTotal} leads with stage-history timestamps.`]
        : ['Historical activity/stage timestamps are insufficient to compute stuck duration for most leads.']),
    ],
    limitations: [
      ...(pipeline.hasSufficientStageHistory
        ? []
        : ['Stuck-lead detection requires prior activity or stage-change timestamps and is omitted where history does not exist.']),
      report.revenue.limitationSummary,
    ],
    metrics: [
      { label: 'Active Pipeline', value: String(pipeline.totalActiveLeads), tone: 'blue' },
      { label: 'Negotiation Stage', value: String(pipeline.negotiationLeads), tone: 'amber' },
      { label: 'At Risk Leads', value: String(atRiskLeads.length), tone: atRiskLeads.length > 0 ? 'rose' : 'neutral' },
      { label: 'Stuck Leads', value: String(pipeline.stuckLeadsTotal), tone: pipeline.stuckLeadsTotal > 0 ? 'amber' : 'neutral' },
    ],
    chart: {
      title: 'Lead Distribution Across Pipeline Stages',
      bars: pipeline.stages.map((s) => ({
        label: s.stage,
        value: s.count,
        displayValue: `${s.count} (${s.sharePercent}%)`,
        tone:
          s.stage === 'Won'
            ? 'emerald'
            : s.stage === 'Lost'
              ? 'rose'
              : s.stuckCount > 0
                ? 'amber'
                : 'blue',
      })),
    },
    table,
    recommendations,
    suggestedFollowUps: [
      'Which leads require manager intervention?',
      'Which ones are overdue?',
      'Analyze today\'s sales priorities.',
    ],
    referencedLeadIds: atRiskLeads.slice(0, 6).map((l) => l.id),
  };
}

function answerManagerIntervention(params: {
  leads: Lead[];
  intelligenceMap: Map<string, LeadIntelligence>;
  teamMembers: TeamMember[];
  currency: WorkspaceSettings['currency'];
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { leads, intelligenceMap, teamMembers, currency, viewerRole, scopeLabel } = params;
  const flagged = leads
    .filter((l) => intelligenceMap.get(l.id)?.needsManagerIntervention)
    .sort(
      (a, b) =>
        (intelligenceMap.get(b.id)?.salesPriorityRank ?? 0) -
        (intelligenceMap.get(a.id)?.salesPriorityRank ?? 0)
    );

  if (flagged.length === 0) {
    return {
      answer:
        'No active leads currently trigger manager intervention criteria (unassigned active leads, severe overdue follow-ups, or stalled high-value opportunities).',
      analysisOrigin: 'rule_based_engine',
      intent: 'manager_intervention',
      scopeLabel,
      factsSummary: ['0 leads currently flagged for manager intervention.'],
      limitations: [],
      metrics: [{ label: 'Intervention Queue', value: '0', tone: 'emerald' }],
      recommendations: [],
      suggestedFollowUps: [
        'Identify our biggest pipeline risks.',
        'Summarize the current sales performance.',
      ],
      referencedLeadIds: [],
    };
  }

  const table: AssistantTableData = {
    title: 'Leads Requiring Manager Intervention',
    columns: ['Lead', 'Stage', 'Owner', 'Est. Budget', 'Intervention Reason'],
    rows: flagged.slice(0, 8).map((l) => {
      const intel = intelligenceMap.get(l.id);
      return {
        leadId: l.id,
        cells: [
          l.accountName ? `${l.fullName} (${l.accountName})` : l.fullName,
          l.status,
          getOwnerName(l.assignedTo, teamMembers),
          l.budget > 0 ? formatCurrency(l.budget, currency) : 'Not set',
          intel?.interventionReasons.join('; ') || 'Needs review',
        ],
      };
    }),
  };

  const recommendations: AssistantRecommendation[] = flagged.slice(0, 3).map((l) => {
    const intel = intelligenceMap.get(l.id);
    return {
      id: `rec-int-${l.id}`,
      action: `${intel?.nextBestAction.action ?? 'Intervene on lead'}: ${l.fullName}`,
      reason: intel?.interventionReasons.join('; ') || 'Flagged by Lead Intelligence rules.',
      supportingData: `Owner: ${getOwnerName(l.assignedTo, teamMembers)} · Stage: ${l.status} · Budget: ${formatCurrency(l.budget, currency)}`,
      priority: 'Critical',
      executableAction: buildLeadRecommendationAction(l, intel, viewerRole),
    };
  });

  return {
    answer: `${flagged.length} lead(s) currently require manager intervention due to severe overdue follow-ups, missing ownership, or stalled high-value progression. Immediate review is recommended for ${flagged.slice(0, 3).map((l) => l.fullName).join(', ')}.`,
    analysisOrigin: 'rule_based_engine',
    intent: 'manager_intervention',
    scopeLabel,
    factsSummary: [
      `${flagged.length} active lead(s) match manager intervention thresholds.`,
      `Top flagged lead: ${flagged[0].fullName} (${intelligenceMap.get(flagged[0].id)?.interventionReasons[0] ?? 'Needs review'}).`,
    ],
    limitations: [],
    metrics: [
      { label: 'Intervention Leads', value: String(flagged.length), tone: 'rose' },
      {
        label: 'Unassigned Active',
        value: String(flagged.filter((l) => !l.assignedTo).length),
        tone: 'amber',
      },
    ],
    table,
    recommendations,
    suggestedFollowUps: [
      'Which sales representative has the most overdue follow-ups?',
      `Tell me more about ${flagged[0].fullName}.`,
    ],
    referencedLeadIds: flagged.slice(0, 8).map((l) => l.id),
  };
}

function answerWeeklyFocusOrConversion(params: {
  intent: 'weekly_focus' | 'conversion_improvement';
  leads: Lead[];
  intelligenceMap: Map<string, LeadIntelligence>;
  report: PerformanceIntelligenceReport;
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { intent, leads, intelligenceMap, report, viewerRole, scopeLabel } = params;
  const activeLeads = leads.filter((l) => l.status !== 'Won' && l.status !== 'Lost');
  const uncontactedNew = activeLeads.filter(
    (l) => l.status === 'New' && !l.lastContactAt
  );
  const negotiationUnscheduled = activeLeads.filter(
    (l) =>
      l.status === 'Negotiation' &&
      intelligenceMap.get(l.id)?.followUpHealth.status === 'Unscheduled'
  );
  const interventionCount = leads.filter(
    (l) => intelligenceMap.get(l.id)?.needsManagerIntervention
  ).length;

  const recommendations: AssistantRecommendation[] = [];

  if (report.summary.overdueFollowUps > 0) {
    recommendations.push({
      id: 'rec-wf-overdue',
      action: 'Eliminate all overdue follow-up tasks first',
      reason: 'Recovering missed follow-up commitments yields the fastest near-term conversion lift.',
      supportingData: `${report.summary.overdueFollowUps} overdue follow-up(s) currently open.`,
      priority: 'Critical',
      executableAction: {
        kind: 'navigate_route',
        label: 'Open Follow-ups',
        route: 'follow-ups',
        requiresConfirmation: false,
      },
    });
  }

  if (uncontactedNew.length > 0) {
    const firstNew = uncontactedNew[0];
    recommendations.push({
      id: 'rec-wf-new',
      action: `Complete first-touch outreach on ${uncontactedNew.length} uncontacted New lead(s)`,
      reason: 'Leads without initial contact decay quickly before qualification.',
      supportingData: `${uncontactedNew.length} New lead(s) have no logged outreach yet.`,
      priority: 'High',
      executableAction: {
        kind: 'lead_action',
        label: `Call ${firstNew.fullName}`,
        leadId: firstNew.id,
        leadName: firstNew.fullName,
        actionType: 'log_call',
        requiresConfirmation: true,
        confirmationPrompt: `Open call logger for ${firstNew.fullName}?`,
      },
    });
  }

  if (negotiationUnscheduled.length > 0) {
    const firstNeg = negotiationUnscheduled[0];
    recommendations.push({
      id: 'rec-wf-neg',
      action: `Schedule closing next steps for ${negotiationUnscheduled.length} unscheduled Negotiation deal(s)`,
      reason: 'Late-stage deals without pending tasks risk slipping out of the closing window.',
      supportingData: `${negotiationUnscheduled.length} Negotiation lead(s) have Unscheduled follow-up health.`,
      priority: 'High',
      executableAction: {
        kind: 'lead_action',
        label: `Schedule: ${firstNeg.fullName}`,
        leadId: firstNeg.id,
        leadName: firstNeg.fullName,
        actionType: 'schedule_follow_up',
        requiresConfirmation: true,
        confirmationPrompt: `Open follow-up scheduler for ${firstNeg.fullName}?`,
      },
    });
  }

  if (interventionCount > 0 && canViewAllCompanyLeads(viewerRole)) {
    recommendations.push({
      id: 'rec-wf-int',
      action: `Conduct manager review for ${interventionCount} flagged lead(s)`,
      reason: 'High-value or stalled deals require coaching or reassignment.',
      supportingData: `${interventionCount} lead(s) currently flagged for manager intervention.`,
      priority: 'High',
      executableAction: {
        kind: 'filter_leads',
        label: 'View Intervention Leads',
        interventionOnly: true,
        requiresConfirmation: false,
      },
    });
  }

  if (recommendations.length === 0 && activeLeads.length > 0) {
    recommendations.push({
      id: 'rec-wf-steady',
      action: 'Maintain current follow-up cadence on active opportunities',
      reason: 'No overdue follow-ups or uncontacted New leads are currently detected.',
      supportingData: `${activeLeads.length} active leads are on track.`,
      priority: 'Low',
      executableAction: {
        kind: 'navigate_route',
        label: 'Inspect Leads',
        route: 'leads',
        requiresConfirmation: false,
      },
    });
  }

  const answer =
    intent === 'weekly_focus'
      ? `Recommended focus this week based on your live pipeline: (1) Clear ${report.summary.overdueFollowUps} overdue follow-up(s), (2) Contact ${uncontactedNew.length} untouched New lead(s), and (3) Lock in next steps for ${negotiationUnscheduled.length} Negotiation deal(s) without scheduled follow-ups.${canViewAllCompanyLeads(viewerRole) && interventionCount > 0 ? ` Management should also review ${interventionCount} intervention-flagged lead(s).` : ''}`
      : `Highest-leverage actions to improve conversion rate (${report.revenue.decidedWinRate !== null ? `${report.revenue.decidedWinRate}% decided win rate` : 'no decided rate yet'}): reduce overdue follow-ups (${report.summary.overdueFollowUps}), establish first-touch calls for ${uncontactedNew.length} uncontacted New lead(s), and add scheduled next steps to ${negotiationUnscheduled.length} unscheduled Negotiation opportunity(s).`;

  return {
    answer,
    analysisOrigin: 'rule_based_engine',
    intent,
    scopeLabel,
    factsSummary: [
      `${report.summary.overdueFollowUps} overdue follow-up(s); follow-up completion rate: ${report.summary.followUpCompletionRate !== null ? `${report.summary.followUpCompletionRate}%` : 'N/A'}.`,
      `${uncontactedNew.length} New lead(s) lack first contact; ${negotiationUnscheduled.length} Negotiation deal(s) lack a scheduled follow-up.`,
    ],
    limitations: [
      'Recommendations reflect observed operational friction in Firestore records rather than causal A/B conversion experiments.',
    ],
    metrics: [
      { label: 'Overdue Follow-ups', value: String(report.summary.overdueFollowUps), tone: report.summary.overdueFollowUps > 0 ? 'rose' : 'neutral' },
      { label: 'Untouched New Leads', value: String(uncontactedNew.length), tone: uncontactedNew.length > 0 ? 'amber' : 'neutral' },
      { label: 'Unscheduled Negotiation', value: String(negotiationUnscheduled.length), tone: negotiationUnscheduled.length > 0 ? 'amber' : 'neutral' },
      {
        label: 'Decided Win Rate',
        value:
          report.revenue.decidedWinRate !== null
            ? `${report.revenue.decidedWinRate}%`
            : 'N/A',
        tone: 'blue',
      },
    ],
    recommendations,
    suggestedFollowUps: [
      'Analyze today\'s sales priorities.',
      'Identify our biggest pipeline risks.',
    ],
    referencedLeadIds: [...uncontactedNew, ...negotiationUnscheduled]
      .slice(0, 6)
      .map((l) => l.id),
  };
}

function answerRevenueAnalysis(params: {
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { report, currency, scopeLabel } = params;
  const { revenue } = report;

  return {
    answer: `Your CRM does not record verified closed-deal invoice amounts or closing dates—only estimated lead budgets. Across your visible scope, ${revenue.wonCount} Won lead(s) carry ${formatCurrency(revenue.estimatedWonBudget, currency)} in estimated Won budgets, and active pipeline leads carry ${formatCurrency(revenue.estimatedActivePipelineBudget, currency)} in estimated pipeline budgets (not confirmed revenue).`,
    analysisOrigin: 'rule_based_engine',
    intent: 'revenue_analysis',
    scopeLabel,
    factsSummary: [
      `Won leads: ${revenue.wonCount} (estimated lead budgets totaling ${formatCurrency(revenue.estimatedWonBudget, currency)}).`,
      `Active pipeline leads: ${report.pipeline.totalActiveLeads} (estimated lead budgets totaling ${formatCurrency(revenue.estimatedActivePipelineBudget, currency)}).`,
      `Budget field coverage: ${revenue.budgetCoveragePercent}% (${revenue.leadsWithBudgetCount} with budget > 0, ${revenue.leadsMissingBudgetCount} missing/zero).`,
    ],
    limitations: [
      revenue.limitationSummary,
      ...(revenue.hasHistoricalTrends
        ? []
        : [`Monthly trend history has only ${revenue.historicalMonthsCount} month(s); multi-month financial trend lines are unavailable.`]),
    ],
    metrics: [
      { label: 'Confirmed Revenue', value: 'Not Tracked', detail: 'No verified deal-value field', tone: 'neutral' },
      { label: 'Est. Won Budgets', value: formatCurrency(revenue.estimatedWonBudget, currency), detail: `${revenue.wonCount} Won lead(s)`, tone: 'emerald' },
      { label: 'Est. Active Budgets', value: formatCurrency(revenue.estimatedActivePipelineBudget, currency), detail: 'Not guaranteed revenue', tone: 'blue' },
      { label: 'Budget Coverage', value: `${revenue.budgetCoveragePercent}%`, tone: 'neutral' },
    ],
    chart: revenue.hasHistoricalTrends
      ? {
          title: 'Monthly Estimated Won Budget',
          subtitle: 'Derived from lead budgets on Won leads by creation month (not confirmed invoice close dates)',
          bars: revenue.monthlyTrends.map((m) => ({
            label: m.monthLabel,
            value: m.estimatedWonBudget,
            displayValue: formatCurrency(m.estimatedWonBudget, currency),
            tone: 'emerald',
          })),
        }
      : undefined,
    recommendations: [
      {
        id: 'rec-rev-budget',
        action: 'Populate missing budget estimates on active opportunities',
        reason: 'Incomplete budget fields lower the accuracy of pipeline sizing.',
        supportingData: `${revenue.leadsMissingBudgetCount} lead(s) currently have $0 or unpopulated budget estimates.`,
        priority: revenue.leadsMissingBudgetCount > 0 ? 'Medium' : 'Low',
        executableAction: {
          kind: 'navigate_route',
          label: 'Open Analytics',
          route: 'analytics',
          requiresConfirmation: false,
        },
      },
    ],
    suggestedFollowUps: [
      'Summarize the current sales performance.',
      'Which lead sources generate the best conversions?',
    ],
    referencedLeadIds: [],
  };
}

function answerAutomationOverview(params: {
  input: SalesAssistantQueryInput;
  scopeLabel: string;
}): SalesAssistantResponse {
  const { input, scopeLabel } = params;
  const metrics = input.automationMetrics;

  if (!metrics) {
    return {
      answer:
        'Automation metrics were not provided in this session context. Open the Automations workspace to inspect configured rules and execution logs.',
      analysisOrigin: 'rule_based_engine',
      intent: 'automation_overview',
      scopeLabel,
      factsSummary: ['Automation engine state unavailable in query context.'],
      limitations: ['Workflow rules and logs persist in browser storage per company workspace.'],
      metrics: [],
      recommendations: [
        {
          id: 'rec-auto-open',
          action: 'Inspect Automations dashboard',
          reason: 'Manage rule triggers, conditions, and dry-run tests directly.',
          supportingData: 'Automations module available in navigation.',
          priority: 'Low',
          executableAction: {
            kind: 'navigate_route',
            label: 'Open Automations',
            route: 'automations',
            requiresConfirmation: false,
          },
        },
      ],
      suggestedFollowUps: ['Summarize the current sales performance.'],
      referencedLeadIds: [],
    };
  }

  return {
    answer: `You have ${metrics.totalWorkflows} configured workflow(s) (${metrics.activeWorkflows} active, ${metrics.disabledWorkflows} disabled). Scoped execution history records ${metrics.totalExecutions} run(s): ${metrics.successfulExecutions} successful, ${metrics.partialExecutions} partial, ${metrics.failedExecutions} failed, and ${metrics.blockedExecutions} blocked.`,
    analysisOrigin: 'rule_based_engine',
    intent: 'automation_overview',
    scopeLabel,
    factsSummary: [
      `Configured: ${metrics.totalWorkflows} (${metrics.activeWorkflows} active).`,
      `Runs: ${metrics.totalExecutions} total (${metrics.successfulExecutions} success, ${metrics.failedExecutions + metrics.blockedExecutions} failed/blocked).`,
    ],
    limitations: [
      'Workflow rules and execution logs are stored locally per company browser session.',
    ],
    metrics: [
      { label: 'Active Workflows', value: String(metrics.activeWorkflows), tone: 'emerald' },
      { label: 'Successful Runs', value: String(metrics.successfulExecutions), tone: 'blue' },
      {
        label: 'Failed / Blocked',
        value: String(metrics.failedExecutions + metrics.blockedExecutions),
        tone: metrics.failedExecutions + metrics.blockedExecutions > 0 ? 'rose' : 'neutral',
      },
      {
        label: 'Needs Attention',
        value: String(metrics.workflowsRequiringAttention.length),
        tone: metrics.workflowsRequiringAttention.length > 0 ? 'amber' : 'neutral',
      },
    ],
    recommendations: [
      {
        id: 'rec-auto-inspect',
        action:
          metrics.workflowsRequiringAttention.length > 0
            ? 'Review workflows flagged for attention'
            : 'Test or refine workflow templates in Automations',
        reason:
          metrics.workflowsRequiringAttention.length > 0
            ? `${metrics.workflowsRequiringAttention.length} workflow(s) encountered configuration or execution issues.`
            : 'Ensure automated follow-up and escalation rules match current team capacity.',
        supportingData: `${metrics.totalWorkflows} workflow(s) configured.`,
        priority: metrics.workflowsRequiringAttention.length > 0 ? 'High' : 'Low',
        executableAction: {
          kind: 'navigate_route',
          label: 'Open Automations',
          route: 'automations',
          requiresConfirmation: false,
        },
      },
    ],
    suggestedFollowUps: ['What should management focus on this week?'],
    referencedLeadIds: [],
  };
}

function answerLeadLookup(params: {
  lead: Lead;
  activities: ActivityEvent[];
  intelligenceMap: Map<string, LeadIntelligence>;
  teamMembers: TeamMember[];
  currency: WorkspaceSettings['currency'];
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const {
    lead,
    activities,
    intelligenceMap,
    teamMembers,
    currency,
    viewerRole,
    scopeLabel,
  } = params;
  const intel = intelligenceMap.get(lead.id);
  const leadActs = activities.filter((a) => a.leadId === lead.id).slice(0, 5);
  const ownerName = getOwnerName(lead.assignedTo, teamMembers);

  const table: AssistantTableData = {
    title: `Recent Activity Log (${leadActs.length})`,
    columns: ['Date', 'Type', 'Summary', 'Logged By'],
    rows:
      leadActs.length > 0
        ? leadActs.map((a) => ({
            cells: [formatShortDate(a.createdAt), a.type, a.summary, a.createdByName],
          }))
        : [{ cells: ['—', '—', 'No interactions recorded yet.', '—'] }],
  };

  return {
    answer: `${lead.fullName}${lead.accountName ? ` (${lead.accountName})` : ''} is currently in stage ${lead.status} with priority ${lead.priority}, assigned to ${ownerName}. Lead Intelligence evaluates this opportunity as ${intel?.temperature ?? 'N/A'} (score ${intel?.score ?? 0}/100) with follow-up health "${intel?.followUpHealth.label ?? 'Unknown'}". Recommended next step: ${intel?.nextBestAction.action ?? 'Inspect lead details'}.`,
    analysisOrigin: 'rule_based_engine',
    intent: 'lead_lookup',
    scopeLabel,
    factsSummary: [
      `Source: ${lead.source} · Interested product: ${lead.interestedProduct || 'Not specified'} · Estimated budget: ${lead.budget > 0 ? formatCurrency(lead.budget, currency) : 'Not set'}.`,
      `Last contact: ${lead.lastContactAt ? formatShortDate(lead.lastContactAt) : 'Never contacted'} · Logged activities: ${leadActs.length}.`,
      ...(intel?.riskReasons.length
        ? [`Risk flags: ${intel.riskReasons.join('; ')}.`]
        : []),
    ],
    limitations: [
      'Budget represents an estimated lead value, not a confirmed deal contract.',
    ],
    metrics: [
      { label: 'Lead Score', value: intel ? `${intel.score}/100` : 'N/A', tone: intel?.temperature === 'Hot Lead' ? 'emerald' : intel?.temperature === 'At Risk' ? 'rose' : 'blue' },
      { label: 'Temperature', value: intel?.temperature ?? 'N/A', tone: 'neutral' },
      { label: 'Follow-up Health', value: intel?.followUpHealth.label ?? 'Unknown', tone: intel?.followUpHealth.status === 'Overdue' ? 'rose' : 'neutral' },
      { label: 'Est. Budget', value: lead.budget > 0 ? formatCurrency(lead.budget, currency) : 'Not set', tone: 'neutral' },
    ],
    table,
    recommendations: [
      {
        id: `rec-lookup-${lead.id}`,
        action: intel?.nextBestAction.action ?? `Review ${lead.fullName}`,
        reason: intel?.nextBestAction.reason ?? 'Keep lead progression moving forward.',
        supportingData: `Stage: ${lead.status} · Follow-up Health: ${intel?.followUpHealth.label ?? 'Unknown'}`,
        priority:
          intel?.nextBestAction.priority === 'Critical' ||
          intel?.nextBestAction.priority === 'High'
            ? intel.nextBestAction.priority
            : 'Medium',
        executableAction: buildLeadRecommendationAction(lead, intel, viewerRole),
      },
    ],
    suggestedFollowUps: [
      "Analyze today's sales priorities.",
      'Identify our biggest pipeline risks.',
    ],
    referencedLeadIds: [lead.id],
  };
}

function answerExecutiveSummary(params: {
  leads: Lead[];
  intelligenceMap: Map<string, LeadIntelligence>;
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
}): SalesAssistantResponse {
  const { leads, intelligenceMap, report, currency, viewerRole, scopeLabel } = params;
  const { summary, pipeline, revenue, leadSources } = report;

  const hotCount = leads.filter(
    (l) => intelligenceMap.get(l.id)?.temperature === 'Hot Lead'
  ).length;
  const atRiskCount = leads.filter(
    (l) => intelligenceMap.get(l.id)?.temperature === 'At Risk'
  ).length;

  const topInsight = report.insights[0];
  const recommendations: AssistantRecommendation[] = [];

  if (summary.overdueFollowUps > 0) {
    recommendations.push({
      id: 'rec-exec-fu',
      action: `Resolve ${summary.overdueFollowUps} overdue follow-up(s)`,
      reason: 'Overdue follow-ups represent immediate pipeline risk.',
      supportingData: `${summary.overdueFollowUps} pending follow-ups past due date.`,
      priority: 'Critical',
      executableAction: {
        kind: 'navigate_route',
        label: 'Open Follow-ups',
        route: 'follow-ups',
        requiresConfirmation: false,
      },
    });
  }

  if (atRiskCount > 0) {
    recommendations.push({
      id: 'rec-exec-risk',
      action: `Inspect ${atRiskCount} At-Risk lead(s)`,
      reason: 'Leads flagged At Risk show overdue follow-ups, staleness, or missing ownership.',
      supportingData: `${atRiskCount} of ${pipeline.totalActiveLeads} active leads are At Risk.`,
      priority: 'High',
      executableAction: {
        kind: 'filter_leads',
        label: 'View At-Risk Leads',
        temperature: 'At Risk',
        requiresConfirmation: false,
      },
    });
  }

  return {
    answer: `Summary (${scopeLabel}): ${summary.totalLeads} total leads (${pipeline.totalActiveLeads} active, ${pipeline.wonLeads} Won, ${pipeline.lostLeads} Lost), ${hotCount} Hot and ${atRiskCount} At Risk. Follow-up completion stands at ${summary.followUpCompletionRate !== null ? `${summary.followUpCompletionRate}%` : 'N/A'} with ${summary.overdueFollowUps} overdue task(s). ${topInsight ? `Key finding: ${topInsight.title} — ${topInsight.whatDataShows}` : ''}`,
    analysisOrigin: 'rule_based_engine',
    intent: 'executive_summary',
    scopeLabel,
    factsSummary: [
      `Pipeline: ${pipeline.totalActiveLeads} active (${pipeline.qualifiedLeads} Qualified, ${pipeline.negotiationLeads} Negotiation), ${pipeline.wonLeads} Won, ${pipeline.lostLeads} Lost.`,
      `Decided win rate: ${revenue.decidedWinRate !== null ? `${revenue.decidedWinRate}%` : 'N/A'} · Top converting source: ${leadSources.topConvertingSource ?? 'Insufficient data'}.`,
      `Estimated Won budgets: ${formatCurrency(revenue.estimatedWonBudget, currency)} (not verified closed deal revenue).`,
    ],
    limitations: [
      revenue.limitationSummary,
      ...(revenue.hasHistoricalTrends
        ? []
        : [`Historical trends require >= 2 months of lead data (currently ${revenue.historicalMonthsCount} month).`]),
    ],
    metrics: [
      { label: 'Total / Active Leads', value: `${summary.totalLeads} / ${pipeline.totalActiveLeads}`, tone: 'blue' },
      { label: 'Decided Win Rate', value: revenue.decidedWinRate !== null ? `${revenue.decidedWinRate}%` : 'N/A', tone: 'emerald' },
      { label: 'Overdue Follow-ups', value: String(summary.overdueFollowUps), tone: summary.overdueFollowUps > 0 ? 'rose' : 'neutral' },
      { label: 'Hot / At Risk', value: `${hotCount} / ${atRiskCount}`, tone: atRiskCount > 0 ? 'amber' : 'neutral' },
    ],
    chart: {
      title: 'Pipeline Stage Volume',
      bars: pipeline.stages.map((s) => ({
        label: s.stage,
        value: s.count,
        displayValue: String(s.count),
        tone: s.stage === 'Won' ? 'emerald' : s.stage === 'Lost' ? 'rose' : 'blue',
      })),
    },
    recommendations,
    suggestedFollowUps: canViewAllCompanyLeads(viewerRole)
      ? [
          'Give me a team performance report.',
          'Identify our biggest pipeline risks.',
          'What should management focus on this week?',
        ]
      : [
          "Analyze today's sales priorities.",
          'Which of my leads have overdue follow-ups?',
        ],
    referencedLeadIds: leads
      .filter((l) => intelligenceMap.get(l.id)?.temperature === 'At Risk')
      .slice(0, 6)
      .map((l) => l.id),
  };
}

function answerFollowUpDrilldown(params: {
  question: string;
  lastTurn: AssistantConversationTurn;
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  intelligenceMap: Map<string, LeadIntelligence>;
  teamMembers: TeamMember[];
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  viewerRole: SalesAssistantQueryInput['viewerRole'];
  scopeLabel: string;
  isCompanyScope: boolean;
  refDate: Date;
}): SalesAssistantResponse {
  const {
    question,
    lastTurn,
    leads,
    intelligenceMap,
    teamMembers,
    report,
    currency,
    viewerRole,
    scopeLabel,
    isCompanyScope,
  } = params;
  const q = normalizeText(question);

  const referencedSet = new Set(lastTurn.referencedLeadIds ?? []);
  const contextLeads =
    referencedSet.size > 0
      ? leads.filter((l) => referencedSet.has(l.id))
      : leads.filter((l) => l.status !== 'Won' && l.status !== 'Lost');

  if (includesAny(q, ['overdue'])) {
    const overdueSubset = contextLeads.filter(
      (l) => intelligenceMap.get(l.id)?.followUpHealth.status === 'Overdue'
    );
    if (overdueSubset.length === 0) {
      return {
        answer:
          'None of the leads referenced in the previous answer currently have overdue follow-ups.',
        analysisOrigin: 'rule_based_engine',
        intent: 'follow_up_drilldown',
        scopeLabel,
        factsSummary: [`0 of ${contextLeads.length} referenced lead(s) are overdue.`],
        limitations: [],
        metrics: [{ label: 'Overdue in Subset', value: '0', tone: 'emerald' }],
        recommendations: [],
        suggestedFollowUps: ["Analyze today's sales priorities."],
        referencedLeadIds: contextLeads.map((l) => l.id),
      };
    }

    const { table } = buildLeadPriorityRows(
      overdueSubset,
      intelligenceMap,
      teamMembers,
      currency,
      8
    );

    return {
      answer: `${overdueSubset.length} lead(s) from the previous analysis currently have overdue follow-ups: ${overdueSubset.map((l) => l.fullName).join(', ')}.`,
      analysisOrigin: 'rule_based_engine',
      intent: 'follow_up_drilldown',
      scopeLabel,
      factsSummary: [
        `${overdueSubset.length} overdue lead(s) identified from ${contextLeads.length} referenced opportunities.`,
      ],
      limitations: [],
      metrics: [{ label: 'Overdue Leads', value: String(overdueSubset.length), tone: 'rose' }],
      table,
      recommendations: [
        {
          id: `rec-fu-drill-${overdueSubset[0].id}`,
          action: `Contact or reschedule ${overdueSubset[0].fullName} immediately`,
          reason: intelligenceMap.get(overdueSubset[0].id)?.followUpHealth.detail ?? 'Overdue follow-up task.',
          supportingData: `Stage: ${overdueSubset[0].status}`,
          priority: 'Critical',
          executableAction: buildLeadRecommendationAction(
            overdueSubset[0],
            intelligenceMap.get(overdueSubset[0].id),
            viewerRole
          ),
        },
      ],
      suggestedFollowUps: [
        `Tell me more about ${overdueSubset[0].fullName}.`,
        'What actions could improve our conversion rate?',
      ],
      referencedLeadIds: overdueSubset.map((l) => l.id),
    };
  }

  if (includesAny(q, ['who owns', 'owner', 'assigned'])) {
    if (!isCompanyScope) {
      return {
        answer: `In your Personal Rep Scope, all ${contextLeads.length} referenced lead(s) are assigned to or created by you (${getOwnerName(params.leads[0]?.assignedTo ?? '', teamMembers)}). Company-wide owner comparisons require manager permissions.`,
        analysisOrigin: 'rule_based_engine',
        intent: 'follow_up_drilldown',
        scopeLabel,
        factsSummary: [`${contextLeads.length} lead(s) in personal scope.`],
        limitations: [],
        metrics: [],
        recommendations: [],
        suggestedFollowUps: ["Analyze today's sales priorities."],
        referencedLeadIds: contextLeads.map((l) => l.id),
      };
    }

    const counts = new Map<string, number>();
    for (const l of contextLeads) {
      const name = getOwnerName(l.assignedTo, teamMembers);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    return {
      answer: `Ownership breakdown for the ${contextLeads.length} referenced lead(s): ${Array.from(counts.entries()).map(([name, c]) => `${name} (${c})`).join(', ')}.`,
      analysisOrigin: 'rule_based_engine',
      intent: 'follow_up_drilldown',
      scopeLabel,
      factsSummary: Array.from(counts.entries()).map(([name, c]) => `${name}: ${c} lead(s)`),
      limitations: [],
      metrics: [{ label: 'Referenced Leads', value: String(contextLeads.length), tone: 'blue' }],
      recommendations: [],
      suggestedFollowUps: ['Give me a team performance report.'],
      referencedLeadIds: contextLeads.map((l) => l.id),
    };
  }

  if (includesAny(q, ['top one', 'first one', 'more detail', 'tell me more']) && contextLeads.length > 0) {
    return answerLeadLookup({
      lead: contextLeads[0],
      activities: params.activities,
      intelligenceMap,
      teamMembers,
      currency,
      viewerRole,
      scopeLabel,
    });
  }

  if (includesAny(q, ['how do we fix', 'how can we fix', 'what should'])) {
    return answerWeeklyFocusOrConversion({
      intent: 'conversion_improvement',
      leads,
      intelligenceMap,
      report,
      viewerRole,
      scopeLabel,
    });
  }

  // Default follow-up drilldown: show detailed table of referenced leads
  if (contextLeads.length > 0) {
    const { table } = buildLeadPriorityRows(
      contextLeads,
      intelligenceMap,
      teamMembers,
      currency,
      8
    );
    const totalBudget = contextLeads.reduce((s, l) => s + (l.budget || 0), 0);

    return {
      answer: `Follow-up breakdown for the ${contextLeads.length} referenced opportunity(s) (combined estimated budget: ${formatCurrency(totalBudget, currency)}).`,
      analysisOrigin: 'rule_based_engine',
      intent: 'follow_up_drilldown',
      scopeLabel,
      factsSummary: [
        `${contextLeads.length} lead(s) in current conversation context.`,
        `Combined estimated lead budget: ${formatCurrency(totalBudget, currency)}.`,
      ],
      limitations: [report.revenue.limitationSummary],
      metrics: [
        { label: 'Context Leads', value: String(contextLeads.length), tone: 'blue' },
        { label: 'Combined Est. Budget', value: formatCurrency(totalBudget, currency), tone: 'neutral' },
      ],
      table,
      recommendations: [],
      suggestedFollowUps: [
        'Which ones are overdue?',
        'What actions could improve our conversion rate?',
      ],
      referencedLeadIds: contextLeads.map((l) => l.id),
    };
  }

  return answerExecutiveSummary({
    leads,
    intelligenceMap,
    report,
    currency,
    viewerRole,
    scopeLabel,
  });
}

export function runDeterministicSalesAssistant(
  input: SalesAssistantQueryInput
): SalesAssistantResponse {
  const {
    leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    report,
    scopeLabel,
    isCompanyScope,
    refDate,
  } = scopeInputs(input);

  const { intent, matchedLead, lastTurn } = classifyIntent(
    input.question,
    isCompanyScope,
    leads,
    input.history
  );

  // RBAC block must trigger even before checking empty lead counts
  if (intent === 'unauthorized_scope') {
    const ownOverdue = followUps.filter(
      (f) => !f.completed && Boolean(f.dueDate) && f.dueDate < toLocalDateKey(refDate)
    ).length;

    return {
      answer: `Access scope (${scopeLabel}): Your Sales Representative permissions restrict visibility to your own assigned or created leads (${leads.length} visible). Company-wide representative comparisons, other teammates' overdue follow-ups, and full-company rankings are restricted to Sales Managers and Company Administrators. In your own scope, you currently have ${report.pipeline.totalActiveLeads} active lead(s) and ${ownOverdue} overdue follow-up(s).`,
      analysisOrigin: 'rule_based_engine',
      intent: 'unauthorized_scope',
      scopeLabel,
      factsSummary: [
        `Authorized scope: ${leads.length} lead(s), ${followUps.length} follow-up(s), ${ownOverdue} overdue.`,
        'Other team members’ performance and lead records are excluded by RBAC policy.',
      ],
      limitations: [
        'Company-wide rep comparisons require Sales Manager or Company Admin permissions.',
      ],
      metrics: [
        { label: 'Your Leads', value: String(leads.length), tone: 'blue' },
        { label: 'Your Active Deals', value: String(report.pipeline.totalActiveLeads), tone: 'neutral' },
        { label: 'Your Overdue Tasks', value: String(ownOverdue), tone: ownOverdue > 0 ? 'rose' : 'emerald' },
      ],
      recommendations: [
        {
          id: 'rec-rbac-own',
          action: 'Review your personal sales priorities today',
          reason: 'Focus on the highest-scoring and overdue leads assigned to you.',
          supportingData: `${report.pipeline.totalActiveLeads} active leads in your queue.`,
          priority: ownOverdue > 0 ? 'High' : 'Medium',
          executableAction: {
            kind: 'navigate_route',
            label: 'Open My Leads',
            route: 'leads',
            requiresConfirmation: false,
          },
        },
      ],
      suggestedFollowUps: [
        "Analyze today's sales priorities.",
        'Which of my leads have overdue follow-ups?',
      ],
      referencedLeadIds: [],
    };
  }

  if (intent === 'unsupported') {
    return {
      answer:
        'I am SmartSales’ deterministic Sales Intelligence Analyst. I can only answer questions grounded in your authorized CRM data (leads, follow-ups, activities, pipeline stages, lead sources, estimated budgets, and team workload)—and I do not send external emails/messages or connect to an external LLM API. Try asking about today’s priorities, overdue follow-ups, pipeline bottlenecks, lead source conversion, or team performance.',
      analysisOrigin: 'rule_based_engine',
      intent: 'unsupported',
      scopeLabel,
      factsSummary: [
        `Live workspace scope ready: ${leads.length} lead(s), ${activities.length} activity event(s), ${followUps.length} follow-up(s).`,
      ],
      limitations: [
        'No external generative LLM backend is connected; unsupported open-ended or off-domain queries are declined rather than guessed.',
      ],
      metrics: [],
      recommendations: [],
      suggestedFollowUps: getSuggestedPromptsForRole(input.viewerRole),
      referencedLeadIds: [],
    };
  }

  if (leads.length === 0) {
    return buildEmptyResponse(scopeLabel, intent);
  }

  if (intent === 'lead_lookup' && matchedLead) {
    return answerLeadLookup({
      lead: matchedLead,
      activities,
      intelligenceMap,
      teamMembers,
      currency: input.currency,
      viewerRole: input.viewerRole,
      scopeLabel,
    });
  }

  if (intent === 'follow_up_drilldown' && lastTurn) {
    return answerFollowUpDrilldown({
      question: input.question,
      lastTurn,
      leads,
      activities,
      followUps,
      intelligenceMap,
      teamMembers,
      report,
      currency: input.currency,
      viewerRole: input.viewerRole,
      scopeLabel,
      isCompanyScope,
      refDate,
    });
  }

  switch (intent) {
    case 'daily_priorities':
      return answerDailyPriorities({
        leads,
        intelligenceMap,
        teamMembers,
        report,
        currency: input.currency,
        viewerRole: input.viewerRole,
        scopeLabel,
      });
    case 'sales_decline_diagnostics':
      return answerSalesDeclineDiagnostics({
        leads,
        followUps,
        intelligenceMap,
        report,
        viewerRole: input.viewerRole,
        scopeLabel,
      });
    case 'team_overdue_followups':
      return answerTeamOverdueFollowUps({
        report,
        followUps,
        leads,
        refDate,
        scopeLabel,
        isCompanyScope,
      });
    case 'team_performance':
      return answerTeamPerformance({
        report,
        currency: input.currency,
        scopeLabel,
      });
    case 'lead_source_analysis':
      return answerLeadSourceAnalysis({
        report,
        currency: input.currency,
        scopeLabel,
      });
    case 'pipeline_risks':
      return answerPipelineRisks({
        leads,
        intelligenceMap,
        report,
        currency: input.currency,
        viewerRole: input.viewerRole,
        scopeLabel,
      });
    case 'manager_intervention':
      return answerManagerIntervention({
        leads,
        intelligenceMap,
        teamMembers,
        currency: input.currency,
        viewerRole: input.viewerRole,
        scopeLabel,
      });
    case 'weekly_focus':
    case 'conversion_improvement':
      return answerWeeklyFocusOrConversion({
        intent,
        leads,
        intelligenceMap,
        report,
        viewerRole: input.viewerRole,
        scopeLabel,
      });
    case 'revenue_analysis':
      return answerRevenueAnalysis({
        report,
        currency: input.currency,
        scopeLabel,
      });
    case 'automation_overview':
      return answerAutomationOverview({
        input,
        scopeLabel,
      });
    case 'executive_summary':
    default:
      return answerExecutiveSummary({
        leads,
        intelligenceMap,
        report,
        currency: input.currency,
        viewerRole: input.viewerRole,
        scopeLabel,
      });
  }
}

export const DeterministicSalesAssistantProvider: SalesAssistantProvider = {
  id: 'deterministic_sales_intelligence_query_engine_v1',
  origin: 'rule_based_engine',
  async analyzeQuestion(
    input: SalesAssistantQueryInput
  ): Promise<SalesAssistantResponse> {
    return runDeterministicSalesAssistant(input);
  },
};

export async function querySalesAssistant(
  input: SalesAssistantQueryInput,
  provider: SalesAssistantProvider = DeterministicSalesAssistantProvider
): Promise<SalesAssistantResponse> {
  return provider.analyzeQuestion(input);
}

// Re-export LeadStatus to ensure type usage stays aligned with CRM domain
export type { LeadStatus };
