import crypto from 'node:crypto';
import { Type } from '@google/genai';
import type { FunctionDeclaration } from '@google/genai';
import { Timestamp } from 'firebase-admin/firestore';
import { assertValidFirestoreId } from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  GeminiUnavailableError,
  isServerGeminiConfigured,
  runGeminiToolChat,
  sanitizeForPrompt,
} from './geminiClient.ts';
import type { GeminiToolChatResult } from './geminiClient.ts';
import type { SavedBriefingDigest } from './aiCache.ts';
import {
  buildCacheScopeKey,
  buildCrmFingerprint,
  getDateKeyInTimezone,
  invalidateCopilotResponseCache,
  normalizeCacheQuestion,
  readCopilotCache,
  readDailyAnalytics,
  writeCopilotCache,
} from './aiCache.ts';
import { createOrUpdateMeeting, listCompanyMeetings } from './meetingService.ts';
import { evaluateLeadsMap } from '../services/leadIntelligence.ts';
import { evaluatePerformanceIntelligence } from '../services/salesPerformanceIntelligence.ts';
import type {
  ActivityEvent,
  FollowUp,
  Lead,
  TeamMember,
  UserRole,
} from '../types/crm.ts';
import type {
  CopilotConversation,
  CopilotMessage,
  CopilotProposedAction,
  CopilotStructuredChart,
  CopilotStructuredMetric,
  CopilotStructuredTable,
  EnterpriseAgentId,
  SupportedLanguage,
} from '../types/enterprise.ts';

function toIso(val: unknown): string {
  if (val && typeof val === 'object' && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function detectLang(text: string): SupportedLanguage {
  return /[\u0600-\u06FF]/.test(text) ? 'ar' : 'en';
}

async function loadCompanyCrmSnapshot(
  db: AdminFirestoreLike,
  companyId: string
): Promise<{
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
}> {
  const safeId = assertValidFirestoreId(companyId, 'companyId');
  const [leadsSnap, actsSnap, fuSnap, teamSnap] = await Promise.all([
    db.collection(`companies/${safeId}/leads`).limit(250).get(),
    db.collection(`companies/${safeId}/activities`).limit(250).get(),
    db.collection(`companies/${safeId}/followUps`).limit(250).get(),
    db.collection(`companies/${safeId}/users`).limit(150).get(),
  ]);

  const leads: Lead[] = leadsSnap.docs.map((d) => {
    const r = d.data() ?? {};
    return {
      id: String(r.id ?? d.id),
      companyId: safeId,
      fullName: String(r.fullName ?? ''),
      accountName: String(r.accountName ?? ''),
      roleTitle: String(r.roleTitle ?? ''),
      phone: String(r.phone ?? ''),
      email: String(r.email ?? ''),
      source: (r.source as Lead['source']) ?? 'Inbound Web',
      status: (r.status as Lead['status']) ?? 'New',
      assignedTo: String(r.assignedTo ?? ''),
      notes: String(r.notes ?? ''),
      interestedProduct: String(r.interestedProduct ?? ''),
      budget: Number(r.budget ?? 0),
      priority: (r.priority as Lead['priority']) ?? 'Normal',
      createdBy: String(r.createdBy ?? ''),
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
      lastContactAt: r.lastContactAt ? toIso(r.lastContactAt) : null,
      nextFollowUpAt: r.nextFollowUpAt ? toIso(r.nextFollowUpAt) : null,
    };
  });

  const activities: ActivityEvent[] = actsSnap.docs.map((d) => {
    const r = d.data() ?? {};
    return {
      id: String(r.id ?? d.id),
      companyId: safeId,
      leadId: String(r.leadId ?? ''),
      leadName: String(r.leadName ?? ''),
      type: (r.type as ActivityEvent['type']) ?? 'note',
      summary: String(r.summary ?? ''),
      previousStatus: String(r.previousStatus ?? ''),
      newStatus: String(r.newStatus ?? ''),
      leadAssignedTo: String(r.leadAssignedTo ?? ''),
      createdBy: String(r.createdBy ?? ''),
      createdByName: String(r.createdByName ?? ''),
      createdAt: toIso(r.createdAt),
    };
  });

  const followUps: FollowUp[] = fuSnap.docs.map((d) => {
    const r = d.data() ?? {};
    return {
      id: String(r.id ?? d.id),
      companyId: safeId,
      leadId: String(r.leadId ?? ''),
      leadName: String(r.leadName ?? ''),
      leadAccount: String(r.leadAccount ?? ''),
      assignedTo: String(r.assignedTo ?? ''),
      type: (r.type as FollowUp['type']) ?? 'Call',
      priority: (r.priority as FollowUp['priority']) ?? 'Normal',
      title: String(r.title ?? ''),
      dueDate: String(r.dueDate ?? ''),
      dueTime: String(r.dueTime ?? ''),
      dueAt: toIso(r.dueAt),
      completed: Boolean(r.completed),
      completedAt: r.completedAt ? toIso(r.completedAt) : null,
      createdBy: String(r.createdBy ?? ''),
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    };
  });

  const teamMembers: TeamMember[] = teamSnap.docs.map((d) => {
    const r = d.data() ?? {};
    return {
      uid: String(r.uid ?? d.id),
      companyId: safeId,
      fullName: String(r.fullName ?? ''),
      email: String(r.email ?? ''),
      role: (r.role as TeamMember['role']) ?? 'sales_rep',
      jobTitle: String(r.jobTitle ?? ''),
      region: String(r.region ?? ''),
      status: (r.status as TeamMember['status']) ?? 'Active',
      quota: Number(r.quota ?? 0),
      closedRevenue: Number(r.closedRevenue ?? 0),
      winRate: Number(r.winRate ?? 0),
      avgResponseHours: Number(r.avgResponseHours ?? 0),
      avatarUrl: String(r.avatarUrl ?? ''),
      initials: String(r.fullName ?? 'TM').slice(0, 2).toUpperCase(),
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    };
  });

  return { leads, activities, followUps, teamMembers };
}

/**
 * Compact, already-computed company context placed in the system instruction.
 *
 * The model used to spend up to five calls per question (one per tool round)
 * re-reading numbers the server can compute for free. This digest carries the
 * aggregated numbers plus a short top-lead list instead of raw data rows, so
 * most questions are answered in a single model call.
 */
function buildCompanyContextDigest(params: {
  leads: Lead[];
  intelMap: ReturnType<typeof evaluateLeadsMap>;
  perf: ReturnType<typeof evaluatePerformanceIntelligence>;
  meetingsCount: number;
  savedBriefing: SavedBriefingDigest | null;
}): string {
  const { perf } = params;
  const lines: string[] = [
    'VERIFIED COMPANY SNAPSHOT (measured from Firestore on the server just now):',
  ];
  const conversion =
    perf.summary.overallConversionRate === null
      ? 'n/a'
      : `${perf.summary.overallConversionRate}%`;
  lines.push(
    `- Leads: ${perf.summary.totalLeads} total · ${perf.summary.activeLeads} active · ${perf.summary.wonLeads} won · ${perf.summary.lostLeads} lost · conversion ${conversion}`
  );
  const stageCounts = perf.pipeline.stages
    .map((s) => `${s.stage} ${s.count}`)
    .join(' · ');
  if (stageCounts) lines.push(`- Stage counts: ${stageCounts}`);
  lines.push(
    `- Estimated active pipeline budget: $${Math.round(
      perf.revenue.estimatedActivePipelineBudget
    ).toLocaleString('en-US')} (sum of lead budgets, estimated)`
  );
  lines.push(
    `- Overdue follow-ups: ${perf.summary.overdueFollowUps} · meetings in the next 48h: ${params.meetingsCount}`
  );
  const topLeads = [...params.leads]
    .sort(
      (a, b) =>
        (params.intelMap.get(b.id)?.score ?? 0) - (params.intelMap.get(a.id)?.score ?? 0)
    )
    .slice(0, 5);
  if (topLeads.length > 0) {
    lines.push(
      `- Top ${topLeads.length} leads by score: ${topLeads
        .map(
          (l) =>
            `${l.fullName} (${l.status}, ${l.priority}, $${Math.round(l.budget).toLocaleString(
              'en-US'
            )}, score ${params.intelMap.get(l.id)?.score ?? 0})`
        )
        .join(' · ')}`
    );
  }
  const reps = perf.teamPerformance.slice(0, 3);
  if (reps.length > 0) {
    lines.push(
      `- Team (top ${reps.length} by assigned leads): ${reps
        .map(
          (r) =>
            `${r.fullName} ${r.totalAssignedLeads} leads / ${r.wonLeads} won / ${r.overdueFollowUps} overdue`
        )
        .join(' · ')}`
    );
  }
  const bottleneck = perf.pipeline.bottlenecks[0];
  if (bottleneck) {
    lines.push(
      `- Main bottleneck: ${bottleneck.stage} (${bottleneck.stuckCount} of ${bottleneck.leadCount} stalled)`
    );
  }
  if (params.savedBriefing?.headline) {
    lines.push(`- Saved briefing for today: ${params.savedBriefing.headline}`);
  }
  if (params.savedBriefing?.aiNarrative) {
    lines.push(`- Saved briefing narrative: ${params.savedBriefing.aiNarrative}`);
  }
  return lines.join('\n');
}

const COPILOT_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_company_pipeline_and_kpis',
    description:
      'Retrieve verified Firestore lead counts, pipeline stages, win rate, overdue follow-ups, estimated budgets, and bottlenecks for the company.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_team_performance_breakdown',
    description:
      'Retrieve per-employee sales performance metrics (assigned leads, won/lost, win rate, overdue follow-ups, trend direction) for the company.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'search_company_leads',
    description:
      'Filter company leads by stage, priority, or keyword search to ground strategy or recommendations in real records.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        status: { type: Type.STRING },
        priority: { type: Type.STRING },
        queryText: { type: Type.STRING },
        limit: { type: Type.NUMBER },
      },
    },
  },
  {
    name: 'get_upcoming_meetings_and_followups',
    description:
      'Retrieve scheduled upcoming meetings and pending/overdue follow-up tasks in this company.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'propose_crm_action',
    description:
      'Propose a human-confirmed CRM action (creating a follow-up task, scheduling a meeting, or logging a lead note). Never executes automatically; returns an approval card for the manager/admin.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        kind: {
          type: Type.STRING,
          enum: ['create_follow_up', 'schedule_meeting', 'create_lead_note'],
        },
        label: { type: Type.STRING },
        summary: { type: Type.STRING },
        leadId: { type: Type.STRING },
        title: { type: Type.STRING },
        dueDate: { type: Type.STRING },
        assignedEmployeeUid: { type: Type.STRING },
      },
      required: ['kind', 'label', 'summary'],
    },
  },
];

export const MANAGERIAL_COPILOT_AGENT_IDS: readonly EnterpriseAgentId[] = [
  'follow_up',
  'meeting_coordinator',
];

export async function listCopilotConversations(params: {
  db: AdminFirestoreLike;
  companyId: string;
  agentId?: EnterpriseAgentId;
  viewerUid?: string;
  viewerRole?: UserRole;
}): Promise<CopilotConversation[]> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const snap = await params.db
    .collection(`companies/${safeId}/aiConversations`)
    .orderBy('updatedAt', 'desc')
    .limit(60)
    .get();
  let list = snap.docs
    .map((d) => d.data() as unknown as CopilotConversation)
    .filter((c) => Boolean(c && c.id));
  if (params.viewerRole === 'sales_rep' && params.viewerUid) {
    list = list.filter((c) => c.createdByUid === params.viewerUid);
  }
  if (params.agentId) {
    return list.filter((c) => c.agentId === params.agentId);
  }
  return list;
}

export async function listConversationMessages(params: {
  db: AdminFirestoreLike;
  companyId: string;
  conversationId: string;
  viewerUid?: string;
  viewerRole?: UserRole;
}): Promise<CopilotMessage[]> {
  const safeId = assertValidFirestoreId(params.companyId, 'companyId');
  const safeConvId = assertValidFirestoreId(params.conversationId, 'conversationId');
  if (params.viewerRole === 'sales_rep' && params.viewerUid) {
    const convSnap = await params.db
      .doc(`companies/${safeId}/aiConversations/${safeConvId}`)
      .get();
    if (!convSnap.exists) {
      throw new Error('CONVERSATION_NOT_FOUND: Conversation not found.');
    }
    if (String(convSnap.data()?.createdByUid ?? '') !== params.viewerUid) {
      throw new Error(
        'PERMISSION_DENIED: Sales representatives can only view their own AI conversations.'
      );
    }
  }
  const snap = await params.db
    .collection(`companies/${safeId}/aiConversations/${safeConvId}/messages`)
    .orderBy('createdAt', 'asc')
    .limit(120)
    .get();
  return snap.docs
    .map((d) => d.data() as unknown as CopilotMessage)
    .filter((m) => Boolean(m && m.id));
}

export async function sendEnterpriseCopilotTurn(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  agentId: EnterpriseAgentId;
  conversationId?: string;
  message: string;
  timezone: string;
  allowScheduleMeeting?: boolean;
  nowMs?: () => number;
  geminiApiKeyOverride?: string | null;
}): Promise<{
  conversation: CopilotConversation;
  userMessage: CopilotMessage;
  assistantMessage: CopilotMessage;
  cacheHit?: boolean;
}> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');

  // Managerial agents: the follow-up desk and meeting organization see and act
  // on the whole team's workload, so they are limited to company admins and
  // sales managers. The sales expert is available to every role.
  if (
    MANAGERIAL_COPILOT_AGENT_IDS.includes(params.agentId) &&
    params.actorRole !== 'company_admin' &&
    params.actorRole !== 'sales_manager'
  ) {
    throw new Error(
      'AGENT_NOT_PERMITTED: This agent is available to company admins and sales managers only.'
    );
  }

  if (!isServerGeminiConfigured(params.geminiApiKeyOverride)) {
    throw new GeminiUnavailableError(
      'GEMINI_NOT_CONFIGURED',
      'Enterprise AI Copilot requires GEMINI_API_KEY configured on the server.'
    );
  }

  const nowFn = params.nowMs ?? (() => Date.now());
  const now = nowFn();
  const userIso = new Date(now).toISOString();
  const cleanText = sanitizeForPrompt(params.message, 3000);
  const language = detectLang(cleanText);

  const convId = params.conversationId
    ? assertValidFirestoreId(params.conversationId, 'conversationId')
    : `conv_${now}_${crypto.randomBytes(4).toString('hex')}`;

  const convRef = params.db.doc(`companies/${safeCompanyId}/aiConversations/${convId}`);
  const existingConvSnap = await convRef.get();
  if (existingConvSnap.exists) {
    const storedAgentId = String(existingConvSnap.data()?.agentId ?? '');
    if (storedAgentId && storedAgentId !== params.agentId) {
      throw new Error(
        `INVALID_AGENT: Conversation "${convId}" belongs to agent "${storedAgentId}" and cannot be executed under "${params.agentId}".`
      );
    }
    if (
      params.actorRole === 'sales_rep' &&
      String(existingConvSnap.data()?.createdByUid ?? '') !== params.actorUid
    ) {
      throw new Error(
        'PERMISSION_DENIED: Sales representatives cannot access another user’s AI conversation.'
      );
    }
  }
  const existingMessages = existingConvSnap.exists
    ? await listConversationMessages({
        db: params.db,
        companyId: safeCompanyId,
        conversationId: convId,
        viewerUid: params.actorUid,
        viewerRole: params.actorRole,
      })
    : [];

  const rawCrm = await loadCompanyCrmSnapshot(params.db, safeCompanyId);
  const rawMeetings = await listCompanyMeetings({ db: params.db, companyId: safeCompanyId });

  const isRepScoped = params.actorRole === 'sales_rep';
  const scopedLeads = isRepScoped
    ? rawCrm.leads.filter(
        (l) => l.assignedTo === params.actorUid || l.createdBy === params.actorUid
      )
    : rawCrm.leads;
  const scopedLeadIds = new Set(scopedLeads.map((l) => l.id));
  const crm = isRepScoped
    ? {
        leads: scopedLeads,
        activities: rawCrm.activities.filter(
          (a) => scopedLeadIds.has(a.leadId) || a.createdBy === params.actorUid
        ),
        followUps: rawCrm.followUps.filter(
          (f) =>
            f.assignedTo === params.actorUid ||
            f.createdBy === params.actorUid ||
            scopedLeadIds.has(f.leadId)
        ),
        teamMembers: rawCrm.teamMembers.filter((m) => m.uid === params.actorUid),
      }
    : rawCrm;
  const meetings = isRepScoped
    ? rawMeetings.filter(
        (m) =>
          m.assignedEmployeeUid === params.actorUid ||
          (m.leadId ? scopedLeadIds.has(m.leadId) : false)
      )
    : rawMeetings;

  const intelMap = evaluateLeadsMap(
    crm.leads,
    crm.activities,
    crm.followUps,
    new Date(now)
  );
  const perf = evaluatePerformanceIntelligence({
    leads: crm.leads,
    activities: crm.activities,
    followUps: crm.followUps,
    teamMembers: crm.teamMembers,
    intelligenceMap: intelMap,
    viewerUid: params.actorUid,
    viewerRole: params.actorRole,
    referenceDate: new Date(now),
  });

  const proposedActions: CopilotProposedAction[] = [];

  // --- Gemini quota guards -------------------------------------------------
  // 1) Reuse today's saved analytics as pre-verified context so the model does
  //    not spend tool rounds re-reading numbers the server already computed.
  const cacheDateKey = getDateKeyInTimezone(new Date(now), params.timezone);
  const cacheScopeKey = buildCacheScopeKey({
    actorUid: params.actorUid,
    actorRole: params.actorRole,
  });
  const normalizedQuestion = normalizeCacheQuestion(cleanText);
  const crmFingerprint = buildCrmFingerprint({
    scopeKey: cacheScopeKey,
    leads: crm.leads,
    followUps: crm.followUps,
    meetings,
  });
  const savedBriefing = await readDailyAnalytics<SavedBriefingDigest>({
    db: params.db,
    companyId: safeCompanyId,
    kind: 'briefing',
    dateKey: cacheDateKey,
    scopeKey: cacheScopeKey,
    nowIso: userIso,
  });
  const companyDigest = buildCompanyContextDigest({
    leads: crm.leads,
    intelMap,
    perf,
    meetingsCount: meetings.filter(
      (m) => m.status !== 'cancelled' && new Date(m.startAtIso).getTime() >= now
    ).length,
    savedBriefing,
  });

  const agentPersona =
    params.agentId === 'meeting_coordinator'
      ? 'You are the Meeting Organization Agent for a B2B sales team. Your job is to make every meeting happen properly: who must attend, what the agenda is, whether the time actually works, what conflicts exist, what must be prepared beforehand, and what the follow-through is afterwards. Always ground the meeting list and attendee facts in your CRM tools before answering.'
      : params.agentId === 'follow_up'
        ? 'You are the Follow-Up & Scheduling Agent for a B2B sales team. Your job is to run the follow-up cadence: find overdue and due-soon follow-ups, rank them by revenue risk, tell the manager exactly who to contact today and what to say, and schedule the next follow-up so nothing is left without a next step. When you propose a follow-up, use propose_crm_action so it is recorded, and always state the due date and time you chose.'
        : 'You are the Sales Expert Agent: a senior B2B sales coach that a sales representative talks to directly, deal by deal. The rep describes a customer and the situation; you diagnose what is really happening, name what the rep may have missed, and give concrete words to say next: discovery questions, objection handling, pricing conversations, next-step closes, and how to read the buyer. Be specific to that customer and that stage, never generic advice. When you notice something important about the customer, say it plainly and tell the rep exactly how to handle it.';

  const systemInstruction = [
    agentPersona,
    `Respond in the user's language (${language === 'ar' ? 'Arabic' : 'English'}). When the user writes in Arabic, answer in Egyptian colloquial Arabic as a colleague would speak it, not in formal Modern Standard Arabic, unless the user writes formally. Support bilingual terminology naturally when it helps.`,
    `Company timezone: ${params.timezone}. Company ID: ${safeCompanyId}.`,
    'CRITICAL INTEGRITY RULES:',
    '1. Always call your CRM tools before quoting company numbers, lead names, rep metrics, or schedules.',
    '2. Clearly separate [Measured Data] (verified Firestore facts), [Estimated] (lead budget sums or directional projections), and [Recommendation] (strategic advice or industry playbooks).',
    '3. Never fabricate customer names, closed deals, or metrics that were not returned by your tools.',
    '4. Use structured Markdown headings, tables, and concrete scripts/playbooks when valuable.',
    '5. If the user asks to create a follow-up, meeting, or note in the CRM, call propose_crm_action instead of claiming it is already saved.',
    '6. The verified snapshot below is already computed from Firestore on the server. Answer from it directly and call a CRM tool only for detail it does not contain (a specific lead search, lead notes, or a propose_crm_action call). Never re-read numbers that are already below.',
    companyDigest,
  ].join('\n');

  // 2) Same question, same agent, same company-local day, unchanged CRM:
  //    serve the stored answer instead of paying for another model call.
  const cachedAnswer = await readCopilotCache({
    db: params.db,
    companyId: safeCompanyId,
    agentId: params.agentId,
    normalizedQuestion,
    dateKey: cacheDateKey,
    scopeKey: cacheScopeKey,
    fingerprint: crmFingerprint,
    nowIso: userIso,
  });

  let cacheHit = false;
  let geminiResult: GeminiToolChatResult;
  if (cachedAnswer) {
    cacheHit = true;
    geminiResult = { text: cachedAnswer.text, toolsUsed: cachedAnswer.toolsUsed };
  } else {
    geminiResult = await runGeminiToolChat({
    apiKeyOverride: params.geminiApiKeyOverride,
    systemInstruction,
    history: existingMessages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
    userMessage: cleanText,
    functionDeclarations: COPILOT_TOOL_DECLARATIONS,
    executeTool: async (name, args) => {
      if (name === 'get_company_pipeline_and_kpis') {
        return {
          measuredSummary: perf.summary,
          revenueNote: perf.revenue.limitationSummary,
          estimatedPipelineBudget: perf.revenue.estimatedActivePipelineBudget,
          estimatedWonBudget: perf.revenue.estimatedWonBudget,
          bottlenecks: perf.pipeline.bottlenecks,
          topSources: perf.leadSources.topConvertingSource,
        };
      }
      if (name === 'get_team_performance_breakdown') {
        return {
          reps: perf.teamPerformance.map((r) => ({
            uid: r.uid,
            name: r.fullName,
            role: r.role,
            assignedLeads: r.totalAssignedLeads,
            wonCount: r.wonLeads,
            lostCount: r.lostLeads,
            winRatePercent: r.conversionRate,
            overdueFollowUps: r.overdueFollowUps,
            trend: r.trendDirection,
            trendDetail: r.trendDetail,
          })),
        };
      }
      if (name === 'search_company_leads') {
        const status = typeof args.status === 'string' ? args.status : '';
        const priority = typeof args.priority === 'string' ? args.priority : '';
        const q = typeof args.queryText === 'string' ? args.queryText.toLowerCase() : '';
        const lim = Math.min(10, Math.max(1, Number(args.limit ?? 6)));
        const filtered = crm.leads
          .filter((l) => {
            if (status && l.status.toLowerCase() !== status.toLowerCase()) return false;
            if (priority && l.priority.toLowerCase() !== priority.toLowerCase()) return false;
            if (
              q &&
              !`${l.fullName} ${l.accountName} ${l.notes} ${l.interestedProduct}`
                .toLowerCase()
                .includes(q)
            ) {
              return false;
            }
            return true;
          })
          .slice(0, lim)
          .map((l) => {
            const intel = intelMap.get(l.id);
            return {
              id: l.id,
              fullName: l.fullName,
              accountName: l.accountName,
              status: l.status,
              priority: l.priority,
              estimatedBudget: l.budget,
              assignedTo: l.assignedTo,
              score: intel?.score ?? null,
              temperature: intel?.temperature ?? null,
              lastContactAt: l.lastContactAt,
            };
          });
        return { count: filtered.length, leads: filtered };
      }
      if (name === 'get_upcoming_meetings_and_followups') {
        const upcomingMeetings = meetings
          .filter((m) => m.status !== 'cancelled' && new Date(m.startAtIso).getTime() >= now - 3600_000)
          .slice(0, 8)
          .map((m) => ({
            id: m.id,
            title: m.title,
            startAtIso: m.startAtIso,
            assignedEmployeeName: m.assignedEmployeeName,
            leadName: m.leadName ?? null,
            status: m.status,
          }));
        const pendingFollowUps = crm.followUps
          .filter((f) => !f.completed)
          .slice(0, 10)
          .map((f) => ({
            id: f.id,
            title: f.title,
            leadName: f.leadName,
            dueDate: f.dueDate,
            priority: f.priority,
          }));
        return { upcomingMeetings, pendingFollowUps };
      }
      if (name === 'propose_crm_action') {
        const requestedKind = String(args.kind ?? 'create_follow_up');
        if (
          requestedKind !== 'create_follow_up' &&
          requestedKind !== 'schedule_meeting' &&
          requestedKind !== 'create_lead_note'
        ) {
          return { error: `INVALID_ACTION_KIND: Unsupported action kind "${requestedKind}".` };
        }
        if (requestedKind === 'schedule_meeting' && params.allowScheduleMeeting === false) {
          return {
            error:
              'PERMISSION_DENIED: Caller is not authorized to schedule meetings via Meeting Coordinator.',
          };
        }
        const requestedLeadId = args.leadId ? String(args.leadId) : undefined;
        if (requestedLeadId && !scopedLeadIds.has(requestedLeadId)) {
          return {
            error:
              'PERMISSION_DENIED: Referenced lead is outside your authorized CRM scope.',
          };
        }
        const actionId = `act_prop_${now}_${crypto.randomBytes(3).toString('hex')}`;
        const assignedEmployeeUid = isRepScoped
          ? params.actorUid
          : args.assignedEmployeeUid
            ? String(args.assignedEmployeeUid)
            : params.actorUid;
        proposedActions.push({
          id: actionId,
          kind: requestedKind,
          label: String(args.label ?? 'Confirm CRM Action'),
          summary: String(args.summary ?? ''),
          requiresConfirmation: true,
          payload: {
            leadId: requestedLeadId,
            title: args.title ? String(args.title) : undefined,
            dueDate: args.dueDate ? String(args.dueDate) : undefined,
            assignedEmployeeUid,
          },
        });
        return {
          status: 'awaiting_human_confirmation',
          actionId,
          note: 'Action queued for explicit human approval in UI.',
        };
      }
      return { error: `Unknown tool: ${name}` };
    },
    });

    // Cache only answers without a pending proposal: a cached card could not be
    // confirmed afterwards, so those turns always go to the model.
    if (proposedActions.length === 0) {
      await writeCopilotCache({
        db: params.db,
        companyId: safeCompanyId,
        agentId: params.agentId,
        normalizedQuestion,
        dateKey: cacheDateKey,
        scopeKey: cacheScopeKey,
        fingerprint: crmFingerprint,
        text: geminiResult.text,
        toolsUsed: geminiResult.toolsUsed,
        nowMs: now,
      });
    }
  }

  // Attach crisp structured summary widgets strictly from verified CRM state when relevant
  const metrics: CopilotStructuredMetric[] = [];
  const tables: CopilotStructuredTable[] = [];
  let chart: CopilotStructuredChart | undefined;

  if (
    geminiResult.toolsUsed.includes('get_company_pipeline_and_kpis') ||
    geminiResult.toolsUsed.includes('get_team_performance_breakdown')
  ) {
    metrics.push(
      {
        label: 'Active Pipeline',
        value: String(perf.summary.activeLeads),
        basis: 'measured',
        detail: `${perf.summary.totalLeads} total leads`,
      },
      {
        label: 'Win Rate',
        value:
          perf.summary.overallConversionRate !== null
            ? `${perf.summary.overallConversionRate}%`
            : '—',
        basis: 'measured',
        detail: `${perf.summary.wonLeads} Won / ${perf.summary.lostLeads} Lost`,
      },
      {
        label: 'Overdue Follow-ups',
        value: String(perf.summary.overdueFollowUps),
        basis: 'measured',
      },
      {
        label: 'Pipeline Budget',
        value: `$${Math.round(perf.revenue.estimatedActivePipelineBudget).toLocaleString('en-US')}`,
        basis: 'estimated',
        detail: 'Sum of lead budgets',
      }
    );

    if (perf.teamPerformance.length > 0 && geminiResult.toolsUsed.includes('get_team_performance_breakdown')) {
      tables.push({
        title: 'Verified Team Performance Snapshot',
        columns: ['Employee', 'Leads', 'Won', 'Win Rate', 'Overdue'],
        rows: perf.teamPerformance.slice(0, 8).map((r) => [
          r.fullName,
          String(r.totalAssignedLeads),
          String(r.wonLeads),
          r.conversionRate !== null ? `${r.conversionRate}%` : '—',
          String(r.overdueFollowUps),
        ]),
      });
      chart = {
        title: 'Active & Closed Leads by Employee',
        subtitle: 'Measured from Cloud Firestore',
        bars: perf.teamPerformance.slice(0, 6).map((r) => ({
          label: r.fullName,
          value: r.totalAssignedLeads,
          displayValue: `${r.totalAssignedLeads} leads`,
        })),
      };
    }
  }

  const userMessage: CopilotMessage = {
    id: `msg_u_${now}_${crypto.randomBytes(3).toString('hex')}`,
    conversationId: convId,
    companyId: safeCompanyId,
    agentId: params.agentId,
    role: 'user',
    content: cleanText,
    language,
    createdAt: userIso,
    authorUid: params.actorUid,
    authorName: params.actorName,
  };

  const assistantNowIso = new Date(now + 1).toISOString();
  const assistantMessage: CopilotMessage = {
    id: `msg_a_${now + 1}_${crypto.randomBytes(3).toString('hex')}`,
    conversationId: convId,
    companyId: safeCompanyId,
    agentId: params.agentId,
    role: 'assistant',
    content: geminiResult.text,
    language,
    createdAt: assistantNowIso,
    authorUid: 'system_ai',
    authorName:
      params.agentId === 'meeting_coordinator'
        ? 'Meeting Organizer'
        : params.agentId === 'follow_up'
          ? 'Follow-Up & Scheduling'
          : 'Sales Expert',
    metrics: metrics.length > 0 ? metrics : undefined,
    tables: tables.length > 0 ? tables : undefined,
    chart,
    proposedActions: proposedActions.length > 0 ? proposedActions : undefined,
    toolsUsed: geminiResult.toolsUsed,
    suggestedFollowUps:
      language === 'ar'
        ? [
            'ما هي أهم 3 أولويات لتحويل الصفقات المتوقفة هذا الأسبوع؟',
            'أعطني سكريبت مكالمة للاعتراضات السعرية بناءً على عملائنا الحاليين.',
            'قارن أداء أعضاء فريق المبيعات واقترح خطة تحسين.',
          ]
        : [
            'Build an objection-handling script tailored to our stalled deals.',
            'Which lead sources deliver the highest conversion efficiency right now?',
            'Compare team follow-up discipline and recommend coaching actions.',
          ],
  };

  const title = existingConvSnap.exists
    ? String(existingConvSnap.data()?.title ?? cleanText.slice(0, 56))
    : cleanText.replace(/\s+/g, ' ').slice(0, 56);

  const conversation: CopilotConversation = {
    id: convId,
    companyId: safeCompanyId,
    agentId: params.agentId,
    title,
    createdByUid: existingConvSnap.exists
      ? String(existingConvSnap.data()?.createdByUid ?? params.actorUid)
      : params.actorUid,
    createdByName: existingConvSnap.exists
      ? String(existingConvSnap.data()?.createdByName ?? params.actorName)
      : params.actorName,
    language,
    messageCount: existingMessages.length + 2,
    lastMessagePreview: geminiResult.text.replace(/\s+/g, ' ').slice(0, 110),
    createdAt: existingConvSnap.exists
      ? String(existingConvSnap.data()?.createdAt ?? userIso)
      : userIso,
    updatedAt: assistantNowIso,
  };

  const batch = params.db.batch();
  batch.set(convRef, conversation as unknown as Record<string, unknown>, {
    merge: true,
  });
  batch.create(
    params.db.doc(
      `companies/${safeCompanyId}/aiConversations/${convId}/messages/${userMessage.id}`
    ),
    userMessage as unknown as Record<string, unknown>
  );
  batch.create(
    params.db.doc(
      `companies/${safeCompanyId}/aiConversations/${convId}/messages/${assistantMessage.id}`
    ),
    assistantMessage as unknown as Record<string, unknown>
  );
  await batch.commit();

  return { conversation, userMessage, assistantMessage, cacheHit };
}

export async function executeConfirmedCopilotAction(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorName: string;
  actorEmail: string;
  actorRole?: UserRole;
  canScheduleMeeting?: boolean;
  conversationId: string;
  messageId: string;
  actionId: string;
  timezone: string;
  nowMs?: () => number;
}): Promise<{ ok: boolean; executionResult: string; createdId?: string }> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const safeConvId = assertValidFirestoreId(params.conversationId, 'conversationId');
  const safeMsgId = assertValidFirestoreId(params.messageId, 'messageId');

  const convSnap = await params.db
    .doc(`companies/${safeCompanyId}/aiConversations/${safeConvId}`)
    .get();
  if (!convSnap.exists) {
    throw new Error('CONVERSATION_NOT_FOUND: Copilot conversation not found.');
  }
  if (
    params.actorRole === 'sales_rep' &&
    String(convSnap.data()?.createdByUid ?? '') !== params.actorUid
  ) {
    throw new Error(
      'PERMISSION_DENIED: Sales representatives can only execute actions inside their own conversations.'
    );
  }

  const msgRef = params.db.doc(
    `companies/${safeCompanyId}/aiConversations/${safeConvId}/messages/${safeMsgId}`
  );
  const snap = await msgRef.get();
  if (!snap.exists) {
    throw new Error('MESSAGE_NOT_FOUND: Copilot message not found.');
  }
  const msg = snap.data() as unknown as CopilotMessage;
  const actions = [...(msg.proposedActions ?? [])];
  const targetIdx = actions.findIndex((a) => a.id === params.actionId);
  if (targetIdx === -1) {
    throw new Error('ACTION_NOT_FOUND: Proposed action not found.');
  }
  const action = actions[targetIdx];
  if (action.kind === 'schedule_meeting' && params.canScheduleMeeting === false) {
    throw new Error(
      'PERMISSION_DENIED: Scheduling meetings requires explicit Meeting Coordinator agent permission.'
    );
  }
  if (action.executed) {
    return {
      ok: true,
      executionResult: action.executionResult || 'Already executed.',
    };
  }

  const now = (params.nowMs ?? Date.now)();
  let createdId: string | undefined;
  let executionResult = '';

  const leadId =
    typeof action.payload.leadId === 'string' && action.payload.leadId
      ? assertValidFirestoreId(action.payload.leadId, 'leadId')
      : undefined;

  let leadName = 'Lead';
  if (leadId) {
    const lSnap = await params.db
      .doc(`companies/${safeCompanyId}/leads/${leadId}`)
      .get();
    if (!lSnap.exists) {
      throw new Error('LEAD_NOT_FOUND: Referenced lead does not exist in company.');
    }
    const lData = lSnap.data() ?? {};
    if (
      params.actorRole === 'sales_rep' &&
      String(lData.assignedTo ?? '') !== params.actorUid &&
      String(lData.createdBy ?? '') !== params.actorUid
    ) {
      throw new Error(
        'PERMISSION_DENIED: Sales representatives can only modify their own or assigned leads.'
      );
    }
    leadName = String(lData.fullName ?? 'Lead');
  }

  const effectiveAssignedUid =
    params.actorRole === 'sales_rep'
      ? params.actorUid
      : String(action.payload.assignedEmployeeUid ?? params.actorUid);

  if (
    action.kind === 'create_follow_up' &&
    params.actorRole !== 'sales_rep' &&
    effectiveAssignedUid !== params.actorUid
  ) {
    const safeAssigneeUid = assertValidFirestoreId(
      effectiveAssignedUid,
      'assignedEmployeeUid'
    );
    const assigneeSnap = await params.db
      .doc(`companies/${safeCompanyId}/users/${safeAssigneeUid}`)
      .get();
    if (!assigneeSnap.exists) {
      throw new Error(
        'TENANT_ISOLATION_VIOLATION: Assigned employee must belong to the active company workspace.'
      );
    }
  }

  if (action.kind === 'create_follow_up') {
    if (!leadId) {
      throw new Error('LEAD_REQUIRED: Follow-up task requires a valid company lead.');
    }
    createdId = `fu_ai_${now}_${crypto.randomBytes(3).toString('hex')}`;
    const dueDate =
      typeof action.payload.dueDate === 'string' && action.payload.dueDate.length === 10
        ? action.payload.dueDate
        : new Date(now + 24 * 60 * 60_000).toISOString().slice(0, 10);
    await params.db
      .doc(`companies/${safeCompanyId}/followUps/${createdId}`)
      .create({
        id: createdId,
        companyId: safeCompanyId,
        leadId,
        leadName,
        leadAccount: leadName,
        assignedTo: effectiveAssignedUid,
        type: 'Call',
        priority: 'High',
        title: String(action.payload.title || action.summary || action.label).slice(0, 240),
        dueDate,
        dueTime: '10:00 AM',
        dueAt: Timestamp.fromDate(new Date(`${dueDate}T10:00:00Z`)),
        completed: false,
        completedAt: null,
        createdBy: params.actorUid,
        createdAt: Timestamp.fromDate(new Date(now)),
        updatedAt: Timestamp.fromDate(new Date(now)),
      });
    executionResult = `Follow-up task "${createdId}" created in Firestore for ${leadName}.`;
  } else if (action.kind === 'create_lead_note') {
    if (!leadId) {
      throw new Error('LEAD_REQUIRED: Lead note requires a valid company lead.');
    }
    createdId = `act_ai_${now}_${crypto.randomBytes(3).toString('hex')}`;
    await params.db
      .doc(`companies/${safeCompanyId}/activities/${createdId}`)
      .create({
        id: createdId,
        companyId: safeCompanyId,
        leadId,
        leadName,
        type: 'note',
        summary: String(action.payload.title || action.summary).slice(0, 1500),
        previousStatus: '',
        newStatus: '',
        leadAssignedTo: effectiveAssignedUid,
        createdBy: params.actorUid,
        createdByName: params.actorName,
        createdAt: Timestamp.fromDate(new Date(now)),
      });
    executionResult = `Activity note logged on ${leadName}.`;
  } else if (action.kind === 'schedule_meeting') {
    const mtgRes = await createOrUpdateMeeting({
      db: params.db,
      companyId: safeCompanyId,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorEmail: params.actorEmail,
      input: {
        title: String(action.payload.title || action.label || 'Follow-up Meeting'),
        description: action.summary,
        meetingType: 'follow_up',
        startAtIso: new Date(now + 24 * 60 * 60_000).toISOString(),
        durationMinutes: 30,
        timezone: params.timezone,
        leadId,
        assignedEmployeeUid: effectiveAssignedUid,
        sendEmailInvite: false,
        allowOverlapOverride: true,
      },
      nowMs: params.nowMs,
    });
    createdId = mtgRes.meeting.id;
    executionResult = `Meeting "${mtgRes.meeting.title}" scheduled (${mtgRes.meeting.id}).`;
  }

  actions[targetIdx] = {
    ...action,
    executed: true,
    executionResult,
  };
  await msgRef.set({ proposedActions: actions }, { merge: true });

  // A confirmed action changed company data, so drop this company's cached
  // copilot answers (best effort: the CRM fingerprint also guards staleness).
  await invalidateCopilotResponseCache(params.db, safeCompanyId);

  return { ok: true, executionResult, createdId };
}
