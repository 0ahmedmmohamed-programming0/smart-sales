import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { ActivityEvent, FollowUp, Lead, TeamMember } from '../types/crm.ts';
import type {
  WorkflowEventContext,
  WorkflowRule,
  WorkflowTriggerType,
} from '../types/automation.ts';
import {
  canManageWorkflows,
  canViewWorkflows,
} from './permissions.ts';
import { WORKFLOW_TEMPLATES } from './workflowCatalog.ts';
import {
  computeAutomationDashboardMetrics,
  dryRunWorkflow,
  evaluateSingleCondition,
  evaluateWorkflowConditions,
  executeWorkflowsForEvent,
} from './workflowEngine.ts';
import type { WorkflowExecutionDependencies } from './workflowEngine.ts';
import {
  clearMemoryWorkflowStoresForTest,
  loadWorkflowStore,
  upsertWorkflowRule,
} from './workflowStorage.ts';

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
    title: 'Initial outreach',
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
    summary: 'Discovery call completed.',
    previousStatus: 'New',
    newStatus: 'Contacted',
    leadAssignedTo: 'rep_1',
    createdBy: 'rep_1',
    createdByName: 'Alex Mercer',
    createdAt: '2026-12-03T12:00:00.000Z',
    ...overrides,
  };
}

function makeRule(overrides: Partial<WorkflowRule> = {}): WorkflowRule {
  return {
    id: 'wf_1',
    companyId: 'comp_1',
    name: 'Test Workflow',
    description: 'Automation test rule',
    enabled: true,
    trigger: 'lead_created',
    conditionLogic: 'AND',
    conditions: [],
    actions: [
      {
        id: 'act_notif',
        type: 'create_notification',
        notificationScope: 'managers',
        notificationTitle: 'Alert',
      },
    ],
    createdBy: 'mgr_1',
    createdByName: 'Morgan Reid',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<WorkflowEventContext> = {}
): WorkflowEventContext {
  const lead = overrides.lead ?? makeLead();
  return {
    trigger: 'lead_created',
    companyId: 'comp_1',
    lead,
    allActivities: [],
    allFollowUps: [],
    teamMembers: [
      makeMember({ uid: 'mgr_1', fullName: 'Morgan Reid', role: 'sales_manager' }),
      makeMember({ uid: 'rep_1', fullName: 'Alex Mercer', role: 'sales_rep' }),
      makeMember({ uid: 'rep_2', fullName: 'Taylor Brooks', role: 'sales_rep' }),
    ],
    actorUid: 'mgr_1',
    actorName: 'Morgan Reid',
    actorRole: 'sales_manager',
    referenceDate: REF_DATE,
    ...overrides,
  };
}

function makeSpyDeps() {
  const calls: {
    assignLead: Array<{ leadId: string; newAssigneeUid: string }>;
    updateLeadPriority: Array<{ leadId: string; priority: string }>;
    scheduleFollowUp: Array<{ leadId: string; title: string; dueDate: string }>;
    recordInternalNote: Array<{ leadId: string; summary: string }>;
  } = {
    assignLead: [],
    updateLeadPriority: [],
    scheduleFollowUp: [],
    recordInternalNote: [],
  };

  const deps: WorkflowExecutionDependencies = {
    assignLead: async ({ lead, newAssigneeUid }) => {
      calls.assignLead.push({ leadId: lead.id, newAssigneeUid });
    },
    updateLeadPriority: async ({ leadId, priority }) => {
      calls.updateLeadPriority.push({ leadId, priority });
    },
    scheduleFollowUp: async ({ lead, title, dueDate }) => {
      calls.scheduleFollowUp.push({ leadId: lead.id, title, dueDate });
      return `fu_auto_${calls.scheduleFollowUp.length}`;
    },
    recordInternalNote: async ({ lead, summary }) => {
      calls.recordInternalNote.push({ leadId: lead.id, summary });
      return `note_auto_${calls.recordInternalNote.length}`;
    },
  };

  return { calls, deps };
}

describe('Phase 3: Sales Automation & Workflow Engine', () => {
  beforeEach(() => {
    clearMemoryWorkflowStoresForTest();
  });

  it('supports all 10 observable workflow triggers deterministically', async () => {
    const triggers: WorkflowTriggerType[] = [
      'lead_created',
      'lead_status_changed',
      'lead_assigned',
      'lead_priority_changed',
      'follow_up_created',
      'follow_up_due',
      'follow_up_overdue',
      'activity_created',
      'lead_won',
      'lead_lost',
    ];

    for (const trigger of triggers) {
      const rule = makeRule({ id: `wf_${trigger}`, trigger });
      const { deps } = makeSpyDeps();
      const res = await executeWorkflowsForEvent({
        workflows: [rule],
        processedDedupeKeys: new Set(),
        context: makeContext({
          trigger,
          followUp: makeFollowUp(),
          activity: makeActivity(),
        }),
        deps,
      });

      assert.equal(
        res.executions.length,
        1,
        `Expected trigger "${trigger}" to execute once`
      );
      assert.equal(res.executions[0]?.status, 'success');
    }
  });

  it('evaluates all 8 condition fields plus AND/OR logic and handles missing contact dates honestly', () => {
    const lead = makeLead({
      status: 'Negotiation',
      priority: 'High',
      source: 'Partner Referral',
      assignedTo: 'rep_1',
      interestedProduct: 'Enterprise Suite',
      budget: 50000,
      lastContactAt: null,
    });
    const overdueFollowUp = makeFollowUp({ dueDate: '2026-12-05', completed: false });

    const contextNeverContacted = makeContext({
      lead,
      allFollowUps: [overdueFollowUp],
      allActivities: [],
    });

    assert.equal(
      evaluateSingleCondition(
        { id: '1', field: 'status', operator: 'equals', value: 'Negotiation' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '2', field: 'priority', operator: 'equals', value: 'High' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '3', field: 'source', operator: 'equals', value: 'Partner Referral' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '4', field: 'assignedTo', operator: 'equals', value: 'rep_1' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '5', field: 'interestedProduct', operator: 'contains', value: 'enterprise' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '6', field: 'budget', operator: 'greater_or_equal', value: '50000' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '7', field: 'followUpStatus', operator: 'equals', value: 'overdue' },
        contextNeverContacted
      ).passed,
      true
    );
    // Missing contact history: daysSinceLastContact is null (is_null true, > 2 false)
    assert.equal(
      evaluateSingleCondition(
        { id: '8', field: 'daysSinceLastContact', operator: 'is_null', value: '' },
        contextNeverContacted
      ).passed,
      true
    );
    assert.equal(
      evaluateSingleCondition(
        { id: '9', field: 'daysSinceLastContact', operator: 'greater_than', value: '2' },
        contextNeverContacted
      ).passed,
      false
    );

    // Contacted 4 days ago (2026-12-03 vs REF_DATE 2026-12-07)
    const contextContacted = makeContext({
      lead,
      allActivities: [makeActivity({ createdAt: '2026-12-03T12:00:00.000Z' })],
    });
    assert.equal(
      evaluateSingleCondition(
        { id: '10', field: 'daysSinceLastContact', operator: 'greater_than', value: '3' },
        contextContacted
      ).passed,
      true
    );

    // AND vs OR logic
    const mixedRule = makeRule({
      conditionLogic: 'AND',
      conditions: [
        { id: 'a', field: 'priority', operator: 'equals', value: 'High' },
        { id: 'b', field: 'budget', operator: 'greater_than', value: '100000' },
      ],
    });
    assert.equal(
      evaluateWorkflowConditions(mixedRule, contextNeverContacted).passed,
      false
    );
    assert.equal(
      evaluateWorkflowConditions(
        { ...mixedRule, conditionLogic: 'OR' },
        contextNeverContacted
      ).passed,
      true
    );
  });

  it('executes all 7 safe internal actions using verified dependencies', async () => {
    const lead = makeLead({ assignedTo: 'rep_1', priority: 'Normal', status: 'New' });
    const rule = makeRule({
      trigger: 'lead_created',
      actions: [
        { id: 'a1', type: 'assign_lead', targetRepUid: 'rep_2' },
        { id: 'a2', type: 'change_priority', targetPriority: 'High' },
        {
          id: 'a3',
          type: 'create_follow_up',
          followUpType: 'Call',
          followUpPriority: 'High',
          followUpTitle: 'Fast-track intro call',
          dueInDays: 1,
          dueTime: '09:30 AM',
        },
        { id: 'a4', type: 'create_note', noteText: 'Routed to rep_2' },
        {
          id: 'a5',
          type: 'create_notification',
          notificationScope: 'managers',
          notificationTitle: 'New VIP Lead',
          notificationMessage: 'Check pipeline',
        },
        { id: 'a6', type: 'escalate_overdue_follow_up' },
        { id: 'a7', type: 'recommend_next_best_action' },
      ],
    });

    const { calls, deps } = makeSpyDeps();
    const res = await executeWorkflowsForEvent({
      workflows: [rule],
      processedDedupeKeys: new Set(),
      context: makeContext({ trigger: 'lead_created', lead, followUp: makeFollowUp() }),
      deps,
    });

    assert.equal(res.executions.length, 1);
    assert.equal(res.executions[0]?.status, 'success');
    assert.equal(calls.assignLead.length, 1);
    assert.equal(calls.assignLead[0]?.newAssigneeUid, 'rep_2');
    assert.equal(calls.updateLeadPriority.length, 1);
    assert.equal(calls.updateLeadPriority[0]?.priority, 'High');
    assert.equal(calls.scheduleFollowUp.length, 1);
    assert.equal(calls.scheduleFollowUp[0]?.dueDate, '2026-12-08');
    // 1 from create_note + 1 internal note from escalate_overdue_follow_up
    assert.equal(calls.recordInternalNote.length, 2);
    assert.ok(calls.recordInternalNote[0]?.summary.startsWith('[Workflow:'));
    // 1 from create_notification + 1 from escalate + 1 from recommend_next_best_action
    assert.equal(res.newNotifications.length, 3);
  });

  it('prevents duplicate execution and infinite loops across repeated or automated events', async () => {
    const rule = makeRule({ trigger: 'activity_created' });
    const dedupeSet = new Set<string>();
    const { deps } = makeSpyDeps();

    // 1) Automated origin flag stops execution immediately
    const autoOriginRes = await executeWorkflowsForEvent({
      workflows: [rule],
      processedDedupeKeys: dedupeSet,
      context: makeContext({
        trigger: 'activity_created',
        activity: makeActivity(),
        isAutomatedOrigin: true,
      }),
      deps,
    });
    assert.equal(autoOriginRes.executions.length, 0);

    // 2) Internal [Workflow note never triggers activity_created
    const workflowNoteRes = await executeWorkflowsForEvent({
      workflows: [rule],
      processedDedupeKeys: dedupeSet,
      context: makeContext({
        trigger: 'activity_created',
        activity: makeActivity({ summary: '[Workflow: Test] Automated note' }),
      }),
      deps,
    });
    assert.equal(workflowNoteRes.executions.length, 0);

    // 3) Real activity runs once, then duplicate event with same activity ID skips
    const realContext = makeContext({
      trigger: 'activity_created',
      activity: makeActivity({ id: 'act_real_1' }),
    });
    const first = await executeWorkflowsForEvent({
      workflows: [rule],
      processedDedupeKeys: dedupeSet,
      context: realContext,
      deps,
    });
    assert.equal(first.executions.length, 1);

    const second = await executeWorkflowsForEvent({
      workflows: [rule],
      processedDedupeKeys: dedupeSet,
      context: realContext,
      deps,
    });
    assert.equal(second.executions.length, 0);
  });

  it('handles disabled workflows and partial/failed action errors cleanly', async () => {
    const disabledRule = makeRule({ id: 'wf_disabled', enabled: false });
    const failingRule = makeRule({
      id: 'wf_fail',
      enabled: true,
      actions: [
        { id: 'a1', type: 'change_priority', targetPriority: 'High' },
        { id: 'a2', type: 'create_notification', notificationTitle: 'Fallback notice' },
      ],
    });

    const { deps } = makeSpyDeps();
    deps.updateLeadPriority = async () => {
      throw new Error('Firestore permission denied');
    };

    const res = await executeWorkflowsForEvent({
      workflows: [disabledRule, failingRule],
      processedDedupeKeys: new Set(),
      context: makeContext({ trigger: 'lead_created' }),
      deps,
    });

    assert.equal(res.executions.length, 1);
    assert.equal(res.executions[0]?.workflowId, 'wf_fail');
    assert.equal(res.executions[0]?.status, 'partial');
    assert.match(res.executions[0]?.errorMessage ?? '', /Firestore permission denied/);
    // Second action still executed
    assert.equal(res.newNotifications.length, 1);
  });

  it('enforces RBAC permissions, multi-tenant companyId isolation, and scoped analytics', async () => {
    assert.equal(canManageWorkflows('company_admin'), true);
    assert.equal(canManageWorkflows('sales_manager'), true);
    assert.equal(canManageWorkflows('sales_rep'), false);
    assert.equal(canViewWorkflows('sales_rep'), true);

    // Cross-company workflow write throws
    assert.throws(() => {
      upsertWorkflowRule('comp_1', makeRule({ companyId: 'comp_other' }));
    }, /Cross-tenant/);

    // Sales rep blocked from assigning leads or modifying another rep's lead
    const { deps, calls } = makeSpyDeps();
    const leadOwnedByRep2 = makeLead({
      id: 'lead_rep2',
      assignedTo: 'rep_2',
      createdBy: 'rep_2',
    });
    const rule = makeRule({
      actions: [
        { id: 'a1', type: 'assign_lead', targetRepUid: 'rep_1' },
        { id: 'a2', type: 'change_priority', targetPriority: 'High' },
      ],
    });

    const repBlockedRes = await executeWorkflowsForEvent({
      workflows: [rule],
      processedDedupeKeys: new Set(),
      context: makeContext({
        lead: leadOwnedByRep2,
        actorUid: 'rep_1',
        actorName: 'Alex Mercer',
        actorRole: 'sales_rep',
      }),
      deps,
    });

    assert.equal(repBlockedRes.executions.length, 1);
    assert.equal(repBlockedRes.executions[0]?.status, 'blocked');
    assert.equal(calls.assignLead.length, 0);
    assert.equal(calls.updateLeadPriority.length, 0);

    // Tenant isolation: workflow from comp_2 never executes on comp_1 event
    const crossTenantRes = await executeWorkflowsForEvent({
      workflows: [makeRule({ id: 'wf_c2', companyId: 'comp_2' })],
      processedDedupeKeys: new Set(),
      context: makeContext({ companyId: 'comp_1' }),
      deps,
    });
    assert.equal(crossTenantRes.executions.length, 0);

    // Dashboard execution scope: sales_rep only sees executions for their own leads
    upsertWorkflowRule('comp_1', makeRule({ id: 'wf_vis', enabled: true }));
    const stored = loadWorkflowStore('comp_1');
    const metricsForRep1 = computeAutomationDashboardMetrics({
      workflows: stored.workflows,
      executions: [
        {
          id: 'ex_1',
          companyId: 'comp_1',
          workflowId: 'wf_vis',
          workflowName: 'Test',
          trigger: 'lead_created',
          dedupeKey: 'k1',
          leadId: 'l1',
          leadName: 'Rep1 Lead',
          leadAssignedTo: 'rep_1',
          leadCreatedBy: 'rep_1',
          actorUid: 'mgr_1',
          actorName: 'Morgan',
          status: 'success',
          summary: 'OK',
          actionResults: [],
          executedAt: REF_DATE.toISOString(),
        },
        {
          id: 'ex_2',
          companyId: 'comp_1',
          workflowId: 'wf_vis',
          workflowName: 'Test',
          trigger: 'lead_created',
          dedupeKey: 'k2',
          leadId: 'l2',
          leadName: 'Rep2 Lead',
          leadAssignedTo: 'rep_2',
          leadCreatedBy: 'rep_2',
          actorUid: 'mgr_1',
          actorName: 'Morgan',
          status: 'failed',
          summary: 'Err',
          errorMessage: 'Err',
          actionResults: [],
          executedAt: REF_DATE.toISOString(),
        },
      ],
      teamMembers: [makeMember({ uid: 'rep_1' }), makeMember({ uid: 'rep_2' })],
      viewerUid: 'rep_1',
      viewerRole: 'sales_rep',
      companyId: 'comp_1',
    });

    assert.equal(metricsForRep1.totalExecutions, 1);
    assert.equal(metricsForRep1.failedExecutions, 0);
    assert.equal(metricsForRep1.workflowsRequiringAttention.length, 0);
  });

  it('dryRunWorkflow evaluates conditions and permissions without mutating CRM data', () => {
    const rule = makeRule({
      trigger: 'lead_created',
      conditions: [{ id: 'c1', field: 'priority', operator: 'equals', value: 'High' }],
      actions: [
        { id: 'a1', type: 'assign_lead', targetRepUid: 'rep_2' },
        { id: 'a2', type: 'create_follow_up', followUpType: 'Call', dueInDays: 1 },
      ],
    });

    const unmatchedDryRun = dryRunWorkflow(
      rule,
      makeContext({ lead: makeLead({ priority: 'Low' }) })
    );
    assert.equal(unmatchedDryRun.conditionsPassed, false);
    assert.equal(unmatchedDryRun.overallStatus, 'conditions_not_met');
    assert.equal(unmatchedDryRun.actionPreviews.every((a) => !a.wouldExecute), true);

    const matchedDryRun = dryRunWorkflow(
      rule,
      makeContext({ lead: makeLead({ priority: 'High' }) })
    );
    assert.equal(matchedDryRun.conditionsPassed, true);
    assert.equal(matchedDryRun.overallStatus, 'would_execute');
    assert.equal(matchedDryRun.actionPreviews.every((a) => a.wouldExecute), true);
  });

  it('provides non-empty automation templates with only safe internal action types', () => {
    assert.ok(WORKFLOW_TEMPLATES.length >= 4);
    for (const tpl of WORKFLOW_TEMPLATES) {
      assert.ok(tpl.name.length > 0);
      assert.ok(tpl.actions.length > 0);
      for (const action of tpl.actions) {
        assert.notEqual(action.type as string, 'send_email');
        assert.notEqual(action.type as string, 'send_sms');
        assert.notEqual(action.type as string, 'send_whatsapp');
      }
    }
  });
});
