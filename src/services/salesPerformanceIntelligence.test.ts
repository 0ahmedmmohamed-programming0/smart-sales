import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ActivityEvent, type FollowUp, type Lead, type TeamMember } from '../types/crm.ts';
import { evaluateLeadsMap } from './leadIntelligence.ts';
import { evaluatePerformanceIntelligence } from './salesPerformanceIntelligence.ts';

const REF_DATE = new Date('2026-12-07T12:00:00.000Z');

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
    status: 'New',
    assignedTo: 'rep_1',
    notes: '',
    interestedProduct: 'Core CRM',
    budget: 25000,
    priority: 'Normal',
    createdBy: 'rep_1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    lastContactAt: null,
    nextFollowUpAt: null,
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
    summary: 'Discovery call completed.',
    previousStatus: '',
    newStatus: '',
    leadAssignedTo: 'rep_1',
    createdBy: 'rep_1',
    createdByName: 'Alex Mercer',
    createdAt: '2026-12-01T14:00:00.000Z',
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
    priority: 'Normal',
    title: 'Follow-up check-in',
    dueDate: '2026-12-10',
    dueTime: '10:00 AM',
    dueAt: '2026-12-10T09:00:00.000Z',
    completed: false,
    completedAt: null,
    createdBy: 'rep_1',
    createdAt: '2026-12-01T15:00:00.000Z',
    updatedAt: '2026-12-01T15:00:00.000Z',
    ...overrides,
  };
}

describe('Revenue & Sales Performance Intelligence Engine', () => {
  it('handles a company with 0 leads, 0 activities, and 0 follow-ups cleanly without fabricated metrics', () => {
    const team = [
      makeMember({ uid: 'mgr_1', fullName: 'Morgan Reid', role: 'sales_manager' }),
      makeMember({ uid: 'rep_1', fullName: 'Alex Mercer', role: 'sales_rep' }),
    ];
    const intelligenceMap = evaluateLeadsMap([], [], [], REF_DATE);

    const report = evaluatePerformanceIntelligence({
      leads: [],
      activities: [],
      followUps: [],
      teamMembers: team,
      intelligenceMap,
      viewerUid: 'mgr_1',
      viewerRole: 'sales_manager',
      referenceDate: REF_DATE,
    });

    assert.equal(report.scope, 'company');
    assert.equal(report.summary.totalLeads, 0);
    assert.equal(report.summary.overallConversionRate, null);
    assert.equal(report.summary.decidedWinRate, null);
    assert.equal(report.summary.followUpCompletionRate, null);
    assert.equal(report.summary.avgHoursToFirstContact, null);
    assert.equal(report.revenue.hasActualDealValues, false);
    assert.equal(report.revenue.hasClosingDates, false);
    assert.equal(report.revenue.estimatedWonBudget, 0);
    assert.equal(report.revenue.hasHistoricalTrends, false);
    assert.equal(report.revenue.historicalMonthsCount, 0);
    assert.equal(report.insights.length, 0);
    assert.equal(report.teamPerformance.length, 2);
    assert.equal(report.teamPerformance[0].conversionRate, null);
  });

  it('enforces strict RBAC scoping so sales_rep only sees own leads and own performance row', () => {
    const team = [
      makeMember({ uid: 'rep_1', fullName: 'Alex Mercer', role: 'sales_rep' }),
      makeMember({ uid: 'rep_2', fullName: 'Priya Nair', role: 'sales_rep' }),
    ];
    const leads = [
      makeLead({ id: 'l1', assignedTo: 'rep_1', createdBy: 'rep_1', status: 'Won', budget: 40000 }),
      makeLead({ id: 'l2', assignedTo: 'rep_2', createdBy: 'rep_2', status: 'Won', budget: 90000 }),
    ];
    const intelligenceMap = evaluateLeadsMap(leads, [], [], REF_DATE);

    const repReport = evaluatePerformanceIntelligence({
      leads,
      activities: [],
      followUps: [],
      teamMembers: team,
      intelligenceMap,
      viewerUid: 'rep_2',
      viewerRole: 'sales_rep',
      referenceDate: REF_DATE,
    });

    assert.equal(repReport.scope, 'personal');
    assert.equal(repReport.summary.totalLeads, 1);
    assert.equal(repReport.revenue.estimatedWonBudget, 90000);
    assert.equal(repReport.teamPerformance.length, 1);
    assert.equal(repReport.teamPerformance[0].uid, 'rep_2');

    // Rep with 0 assigned leads still gets clean zeroed personal metrics
    const zeroRepReport = evaluatePerformanceIntelligence({
      leads,
      activities: [],
      followUps: [],
      teamMembers: [...team, makeMember({ uid: 'rep_3', fullName: 'New Rep', role: 'sales_rep' })],
      intelligenceMap,
      viewerUid: 'rep_3',
      viewerRole: 'sales_rep',
      referenceDate: REF_DATE,
    });
    assert.equal(zeroRepReport.summary.totalLeads, 0);
    assert.equal(zeroRepReport.teamPerformance.length, 1);
    assert.equal(zeroRepReport.teamPerformance[0].totalAssignedLeads, 0);
    assert.equal(zeroRepReport.teamPerformance[0].conversionRate, null);
  });

  it('accurately tracks missing optional fields, $0 budgets, and incomplete contact history without inventing timestamps', () => {
    const team = [makeMember({ uid: 'mgr_1', role: 'sales_manager' })];
    const leads = [
      makeLead({
        id: 'l_missing',
        accountName: '',
        roleTitle: '',
        phone: '',
        interestedProduct: '',
        budget: 0,
        status: 'Qualified',
        lastContactAt: null,
        nextFollowUpAt: null,
      }),
      makeLead({
        id: 'l_with_budget',
        budget: 30000,
        status: 'Negotiation',
        lastContactAt: null,
      }),
    ];
    // System-generated note activities must NOT count as customer contact or substantive activities
    const activities = [
      makeActivity({
        id: 'sys_note_1',
        leadId: 'l_missing',
        type: 'note',
        summary: 'Lead created in stage Qualified',
        createdAt: '2026-12-02T10:00:00.000Z',
      }),
      makeActivity({
        id: 'sys_note_2',
        leadId: 'l_with_budget',
        type: 'note',
        summary: 'Assigned lead to Alex Mercer',
        createdAt: '2026-12-02T11:00:00.000Z',
      }),
    ];
    const intelligenceMap = evaluateLeadsMap(leads, activities, [], REF_DATE);

    const report = evaluatePerformanceIntelligence({
      leads,
      activities,
      followUps: [],
      teamMembers: team,
      intelligenceMap,
      viewerUid: 'mgr_1',
      viewerRole: 'sales_manager',
      referenceDate: REF_DATE,
    });

    assert.equal(report.summary.completedActivities, 0);
    assert.equal(report.summary.avgHoursToFirstContact, null);
    assert.equal(report.summary.firstContactSampleSize, 0);
    // Neither Qualified nor Negotiation lead has a status_change transition log, so stuck stage cannot be guessed
    assert.equal(report.pipeline.hasSufficientStageHistory, false);
    assert.equal(report.pipeline.stuckLeadsTotal, 0);
    assert.equal(report.revenue.leadsWithBudgetCount, 1);
    assert.equal(report.revenue.leadsMissingBudgetCount, 1);
    assert.equal(report.revenue.budgetCoveragePercent, 50);
    assert.ok(report.insights.some((i) => i.id === 'insight-budget-coverage'));
  });

  it('distinguishes Won budgets from active pipeline budgets and enforces multi-month requirements for historical trends', () => {
    const team = [makeMember({ uid: 'mgr_1', role: 'sales_manager' })];
    const singleMonthLeads = [
      makeLead({ id: 'w1', status: 'Won', budget: 50000, createdAt: '2026-12-01T10:00:00.000Z' }),
      makeLead({ id: 'a1', status: 'Negotiation', budget: 75000, createdAt: '2026-12-03T10:00:00.000Z' }),
      makeLead({ id: 'l1', status: 'Lost', budget: 20000, createdAt: '2026-12-04T10:00:00.000Z' }),
    ];
    const map1 = evaluateLeadsMap(singleMonthLeads, [], [], REF_DATE);

    const singleMonthReport = evaluatePerformanceIntelligence({
      leads: singleMonthLeads,
      activities: [],
      followUps: [],
      teamMembers: team,
      intelligenceMap: map1,
      viewerUid: 'mgr_1',
      viewerRole: 'sales_manager',
      referenceDate: REF_DATE,
    });

    assert.equal(singleMonthReport.revenue.hasActualDealValues, false);
    assert.equal(singleMonthReport.revenue.hasClosingDates, false);
    assert.equal(singleMonthReport.revenue.estimatedWonBudget, 50000);
    assert.equal(singleMonthReport.revenue.estimatedActivePipelineBudget, 75000);
    assert.equal(singleMonthReport.revenue.estimatedLostBudget, 20000);
    assert.equal(singleMonthReport.revenue.decidedWinRate, 50);
    assert.equal(singleMonthReport.revenue.overallLeadToWonRate, 33);
    assert.equal(singleMonthReport.revenue.historicalMonthsCount, 1);
    assert.equal(singleMonthReport.revenue.hasHistoricalTrends, false);

    // Adding a lead in November creates 2+ calendar months
    const multiMonthLeads = [
      ...singleMonthLeads,
      makeLead({ id: 'nov1', status: 'Won', budget: 30000, createdAt: '2026-11-10T10:00:00.000Z' }),
    ];
    const map2 = evaluateLeadsMap(multiMonthLeads, [], [], REF_DATE);
    const multiMonthReport = evaluatePerformanceIntelligence({
      leads: multiMonthLeads,
      activities: [],
      followUps: [],
      teamMembers: team,
      intelligenceMap: map2,
      viewerUid: 'mgr_1',
      viewerRole: 'sales_manager',
      referenceDate: REF_DATE,
    });

    assert.equal(multiMonthReport.revenue.historicalMonthsCount, 2);
    assert.equal(multiMonthReport.revenue.hasHistoricalTrends, true);
  });

  it('detects stuck Negotiation stages, overdue reps, source volume/conversion mismatches, rep trends, and produces 5-part Management Insights', () => {
    const team = [
      makeMember({ uid: 'mgr_1', fullName: 'Morgan Reid', role: 'sales_manager' }),
      makeMember({ uid: 'rep_1', fullName: 'Alex Mercer', role: 'sales_rep' }),
      makeMember({ uid: 'rep_2', fullName: 'Priya Nair', role: 'sales_rep' }),
    ];

    const leads: Lead[] = [
      // Rep 1: 2 Won in prior 30d window (Oct 15 - Nov 6), 0 Won in recent 30d (Nov 7 - Dec 7) -> declining trend
      makeLead({
        id: 'p1',
        assignedTo: 'rep_1',
        source: 'Partner Referral',
        status: 'Won',
        budget: 40000,
        createdAt: '2026-10-20T10:00:00.000Z',
      }),
      makeLead({
        id: 'p2',
        assignedTo: 'rep_1',
        source: 'Partner Referral',
        status: 'Won',
        budget: 45000,
        createdAt: '2026-10-25T10:00:00.000Z',
      }),
      // Recent 30d Outbound volume with 0 Won / 0 Qualified -> High Volume / Low Conversion + declining rep
      makeLead({
        id: 'r1',
        assignedTo: 'rep_1',
        source: 'Outbound',
        status: 'New',
        budget: 15000,
        createdAt: '2026-11-26T10:00:00.000Z',
      }),
      makeLead({
        id: 'r2',
        assignedTo: 'rep_1',
        source: 'Outbound',
        status: 'Lost',
        budget: 15000,
        createdAt: '2026-11-25T10:00:00.000Z',
      }),
      makeLead({
        id: 'r3',
        assignedTo: 'rep_2',
        source: 'Outbound',
        status: 'Contacted',
        budget: 12000,
        createdAt: '2026-12-01T10:00:00.000Z',
      }),
      // Stalled Negotiation lead with explicit status_change log 10 days ago
      makeLead({
        id: 'neg_stuck',
        assignedTo: 'rep_2',
        source: 'Inbound Web',
        status: 'Negotiation',
        priority: 'High',
        budget: 80000,
        createdAt: '2026-11-15T10:00:00.000Z',
        lastContactAt: '2026-11-27T10:00:00.000Z',
      }),
      // Unassigned lead -> Manager Intervention
      makeLead({
        id: 'unassigned_1',
        assignedTo: '',
        source: 'LinkedIn',
        status: 'New',
        budget: 30000,
        createdAt: '2026-12-04T10:00:00.000Z',
      }),
    ];

    const activities: ActivityEvent[] = [
      makeActivity({
        id: 'act_touch_1',
        leadId: 'r3',
        type: 'call',
        createdBy: 'rep_2',
        createdAt: '2026-12-01T14:00:00.000Z', // 4 hours after r3 createdAt
      }),
      makeActivity({
        id: 'act_neg_stage',
        leadId: 'neg_stuck',
        type: 'status_change',
        previousStatus: 'Qualified',
        newStatus: 'Negotiation',
        summary: 'Moved to Negotiation',
        createdBy: 'rep_2',
        createdAt: '2026-11-27T10:00:00.000Z', // 10 days before REF_DATE
      }),
    ];

    const followUps: FollowUp[] = [
      makeFollowUp({ id: 'fu_od_1', leadId: 'r1', assignedTo: 'rep_1', dueDate: '2026-12-02', completed: false }),
      makeFollowUp({ id: 'fu_od_2', leadId: 'neg_stuck', assignedTo: 'rep_1', dueDate: '2026-12-03', completed: false }),
      makeFollowUp({ id: 'fu_done', leadId: 'r3', assignedTo: 'rep_2', dueDate: '2026-12-04', completed: true, completedAt: '2026-12-04T12:00:00.000Z' }),
    ];

    const intelligenceMap = evaluateLeadsMap(leads, activities, followUps, REF_DATE);
    const report = evaluatePerformanceIntelligence({
      leads,
      activities,
      followUps,
      teamMembers: team,
      intelligenceMap,
      viewerUid: 'mgr_1',
      viewerRole: 'sales_manager',
      referenceDate: REF_DATE,
    });

    // Pipeline stuck detection
    assert.equal(report.pipeline.hasSufficientStageHistory, true);
    assert.equal(report.pipeline.stuckLeadsTotal, 1);
    assert.ok(report.pipeline.bottlenecks.some((b) => b.stage === 'Negotiation' && b.stuckCount === 1));

    // Lead source quality verdict never equates high volume with success
    const outbound = report.leadSources.sources.find((s) => s.source === 'Outbound')!;
    const referral = report.leadSources.sources.find((s) => s.source === 'Partner Referral')!;
    assert.equal(outbound.qualityVerdict, 'High Volume / Low Conversion');
    assert.equal(referral.qualityVerdict, 'Strong Performer');
    assert.equal(report.leadSources.topConvertingSource, 'Partner Referral');

    // Rep performance & timing
    const rep1 = report.teamPerformance.find((r) => r.uid === 'rep_1')!;
    const rep2 = report.teamPerformance.find((r) => r.uid === 'rep_2')!;
    assert.equal(rep1.overdueFollowUps, 2);
    assert.equal(rep1.trendDirection, 'declining');
    assert.equal(rep2.avgHoursToFirstContact, 146);
    assert.equal(rep2.firstContactSampleSize, 2);
    assert.equal(rep2.followUpCompletionRate, 100);

    // Management insights have all 5 required structural fields
    const insightIds = new Set(report.insights.map((i) => i.id));
    assert.ok(insightIds.has('insight-overdue-reps'));
    assert.ok(insightIds.has('insight-negotiation-bottleneck'));
    assert.ok(insightIds.has('insight-source-mismatch'));
    assert.ok(insightIds.has('insight-rep-declining'));
    assert.ok(insightIds.has('insight-manager-intervention'));

    for (const insight of report.insights) {
      assert.ok(insight.title.length > 0);
      assert.ok(insight.whatDataShows.length > 0);
      assert.ok(insight.whyItMatters.length > 0);
      assert.ok(insight.recommendedAction.length > 0);
      assert.ok(insight.supportingMetrics.length > 0);
    }
  });
});
