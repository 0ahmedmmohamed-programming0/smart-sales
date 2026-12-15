import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ActivityEvent, type FollowUp, type Lead } from '../types/crm.ts';
import {
  computeDashboardIntelligenceSummary,
  computeFollowUpHealth,
  DEFAULT_LEAD_SCORING_CONFIG,
  evaluateLeadIntelligence,
  evaluateLeadsMap,
} from './leadIntelligence.ts';

const REF_DATE = new Date('2026-12-07T12:00:00.000Z');

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead_1',
    companyId: 'comp_1',
    fullName: 'Hannah Lindqvist',
    accountName: 'Nordic Freight Systems',
    roleTitle: 'VP Operations',
    phone: '+1 415 555 0199',
    email: 'hannah@nordicfreight.example',
    source: 'Inbound Web',
    status: 'New',
    assignedTo: 'rep_1',
    notes: 'Looking to consolidate regional sales tracking across 35 reps in Q1.',
    interestedProduct: 'Enterprise Revenue Suite',
    budget: 35000,
    priority: 'Normal',
    createdBy: 'rep_1',
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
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
    leadName: 'Hannah Lindqvist',
    type: 'call',
    summary: 'Completed discovery call covering timeline and budget.',
    previousStatus: 'New',
    newStatus: 'Qualified',
    leadAssignedTo: 'rep_1',
    createdBy: 'rep_1',
    createdByName: 'Alex Mercer',
    createdAt: '2026-12-06T15:00:00.000Z',
    ...overrides,
  };
}

function makeFollowUp(overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: 'fu_1',
    companyId: 'comp_1',
    leadId: 'lead_1',
    leadName: 'Hannah Lindqvist',
    leadAccount: 'Nordic Freight Systems',
    assignedTo: 'rep_1',
    type: 'Demo',
    priority: 'High',
    title: 'Executive platform walkthrough',
    dueDate: '2026-12-12',
    dueTime: '10:00 AM',
    dueAt: '2026-12-12T09:00:00.000Z',
    completed: false,
    completedAt: null,
    createdBy: 'rep_1',
    createdAt: '2026-12-06T16:00:00.000Z',
    updatedAt: '2026-12-06T16:00:00.000Z',
    ...overrides,
  };
}

describe('Lead Intelligence Engine', () => {
  it('produces identical deterministic results for identical inputs', () => {
    const lead = makeLead({ status: 'Qualified', priority: 'High' });
    const activities = [makeActivity()];
    const followUps = [makeFollowUp()];

    const first = evaluateLeadIntelligence(
      { lead, activities, followUps, referenceDate: REF_DATE },
      DEFAULT_LEAD_SCORING_CONFIG
    );
    const second = evaluateLeadIntelligence(
      { lead, activities, followUps, referenceDate: REF_DATE },
      DEFAULT_LEAD_SCORING_CONFIG
    );

    assert.deepEqual(first, second);
  });

  it('scores an active engaged Negotiation deal as a Hot Lead with explainable factors', () => {
    const lead = makeLead({
      status: 'Negotiation',
      priority: 'High',
      source: 'Product Trial',
      budget: 65000,
      lastContactAt: '2026-12-06T14:00:00.000Z',
    });
    const activities = [
      makeActivity({ id: 'a1', type: 'call' }),
      makeActivity({ id: 'a2', type: 'meeting' }),
      makeActivity({ id: 'a3', type: 'follow_up' }),
    ];
    const followUps = [makeFollowUp({ dueDate: '2026-12-11' })];

    const intel = evaluateLeadIntelligence({
      lead,
      activities,
      followUps,
      referenceDate: REF_DATE,
    });

    assert.equal(intel.temperature, 'Hot Lead');
    assert.ok(intel.score >= 85, `Expected score >= 85, got ${intel.score}`);
    assert.equal(intel.followUpHealth.status, 'On Track');
    assert.equal(intel.needsManagerIntervention, false);
    assert.ok(intel.factors.some((f) => f.id === 'stage' && f.points === 28));
    assert.ok(intel.factors.some((f) => f.id === 'budget' && f.points === 20));
    assert.equal(intel.nextBestAction.actionType, 'log_meeting');
  });

  it('recommends calling a newly created uncontacted lead without inventing interactions', () => {
    const lead = makeLead({
      status: 'New',
      source: 'Outbound',
      priority: 'Low',
      budget: 0,
      interestedProduct: '',
      notes: '',
      lastContactAt: null,
      createdAt: '2026-12-07T08:00:00.000Z',
    });

    const intel = evaluateLeadIntelligence({
      lead,
      activities: [],
      followUps: [],
      referenceDate: REF_DATE,
    });

    assert.equal(intel.temperature, 'Cold Lead');
    assert.ok(intel.score < 40, `Expected Cold Lead score < 40, got ${intel.score}`);
    assert.equal(intel.followUpHealth.status, 'Unscheduled');
    assert.equal(intel.nextBestAction.action, 'Call lead for initial discovery');
    assert.equal(intel.nextBestAction.actionType, 'log_call');
    assert.equal(intel.nextBestAction.priority, 'High');
  });

  it('handles missing optional fields and empty activity arrays gracefully', () => {
    const minimalLead = makeLead({
      accountName: '',
      roleTitle: '',
      phone: '',
      interestedProduct: '',
      notes: '',
      budget: 0,
      lastContactAt: null,
      nextFollowUpAt: null,
    });

    const intel = evaluateLeadIntelligence({
      lead: minimalLead,
      activities: [],
      followUps: [],
      referenceDate: REF_DATE,
    });

    assert.ok(Number.isInteger(intel.score));
    assert.ok(intel.score >= 0 && intel.score <= 100);
    assert.ok(
      intel.factors.some(
        (f) => f.id === 'engagement' && f.detail.includes('0 logged interactions')
      )
    );
  });

  it('flags overdue follow-ups as At Risk, recommends immediate follow-up, and triggers manager intervention when severe', () => {
    const lead = makeLead({
      status: 'Qualified',
      priority: 'High',
      budget: 45000,
      lastContactAt: '2026-12-02T10:00:00.000Z',
    });
    const overdueFollowUp = makeFollowUp({
      dueDate: '2026-12-03', // 4 days before REF_DATE (2026-12-07)
      completed: false,
    });

    const intel = evaluateLeadIntelligence({
      lead,
      activities: [makeActivity()],
      followUps: [overdueFollowUp],
      referenceDate: REF_DATE,
    });

    assert.equal(intel.followUpHealth.status, 'Overdue');
    assert.equal(intel.followUpHealth.overdueDays, 4);
    assert.equal(intel.temperature, 'At Risk');
    assert.equal(intel.nextBestAction.action, 'Follow up immediately');
    assert.equal(intel.nextBestAction.priority, 'Critical');
    assert.equal(intel.nextBestAction.actionType, 'log_call');
    assert.equal(intel.needsManagerIntervention, true);
  });

  it('treats follow-up due today as Due Soon rather than Overdue and ignores completed follow-ups when computing overdue', () => {
    const lead = makeLead({
      status: 'Contacted',
      nextFollowUpAt: '2026-12-03T09:00:00.000Z',
    });

    const dueTodayHealth = computeFollowUpHealth(
      lead,
      [makeFollowUp({ dueDate: '2026-12-07', completed: false })],
      REF_DATE
    );
    assert.equal(dueTodayHealth.status, 'Due Soon');
    assert.equal(dueTodayHealth.overdueDays, 0);

    // Completed follow-up should NOT appear overdue even if lead.nextFollowUpAt is older
    const completedHealth = computeFollowUpHealth(
      lead,
      [
        makeFollowUp({
          dueDate: '2026-12-03',
          dueAt: '2026-12-03T09:00:00.000Z',
          completed: true,
          completedAt: '2026-12-03T11:00:00.000Z',
        }),
      ],
      REF_DATE
    );
    assert.equal(completedHealth.status, 'Unscheduled');
    assert.equal(completedHealth.overdueDays, 0);
  });

  it('does not recommend inappropriate sales actions for Won and Lost leads', () => {
    const wonLead = makeLead({
      id: 'lead_won',
      status: 'Won',
      priority: 'High',
      budget: 80000,
      lastContactAt: '2026-12-05T10:00:00.000Z',
    });
    const lostLead = makeLead({
      id: 'lead_lost',
      status: 'Lost',
      priority: 'High',
      budget: 80000,
      lastContactAt: '2026-11-01T10:00:00.000Z',
    });

    const wonIntel = evaluateLeadIntelligence({
      lead: wonLead,
      activities: [makeActivity({ leadId: 'lead_won' })],
      followUps: [makeFollowUp({ leadId: 'lead_won', dueDate: '2026-12-01' })],
      referenceDate: REF_DATE,
    });
    const lostIntel = evaluateLeadIntelligence({
      lead: lostLead,
      activities: [],
      followUps: [makeFollowUp({ leadId: 'lead_lost', dueDate: '2026-12-01' })],
      referenceDate: REF_DATE,
    });

    assert.equal(wonIntel.isClosed, true);
    assert.equal(wonIntel.followUpHealth.status, 'Closed');
    assert.equal(wonIntel.nextBestAction.priority, 'None');
    assert.equal(wonIntel.nextBestAction.actionType, null);
    assert.equal(wonIntel.needsManagerIntervention, false);
    assert.notEqual(wonIntel.temperature, 'At Risk');

    assert.equal(lostIntel.isClosed, true);
    assert.equal(lostIntel.temperature, 'Cold Lead');
    assert.ok(lostIntel.score <= DEFAULT_LEAD_SCORING_CONFIG.lostLeadScoreCap);
    assert.equal(lostIntel.nextBestAction.priority, 'None');
    assert.equal(lostIntel.nextBestAction.actionType, null);
    assert.equal(lostIntel.needsManagerIntervention, false);
  });

  it('recommends scheduling a follow-up for a Negotiation lead without a scheduled follow-up', () => {
    const negotiationLead = makeLead({
      status: 'Negotiation',
      lastContactAt: '2026-12-06T10:00:00.000Z',
    });

    const intel = evaluateLeadIntelligence({
      lead: negotiationLead,
      activities: [makeActivity()],
      followUps: [],
      referenceDate: REF_DATE,
    });

    assert.equal(
      intel.nextBestAction.action,
      'Schedule closing meeting or proposal review'
    );
    assert.equal(intel.nextBestAction.actionType, 'schedule_follow_up');
    assert.equal(intel.nextBestAction.priority, 'Critical');
  });

  it('flags unassigned active leads for manager intervention and assignment', () => {
    const unassignedLead = makeLead({
      assignedTo: '',
      createdAt: '2026-12-04T10:00:00.000Z',
    });

    const intel = evaluateLeadIntelligence({
      lead: unassignedLead,
      activities: [],
      followUps: [],
      referenceDate: REF_DATE,
    });

    assert.equal(intel.temperature, 'At Risk');
    assert.equal(intel.needsManagerIntervention, true);
    assert.equal(intel.nextBestAction.actionType, 'assign_rep');
  });

  it('supports configurable weights and thresholds', () => {
    const lead = makeLead({ status: 'Qualified', budget: 10000 });
    const customConfig = {
      ...DEFAULT_LEAD_SCORING_CONFIG,
      temperatureThresholds: {
        hotMinScore: 95,
        warmMinScore: 50,
      },
    };

    const intel = evaluateLeadIntelligence(
      { lead, activities: [], followUps: [], referenceDate: REF_DATE },
      customConfig
    );

    assert.notEqual(intel.temperature, 'Hot Lead');
  });

  it('computes accurate Dashboard intelligence summary metrics from live lead & follow-up collections', () => {
    const hotLead = makeLead({
      id: 'hot_1',
      status: 'Negotiation',
      priority: 'High',
      source: 'Product Trial',
      budget: 60000,
      lastContactAt: '2026-12-06T12:00:00.000Z',
    });
    const atRiskLead = makeLead({
      id: 'risk_1',
      status: 'Qualified',
      priority: 'High',
      budget: 40000,
      lastContactAt: '2026-12-02T12:00:00.000Z',
    });
    const wonLead = makeLead({
      id: 'won_1',
      status: 'Won',
      priority: 'High',
      budget: 90000,
      lastContactAt: '2026-12-05T12:00:00.000Z',
    });

    const leads = [hotLead, atRiskLead, wonLead];
    const activities = [
      makeActivity({ id: 'a_hot', leadId: 'hot_1' }),
      makeActivity({ id: 'a_risk', leadId: 'risk_1' }),
    ];
    const followUps = [
      makeFollowUp({ id: 'fu_hot', leadId: 'hot_1', dueDate: '2026-12-10' }),
      makeFollowUp({ id: 'fu_risk', leadId: 'risk_1', dueDate: '2026-12-03' }),
    ];

    const map = evaluateLeadsMap(leads, activities, followUps, REF_DATE);
    const summary = computeDashboardIntelligenceSummary(
      leads,
      map,
      followUps,
      REF_DATE
    );

    assert.equal(summary.evaluatedActiveLeadsCount, 2); // excludes closed Won lead
    assert.equal(summary.hotLeadsCount, 1);
    assert.equal(summary.atRiskLeadsCount, 1);
    assert.equal(summary.overdueFollowUpsCount, 1);
    assert.equal(summary.overdueFollowUpLeadsCount, 1);
    assert.equal(summary.managerInterventionCount, 1);
  });
});
