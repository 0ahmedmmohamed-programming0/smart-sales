import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { type ActivityEvent, type FollowUp, type Lead, type TeamMember } from '../types/crm.ts';
import { type SalesAssistantQueryInput } from '../types/assistant.ts';
import {
  clearAssistantHistory,
  clearMemoryAssistantStoresForTest,
  loadAssistantHistory,
  saveAssistantHistory,
} from './assistantStorage.ts';
import { evaluateLeadsMap } from './leadIntelligence.ts';
import {
  getSuggestedPromptsForRole,
  querySalesAssistant,
  runDeterministicSalesAssistant,
} from './salesAssistantEngine.ts';
import { evaluatePerformanceIntelligence } from './salesPerformanceIntelligence.ts';

const REF_DATE = new Date('2026-12-08T12:00:00.000Z');

function makeMember(overrides: Partial<TeamMember> = {}): TeamMember {
  return {
    uid: 'rep_1',
    companyId: 'comp_1',
    fullName: 'Alex Mercer',
    email: 'alex@company.example',
    role: 'sales_rep',
    jobTitle: 'Account Executive',
    region: 'North America',
    status: 'Active',
    quota: 150000,
    closedRevenue: 0,
    winRate: 0,
    avgResponseHours: 0,
    avatarUrl: '',
    initials: 'AM',
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead_1',
    companyId: 'comp_1',
    fullName: 'Jordan Vance',
    accountName: 'Vance Logistics',
    roleTitle: 'Director of Ops',
    phone: '+1 415 555 0100',
    email: 'jordan@vancelogistics.example',
    source: 'Inbound Web',
    status: 'Negotiation',
    assignedTo: 'rep_1',
    notes: 'Requested security review and commercial quote.',
    interestedProduct: 'Core CRM',
    budget: 45000,
    priority: 'High',
    createdBy: 'rep_1',
    createdAt: '2026-11-15T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    lastContactAt: '2026-12-03T10:00:00.000Z',
    nextFollowUpAt: '2026-12-05T09:00:00.000Z',
    ...overrides,
  };
}

function makeFollowUp(overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: 'fu_1',
    companyId: 'comp_1',
    leadId: 'lead_1',
    leadName: 'Jordan Vance',
    leadAccount: 'Vance Logistics',
    assignedTo: 'rep_1',
    type: 'Call',
    priority: 'High',
    title: 'Review contract terms',
    dueDate: '2026-12-05',
    dueTime: '10:00 AM',
    dueAt: '2026-12-05T09:00:00.000Z',
    completed: false,
    completedAt: null,
    createdBy: 'rep_1',
    createdAt: '2026-12-01T15:00:00.000Z',
    updatedAt: '2026-12-01T15:00:00.000Z',
    ...overrides,
  };
}

function makeActivity(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'act_1',
    companyId: 'comp_1',
    leadId: 'lead_1',
    leadName: 'Jordan Vance',
    type: 'call',
    summary: 'Reviewed technical requirements.',
    previousStatus: 'Qualified',
    newStatus: 'Negotiation',
    leadAssignedTo: 'rep_1',
    createdBy: 'rep_1',
    createdByName: 'Alex Mercer',
    createdAt: '2026-12-03T10:00:00.000Z',
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<SalesAssistantQueryInput> = {}
): SalesAssistantQueryInput {
  const leads = overrides.leads ?? [
    makeLead(),
    makeLead({
      id: 'lead_2',
      fullName: 'Elena Rostova',
      accountName: 'Northstar Bio',
      source: 'Partner Referral',
      status: 'Won',
      assignedTo: 'rep_2',
      createdBy: 'rep_2',
      budget: 60000,
      priority: 'Normal',
      createdAt: '2026-10-10T10:00:00.000Z',
      lastContactAt: '2026-11-20T10:00:00.000Z',
      nextFollowUpAt: null,
    }),
    makeLead({
      id: 'lead_3',
      fullName: 'Marcus Chen',
      accountName: 'Pacific Freight',
      source: 'Outbound',
      status: 'New',
      assignedTo: 'rep_2',
      createdBy: 'rep_2',
      budget: 0,
      priority: 'Normal',
      createdAt: '2026-12-02T10:00:00.000Z',
      lastContactAt: null,
      nextFollowUpAt: null,
    }),
  ];

  const activities = overrides.activities ?? [makeActivity()];
  const followUps = overrides.followUps ?? [
    makeFollowUp(),
    makeFollowUp({
      id: 'fu_2',
      leadId: 'lead_3',
      leadName: 'Marcus Chen',
      leadAccount: 'Pacific Freight',
      assignedTo: 'rep_2',
      createdBy: 'rep_2',
      dueDate: '2026-12-06',
    }),
    makeFollowUp({
      id: 'fu_3',
      leadId: 'lead_3',
      leadName: 'Marcus Chen',
      leadAccount: 'Pacific Freight',
      assignedTo: 'rep_2',
      createdBy: 'rep_2',
      dueDate: '2026-12-04',
    }),
  ];

  const teamMembers = overrides.teamMembers ?? [
    makeMember({ uid: 'mgr_1', fullName: 'Morgan Reid', role: 'sales_manager' }),
    makeMember({ uid: 'rep_1', fullName: 'Alex Mercer', role: 'sales_rep' }),
    makeMember({ uid: 'rep_2', fullName: 'Taylor Brooks', role: 'sales_rep' }),
  ];

  const viewerUid = overrides.viewerUid ?? 'mgr_1';
  const viewerRole = overrides.viewerRole ?? 'sales_manager';

  const intelligenceMap = evaluateLeadsMap(leads, activities, followUps, REF_DATE);
  const performanceReport = evaluatePerformanceIntelligence({
    leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    viewerUid,
    viewerRole,
    referenceDate: REF_DATE,
  });

  return {
    question: "Analyze today's sales priorities.",
    companyId: 'comp_1',
    viewerUid,
    viewerRole,
    viewerName: 'Morgan Reid',
    currency: 'USD',
    leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    performanceReport,
    referenceDate: REF_DATE,
    ...overrides,
  };
}

describe('Phase 4: AI Sales Assistant & Business Analyst', () => {
  beforeEach(() => {
    clearMemoryAssistantStoresForTest();
  });

  it('answers core natural-language business questions grounded strictly in actual CRM data', async () => {
    const priorities = await querySalesAssistant(
      makeInput({ question: 'Which leads should I contact first today?' })
    );
    assert.equal(priorities.intent, 'daily_priorities');
    assert.equal(priorities.analysisOrigin, 'rule_based_engine');
    assert.ok(priorities.answer.includes('Jordan Vance'));
    assert.ok((priorities.table?.rows.length ?? 0) >= 2);
    assert.ok(priorities.recommendations.length >= 1);
    assert.equal(
      priorities.recommendations[0]?.executableAction?.requiresConfirmation,
      true
    );

    const overdue = runDeterministicSalesAssistant(
      makeInput({ question: 'Which sales representative has the most overdue follow-ups?' })
    );
    assert.equal(overdue.intent, 'team_overdue_followups');
    assert.ok(overdue.answer.includes('Taylor Brooks'));
    assert.ok(overdue.answer.includes('2 overdue'));

    const sources = runDeterministicSalesAssistant(
      makeInput({ question: 'Which lead sources generate the best conversions?' })
    );
    assert.equal(sources.intent, 'lead_source_analysis');
    assert.ok((sources.table?.rows.length ?? 0) >= 3);

    const pipeline = runDeterministicSalesAssistant(
      makeInput({ question: 'What are the biggest problems in our current pipeline?' })
    );
    assert.equal(pipeline.intent, 'pipeline_risks');
    assert.ok(pipeline.chart?.bars.length === 6);

    const intervention = runDeterministicSalesAssistant(
      makeInput({ question: 'Which leads require manager intervention?' })
    );
    assert.equal(intervention.intent, 'manager_intervention');
    assert.ok(intervention.answer.includes('Jordan Vance'));

    const weekly = runDeterministicSalesAssistant(
      makeInput({ question: 'What should my sales team focus on this week?' })
    );
    assert.equal(weekly.intent, 'weekly_focus');
    assert.ok(weekly.recommendations.length >= 1);

    const summary = runDeterministicSalesAssistant(
      makeInput({ question: 'Summarize the current sales performance.' })
    );
    assert.equal(summary.intent, 'executive_summary');
    assert.ok(summary.limitations.some((l) => l.includes('estimated lead budgets')));

    const revenue = runDeterministicSalesAssistant(
      makeInput({ question: 'How much confirmed revenue have we closed?' })
    );
    assert.equal(revenue.intent, 'revenue_analysis');
    assert.ok(revenue.answer.includes('not record verified closed-deal'));
    assert.equal(revenue.metrics[0]?.value, 'Not Tracked');
  });

  it('handles contextual follow-up questions and specific lead lookups within the conversation', () => {
    const firstTurn = runDeterministicSalesAssistant(
      makeInput({ question: 'Which leads should I contact first today?' })
    );
    assert.ok(firstTurn.referencedLeadIds.includes('lead_1'));

    const followUpOverdue = runDeterministicSalesAssistant(
      makeInput({
        question: 'Which ones are overdue?',
        history: [
          { role: 'user', content: 'Which leads should I contact first today?' },
          {
            role: 'assistant',
            content: firstTurn.answer,
            intent: firstTurn.intent,
            referencedLeadIds: firstTurn.referencedLeadIds,
          },
        ],
      })
    );
    assert.equal(followUpOverdue.intent, 'follow_up_drilldown');
    assert.ok(followUpOverdue.answer.includes('Jordan Vance'));

    const leadLookup = runDeterministicSalesAssistant(
      makeInput({ question: 'Tell me about Jordan Vance' })
    );
    assert.equal(leadLookup.intent, 'lead_lookup');
    assert.ok(leadLookup.answer.includes('Vance Logistics'));
    assert.ok(leadLookup.answer.includes('Negotiation'));
  });

  it('handles empty datasets and missing historical data honestly without inventing metrics', () => {
    const empty = runDeterministicSalesAssistant(
      makeInput({
        leads: [],
        activities: [],
        followUps: [],
      })
    );
    assert.equal(empty.metrics[0]?.value, '0');
    assert.ok(empty.answer.includes('no leads recorded'));

    // Single-month dataset cannot confirm multi-month sales decline
    const singleMonthLead = makeLead({
      createdAt: '2026-12-01T10:00:00.000Z',
    });
    const declineRes = runDeterministicSalesAssistant(
      makeInput({
        question: 'Why are my sales declining?',
        leads: [singleMonthLead],
        activities: [],
        followUps: [makeFollowUp()],
      })
    );
    assert.equal(declineRes.intent, 'sales_decline_diagnostics');
    assert.ok(
      declineRes.limitations.some((l) => l.includes('Only 1 month(s) of lead creation history'))
    );
  });

  it('enforces strict RBAC access and blocks sales_rep access to other reps data', () => {
    const repPrompts = getSuggestedPromptsForRole('sales_rep');
    assert.ok(repPrompts.every((p) => !p.includes('team performance')));

    // Sales rep asks an unauthorized question comparing all sales reps
    const unauthorized = runDeterministicSalesAssistant(
      makeInput({
        question: 'Which sales representative has the most overdue follow-ups?',
        viewerUid: 'rep_1',
        viewerRole: 'sales_rep',
        viewerName: 'Alex Mercer',
      })
    );
    assert.equal(unauthorized.intent, 'unauthorized_scope');
    assert.equal(unauthorized.scopeLabel, 'Personal Rep Scope');
    assert.ok(!unauthorized.answer.includes('Taylor Brooks'));
    assert.ok(!unauthorized.answer.includes('Marcus Chen'));

    // Sales rep asks for daily priorities: must only return rep_1's own lead (Jordan Vance)
    const repPriorities = runDeterministicSalesAssistant(
      makeInput({
        question: 'Which leads should I contact first today?',
        viewerUid: 'rep_1',
        viewerRole: 'sales_rep',
        viewerName: 'Alex Mercer',
      })
    );
    assert.equal(repPriorities.intent, 'daily_priorities');
    assert.ok(repPriorities.answer.includes('Jordan Vance'));
    assert.ok(!repPriorities.answer.includes('Marcus Chen'));
  });

  it('enforces multi-tenant companyId isolation across queries and conversation storage', () => {
    const crossCompanyInput = makeInput({
      question: 'Which leads should I contact first today?',
      companyId: 'comp_1',
      leads: [
        makeLead({ id: 'lead_c1', companyId: 'comp_1', fullName: 'Inside Comp One' }),
        makeLead({ id: 'lead_c2', companyId: 'comp_2', fullName: 'Secret Comp Two' }),
      ],
    });
    const res = runDeterministicSalesAssistant(crossCompanyInput);
    assert.ok(res.answer.includes('Inside Comp One'));
    assert.ok(!res.answer.includes('Secret Comp Two'));

    // Conversation storage strictly scoped by companyId + viewerUid
    saveAssistantHistory('comp_1', 'user_a', [
      {
        id: 'm1',
        role: 'user',
        content: 'Confidential comp_1 query',
        createdAt: REF_DATE.toISOString(),
        analysisOrigin: 'rule_based_engine',
      },
    ]);
    assert.equal(loadAssistantHistory('comp_1', 'user_a').length, 1);
    assert.equal(loadAssistantHistory('comp_2', 'user_a').length, 0);
    assert.equal(loadAssistantHistory('comp_1', 'user_b').length, 0);

    clearAssistantHistory('comp_1', 'user_a');
    assert.equal(loadAssistantHistory('comp_1', 'user_a').length, 0);
  });

  it('honestly declines unsupported off-domain or automatic outreach questions', () => {
    const unsupported = runDeterministicSalesAssistant(
      makeInput({ question: 'What is the weather in Tokyo tomorrow?' })
    );
    assert.equal(unsupported.intent, 'unsupported');
    assert.ok(unsupported.answer.includes('No external') || unsupported.limitations[0]?.includes('No external'));
    assert.ok(unsupported.suggestedFollowUps.length > 0);
  });
});
