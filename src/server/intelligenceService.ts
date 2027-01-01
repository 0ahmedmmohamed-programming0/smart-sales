import crypto from 'node:crypto';
import { Type } from '@google/genai';
import { assertValidFirestoreId } from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  GeminiUnavailableError,
  generateGeminiStructuredJson,
  isServerGeminiConfigured,
  sanitizeForPrompt,
} from './geminiClient.ts';
import {
  DEFAULT_COMPANY_TIMEZONE,
  listCompanyMeetings,
} from './meetingService.ts';
import {
  getDateKeyInTimezone,
  hashKey,
  normalizeCacheQuestion,
  readDailyAnalytics,
  writeDailyAnalytics,
} from './aiCache.ts';
import type { SavedBriefingDigest } from './aiCache.ts';
import { computeDashboardIntelligenceSummary, evaluateLeadsMap } from '../services/leadIntelligence.ts';
import { evaluatePerformanceIntelligence } from '../services/salesPerformanceIntelligence.ts';
import type {
  ActivityEvent,
  FollowUp,
  Lead,
  LeadPriority,
  LeadSource,
  LeadStatus,
  TeamMember,
  UserRole,
} from '../types/crm.ts';
import type {
  AlertPreferences,
  DailySalesBriefing,
  EnterpriseAuditEntry,
  EnterpriseEmployeeReportRow,
  EnterpriseIntelligenceReport,
  EnterpriseWorkspaceConfig,
  ExplainableInsight,
  MeetingRecord,
  NlCrmQueryFilterSpec,
  NlCrmQueryResponse,
  ReportingPeriodPreset,
  SmartAlert,
} from '../types/enterprise.ts';

const ALL_STAGES: LeadStatus[] = [
  'New',
  'Contacted',
  'Qualified',
  'Negotiation',
  'Won',
  'Lost',
];

const ALL_SOURCES: LeadSource[] = [
  'Inbound Web',
  'LinkedIn',
  'Partner Referral',
  'Outbound',
  'Product Trial',
];

const DEFAULT_ALERT_PREFERENCES: AlertPreferences = {
  overdueFollowUps: true,
  uncontactedHighPriority: true,
  performanceDecline: true,
  upcomingMeetings: true,
  pipelineRisk: true,
  inAppBanner: true,
};

function toIso(val: unknown, fallback = ''): string {
  if (val && typeof val === 'object' && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return fallback;
}

function mapLead(d: Record<string, unknown>, id: string, companyId: string): Lead {
  return {
    id: String(d.id ?? id),
    companyId,
    fullName: String(d.fullName ?? ''),
    accountName: String(d.accountName ?? ''),
    roleTitle: String(d.roleTitle ?? ''),
    phone: String(d.phone ?? ''),
    email: String(d.email ?? ''),
    source: (d.source as LeadSource) ?? 'Inbound Web',
    status: (d.status as LeadStatus) ?? 'New',
    assignedTo: String(d.assignedTo ?? ''),
    notes: String(d.notes ?? ''),
    interestedProduct: String(d.interestedProduct ?? ''),
    budget: Number(d.budget ?? 0),
    priority: (d.priority as LeadPriority) ?? 'Normal',
    createdBy: String(d.createdBy ?? ''),
    createdAt: toIso(d.createdAt),
    updatedAt: toIso(d.updatedAt),
    lastContactAt: d.lastContactAt ? toIso(d.lastContactAt) : null,
    nextFollowUpAt: d.nextFollowUpAt ? toIso(d.nextFollowUpAt) : null,
  };
}

function mapActivity(d: Record<string, unknown>, id: string, companyId: string): ActivityEvent {
  return {
    id: String(d.id ?? id),
    companyId,
    leadId: String(d.leadId ?? ''),
    leadName: String(d.leadName ?? ''),
    type: (d.type as ActivityEvent['type']) ?? 'note',
    summary: String(d.summary ?? ''),
    previousStatus: String(d.previousStatus ?? ''),
    newStatus: String(d.newStatus ?? ''),
    leadAssignedTo: String(d.leadAssignedTo ?? ''),
    createdBy: String(d.createdBy ?? ''),
    createdByName: String(d.createdByName ?? ''),
    createdAt: toIso(d.createdAt),
  };
}

function mapFollowUp(d: Record<string, unknown>, id: string, companyId: string): FollowUp {
  return {
    id: String(d.id ?? id),
    companyId,
    leadId: String(d.leadId ?? ''),
    leadName: String(d.leadName ?? ''),
    leadAccount: String(d.leadAccount ?? ''),
    assignedTo: String(d.assignedTo ?? ''),
    type: (d.type as FollowUp['type']) ?? 'Call',
    priority: (d.priority as FollowUp['priority']) ?? 'Normal',
    title: String(d.title ?? ''),
    dueDate: String(d.dueDate ?? ''),
    dueTime: String(d.dueTime ?? ''),
    dueAt: toIso(d.dueAt),
    completed: Boolean(d.completed),
    completedAt: d.completedAt ? toIso(d.completedAt) : null,
    createdBy: String(d.createdBy ?? ''),
    createdAt: toIso(d.createdAt),
    updatedAt: toIso(d.updatedAt),
  };
}

function mapTeamMember(d: Record<string, unknown>, id: string, companyId: string): TeamMember {
  const fullName = String(d.fullName ?? 'Team Member');
  return {
    uid: String(d.uid ?? id),
    companyId,
    fullName,
    email: String(d.email ?? ''),
    role: (d.role as UserRole) ?? 'sales_rep',
    jobTitle: String(d.jobTitle ?? ''),
    region: String(d.region ?? ''),
    status: (d.status as TeamMember['status']) ?? 'Active',
    quota: Number(d.quota ?? 0),
    closedRevenue: Number(d.closedRevenue ?? 0),
    winRate: Number(d.winRate ?? 0),
    avgResponseHours: Number(d.avgResponseHours ?? 0),
    avatarUrl: String(d.avatarUrl ?? ''),
    initials: fullName.slice(0, 2).toUpperCase(),
    createdAt: toIso(d.createdAt),
    updatedAt: toIso(d.updatedAt),
  };
}

async function loadCompanyDatasets(db: AdminFirestoreLike, companyId: string) {
  const safeCompanyId = assertValidFirestoreId(companyId, 'companyId');
  const [leadsSnap, actSnap, fuSnap, teamSnap, meetings] = await Promise.all([
    db.collection(`companies/${safeCompanyId}/leads`).limit(400).get(),
    db.collection(`companies/${safeCompanyId}/activities`).limit(400).get(),
    db.collection(`companies/${safeCompanyId}/followUps`).limit(400).get(),
    db.collection(`companies/${safeCompanyId}/users`).limit(150).get(),
    listCompanyMeetings({ db, companyId: safeCompanyId, limitCount: 250 }),
  ]);

  const leads = leadsSnap.docs.map((d) => mapLead(d.data() ?? {}, d.id, safeCompanyId));
  const activities = actSnap.docs.map((d) => mapActivity(d.data() ?? {}, d.id, safeCompanyId));
  const followUps = fuSnap.docs.map((d) => mapFollowUp(d.data() ?? {}, d.id, safeCompanyId));
  const teamMembers = teamSnap.docs.map((d) => mapTeamMember(d.data() ?? {}, d.id, safeCompanyId));

  return { leads, activities, followUps, teamMembers, meetings };
}

function scopeDatasetsForActor(
  data: Awaited<ReturnType<typeof loadCompanyDatasets>>,
  actorUid: string,
  actorRole: UserRole
) {
  if (actorRole !== 'sales_rep') {
    return data;
  }
  const leads = data.leads.filter(
    (l) => l.assignedTo === actorUid || l.createdBy === actorUid
  );
  const leadIds = new Set(leads.map((l) => l.id));
  const activities = data.activities.filter(
    (a) => leadIds.has(a.leadId) || a.createdBy === actorUid
  );
  const followUps = data.followUps.filter(
    (f) =>
      f.assignedTo === actorUid ||
      f.createdBy === actorUid ||
      leadIds.has(f.leadId)
  );
  const meetings = data.meetings.filter(
    (m) =>
      m.assignedEmployeeUid === actorUid ||
      (m.leadId ? leadIds.has(m.leadId) : false)
  );
  const teamMembers = data.teamMembers.filter((m) => m.uid === actorUid);
  return { leads, activities, followUps, teamMembers, meetings };
}

export function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Per-instance fallback cache for the model-written briefing narrative.
 *
 * The durable copy lives in Firestore (aiDailyAnalytics). When the Admin SDK is
 * unavailable - missing credentials, denied IAM, or a degraded database - the
 * briefing must still be produced, and a single instance should not pay for the
 * model call on every request. This map keys on company + day + scope, exactly
 * like the durable document, and is intentionally process-local.
 */
const briefingNarrativeCache = new Map<string, string>();
const BRIEFING_CACHE_MAX_ENTRIES = 200;

function briefingCacheKey(companyId: string, dateKey: string, scopeKey: string): string {
  return `${companyId}::${dateKey}::${scopeKey}`;
}

function readBriefingNarrativeCache(companyId: string, dateKey: string, scopeKey: string): string | undefined {
  return briefingNarrativeCache.get(briefingCacheKey(companyId, dateKey, scopeKey));
}

function writeBriefingNarrativeCache(companyId: string, dateKey: string, scopeKey: string, narrative: string): void {
  if (briefingNarrativeCache.size >= BRIEFING_CACHE_MAX_ENTRIES) {
    const oldest = briefingNarrativeCache.keys().next().value;
    if (oldest !== undefined) briefingNarrativeCache.delete(oldest);
  }
  briefingNarrativeCache.set(briefingCacheKey(companyId, dateKey, scopeKey), narrative);
}

export async function getEnterpriseWorkspaceConfig(
  db: AdminFirestoreLike,
  companyId: string
): Promise<EnterpriseWorkspaceConfig> {
  const safeId = assertValidFirestoreId(companyId, 'companyId');
  const snap = await db.doc(`companies/${safeId}/enterpriseSettings/config`).get();
  if (!snap.exists) {
    return {
      companyId: safeId,
      timezone: DEFAULT_COMPANY_TIMEZONE,
      alertPreferences: { ...DEFAULT_ALERT_PREFERENCES },
      updatedAt: new Date(0).toISOString(),
    };
  }
  const data = snap.data() ?? {};
  const tz =
    typeof data.timezone === 'string' && isValidIanaTimezone(data.timezone)
      ? data.timezone
      : DEFAULT_COMPANY_TIMEZONE;
  const prefs = (data.alertPreferences ?? {}) as Partial<AlertPreferences>;
  return {
    companyId: safeId,
    timezone: tz,
    alertPreferences: {
      overdueFollowUps: prefs.overdueFollowUps ?? true,
      uncontactedHighPriority: prefs.uncontactedHighPriority ?? true,
      performanceDecline: prefs.performanceDecline ?? true,
      upcomingMeetings: prefs.upcomingMeetings ?? true,
      pipelineRisk: prefs.pipelineRisk ?? true,
      inAppBanner: prefs.inAppBanner ?? true,
    },
    updatedByUid: typeof data.updatedByUid === 'string' ? data.updatedByUid : undefined,
    updatedAt: toIso(data.updatedAt, new Date(0).toISOString()),
  };
}

export async function saveEnterpriseWorkspaceConfig(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  timezone?: string;
  alertPreferences?: Partial<AlertPreferences>;
  nowMs?: () => number;
}): Promise<EnterpriseWorkspaceConfig> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const current = await getEnterpriseWorkspaceConfig(params.db, safeId);
  const nextTz = params.timezone?.trim() || current.timezone;
  if (!isValidIanaTimezone(nextTz)) {
    throw new Error(`INVALID_TIMEZONE: "${nextTz}" is not a valid IANA timezone.`);
  }
  const nowIso = new Date((params.nowMs ?? Date.now)()).toISOString();
  const nextConfig: EnterpriseWorkspaceConfig = {
    companyId: safeId,
    timezone: nextTz,
    alertPreferences: {
      ...current.alertPreferences,
      ...(params.alertPreferences ?? {}),
    },
    updatedByUid: params.actorUid,
    updatedAt: nowIso,
  };
  await params.db
    .doc(`companies/${safeId}/enterpriseSettings/config`)
    .set(nextConfig as unknown as Record<string, unknown>, { merge: true });
  return nextConfig;
}

export async function appendEnterpriseAuditEntry(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  category: EnterpriseAuditEntry['category'];
  action: string;
  details: string;
  targetId?: string;
  nowMs?: () => number;
}): Promise<EnterpriseAuditEntry> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const now = (params.nowMs ?? Date.now)();
  const entry: EnterpriseAuditEntry = {
    id: `aud_${now}_${crypto.randomBytes(4).toString('hex')}`,
    companyId: safeId,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    category: params.category,
    action: params.action,
    details: params.details.slice(0, 1200),
    targetId: params.targetId,
    createdAt: new Date(now).toISOString(),
  };
  await params.db
    .doc(`companies/${safeId}/enterpriseAudit/${entry.id}`)
    .create(entry as unknown as Record<string, unknown>);
  return entry;
}

export async function listEnterpriseAuditEntries(params: {
  db: AdminFirestoreLike;
  companyId: string;
  limitCount?: number;
}): Promise<EnterpriseAuditEntry[]> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const snap = await params.db
    .collection(`companies/${safeId}/enterpriseAudit`)
    .orderBy('createdAt', 'desc')
    .limit(params.limitCount ?? 50)
    .get();
  return snap.docs.map((d) => d.data() as unknown as EnterpriseAuditEntry);
}

function resolvePeriodBounds(params: {
  period: ReportingPeriodPreset;
  customStartIso?: string;
  customEndIso?: string;
  nowMs: number;
  timezone: string;
}): { startMs: number; endMs: number } {
  const endMs = params.customEndIso
    ? new Date(params.customEndIso).getTime()
    : params.nowMs;
  const safeEnd = Number.isNaN(endMs) ? params.nowMs : endMs;

  if (params.period === 'custom' && params.customStartIso) {
    const startMs = new Date(params.customStartIso).getTime();
    if (!Number.isNaN(startMs) && startMs <= safeEnd) {
      return { startMs, endMs: safeEnd };
    }
  }

  if (params.period === 'today') {
    const todayKey = getDateKeyInTimezone(new Date(params.nowMs), params.timezone);
    const startMs = new Date(`${todayKey}T00:00:00Z`).getTime() - 4 * 3600_000;
    return { startMs, endMs: safeEnd };
  }

  const days =
    params.period === '7d' ? 7 : params.period === '90d' ? 90 : 30;
  return {
    startMs: safeEnd - days * 24 * 60 * 60_000,
    endMs: safeEnd,
  };
}

function isInWindow(iso: string | null | undefined, startMs: number, endMs: number): boolean {
  if (!iso) return false;
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return false;
  return ms >= startMs && ms <= endMs;
}

export async function generateEnterpriseIntelligenceReport(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorRole: UserRole;
  period?: ReportingPeriodPreset;
  customStartIso?: string;
  customEndIso?: string;
  nowMs?: () => number;
}): Promise<EnterpriseIntelligenceReport> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const now = (params.nowMs ?? Date.now)();
  const period: ReportingPeriodPreset = params.period ?? '30d';

  const [config, rawData] = await Promise.all([
    getEnterpriseWorkspaceConfig(params.db, safeCompanyId),
    loadCompanyDatasets(params.db, safeCompanyId),
  ]);
  const data = scopeDatasetsForActor(rawData, params.actorUid, params.actorRole);

  const bounds = resolvePeriodBounds({
    period,
    customStartIso: params.customStartIso,
    customEndIso: params.customEndIso,
    nowMs: now,
    timezone: config.timezone,
  });

  const periodLeads = data.leads.filter(
    (l) =>
      isInWindow(l.createdAt, bounds.startMs, bounds.endMs) ||
      isInWindow(l.updatedAt, bounds.startMs, bounds.endMs)
  );
  const newLeadsInPeriod = data.leads.filter((l) =>
    isInWindow(l.createdAt, bounds.startMs, bounds.endMs)
  ).length;
  const periodActivities = data.activities.filter((a) =>
    isInWindow(a.createdAt, bounds.startMs, bounds.endMs)
  );
  const periodMeetings = data.meetings.filter(
    (m) =>
      m.status !== 'cancelled' &&
      isInWindow(m.startAtIso, bounds.startMs, bounds.endMs)
  );

  const intelMap = evaluateLeadsMap(
    data.leads,
    data.activities,
    data.followUps,
    new Date(now)
  );
  // Exactly the numbers the Overview page renders under "customer analysis",
  // computed by the same function, so the briefing can never disagree with them.
  const perf = evaluatePerformanceIntelligence({
    leads: data.leads,
    activities: data.activities,
    followUps: data.followUps,
    teamMembers: data.teamMembers,
    intelligenceMap: intelMap,
    viewerUid: params.actorUid,
    viewerRole: params.actorRole,
    referenceDate: new Date(now),
  });

  const uncontactedHighPriorityLeads = data.leads.filter(
    (l) =>
      l.priority === 'High' &&
      l.status === 'New' &&
      !l.lastContactAt
  ).length;

  const totalLeadsCount = data.leads.length;
  const stageDistribution = ALL_STAGES.map((stage) => {
    const items = data.leads.filter((l) => l.status === stage);
    const estimatedBudget = items.reduce((sum, l) => sum + (l.budget || 0), 0);
    return {
      stage,
      count: items.length,
      estimatedBudget,
      sharePercent:
        totalLeadsCount > 0 ? Math.round((items.length / totalLeadsCount) * 100) : 0,
    };
  });

  const sourcePerformance = ALL_SOURCES.map((source) => {
    const items = data.leads.filter((l) => l.source === source);
    const won = items.filter((l) => l.status === 'Won');
    const closed = items.filter((l) => l.status === 'Won' || l.status === 'Lost');
    return {
      source,
      count: items.length,
      wonCount: won.length,
      winRate:
        closed.length > 0 ? Math.round((won.length / closed.length) * 100) : null,
      estimatedBudget: items.reduce((s, l) => s + (l.budget || 0), 0),
    };
  });

  const employees: EnterpriseEmployeeReportRow[] = data.teamMembers.map((member) => {
    const repRow = perf.teamPerformance.find((r) => r.uid === member.uid);
    const repLeads = data.leads.filter((l) => l.assignedTo === member.uid);
    const repActive = repLeads.filter(
      (l) => l.status !== 'Won' && l.status !== 'Lost'
    );
    const repWon = repLeads.filter((l) => l.status === 'Won');
    const repLost = repLeads.filter((l) => l.status === 'Lost');
    const repMeetings = periodMeetings.filter(
      (m) => m.assignedEmployeeUid === member.uid
    ).length;
    const repActivities = periodActivities.filter(
      (a) => a.createdBy === member.uid || a.leadAssignedTo === member.uid
    ).length;

    return {
      uid: member.uid,
      fullName: member.fullName,
      role: member.role,
      region: member.region,
      totalLeads: repLeads.length,
      activeLeads: repActive.length,
      wonLeads: repWon.length,
      lostLeads: repLost.length,
      winRate: repRow?.conversionRate ?? null,
      estimatedWonBudget: repWon.reduce((s, l) => s + (l.budget || 0), 0),
      pipelineBudget: repActive.reduce((s, l) => s + (l.budget || 0), 0),
      activitiesLogged: repActivities,
      meetingsHeld: repMeetings,
      overdueFollowUps: repRow?.overdueFollowUps ?? 0,
      avgResponseHours: member.avgResponseHours > 0 ? member.avgResponseHours : null,
      trend: repRow?.trendDirection ?? 'insufficient_data',
    };
  });

  const insights: ExplainableInsight[] = [];

  if (perf.summary.overdueFollowUps > 0) {
    insights.push({
      id: 'ins_overdue_followups',
      keyPrefix: 'ins.overdue',
      params: { count: perf.summary.overdueFollowUps, active: perf.summary.activeLeads },
      title: 'Overdue Follow-Up Discipline Gap',
      severity: perf.summary.overdueFollowUps >= 5 ? 'critical' : 'warning',
      whatHappened: `${perf.summary.overdueFollowUps} scheduled follow-up tasks are past their due date across your active pipeline.`,
      whyItHappened:
        'Follow-up tasks remain unmarked as completed after their scheduled date, increasing customer response lag.',
      supportingMetrics: [
        `Overdue tasks: ${perf.summary.overdueFollowUps}`,
        `Active pipeline leads: ${perf.summary.activeLeads}`,
      ],
      managementAttention:
        'Review rep follow-up queues and reallocate overdue accounts before buyers disengage.',
      recommendedNextAction:
        'Open the Follow-ups Queue in Leads to clear or reschedule overdue items today.',
      basis: 'measured',
    });
  }

  if (uncontactedHighPriorityLeads > 0) {
    insights.push({
      id: 'ins_uncontacted_high',
      keyPrefix: 'ins.uncontacted',
      params: { count: uncontactedHighPriorityLeads },
      title: 'High-Priority Leads Awaiting First Touch',
      severity: 'critical',
      whatHappened: `${uncontactedHighPriorityLeads} High-priority New leads have zero recorded outreach activity.`,
      whyItHappened:
        'Inbound or manually created priority opportunities have not yet received an initial logged call, meeting, or email.',
      supportingMetrics: [
        `Uncontacted High-priority leads: ${uncontactedHighPriorityLeads}`,
      ],
      managementAttention:
        'Speed-to-lead directly drives qualification rate; assign or trigger immediate contact.',
      recommendedNextAction:
        'Use Meeting Coordinator to book discovery calls or schedule immediate call follow-ups.',
      basis: 'measured',
    });
  }

  for (const b of perf.pipeline.bottlenecks.slice(0, 2)) {
    const stageMetric = perf.pipeline.stages.find((s) => s.stage === b.stage);
    insights.push({
      id: `ins_bottleneck_${b.stage}`,
      keyPrefix: 'ins.bottleneck',
      params: { count: b.stuckCount, total: b.leadCount, stage: b.stage },
      title: `Pipeline Bottleneck at ${b.stage}`,
      severity: 'warning',
      whatHappened: `${b.stuckCount} of ${b.leadCount} deals in "${b.stage}" have stalled without recent contact.`,
      whyItHappened: b.reason,
      supportingMetrics: [
        `Stage leads: ${b.leadCount}`,
        `Stalled count: ${b.stuckCount}`,
        `Estimated stage budget: $${Math.round(stageMetric?.estimatedBudget ?? 0).toLocaleString('en-US')}`,
      ],
      managementAttention:
        'Inspect stalled stage opportunities during weekly deal review and clear next-step blockers.',
      recommendedNextAction: `Audit stalled ${b.stage} opportunities in Leads > Pipeline Board.`,
      basis: 'measured',
    });
  }

  const decliningReps = employees.filter((e) => e.trend === 'declining');
  if (decliningReps.length > 0) {
    insights.push({
      id: 'ins_rep_decline',
      keyPrefix: 'ins.decline',
      params: { names: decliningReps.map((r) => r.fullName).join('، ') },
      title: 'Rep Conversion or Activity Decline Detected',
      severity: 'warning',
      whatHappened: `${decliningReps.map((r) => r.fullName).join(', ')} show declining recent conversion or follow-up momentum.`,
      whyItHappened:
        'Recent win rate or activity cadence dropped compared to baseline closed-deal history.',
      supportingMetrics: decliningReps.map(
        (r) => `${r.fullName}: ${r.wonLeads} Won, ${r.overdueFollowUps} Overdue`
      ),
      managementAttention:
        'Schedule a 1:1 pipeline coaching session and inspect late-stage objection patterns.',
      recommendedNextAction:
        'Open AI Workspace > Sales & Marketing Copilot to generate targeted objection coaching.',
      basis: 'measured',
    });
  }

  const topSources = sourcePerformance
    .filter((s) => s.count > 0)
    .sort((a, b) => b.wonCount - a.wonCount || b.estimatedBudget - a.estimatedBudget || b.count - a.count);
  if (topSources.length > 0) {
    const leader = topSources[0];
    insights.push({
      id: 'ins_source_attribution',
      keyPrefix: 'ins.source',
      params: {
        source: leader.source,
        count: leader.count,
        won: leader.wonCount,
        budget: '$' + Math.round(leader.estimatedBudget).toLocaleString('en-US'),
      },
      title: `Top Lead Source Momentum: ${leader.source}`,
      severity: leader.wonCount > 0 ? 'positive' : 'info',
      whatHappened: `${leader.source} accounts for ${leader.count} leads with ${leader.wonCount} Won deals and $${Math.round(leader.estimatedBudget).toLocaleString('en-US')} in tracked estimated budget.`,
      whyItHappened:
        leader.wonCount > 0
          ? `${leader.source} demonstrates proven deal conversion compared with lower-converting channels.`
          : `${leader.source} drives active lead volume, though closed-won conversions remain limited in the current sample.`,
      supportingMetrics: [
        `Leads from ${leader.source}: ${leader.count}`,
        `Won deals: ${leader.wonCount}`,
        `Estimated budget: $${Math.round(leader.estimatedBudget).toLocaleString('en-US')}`,
      ],
      managementAttention:
        'Validate whether lead quality and rep follow-up speed match channel acquisition volume.',
      recommendedNextAction:
        'Review channel conversion comparisons in Reports or ask Sales & Marketing Copilot for budget reallocation ideas.',
      basis: 'measured',
    });
  }

  if (perf.summary.activeLeads > 0 && perf.revenue.estimatedActivePipelineBudget > 0) {
    const negotiationStage = stageDistribution.find((s) => s.stage === 'Negotiation');
    insights.push({
      id: 'ins_active_pipeline_focus',
      keyPrefix: 'ins.pipeline',
      params: {
        active: perf.summary.activeLeads,
        budget: '$' + Math.round(perf.revenue.estimatedActivePipelineBudget).toLocaleString('en-US'),
        negotiation: negotiationStage?.count ?? 0,
        meetings: periodMeetings.length,
      },
      title: 'Active Pipeline Closing Concentration',
      severity: 'info',
      whatHappened: `${perf.summary.activeLeads} active pipeline leads represent $${Math.round(perf.revenue.estimatedActivePipelineBudget).toLocaleString('en-US')} in estimated pipeline budget (${negotiationStage?.count ?? 0} in Negotiation).`,
      whyItHappened:
        'Open deals remain concentrated in active qualification and late-stage negotiation phases.',
      supportingMetrics: [
        `Active pipeline leads: ${perf.summary.activeLeads}`,
        `Negotiation stage count: ${negotiationStage?.count ?? 0}`,
        `Meetings held/scheduled: ${periodMeetings.length}`,
      ],
      managementAttention:
        'Prioritize decision-maker meetings on late-stage active deals rather than only adding top-of-funnel volume.',
      recommendedNextAction:
        'Coordinate executive decision reviews for high-budget active leads in Meetings.',
      basis: 'measured',
    });
  }

  if (insights.length === 0) {
    insights.push({
      id: 'ins_healthy_baseline',
      keyPrefix: 'ins.healthy',
      params: { newLeads: newLeadsInPeriod, meetings: periodMeetings.length },
      title: 'Pipeline Operating Within Normal Guardrails',
      severity: 'positive',
      whatHappened: `${newLeadsInPeriod} new leads and ${periodMeetings.length} non-cancelled meetings tracked in selected period.`,
      whyItHappened:
        'No overdue follow-up spikes, uncontacted high-priority leads, or stalled bottlenecks detected.',
      supportingMetrics: [
        `Total leads: ${data.leads.length}`,
        `Active pipeline: ${perf.summary.activeLeads}`,
        `Period leads touched: ${periodLeads.length}`,
      ],
      managementAttention:
        'Maintain outreach cadence and focus on highest-budget Qualified & Negotiation deals.',
      recommendedNextAction:
        'Run a Sales & Marketing Copilot funnel optimization review to expand pipeline coverage.',
      basis: 'measured',
    });
  }

  return {
    companyId: safeCompanyId,
    period,
    startDateIso: new Date(bounds.startMs).toISOString(),
    endDateIso: new Date(bounds.endMs).toISOString(),
    generatedAt: new Date(now).toISOString(),
    timezone: config.timezone,
    summary: {
      totalLeads: data.leads.length,
      newLeadsInPeriod,
      activePipelineCount: perf.summary.activeLeads,
      wonCount: perf.summary.wonLeads,
      lostCount: perf.summary.lostLeads,
      conversionRate: perf.summary.overallConversionRate,
      estimatedPipelineBudget: perf.revenue.estimatedActivePipelineBudget,
      estimatedWonBudget: perf.revenue.estimatedWonBudget,
      overdueFollowUps: perf.summary.overdueFollowUps,
      uncontactedHighPriorityLeads,
      meetingsInPeriod: periodMeetings.length,
      activitiesInPeriod: periodActivities.length,
    },
    stageDistribution,
    sourcePerformance,
    employees,
    insights,
    bottlenecks: perf.pipeline.bottlenecks.map((b) => ({
      stage: b.stage,
      leadCount: b.leadCount,
      stalledCount: b.stuckCount,
      detail: b.reason,
    })),
    forecastingNotice: perf.revenue.limitationSummary,
  };
}

export async function generateDailySalesBriefing(params: {
  /** Optional: omit when the caller supplies `datasetsOverride`. */
  db?: AdminFirestoreLike | null;
  companyId: string;
  actorUid: string;
  actorRole: UserRole;
  nowMs?: () => number;
  geminiApiKeyOverride?: string | null;
  /**
   * Datasets supplied by the caller (the browser already holds them) so the
   * briefing can be produced without any Admin SDK / Firestore read.
   */
  datasetsOverride?: Awaited<ReturnType<typeof loadCompanyDatasets>>;
  timezoneOverride?: string;
}): Promise<DailySalesBriefing> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const now = (params.nowMs ?? Date.now)();
  let config: { timezone: string };
  let rawData: Awaited<ReturnType<typeof loadCompanyDatasets>>;
  if (params.datasetsOverride) {
    rawData = params.datasetsOverride;
    config = { timezone: params.timezoneOverride || 'Africa/Cairo' };
  } else {
    if (!params.db) {
      throw new Error(
        'ADMIN_SDK_UNAVAILABLE: no database handle and no client-supplied datasets for the daily briefing.'
      );
    }
    [config, rawData] = await Promise.all([
      getEnterpriseWorkspaceConfig(params.db, safeId),
      loadCompanyDatasets(params.db, safeId),
    ]);
  }
  const data = scopeDatasetsForActor(rawData, params.actorUid, params.actorRole);

  const dateKey = getDateKeyInTimezone(new Date(now), config.timezone);
  const newLeadsToday = data.leads.filter((l) => {
    if (!l.createdAt) return false;
    return getDateKeyInTimezone(new Date(l.createdAt), config.timezone) === dateKey;
  }).length;
  const activitiesToday = data.activities.filter((a) => {
    if (!a.createdAt) return false;
    return getDateKeyInTimezone(new Date(a.createdAt), config.timezone) === dateKey;
  }).length;

  const pendingFollowUpsList = data.followUps.filter((f) => !f.completed);
  const overdueFollowUpsList = pendingFollowUpsList.filter((f) => {
    if (!f.dueAt) return false;
    return new Date(f.dueAt).getTime() < now;
  });

  const upcomingMeetings = data.meetings
    .filter((m) => {
      if (m.status === 'cancelled') return false;
      const ms = new Date(m.startAtIso).getTime();
      return ms >= now - 30 * 60_000 && ms <= now + 48 * 3600_000;
    })
    .sort((a, b) => a.startAtIso.localeCompare(b.startAtIso))
    .slice(0, 6);

  const uncontactedHighPriority = data.leads.filter(
    (l) => l.priority === 'High' && l.status === 'New' && !l.lastContactAt
  );

  const intelMap = evaluateLeadsMap(
    data.leads,
    data.activities,
    data.followUps,
    new Date(now)
  );
  const intelSummary = computeDashboardIntelligenceSummary(
    data.leads,
    intelMap,
    data.followUps,
    new Date(now)
  );
  const atRiskLeadNames = data.leads
    .filter((l) => intelMap.get(l.id)?.temperature === 'At Risk')
    .sort((a, b) => (b.budget ?? 0) - (a.budget ?? 0))
    .map((l) => l.fullName)
    .filter(Boolean);

  const perf = evaluatePerformanceIntelligence({
    leads: data.leads,
    activities: data.activities,
    followUps: data.followUps,
    teamMembers: data.teamMembers,
    intelligenceMap: intelMap,
    viewerUid: params.actorUid,
    viewerRole: params.actorRole,
    referenceDate: new Date(now),
  });

  const employeeHighlights: DailySalesBriefing['employeeHighlights'] = perf.teamPerformance
    .slice(0, 5)
    .map((rep) => {
      const needsAttention = rep.overdueFollowUps > 0 || rep.trendDirection === 'declining';
      return {
        uid: rep.uid,
        fullName: rep.fullName,
        tone: needsAttention ? 'attention' : 'positive',
        summary: `${rep.totalAssignedLeads} assigned · ${rep.wonLeads} Won · ${rep.overdueFollowUps} overdue follow-ups`,
        summaryItem: { key: 'brief.emp.summary', params: { assigned: rep.totalAssignedLeads, won: rep.wonLeads, overdue: rep.overdueFollowUps } },
      };
    });

  const opportunities: string[] = [];
  if (atRiskLeadNames.length > 0) {
    opportunities.push(
      `${intelSummary.atRiskLeadsCount} lead(s) are At Risk - the most valuable is ${atRiskLeadNames[0]}.`
    );
  }
  const hotNegotiation = data.leads.filter(
    (l) => l.status === 'Negotiation' || l.status === 'Qualified'
  );
  if (hotNegotiation.length > 0) {
    const topDeal = [...hotNegotiation].sort((a, b) => b.budget - a.budget)[0];
    opportunities.push(
      `${hotNegotiation.length} opportunities in Qualified/Negotiation led by ${topDeal.fullName}${topDeal.accountName ? ` (${topDeal.accountName})` : ''}.`
    );
  }
  if (upcomingMeetings.length > 0) {
    opportunities.push(
      `${upcomingMeetings.length} scheduled customer/team meeting(s) within the next 48 hours.`
    );
  }
  if (opportunities.length === 0) {
    opportunities.push('Capture and qualify new leads to populate near-term closing opportunities.');
  }

  const opportunityItems: { key: string; params?: Record<string, string | number> }[] = [];
  if (atRiskLeadNames.length > 0) {
    opportunityItems.push({
      key: 'brief.opp.atRisk',
      params: { count: intelSummary.atRiskLeadsCount, name: atRiskLeadNames[0] },
    });
  }
  if (hotNegotiation.length > 0) {
    const topOpp = [...hotNegotiation].sort((a, b) => b.budget - a.budget)[0];
    opportunityItems.push({
      key: 'brief.opp.negotiation',
      params: {
        count: hotNegotiation.length,
        name: topOpp.fullName,
        account: topOpp.accountName ? ` (${topOpp.accountName})` : '',
      },
    });
  }
  if (upcomingMeetings.length > 0) {
    opportunityItems.push({ key: 'brief.opp.meetings', params: { count: upcomingMeetings.length } });
  }
  if (opportunityItems.length === 0) opportunityItems.push({ key: 'brief.opp.default' });


  const warnings: string[] = [];
  if (intelSummary.atRiskLeadsCount > 0) {
    warnings.push(`${intelSummary.atRiskLeadsCount} lead(s) flagged At Risk and need immediate follow-up.`);
  }
  if (intelSummary.managerInterventionCount > 0) {
    warnings.push(`${intelSummary.managerInterventionCount} lead(s) need manager intervention.`);
  }
  if (overdueFollowUpsList.length > 0) {
    warnings.push(`${overdueFollowUpsList.length} overdue follow-up task(s) require completion or rescheduling.`);
  }
  if (uncontactedHighPriority.length > 0) {
    warnings.push(`${uncontactedHighPriority.length} High-priority New lead(s) still have zero logged outreach.`);
  }
  if (perf.pipeline.bottlenecks.length > 0) {
    warnings.push(
      `Pipeline bottleneck detected in ${perf.pipeline.bottlenecks[0].stage} (${perf.pipeline.bottlenecks[0].stuckCount} stalled).`
    );
  }

  const nextActions: string[] = [];
  if (uncontactedHighPriority.length > 0) {
    nextActions.push(`Assign immediate discovery outreach for ${uncontactedHighPriority[0].fullName}.`);
  }
  if (overdueFollowUpsList.length > 0) {
    nextActions.push(`Clear top overdue task: "${overdueFollowUpsList[0].title}" (${overdueFollowUpsList[0].leadName}).`);
  }
  if (upcomingMeetings.length > 0) {
    nextActions.push(`Confirm agenda & attendance readiness for "${upcomingMeetings[0].title}".`);
  }
  if (nextActions.length === 0) {
    nextActions.push('Review pipeline conversion pacing in Reports or launch a Copilot strategy check.');
  }

  // The headline must say the same thing the warnings below it say, and both
  // must match the customer-analysis numbers on the dashboard.
  const atRiskCount = intelSummary.atRiskLeadsCount;
  const headline =
    atRiskCount > 0
      ? `${atRiskCount} lead(s) at risk and ${overdueFollowUpsList.length} overdue follow-ups need attention today.`
      : warnings.length > 0
        ? `${overdueFollowUpsList.length} overdue follow-ups and ${upcomingMeetings.length} upcoming meetings need attention today.`
        : `${newLeadsToday} new leads today · ${upcomingMeetings.length} upcoming meetings · ${pendingFollowUpsList.length} open follow-ups.`;

  const headlineItem: { key: string; params: Record<string, string | number> } =
    atRiskCount > 0
      ? {
          key: 'brief.headline.risk',
          params: { atRisk: atRiskCount, overdue: overdueFollowUpsList.length },
        }
      : warnings.length > 0
        ? { key: 'brief.headline.attention', params: { overdue: overdueFollowUpsList.length, meetings: upcomingMeetings.length } }
        : { key: 'brief.headline.summary', params: { leads: newLeadsToday, meetings: upcomingMeetings.length, followUps: pendingFollowUpsList.length } };

  const warningItems: { key: string; params?: Record<string, string | number> }[] = [];
  if (intelSummary.atRiskLeadsCount > 0) {
    warningItems.push({ key: 'brief.warn.atRisk', params: { count: intelSummary.atRiskLeadsCount } });
  }
  if (intelSummary.managerInterventionCount > 0) {
    warningItems.push({
      key: 'brief.warn.intervention',
      params: { count: intelSummary.managerInterventionCount },
    });
  }
  if (overdueFollowUpsList.length > 0) warningItems.push({ key: 'brief.warn.overdue', params: { count: overdueFollowUpsList.length } });
  if (uncontactedHighPriority.length > 0) warningItems.push({ key: 'brief.warn.uncontacted', params: { count: uncontactedHighPriority.length } });
  if (perf.pipeline.bottlenecks.length > 0) warningItems.push({ key: 'brief.warn.bottleneck', params: { stage: perf.pipeline.bottlenecks[0].stage, stuck: perf.pipeline.bottlenecks[0].stuckCount } });

  const nextActionItems: { key: string; params?: Record<string, string | number> }[] = [];
  if (uncontactedHighPriority.length > 0) nextActionItems.push({ key: 'brief.next.outreach', params: { name: uncontactedHighPriority[0].fullName } });
  if (overdueFollowUpsList.length > 0) nextActionItems.push({ key: 'brief.next.overdue', params: { title: overdueFollowUpsList[0].title, lead: overdueFollowUpsList[0].leadName } });
  if (upcomingMeetings.length > 0) nextActionItems.push({ key: 'brief.next.meeting', params: { title: upcomingMeetings[0].title } });
  if (nextActionItems.length === 0) nextActionItems.push({ key: 'brief.next.pacing' });

  const scopeKey =
    (params.actorRole === 'sales_rep' ? `rep:${params.actorUid}` : 'company') + '::v2';
  const nowIso = new Date(now).toISOString();
  let aiNarrative: string | undefined;
  // Reuse today's saved briefing narrative when it exists: the deterministic
  // numbers above stay live, only the two model-written sentences are reused,
  // which removes the model call on every repeat visit during the same day.
  const cachedNarrative = readBriefingNarrativeCache(safeId, dateKey, scopeKey);
  if (cachedNarrative) {
    aiNarrative = cachedNarrative;
  }
  let savedBriefing: SavedBriefingDigest | null = null;
  if (!aiNarrative) {
    try {
      savedBriefing = await readDailyAnalytics<SavedBriefingDigest>({
        db: params.db,
        companyId: safeId,
        kind: 'briefing',
        dateKey,
        scopeKey,
        nowIso,
      });
    } catch {
      // Durable cache unavailable: fall through to the live model call.
      savedBriefing = null;
    }
  }
  if (savedBriefing?.aiNarrative) {
    aiNarrative = savedBriefing.aiNarrative;
    writeBriefingNarrativeCache(safeId, dateKey, scopeKey, savedBriefing.aiNarrative);
  } else if (isServerGeminiConfigured(params.geminiApiKeyOverride) && data.leads.length > 0) {
    try {
      const synth = await generateGeminiStructuredJson<{ brief: string }>({
        apiKeyOverride: params.geminiApiKeyOverride,
        systemInstruction:
          'Write a crisp 2-sentence executive sales manager daily briefing strictly grounded in the JSON numbers provided. Never invent metrics. Write it in Egyptian Arabic (the product UI language is Arabic); keep numbers and dates as digits.',
        userPrompt: JSON.stringify({
          dateKey,
          timezone: config.timezone,
          newLeadsToday,
          activitiesToday,
          pendingFollowUps: pendingFollowUpsList.length,
          overdueFollowUps: overdueFollowUpsList.length,
          upcomingMeetingsCount: upcomingMeetings.length,
          uncontactedHighPriorityCount: uncontactedHighPriority.length,
          atRiskLeadsCount: intelSummary.atRiskLeadsCount,
          managerInterventionCount: intelSummary.managerInterventionCount,
          atRiskLeadNames: atRiskLeadNames.slice(0, 3),
          warnings,
        }),
        responseSchema: {
          type: Type.OBJECT,
          properties: { brief: { type: Type.STRING } },
          required: ['brief'],
        },
        timeoutMs: 8000,
      });
      aiNarrative = synth.brief;
      if (aiNarrative) {
        // Keep it for the rest of the day on this instance even when the
        // durable store is unavailable, so the model is paid for once.
        writeBriefingNarrativeCache(safeId, dateKey, scopeKey, aiNarrative);
        // Saved for the rest of the day: the copilot reads this digest as
        // pre-verified context instead of spending its own model calls.
        try {
          await writeDailyAnalytics<SavedBriefingDigest>({
            db: params.db,
            companyId: safeId,
            kind: 'briefing',
            dateKey,
            scopeKey,
            payload: {
              headline,
              aiNarrative,
              metrics: {
                newLeadsToday,
                activitiesToday,
                pendingFollowUps: pendingFollowUpsList.length,
                overdueFollowUps: overdueFollowUpsList.length,
                upcomingMeetingsCount: upcomingMeetings.length,
                uncontactedHighPriorityCount: uncontactedHighPriority.length,
              },
              warnings,
            },
            nowMs: now,
          });
        } catch {
          // Non-fatal: the in-memory cache already holds today's narrative.
        }
      }
    } catch {
      // Non-fatal: deterministic briefing always succeeds even if live narrative call times out
    }
  }

  return {
    companyId: safeId,
    dateKey,
    timezone: config.timezone,
    generatedAt: new Date(now).toISOString(),
    headline,
    aiNarrative,
    metrics: {
      newLeadsToday,
      activitiesToday,
      pendingFollowUps: pendingFollowUpsList.length,
      overdueFollowUps: overdueFollowUpsList.length,
      upcomingMeetingsCount: upcomingMeetings.length,
      uncontactedHighPriorityCount: uncontactedHighPriority.length,
    },
    upcomingMeetings: upcomingMeetings.map((m) => ({
      id: m.id,
      title: m.title,
      startAtIso: m.startAtIso,
      leadName: m.leadName,
      assignedEmployeeName: m.assignedEmployeeName,
      status: m.status,
    })),
    employeeHighlights,
    opportunities,
    opportunityItems,
    warnings,
    nextActions,
    headlineItem,
    warningItems,
    nextActionItems,
  };
}

export async function syncAndListSmartAlerts(params: {
  db: AdminFirestoreLike;
  companyId: string;
  viewerUid: string;
  viewerRole: UserRole;
  nowMs?: () => number;
}): Promise<SmartAlert[]> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const now = (params.nowMs ?? Date.now)();
  const nowIso = new Date(now).toISOString();

  const [config, data, existingSnap] = await Promise.all([
    getEnterpriseWorkspaceConfig(params.db, safeId),
    loadCompanyDatasets(params.db, safeId),
    params.db.collection(`companies/${safeId}/alerts`).limit(200).get(),
  ]);

  const existingById = new Map<string, SmartAlert>();
  for (const doc of existingSnap.docs) {
    existingById.set(doc.id, doc.data() as unknown as SmartAlert);
  }

  const candidates: Array<
    Omit<SmartAlert, 'read' | 'readByUids' | 'createdAt' | 'updatedAt'>
  > = [];

  if (config.alertPreferences.overdueFollowUps) {
    const overdue = data.followUps.filter(
      (f) => !f.completed && f.dueAt && new Date(f.dueAt).getTime() < now
    );
    for (const f of overdue.slice(0, 8)) {
      const dedupeKey = `overdue_fu_${f.id}`;
      candidates.push({
        id: dedupeKey,
        dedupeKey,
        companyId: safeId,
        category: 'overdue_follow_up',
        severity: f.priority === 'High' ? 'critical' : 'warning',
        title: `Overdue ${f.type}: ${f.leadName}`,
        detail: `"${f.title}" was due ${f.dueDate} (${f.dueTime}).`,
        targetRoute: 'leads',
        relatedLeadId: f.leadId,
        targetUid: f.assignedTo,
      });
    }
  }

  if (config.alertPreferences.uncontactedHighPriority) {
    const uncontacted = data.leads.filter(
      (l) => l.priority === 'High' && l.status === 'New' && !l.lastContactAt
    );
    for (const l of uncontacted.slice(0, 6)) {
      const dedupeKey = `uncontacted_hp_${l.id}`;
      candidates.push({
        id: dedupeKey,
        dedupeKey,
        companyId: safeId,
        category: 'uncontacted_high_priority',
        severity: 'critical',
        title: `Uncontacted High-Priority Lead: ${l.fullName}`,
        detail: `${l.accountName || l.source} has zero logged calls or meetings.`,
        targetRoute: 'leads',
        relatedLeadId: l.id,
        targetUid: l.assignedTo,
      });
    }
  }

  if (config.alertPreferences.upcomingMeetings) {
    const soonMeetings: MeetingRecord[] = data.meetings.filter((m) => {
      if (m.status !== 'scheduled' && m.status !== 'rescheduled') return false;
      const ms = new Date(m.startAtIso).getTime();
      return ms >= now && ms <= now + 24 * 3600_000;
    });
    for (const m of soonMeetings.slice(0, 6)) {
      const dedupeKey = `upcoming_mtg_${m.id}`;
      candidates.push({
        id: dedupeKey,
        dedupeKey,
        companyId: safeId,
        category: 'upcoming_meeting',
        severity: 'info',
        title: `Upcoming Meeting: ${m.title}`,
        detail: `${m.assignedEmployeeName}${m.leadName ? ` with ${m.leadName}` : ''} scheduled within 24 hours.`,
        targetRoute: 'meetings',
        relatedMeetingId: m.id,
        relatedLeadId: m.leadId,
        targetUid: m.assignedEmployeeUid,
      });
    }
  }

  if (config.alertPreferences.pipelineRisk) {
    const intelMap = evaluateLeadsMap(
      data.leads,
      data.activities,
      data.followUps,
      new Date(now)
    );
    const perf = evaluatePerformanceIntelligence({
      leads: data.leads,
      activities: data.activities,
      followUps: data.followUps,
      teamMembers: data.teamMembers,
      intelligenceMap: intelMap,
      viewerUid: params.viewerUid,
      viewerRole: params.viewerRole,
      referenceDate: new Date(now),
    });

    for (const b of perf.pipeline.bottlenecks.slice(0, 2)) {
      const dedupeKey = `pipeline_bottleneck_${b.stage}`;
      candidates.push({
        id: dedupeKey,
        dedupeKey,
        companyId: safeId,
        category: 'pipeline_risk',
        severity: 'warning',
        title: `Pipeline Risk in ${b.stage}`,
        detail: `${b.stuckCount} of ${b.leadCount} opportunities stalled in ${b.stage}.`,
        targetRoute: 'analytics',
      });
    }
  }

  const batch = params.db.batch();
  let writes = 0;
  const activeIds = new Set<string>();

  for (const cand of candidates) {
    const docId = assertValidFirestoreId(cand.dedupeKey, 'alertId');
    activeIds.add(docId);
    const prev = existingById.get(docId);
    const readByUids = Array.isArray(prev?.readByUids) ? prev.readByUids : [];
    const needsUpsert =
      !prev || prev.title !== cand.title || prev.detail !== cand.detail || prev.severity !== cand.severity;
    if (needsUpsert) {
      const nextDoc: SmartAlert = {
        ...cand,
        id: docId,
        read: readByUids.includes(params.viewerUid),
        readByUids,
        createdAt: prev?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      batch.set(
        params.db.doc(`companies/${safeId}/alerts/${docId}`),
        nextDoc as unknown as Record<string, unknown>,
        { merge: true }
      );
      existingById.set(docId, nextDoc);
      writes += 1;
    }
  }

  if (writes > 0) {
    await batch.commit();
  }

  const isManager =
    params.viewerRole === 'company_admin' || params.viewerRole === 'sales_manager';

  const finalAlerts = Array.from(existingById.values())
    .filter((a) => {
      if (!activeIds.has(a.id)) return false;
      if (isManager) return true;
      return a.targetUid === params.viewerUid;
    })
    .map((a) => ({
      ...a,
      read: Array.isArray(a.readByUids) && a.readByUids.includes(params.viewerUid),
    }))
    .sort((a, b) => {
      const sevOrder = { critical: 0, warning: 1, info: 2 };
      const diff = sevOrder[a.severity] - sevOrder[b.severity];
      return diff !== 0 ? diff : b.updatedAt.localeCompare(a.updatedAt);
    });

  return finalAlerts;
}

export async function markSmartAlertsRead(params: {
  db: AdminFirestoreLike;
  companyId: string;
  viewerUid: string;
  alertIds?: string[];
  markAll?: boolean;
}): Promise<number> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const snap = await params.db.collection(`companies/${safeId}/alerts`).limit(200).get();
  const targetSet = params.alertIds ? new Set(params.alertIds) : null;
  const batch = params.db.batch();
  let updated = 0;

  for (const doc of snap.docs) {
    if (!params.markAll && targetSet && !targetSet.has(doc.id)) continue;
    const data = doc.data() ?? {};
    const prevUids = Array.isArray(data.readByUids)
      ? (data.readByUids as string[])
      : [];
    if (!prevUids.includes(params.viewerUid)) {
      batch.set(
        params.db.doc(`companies/${safeId}/alerts/${doc.id}`),
        { readByUids: [...prevUids, params.viewerUid], read: true },
        { merge: true }
      );
      updated += 1;
    }
  }
  if (updated > 0) {
    await batch.commit();
  }
  return updated;
}

export async function executeNlCrmQuery(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorRole: UserRole;
  queryText: string;
  offset?: number;
  limit?: number;
  geminiApiKeyOverride?: string | null;
  nowMs?: () => number;
}): Promise<NlCrmQueryResponse> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const now = (params.nowMs ?? Date.now)();
  const cleanQuery = sanitizeForPrompt(params.queryText, 600);
  const requestedLimit = Math.min(50, Math.max(1, Number(params.limit ?? 20)));
  const requestedOffset = Math.max(0, Number(params.offset ?? 0));

  if (!isServerGeminiConfigured(params.geminiApiKeyOverride)) {
    throw new GeminiUnavailableError(
      'GEMINI_NOT_CONFIGURED',
      'Natural-language CRM querying requires GEMINI_API_KEY configured on the server.'
    );
  }

  const nlConfig = await getEnterpriseWorkspaceConfig(params.db, safeId);
  const nlDateKey = getDateKeyInTimezone(new Date(now), nlConfig.timezone);
  const nlScopeKey =
    params.actorRole === 'sales_rep' ? `rep:${params.actorUid}` : 'company';
  const nlVariant = hashKey([normalizeCacheQuestion(cleanQuery)]);
  const cachedSpec = await readDailyAnalytics<NlCrmQueryFilterSpec>({
    db: params.db,
    companyId: safeId,
    kind: 'nl_query',
    dateKey: nlDateKey,
    scopeKey: nlScopeKey,
    variant: nlVariant,
    nowIso: new Date(now).toISOString(),
  });

  const parsedSpec = cachedSpec
    ? cachedSpec
    : await generateGeminiStructuredJson<NlCrmQueryFilterSpec>({
    apiKeyOverride: params.geminiApiKeyOverride,
    systemInstruction: [
      'Translate the user CRM question (Arabic or English) into a strictly read-only structured query filter.',
      'Target collection must be one of: leads, followUps, meetings.',
      'Valid lead statuses: New, Contacted, Qualified, Negotiation, Won, Lost.',
      'Valid priorities: Low, Normal, High.',
      'Valid sources: Inbound Web, LinkedIn, Partner Referral, Outbound, Product Trial.',
      'Set overdueOnly=true if asking about overdue tasks/follow-ups.',
      'Set unassignedOnly=true if asking about unassigned leads.',
      'Set limit between 1 and 50.',
    ].join(' '),
    userPrompt: cleanQuery,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        collection: { type: Type.STRING, enum: ['leads', 'followUps', 'meetings'] },
        status: { type: Type.ARRAY, items: { type: Type.STRING } },
        priority: { type: Type.ARRAY, items: { type: Type.STRING } },
        source: { type: Type.ARRAY, items: { type: Type.STRING } },
        minBudget: { type: Type.NUMBER },
        maxBudget: { type: Type.NUMBER },
        overdueOnly: { type: Type.BOOLEAN },
        unassignedOnly: { type: Type.BOOLEAN },
        searchTerm: { type: Type.STRING },
        limit: { type: Type.NUMBER },
        sortBy: { type: Type.STRING, enum: ['createdAt', 'updatedAt', 'budget'] },
        sortDir: { type: Type.STRING, enum: ['asc', 'desc'] },
        explanation: { type: Type.STRING },
      },
      required: ['collection', 'limit', 'sortBy', 'sortDir', 'explanation'],
    },
  });

  if (!cachedSpec) {
    // Same question, same day: reuse the parsed filter instead of another
    // model call. Rows are still read live from Firestore below.
    await writeDailyAnalytics<NlCrmQueryFilterSpec>({
      db: params.db,
      companyId: safeId,
      kind: 'nl_query',
      dateKey: nlDateKey,
      scopeKey: nlScopeKey,
      variant: nlVariant,
      payload: parsedSpec,
      nowMs: now,
    });
  }

  const validatedSpec: NlCrmQueryFilterSpec = {
    collection:
      parsedSpec.collection === 'followUps' || parsedSpec.collection === 'meetings'
        ? parsedSpec.collection
        : 'leads',
    status: Array.isArray(parsedSpec.status)
      ? parsedSpec.status.filter((s): s is LeadStatus => ALL_STAGES.includes(s as LeadStatus))
      : undefined,
    priority: Array.isArray(parsedSpec.priority)
      ? parsedSpec.priority.filter((p): p is LeadPriority =>
          ['Low', 'Normal', 'High'].includes(p)
        )
      : undefined,
    source: Array.isArray(parsedSpec.source)
      ? parsedSpec.source.filter((s): s is LeadSource => ALL_SOURCES.includes(s as LeadSource))
      : undefined,
    minBudget: typeof parsedSpec.minBudget === 'number' ? parsedSpec.minBudget : undefined,
    maxBudget: typeof parsedSpec.maxBudget === 'number' ? parsedSpec.maxBudget : undefined,
    overdueOnly: Boolean(parsedSpec.overdueOnly),
    unassignedOnly: Boolean(parsedSpec.unassignedOnly),
    searchTerm: typeof parsedSpec.searchTerm === 'string' ? parsedSpec.searchTerm.trim() : undefined,
    limit: requestedLimit,
    sortBy:
      parsedSpec.sortBy === 'budget' || parsedSpec.sortBy === 'updatedAt'
        ? parsedSpec.sortBy
        : 'createdAt',
    sortDir: parsedSpec.sortDir === 'asc' ? 'asc' : 'desc',
    explanation: parsedSpec.explanation || 'Filtered company records.',
  };

  let allRows: Array<Record<string, unknown>> = [];

  const isRepScoped = params.actorRole === 'sales_rep';

  if (validatedSpec.collection === 'leads') {
    const snap = await params.db.collection(`companies/${safeId}/leads`).limit(300).get();
    const leads = snap.docs
      .map((d) => mapLead(d.data() ?? {}, d.id, safeId))
      .filter(
        (l) => !isRepScoped || l.assignedTo === params.actorUid || l.createdBy === params.actorUid
      );
    const filtered = leads.filter((l) => {
      if (validatedSpec.status?.length && !validatedSpec.status.includes(l.status)) return false;
      if (validatedSpec.priority?.length && !validatedSpec.priority.includes(l.priority)) return false;
      if (validatedSpec.source?.length && !validatedSpec.source.includes(l.source)) return false;
      if (validatedSpec.unassignedOnly && l.assignedTo) return false;
      if (validatedSpec.minBudget !== undefined && l.budget < validatedSpec.minBudget) return false;
      if (validatedSpec.maxBudget !== undefined && l.budget > validatedSpec.maxBudget) return false;
      if (validatedSpec.searchTerm) {
        const hay = `${l.fullName} ${l.accountName} ${l.email} ${l.interestedProduct} ${l.notes}`.toLowerCase();
        if (!hay.includes(validatedSpec.searchTerm.toLowerCase())) return false;
      }
      return true;
    });
    filtered.sort((a, b) => {
      const cmp =
        validatedSpec.sortBy === 'budget'
          ? a.budget - b.budget
          : String(a[validatedSpec.sortBy]).localeCompare(String(b[validatedSpec.sortBy]));
      return validatedSpec.sortDir === 'asc' ? cmp : -cmp;
    });
    allRows = filtered.map((l) => ({
      id: l.id,
      fullName: l.fullName,
      accountName: l.accountName,
      status: l.status,
      priority: l.priority,
      source: l.source,
      budget: l.budget,
      assignedTo: l.assignedTo || 'Unassigned',
      updatedAt: l.updatedAt,
    }));
  } else if (validatedSpec.collection === 'followUps') {
    const snap = await params.db.collection(`companies/${safeId}/followUps`).limit(300).get();
    const items = snap.docs
      .map((d) => mapFollowUp(d.data() ?? {}, d.id, safeId))
      .filter(
        (f) => !isRepScoped || f.assignedTo === params.actorUid || f.createdBy === params.actorUid
      );
    const filtered = items.filter((f) => {
      if (validatedSpec.overdueOnly) {
        if (f.completed || !f.dueAt || new Date(f.dueAt).getTime() >= now) return false;
      }
      if (validatedSpec.priority?.length && !validatedSpec.priority.includes(f.priority)) return false;
      if (validatedSpec.searchTerm) {
        const hay = `${f.title} ${f.leadName} ${f.type}`.toLowerCase();
        if (!hay.includes(validatedSpec.searchTerm.toLowerCase())) return false;
      }
      return true;
    });
    allRows = filtered.map((f) => ({
      id: f.id,
      title: f.title,
      leadName: f.leadName,
      type: f.type,
      priority: f.priority,
      dueDate: f.dueDate,
      completed: f.completed,
      assignedTo: f.assignedTo,
    }));
  } else {
    const meetings = (
      await listCompanyMeetings({ db: params.db, companyId: safeId, limitCount: 200 })
    ).filter((m) => !isRepScoped || m.assignedEmployeeUid === params.actorUid);
    const filtered = meetings.filter((m) => {
      if (validatedSpec.searchTerm) {
        const hay = `${m.title} ${m.leadName ?? ''} ${m.assignedEmployeeName}`.toLowerCase();
        if (!hay.includes(validatedSpec.searchTerm.toLowerCase())) return false;
      }
      return true;
    });
    allRows = filtered.map((m) => ({
      id: m.id,
      title: m.title,
      meetingType: m.meetingType,
      status: m.status,
      startAtIso: m.startAtIso,
      assignedEmployeeName: m.assignedEmployeeName,
      leadName: m.leadName ?? '—',
    }));
  }

  const paged = allRows.slice(requestedOffset, requestedOffset + requestedLimit);
  return {
    queryText: cleanQuery,
    filterSpec: validatedSpec,
    totalMatched: allRows.length,
    limitApplied: requestedLimit,
    offset: requestedOffset,
    hasMore: requestedOffset + paged.length < allRows.length,
    records: paged,
    executedAt: new Date(now).toISOString(),
  };
}
