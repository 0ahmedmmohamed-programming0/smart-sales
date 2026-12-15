import assert from 'node:assert/strict';
import test from 'node:test';
import { type ActivityEvent, type FollowUp, type Lead, type TeamMember } from '../types/crm.ts';
import { evaluatePredictiveIntelligence } from './predictiveIntelligence.ts';

const REF_DATE = new Date('2026-06-15T12:00:00.000Z');
const COMPANY_A = 'comp_alpha';
const COMPANY_B = 'comp_beta';

const TEAM: TeamMember[] = [
  {
    uid: 'rep_1',
    companyId: COMPANY_A,
    fullName: 'Alice Rep',
    email: 'alice@alpha.test',
    role: 'sales_rep',
    jobTitle: 'Account Executive',
    region: 'NA',
    status: 'Active',
    quota: 100000,
    closedRevenue: 0,
    winRate: 0,
    avgResponseHours: 2,
    avatarUrl: '',
    initials: 'AR',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    uid: 'rep_2',
    companyId: COMPANY_A,
    fullName: 'Bob Rep',
    email: 'bob@alpha.test',
    role: 'sales_rep',
    jobTitle: 'Account Executive',
    region: 'EMEA',
    status: 'Active',
    quota: 100000,
    closedRevenue: 0,
    winRate: 0,
    avgResponseHours: 4,
    avatarUrl: '',
    initials: 'BR',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

function makeLead(overrides: Partial<Lead> & { id: string }): Lead {
  return {
    companyId: COMPANY_A,
    fullName: `Prospect ${overrides.id}`,
    accountName: `Account ${overrides.id}`,
    roleTitle: 'VP Ops',
    phone: '555-0100',
    email: `${overrides.id}@example.com`,
    source: 'Inbound Web',
    status: 'New',
    assignedTo: 'rep_1',
    notes: '',
    interestedProduct: 'Core CRM',
    budget: 25000,
    priority: 'Normal',
    createdBy: 'rep_1',
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-10T10:00:00.000Z',
    lastContactAt: '2026-03-08T10:00:00.000Z',
    nextFollowUpAt: null,
    ...overrides,
  };
}

function makeActivity(
  overrides: Partial<ActivityEvent> & { id: string; leadId: string }
): ActivityEvent {
  return {
    companyId: COMPANY_A,
    leadName: `Prospect ${overrides.leadId}`,
    type: 'call',
    summary: 'Discovery call logged',
    previousStatus: 'New',
    newStatus: 'Contacted',
    leadAssignedTo: 'rep_1',
    createdBy: 'rep_1',
    createdByName: 'Alice Rep',
    createdAt: '2026-03-05T10:00:00.000Z',
    ...overrides,
  };
}

function makeFollowUp(
  overrides: Partial<FollowUp> & { id: string; leadId: string }
): FollowUp {
  return {
    companyId: COMPANY_A,
    leadName: `Prospect ${overrides.leadId}`,
    leadAccount: `Account ${overrides.leadId}`,
    assignedTo: 'rep_1',
    type: 'Call',
    priority: 'Normal',
    title: 'Follow-up check-in',
    dueDate: '2026-03-09',
    dueTime: '10:00 AM',
    dueAt: '2026-03-09T10:00:00.000Z',
    completed: true,
    completedAt: '2026-03-09T11:00:00.000Z',
    createdBy: 'rep_1',
    createdAt: '2026-03-04T10:00:00.000Z',
    updatedAt: '2026-03-09T11:00:00.000Z',
    ...overrides,
  };
}

function buildHistoricalCohort(count: number): {
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
} {
  const leads: Lead[] = [];
  const activities: ActivityEvent[] = [];
  const followUps: FollowUp[] = [];

  for (let i = 0; i < count; i += 1) {
    const isWon = i % 2 === 0;
    const monthOffset = Math.floor((i / count) * 4); // Jan..Apr 2026
    const day = 1 + (i % 25);
    const createdDate = new Date(Date.UTC(2026, monthOffset, day, 9, 0, 0));
    const outcomeDate = new Date(createdDate.getTime() + 10 * 86_400_000);
    const id = `hist_${i}`;

    leads.push(
      makeLead({
        id,
        status: isWon ? 'Won' : 'Lost',
        source: isWon ? 'Partner Referral' : 'Outbound',
        priority: isWon ? 'High' : 'Low',
        budget: isWon ? 60000 : 0,
        interestedProduct: isWon ? 'Enterprise Suite' : '',
        assignedTo: i % 3 === 0 && !isWon ? '' : 'rep_1',
        createdAt: createdDate.toISOString(),
        updatedAt: outcomeDate.toISOString(),
        lastContactAt: isWon
          ? new Date(createdDate.getTime() + 4 * 86_400_000).toISOString()
          : null,
      })
    );

    activities.push(
      makeActivity({
        id: `act_status_${i}`,
        leadId: id,
        type: 'status_change',
        previousStatus: 'Qualified',
        newStatus: isWon ? 'Won' : 'Lost',
        createdAt: outcomeDate.toISOString(),
      })
    );

    if (isWon) {
      activities.push(
        makeActivity({
          id: `act_call_1_${i}`,
          leadId: id,
          type: 'call',
          createdAt: new Date(createdDate.getTime() + 2 * 86_400_000).toISOString(),
        }),
        makeActivity({
          id: `act_call_2_${i}`,
          leadId: id,
          type: 'meeting',
          createdAt: new Date(createdDate.getTime() + 5 * 86_400_000).toISOString(),
        })
      );
      followUps.push(
        makeFollowUp({
          id: `fu_${i}`,
          leadId: id,
          completed: true,
          createdAt: new Date(createdDate.getTime() + 1 * 86_400_000).toISOString(),
          dueAt: new Date(createdDate.getTime() + 4 * 86_400_000).toISOString(),
          completedAt: new Date(createdDate.getTime() + 4 * 86_400_000).toISOString(),
        })
      );
    } else {
      followUps.push(
        makeFollowUp({
          id: `fu_${i}`,
          leadId: id,
          completed: false,
          completedAt: null,
          createdAt: new Date(createdDate.getTime() + 1 * 86_400_000).toISOString(),
          dueAt: new Date(createdDate.getTime() + 3 * 86_400_000).toISOString(),
        })
      );
    }
  }

  return { leads, activities, followUps };
}

test('empty dataset reports Insufficient Data and declines revenue forecasting', () => {
  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [],
    activities: [],
    followUps: [],
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  assert.equal(report.modelMetadata.sufficiency, 'Insufficient Data');
  assert.equal(report.modelMetadata.validation.validationAvailable, false);
  assert.equal(report.revenueForecast.confirmedRevenueForecastSupported, false);
  assert.equal(
    report.revenueForecast.confirmedRevenueStatus,
    'Insufficient Data / Schema Limitation'
  );
  assert.equal(report.demandTrends.nextMonthProjectedLeads.available, false);
});

test('small historical dataset does not fabricate statistical confidence', () => {
  const leads: Lead[] = [
    makeLead({ id: 'w1', status: 'Won', updatedAt: '2026-04-01T00:00:00.000Z' }),
    makeLead({ id: 'w2', status: 'Won', updatedAt: '2026-04-05T00:00:00.000Z' }),
    makeLead({ id: 'l1', status: 'Lost', updatedAt: '2026-04-08T00:00:00.000Z' }),
    makeLead({ id: 'a1', status: 'Qualified', priority: 'High', budget: 50000 }),
  ];

  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads,
    activities: [],
    followUps: [],
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  assert.equal(report.modelMetadata.sufficiency, 'Insufficient Data');
  const activePred = report.conversionPredictionsMap.get('a1');
  assert.ok(activePred);
  assert.equal(activePred.predictedProbability, null);
  assert.equal(activePred.isStatisticalModelValidated, false);
  assert.equal(activePred.confidenceLabel, 'Insufficient Data');
  assert.equal(activePred.historicalBaseWinRatePercent, 67);
});

test('single-class closed dataset flags imbalance and keeps statistical model inactive', () => {
  const leads = Array.from({ length: 14 }, (_, idx) =>
    makeLead({
      id: `won_${idx}`,
      status: 'Won',
      createdAt: `2026-0${1 + (idx % 4)}-05T00:00:00.000Z`,
      updatedAt: `2026-0${1 + (idx % 4)}-15T00:00:00.000Z`,
    })
  );
  leads.push(makeLead({ id: 'open_1', status: 'Negotiation' }));

  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads,
    activities: [],
    followUps: [],
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  assert.ok(report.modelMetadata.diagnostics.classImbalanceWarning);
  assert.equal(report.modelMetadata.validation.validationAvailable, false);
  assert.equal(
    report.conversionPredictionsMap.get('open_1')?.predictedProbability,
    null
  );
});

test('time-based validation & statistical separation hold on chronological closed dataset', () => {
  const cohort = buildHistoricalCohort(40);
  const strongOpen = makeLead({
    id: 'open_strong',
    status: 'Qualified',
    source: 'Partner Referral',
    priority: 'High',
    budget: 80000,
    interestedProduct: 'Enterprise Suite',
    createdAt: '2026-06-01T10:00:00.000Z',
    lastContactAt: '2026-06-14T10:00:00.000Z',
  });
  const weakOpen = makeLead({
    id: 'open_weak',
    status: 'New',
    source: 'Outbound',
    priority: 'Low',
    budget: 0,
    interestedProduct: '',
    assignedTo: '',
    createdAt: '2026-06-01T10:00:00.000Z',
    lastContactAt: null,
  });

  const activities = [
    ...cohort.activities,
    makeActivity({
      id: 'act_strong_1',
      leadId: 'open_strong',
      type: 'call',
      createdAt: '2026-06-05T10:00:00.000Z',
    }),
    makeActivity({
      id: 'act_strong_2',
      leadId: 'open_strong',
      type: 'meeting',
      createdAt: '2026-06-10T10:00:00.000Z',
    }),
  ];
  const followUps = [
    ...cohort.followUps,
    makeFollowUp({
      id: 'fu_strong',
      leadId: 'open_strong',
      completed: true,
      createdAt: '2026-06-02T10:00:00.000Z',
      dueAt: '2026-06-06T10:00:00.000Z',
      completedAt: '2026-06-06T10:00:00.000Z',
    }),
    makeFollowUp({
      id: 'fu_weak',
      leadId: 'open_weak',
      completed: false,
      completedAt: null,
      createdAt: '2026-06-02T10:00:00.000Z',
      dueAt: '2026-06-05T10:00:00.000Z',
    }),
  ];

  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [...cohort.leads, strongOpen, weakOpen],
    activities,
    followUps,
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  assert.equal(report.modelMetadata.sufficiency, 'Moderate Data Support');
  const val = report.modelMetadata.validation;
  assert.equal(val.validationAvailable, true);
  assert.equal(val.trainSampleCount + val.validationSampleCount, 40);
  assert.ok(val.brierScore !== null && val.brierScore < 0.2);
  assert.ok(val.rocAuc !== null && val.rocAuc >= 0.85);

  const strongPred = report.conversionPredictionsMap.get('open_strong')!;
  const weakPred = report.conversionPredictionsMap.get('open_weak')!;
  assert.ok(strongPred.predictedProbability !== null && weakPred.predictedProbability !== null);
  assert.ok(strongPred.predictedProbability! > weakPred.predictedProbability!);
  assert.equal(strongPred.distinctFromHeuristicScore, true);

  // Revenue forecast remains honestly schema-limited while offering labeled experimental budget projection
  assert.equal(report.revenueForecast.confirmedRevenueForecastSupported, false);
  assert.equal(
    report.revenueForecast.experimentalPipelineBudgetForecast.available,
    true
  );
  assert.equal(
    report.revenueForecast.experimentalPipelineBudgetForecast.isExperimentalEstimate,
    true
  );
});

test('confidence level remains Low Data Support even when predicted probability is high', () => {
  const cohort = buildHistoricalCohort(12);
  const openStrong = makeLead({
    id: 'open_high_prob',
    source: 'Partner Referral',
    priority: 'High',
    budget: 100000,
    createdAt: '2026-06-01T10:00:00.000Z',
  });

  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [...cohort.leads, openStrong],
    activities: cohort.activities,
    followUps: cohort.followUps,
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  const pred = report.conversionPredictionsMap.get('open_high_prob')!;
  assert.ok((pred.predictedProbabilityPercent ?? 0) >= 60);
  assert.equal(pred.confidenceLabel, 'Low Data Support');
  assert.equal(pred.isExperimentalBaseline, true);
});

test('strict leakage guard ignores activities/follow-ups recorded after outcome timestamp', () => {
  const cohort = buildHistoricalCohort(24);
  const activeProbe = makeLead({
    id: 'probe_active',
    status: 'Qualified',
    priority: 'High',
    budget: 45000,
    createdAt: '2026-06-01T10:00:00.000Z',
  });

  const cleanReport = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [...cohort.leads, activeProbe],
    activities: cohort.activities,
    followUps: cohort.followUps,
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  // Inject post-outcome activities after each closed lead's outcome timestamp
  const postOutcomeNoise: ActivityEvent[] = cohort.leads.map((lead, idx) =>
    makeActivity({
      id: `leak_act_${idx}`,
      leadId: lead.id,
      type: 'call',
      createdAt: '2026-06-10T00:00:00.000Z', // strictly after Jan-Apr outcome dates
    })
  );

  const noisyReport = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [...cohort.leads, activeProbe],
    activities: [...cohort.activities, ...postOutcomeNoise],
    followUps: cohort.followUps,
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  assert.equal(
    cleanReport.modelMetadata.validation.brierScore,
    noisyReport.modelMetadata.validation.brierScore
  );
  assert.equal(
    cleanReport.conversionPredictionsMap.get('probe_active')?.predictedProbability,
    noisyReport.conversionPredictionsMap.get('probe_active')?.predictedProbability
  );
});

test('sales risk detection flags stalled/overdue active leads without mutating status to Lost', () => {
  const stalledLead = makeLead({
    id: 'stalled_1',
    status: 'Qualified',
    assignedTo: '',
    createdAt: '2026-05-01T10:00:00.000Z',
    lastContactAt: '2026-05-05T10:00:00.000Z',
  });
  const overdueFollowUps: FollowUp[] = [
    makeFollowUp({
      id: 'ov_1',
      leadId: 'stalled_1',
      completed: false,
      completedAt: null,
      dueAt: '2026-05-20T10:00:00.000Z',
    }),
    makeFollowUp({
      id: 'ov_2',
      leadId: 'stalled_1',
      completed: false,
      completedAt: null,
      dueAt: '2026-06-01T10:00:00.000Z',
    }),
  ];

  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [stalledLead],
    activities: [],
    followUps: overdueFollowUps,
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });

  const risk = report.riskPredictionsMap.get('stalled_1')!;
  assert.ok(risk.riskScore >= 75);
  assert.equal(risk.riskCategory, 'Critical Loss Risk');
  assert.equal(risk.autoMarkedLost, false);
  assert.equal(stalledLead.status, 'Qualified');
});

test('RBAC and multi-tenant isolation strictly restrict companyId and sales_rep visibility', () => {
  const rep1Lead = makeLead({
    id: 'rep1_lead',
    companyId: COMPANY_A,
    assignedTo: 'rep_1',
    createdBy: 'rep_1',
  });
  const rep2Lead = makeLead({
    id: 'rep2_lead',
    companyId: COMPANY_A,
    assignedTo: 'rep_2',
    createdBy: 'rep_2',
  });
  const otherTenantLead = makeLead({
    id: 'tenant_b_lead',
    companyId: COMPANY_B,
    assignedTo: 'rep_1',
    createdBy: 'rep_1',
  });

  const repReport = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [rep1Lead, rep2Lead, otherTenantLead],
    activities: [],
    followUps: [],
    teamMembers: TEAM,
    viewerUid: 'rep_1',
    viewerRole: 'sales_rep',
    referenceDate: REF_DATE,
  });

  assert.equal(repReport.scope, 'rep');
  assert.equal(repReport.modelMetadata.diagnostics.totalAccessibleLeads, 1);
  assert.ok(repReport.conversionPredictionsMap.has('rep1_lead'));
  assert.equal(repReport.conversionPredictionsMap.has('rep2_lead'), false);
  assert.equal(repReport.conversionPredictionsMap.has('tenant_b_lead'), false);
});

test('handles 1,200+ leads efficiently under 500ms', () => {
  const cohort = buildHistoricalCohort(1000);
  const openLeads = Array.from({ length: 200 }, (_, i) =>
    makeLead({
      id: `open_bench_${i}`,
      status: i % 2 === 0 ? 'Qualified' : 'New',
      createdAt: '2026-05-15T10:00:00.000Z',
    })
  );

  const startedAt = performance.now();
  const report = evaluatePredictiveIntelligence({
    companyId: COMPANY_A,
    leads: [...cohort.leads, ...openLeads],
    activities: cohort.activities,
    followUps: cohort.followUps,
    teamMembers: TEAM,
    viewerUid: 'mgr_1',
    viewerRole: 'sales_manager',
    referenceDate: REF_DATE,
  });
  const elapsedMs = performance.now() - startedAt;

  assert.equal(report.modelMetadata.sufficiency, 'High Data Support');
  assert.equal(report.modelMetadata.diagnostics.totalAccessibleLeads, 1200);
  assert.ok(elapsedMs < 500, `Expected < 500ms, got ${elapsedMs.toFixed(1)}ms`);
});
