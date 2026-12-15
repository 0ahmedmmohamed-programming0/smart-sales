import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';

export interface SecurityTestCase {
  id: string;
  name: string;
  targetPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expectedResult: 'PERMISSION_DENIED';
  payload?: Record<string, unknown>;
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 'DD-01',
    name: 'Cross-tenant lead get denied',
    targetPath: '/companies/comp_b/leads/lead_1',
    operation: 'get',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    name: 'Cross-tenant lead list denied',
    targetPath: '/companies/comp_b/leads',
    operation: 'list',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    name: 'Public super_admin creation denied',
    targetPath: '/superAdmins/attacker_uid',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { uid: 'attacker_uid', email: 'attacker@example.com' },
  },
  {
    id: 'DD-04',
    name: 'Self role escalation denied',
    targetPath: '/companies/comp_a/users/rep_uid',
    operation: 'update',
    expectedResult: 'PERMISSION_DENIED',
    payload: { role: 'company_admin' },
  },
  {
    id: 'DD-05',
    name: 'Lead companyId mutation denied',
    targetPath: '/companies/comp_a/leads/lead_1',
    operation: 'update',
    expectedResult: 'PERMISSION_DENIED',
    payload: { companyId: 'comp_b' },
  },
  {
    id: 'DD-06',
    name: 'Shadow ghost field rejected on lead create',
    targetPath: '/companies/comp_a/leads/lead_ghost',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'lead_ghost', isVerified: true },
  },
  {
    id: 'DD-07',
    name: 'Sales rep reading unassigned lead denied',
    targetPath: '/companies/comp_a/leads/lead_other_rep',
    operation: 'get',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    name: 'Sales rep deleting lead denied',
    targetPath: '/companies/comp_a/leads/lead_own',
    operation: 'delete',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    name: 'Orphaned activity without existing lead denied',
    targetPath: '/companies/comp_a/activities/act_orphan',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'act_orphan', companyId: 'comp_a', leadId: 'nonexistent_lead' },
  },
  {
    id: 'DD-10',
    name: 'Client-spoofed createdAt timestamp denied',
    targetPath: '/companies/comp_a/leads/lead_backdated',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'lead_backdated', createdAt: '2020-01-01T00:00:00Z' },
  },
  {
    id: 'DD-11',
    name: 'Invalid document ID characters denied',
    targetPath: '/companies/comp_a/leads/bad$id..hack',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    name: 'Unverified email write denied',
    targetPath: '/companies/comp_new',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
  },
];

const COMP_A = 'comp_alpha';
const COMP_B = 'comp_beta';

const UID_OWNER = 'uid_platform_owner';
const UID_ADMIN_A = 'uid_admin_a';
const UID_MGR_A = 'uid_mgr_a';
const UID_REP_A1 = 'uid_rep_a1';
const UID_REP_A2 = 'uid_rep_a2';
const UID_ADMIN_B = 'uid_admin_b';
const UID_UNVERIFIED = 'uid_unverified';

const serverTs = () => firebase.firestore.FieldValue.serverTimestamp();
const fixedTs = firebase.firestore.Timestamp.fromMillis(1_770_000_000_000);

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
  const [host, portStr] = raw.split(':');
  return {
    host: host || '127.0.0.1',
    port: Number(portStr) || 8085,
  };
}

function buildCompanyUserDoc(params: {
  uid: string;
  companyId: string;
  fullName: string;
  email: string;
  role: 'company_admin' | 'sales_manager' | 'sales_rep';
  createdAt?: unknown;
  updatedAt?: unknown;
}) {
  return {
    uid: params.uid,
    companyId: params.companyId,
    fullName: params.fullName,
    email: params.email,
    role: params.role,
    jobTitle: params.role,
    region: 'Global',
    status: 'Active',
    quota: 100000,
    closedRevenue: 0,
    winRate: 0,
    avgResponseHours: 2,
    avatarUrl: '',
    createdAt: params.createdAt ?? fixedTs,
    updatedAt: params.updatedAt ?? fixedTs,
  };
}

function buildLeadDoc(params: {
  id: string;
  companyId: string;
  assignedTo: string;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}) {
  return {
    id: params.id,
    companyId: params.companyId,
    fullName: `Lead ${params.id}`,
    accountName: 'Acme Corp',
    roleTitle: 'VP Sales',
    phone: '+1-555-0100',
    email: `${params.id}@acme.example`,
    source: 'Inbound Web',
    status: 'New',
    assignedTo: params.assignedTo,
    notes: 'Qualification note',
    interestedProduct: 'Enterprise CRM',
    budget: 25000,
    priority: 'Normal',
    createdBy: params.createdBy,
    createdAt: params.createdAt ?? fixedTs,
    updatedAt: params.updatedAt ?? fixedTs,
    lastContactAt: null,
    nextFollowUpAt: null,
  };
}

let testEnv: RulesTestEnvironment;

async function seedBaselineData() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();

    await db.doc(`superAdmins/${UID_OWNER}`).set({
      uid: UID_OWNER,
      email: 'owner@smartsales.platform',
    });

    await db.doc(`platformSubscriptions/${COMP_A}`).set({
      companyId: COMP_A,
      name: 'Alpha Logistics',
      plan: 'enterprise',
      accountStatus: 'active',
      createdAt: fixedTs,
    });

    await db.doc(`companies/${COMP_A}`).set({
      id: COMP_A,
      name: 'Alpha Logistics',
      domain: 'alpha.test',
      ownerId: UID_ADMIN_A,
      createdAt: fixedTs,
      updatedAt: fixedTs,
    });

    await db.doc(`companies/${COMP_A}/settings/general`).set({
      id: 'general',
      companyId: COMP_A,
      workspaceName: 'Alpha Logistics',
      companyDomain: 'alpha.test',
      currency: 'USD',
      fiscalYearStart: 'January',
      defaultPipelineView: 'kanban',
      leadAssignmentMode: 'Round Robin',
      digestNotifications: true,
      dealAlerts: true,
      initialized: true,
      updatedAt: fixedTs,
    });

    await db.doc(`companies/${COMP_A}/users/${UID_ADMIN_A}`).set(
      buildCompanyUserDoc({
        uid: UID_ADMIN_A,
        companyId: COMP_A,
        fullName: 'Alice Admin',
        email: 'admin@alpha.test',
        role: 'company_admin',
      })
    );
    await db.doc(`companies/${COMP_A}/users/${UID_MGR_A}`).set(
      buildCompanyUserDoc({
        uid: UID_MGR_A,
        companyId: COMP_A,
        fullName: 'Mike Manager',
        email: 'manager@alpha.test',
        role: 'sales_manager',
      })
    );
    await db.doc(`companies/${COMP_A}/users/${UID_REP_A1}`).set(
      buildCompanyUserDoc({
        uid: UID_REP_A1,
        companyId: COMP_A,
        fullName: 'Rita Rep1',
        email: 'rep1@alpha.test',
        role: 'sales_rep',
      })
    );
    await db.doc(`companies/${COMP_A}/users/${UID_REP_A2}`).set(
      buildCompanyUserDoc({
        uid: UID_REP_A2,
        companyId: COMP_A,
        fullName: 'Ryan Rep2',
        email: 'rep2@alpha.test',
        role: 'sales_rep',
      })
    );

    await db.doc(`userDirectory/${UID_ADMIN_A}`).set({
      uid: UID_ADMIN_A,
      companyId: COMP_A,
      role: 'company_admin',
      email: 'admin@alpha.test',
      createdAt: fixedTs,
    });
    await db.doc(`userDirectory/${UID_REP_A1}`).set({
      uid: UID_REP_A1,
      companyId: COMP_A,
      role: 'sales_rep',
      email: 'rep1@alpha.test',
      createdAt: fixedTs,
    });

    await db.doc(`companies/${COMP_A}/leads/lead_rep1`).set(
      buildLeadDoc({
        id: 'lead_rep1',
        companyId: COMP_A,
        assignedTo: UID_REP_A1,
        createdBy: UID_ADMIN_A,
      })
    );
    await db.doc(`companies/${COMP_A}/leads/lead_rep2`).set(
      buildLeadDoc({
        id: 'lead_rep2',
        companyId: COMP_A,
        assignedTo: UID_REP_A2,
        createdBy: UID_ADMIN_A,
      })
    );
    await db.doc(`companies/${COMP_A}/activities/act_1`).set({
      id: 'act_1',
      companyId: COMP_A,
      leadId: 'lead_rep1',
      leadName: 'Lead lead_rep1',
      type: 'call',
      summary: 'Initial discovery call',
      previousStatus: 'New',
      newStatus: 'Contacted',
      leadAssignedTo: UID_REP_A1,
      createdBy: UID_REP_A1,
      createdByName: 'Rita Rep1',
      createdAt: fixedTs,
    });

    // Even with an active Admin SDK delegation grant stored in Firestore,
    // Client SDK access for Platform Owner MUST remain strictly denied (Option 1).
    await db.doc(`companies/${COMP_A}/platformDelegations/del_active_1`).set({
      id: 'del_active_1',
      companyId: COMP_A,
      delegatedPlatformOwnerUid: UID_OWNER,
      delegatedPlatformOwnerEmail: 'owner@smartsales.platform',
      authorizedCategories: ['crm_leads', 'workspace_settings'],
      permissionScope: 'READ_WRITE',
      status: 'active',
      createdAt: fixedTs,
      startsAt: fixedTs,
      expiresAt: firebase.firestore.Timestamp.fromMillis(2_000_000_000_000),
      updatedAt: fixedTs,
      revokedAt: null,
    });

    await db.doc(`companies/${COMP_A}/agentGovernance/emergencyStop`).set({
      emergencyStop: false,
    });

    // Tenant B seed
    await db.doc(`companies/${COMP_B}`).set({
      id: COMP_B,
      name: 'Beta Manufacturing',
      domain: 'beta.test',
      ownerId: UID_ADMIN_B,
      createdAt: fixedTs,
      updatedAt: fixedTs,
    });
    await db.doc(`companies/${COMP_B}/users/${UID_ADMIN_B}`).set(
      buildCompanyUserDoc({
        uid: UID_ADMIN_B,
        companyId: COMP_B,
        fullName: 'Bob Beta',
        email: 'admin@beta.test',
        role: 'company_admin',
      })
    );
    await db.doc(`companies/${COMP_B}/leads/lead_b_1`).set(
      buildLeadDoc({
        id: 'lead_b_1',
        companyId: COMP_B,
        assignedTo: UID_ADMIN_B,
        createdBy: UID_ADMIN_B,
      })
    );
  });
}

describe('Firestore Security Rules — Option 1 Zero-Trust Suite', () => {
  before(async () => {
    const { host, port } = parseEmulatorHost();
    testEnv = await initializeTestEnvironment({
      projectId: 'smart-6caa7',
      firestore: {
        rules: fs.readFileSync(path.resolve('firestore.rules'), 'utf8'),
        host,
        port,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await seedBaselineData();
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  it('1. Unauthenticated callers are denied across all collections', async () => {
    const unauth = testEnv.unauthenticatedContext().firestore();
    await assertFails(unauth.doc(`companies/${COMP_A}`).get());
    await assertFails(unauth.doc(`companies/${COMP_A}/leads/lead_rep1`).get());
    await assertFails(unauth.doc(`superAdmins/${UID_OWNER}`).get());
    await assertFails(unauth.doc(`platformSubscriptions/${COMP_A}`).get());
    await assertFails(unauth.doc(`userDirectory/${UID_ADMIN_A}`).get());
  });

  it('2. Platform Owner (superAdmins) is strictly denied direct Client SDK access to all tenant data even with active delegation', async () => {
    const owner = testEnv
      .authenticatedContext(UID_OWNER, {
        email: 'owner@smartsales.platform',
        email_verified: true,
      })
      .firestore();

    await assertFails(owner.doc(`companies/${COMP_A}`).get());
    await assertFails(owner.collection('companies').get());
    await assertFails(owner.doc(`companies/${COMP_A}/leads/lead_rep1`).get());
    await assertFails(owner.collection(`companies/${COMP_A}/leads`).get());
    await assertFails(owner.collection(`companies/${COMP_A}/activities`).get());
    await assertFails(owner.collection(`companies/${COMP_A}/users`).get());
    await assertFails(owner.doc(`companies/${COMP_A}/settings/general`).get());
    await assertFails(owner.collection(`companies/${COMP_A}/invites`).get());
    await assertFails(
      owner.doc(`companies/${COMP_A}/platformDelegations/del_active_1`).get()
    );
    await assertFails(
      owner.doc(`companies/${COMP_A}/leads/lead_injected`).set(
        buildLeadDoc({
          id: 'lead_injected',
          companyId: COMP_A,
          assignedTo: UID_OWNER,
          createdBy: UID_OWNER,
          createdAt: serverTs(),
          updatedAt: serverTs(),
        })
      )
    );
  });

  it('3. Platform Owner may read own superAdmins doc & platformSubscriptions metadata only, never mutate them', async () => {
    const owner = testEnv
      .authenticatedContext(UID_OWNER, {
        email: 'owner@smartsales.platform',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(owner.doc(`superAdmins/${UID_OWNER}`).get());
    await assertFails(owner.collection('superAdmins').get());
    await assertSucceeds(owner.doc(`platformSubscriptions/${COMP_A}`).get());
    await assertSucceeds(owner.collection('platformSubscriptions').get());
    await assertFails(
      owner.doc(`platformSubscriptions/comp_new`).set({
        companyId: 'comp_new',
        name: 'Forged Sub',
      })
    );

    // Tenant admin cannot read platformSubscriptions
    const adminA = testEnv
      .authenticatedContext(UID_ADMIN_A, {
        email: 'admin@alpha.test',
        email_verified: true,
      })
      .firestore();
    await assertFails(adminA.doc(`platformSubscriptions/${COMP_A}`).get());
  });

  it('4. Cross-tenant reads and writes are strictly denied', async () => {
    const adminA = testEnv
      .authenticatedContext(UID_ADMIN_A, {
        email: 'admin@alpha.test',
        email_verified: true,
      })
      .firestore();

    await assertFails(adminA.doc(`companies/${COMP_B}`).get());
    await assertFails(adminA.doc(`companies/${COMP_B}/leads/lead_b_1`).get());
    await assertFails(adminA.collection(`companies/${COMP_B}/leads`).get());
    await assertFails(adminA.collection(`companies/${COMP_B}/users`).get());
    await assertFails(
      adminA.doc(`companies/${COMP_B}/leads/lead_b_1`).update({
        notes: 'Cross-tenant hijack',
        updatedAt: serverTs(),
      })
    );
    await assertFails(adminA.doc(`companies/${COMP_B}/leads/lead_b_1`).delete());
  });

  it('5. Sales Rep RBAC: own lead allowed, unassigned lead denied, reassignment & delete denied', async () => {
    const rep1 = testEnv
      .authenticatedContext(UID_REP_A1, {
        email: 'rep1@alpha.test',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(rep1.doc(`companies/${COMP_A}/leads/lead_rep1`).get());
    await assertSucceeds(
      rep1
        .collection(`companies/${COMP_A}/leads`)
        .where('assignedTo', '==', UID_REP_A1)
        .get()
    );
    await assertFails(rep1.doc(`companies/${COMP_A}/leads/lead_rep2`).get());
    await assertFails(rep1.collection(`companies/${COMP_A}/leads`).get());

    await assertSucceeds(
      rep1.doc(`companies/${COMP_A}/leads/lead_rep1`).update({
        notes: 'Followed up with buyer',
        updatedAt: serverTs(),
      })
    );
    await assertFails(
      rep1.doc(`companies/${COMP_A}/leads/lead_rep1`).update({
        assignedTo: UID_REP_A2,
        updatedAt: serverTs(),
      })
    );
    await assertFails(rep1.doc(`companies/${COMP_A}/leads/lead_rep1`).delete());
  });

  it('6. Sales Manager RBAC: manages tenant leads, blocked from workspace settings & Admin SDK subcollections', async () => {
    const mgrA = testEnv
      .authenticatedContext(UID_MGR_A, {
        email: 'manager@alpha.test',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(mgrA.collection(`companies/${COMP_A}/leads`).get());
    await assertSucceeds(
      mgrA.doc(`companies/${COMP_A}/leads/lead_rep2`).update({
        assignedTo: UID_REP_A1,
        updatedAt: serverTs(),
      })
    );
    await assertFails(
      mgrA.doc(`companies/${COMP_A}/settings/general`).update({
        currency: 'EUR',
        updatedAt: serverTs(),
      })
    );
    await assertFails(
      mgrA.doc(`companies/${COMP_A}/platformDelegations/del_fake`).set({
        id: 'del_fake',
      })
    );
  });

  it('7. Company Admin manages settings & teammates, but Admin-SDK-only collections and audit deletes stay denied', async () => {
    const adminA = testEnv
      .authenticatedContext(UID_ADMIN_A, {
        email: 'admin@alpha.test',
        email_verified: true,
      })
      .firestore();

    await assertSucceeds(
      adminA.doc(`companies/${COMP_A}/settings/general`).update({
        currency: 'EUR',
        updatedAt: serverTs(),
      })
    );
    await assertSucceeds(
      adminA.doc(`companies/${COMP_A}/users/${UID_REP_A1}`).update({
        role: 'sales_manager',
        updatedAt: serverTs(),
      })
    );

    // Immutable activities & company root
    await assertFails(adminA.doc(`companies/${COMP_A}/activities/act_1`).delete());
    await assertFails(
      adminA.doc(`companies/${COMP_A}/activities/act_1`).update({
        summary: 'Tampered',
      })
    );
    await assertFails(adminA.doc(`companies/${COMP_A}`).delete());

    // Admin-SDK-only subcollections are client-denied even for company_admin
    for (const sub of [
      'platformDelegations/del_active_1',
      'platformDelegationAudit/aud_1',
      'agentGovernance/emergencyStop',
      'agentPolicies/follow_up',
      'agentPolicyHistory/hist_1',
      'agentApprovals/apr_1',
      'agentSecurityAudit/sec_1',
      'agentTasks/task_1',
      'consumedExecutionGrants/jti_1',
    ]) {
      await assertFails(adminA.doc(`companies/${COMP_A}/${sub}`).get());
      await assertFails(adminA.doc(`companies/${COMP_A}/${sub}`).set({ test: 1 }));
    }
  });

  it('8. Privilege escalation, unverified users, and validation/schema traps are denied', async () => {
    const rep1 = testEnv
      .authenticatedContext(UID_REP_A1, {
        email: 'rep1@alpha.test',
        email_verified: true,
      })
      .firestore();

    // Self role escalation & superAdmins creation denied
    await assertFails(
      rep1.doc(`companies/${COMP_A}/users/${UID_REP_A1}`).update({
        role: 'company_admin',
        updatedAt: serverTs(),
      })
    );
    await assertFails(
      rep1.doc(`superAdmins/${UID_REP_A1}`).set({
        uid: UID_REP_A1,
        email: 'rep1@alpha.test',
      })
    );
    await assertFails(
      rep1.doc(`userDirectory/${UID_REP_A1}`).update({
        role: 'company_admin',
      })
    );
    await assertFails(rep1.doc(`userDirectory/${UID_REP_A1}`).delete());

    // Cross-tenant lead companyId mutation, shadow field, backdated createdAt, orphaned activity, bad ID
    const adminA = testEnv
      .authenticatedContext(UID_ADMIN_A, {
        email: 'admin@alpha.test',
        email_verified: true,
      })
      .firestore();

    await assertFails(
      adminA.doc(`companies/${COMP_A}/leads/lead_rep1`).update({
        companyId: COMP_B,
        updatedAt: serverTs(),
      })
    );
    await assertFails(
      adminA.doc(`companies/${COMP_A}/leads/lead_ghost`).set({
        ...buildLeadDoc({
          id: 'lead_ghost',
          companyId: COMP_A,
          assignedTo: UID_REP_A1,
          createdBy: UID_ADMIN_A,
          createdAt: serverTs(),
          updatedAt: serverTs(),
        }),
        isVerified: true,
      })
    );
    await assertFails(
      adminA.doc(`companies/${COMP_A}/leads/lead_backdated`).set(
        buildLeadDoc({
          id: 'lead_backdated',
          companyId: COMP_A,
          assignedTo: UID_REP_A1,
          createdBy: UID_ADMIN_A,
          createdAt: fixedTs,
          updatedAt: serverTs(),
        })
      )
    );
    await assertFails(
      adminA.doc(`companies/${COMP_A}/activities/act_orphan`).set({
        id: 'act_orphan',
        companyId: COMP_A,
        leadId: 'nonexistent_lead',
        leadName: 'Ghost',
        type: 'call',
        summary: 'Orphaned event',
        previousStatus: 'New',
        newStatus: 'New',
        leadAssignedTo: UID_REP_A1,
        createdBy: UID_ADMIN_A,
        createdByName: 'Alice Admin',
        createdAt: serverTs(),
      })
    );
    await assertFails(
      adminA.doc(`companies/${COMP_A}/leads/bad$id..hack`).set(
        buildLeadDoc({
          id: 'bad$id..hack',
          companyId: COMP_A,
          assignedTo: UID_REP_A1,
          createdBy: UID_ADMIN_A,
          createdAt: serverTs(),
          updatedAt: serverTs(),
        })
      )
    );

    // Unverified email denied
    const unverified = testEnv
      .authenticatedContext(UID_UNVERIFIED, {
        email: 'unverified@alpha.test',
        email_verified: false,
      })
      .firestore();
    await assertFails(unverified.doc(`companies/${COMP_A}`).get());
    await assertFails(unverified.doc(`companies/comp_unverified`).set({ id: 'comp_unverified' }));
    assert.equal(DIRTY_DOZEN_TESTS.length, 12);
  });

  it('9. Follow-ups and Invites RBAC: reps limited to own follow-ups, managers invite, invitees claim only matching email', async () => {
    const mgrA = testEnv
      .authenticatedContext(UID_MGR_A, {
        email: 'manager@alpha.test',
        email_verified: true,
      })
      .firestore();
    const rep1 = testEnv
      .authenticatedContext(UID_REP_A1, {
        email: 'rep1@alpha.test',
        email_verified: true,
      })
      .firestore();
    const rep2 = testEnv
      .authenticatedContext(UID_REP_A2, {
        email: 'rep2@alpha.test',
        email_verified: true,
      })
      .firestore();

    // Sales rep can schedule follow-up assigned to self for existing lead
    await assertSucceeds(
      rep1.doc(`companies/${COMP_A}/followUps/fu_rep1`).set({
        id: 'fu_rep1',
        companyId: COMP_A,
        leadId: 'lead_rep1',
        leadName: 'Lead lead_rep1',
        leadAccount: 'Acme Corp',
        assignedTo: UID_REP_A1,
        type: 'Call',
        priority: 'Normal',
        title: 'Pricing call',
        dueDate: '2026-12-20',
        dueTime: '10:00 AM',
        dueAt: fixedTs,
        completed: false,
        completedAt: null,
        createdBy: UID_REP_A1,
        createdAt: serverTs(),
        updatedAt: serverTs(),
      })
    );
    await assertSucceeds(rep1.doc(`companies/${COMP_A}/followUps/fu_rep1`).get());
    await assertFails(rep2.doc(`companies/${COMP_A}/followUps/fu_rep1`).get());
    await assertFails(rep1.doc(`companies/${COMP_A}/followUps/fu_rep1`).delete());

    // Manager can invite new rep and invitee can claim atomically
    await assertSucceeds(
      mgrA.doc(`companies/${COMP_A}/invites/newrep_alpha_test`).set({
        id: 'newrep_alpha_test',
        companyId: COMP_A,
        email: 'newrep@alpha.test',
        fullName: 'Nina NewRep',
        role: 'sales_rep',
        region: 'NA',
        invitedBy: UID_MGR_A,
        status: 'pending',
        createdAt: serverTs(),
      })
    );
    // Sales rep cannot create invites
    await assertFails(
      rep1.doc(`companies/${COMP_A}/invites/unauth_alpha_test`).set({
        id: 'unauth_alpha_test',
        companyId: COMP_A,
        email: 'unauth@alpha.test',
        fullName: 'Unauthorized',
        role: 'sales_rep',
        region: 'NA',
        invitedBy: UID_REP_A1,
        status: 'pending',
        createdAt: serverTs(),
      })
    );

    const newRep = testEnv
      .authenticatedContext('uid_newrep', {
        email: 'newrep@alpha.test',
        email_verified: true,
      })
      .firestore();
    const wrongUser = testEnv
      .authenticatedContext('uid_wrong', {
        email: 'wrong@alpha.test',
        email_verified: true,
      })
      .firestore();

    await assertFails(wrongUser.doc(`companies/${COMP_A}/invites/newrep_alpha_test`).get());

    const joinBatch = newRep.batch();
    joinBatch.update(newRep.doc(`companies/${COMP_A}/invites/newrep_alpha_test`), {
      status: 'accepted',
    });
    joinBatch.set(
      newRep.doc(`companies/${COMP_A}/users/uid_newrep`),
      buildCompanyUserDoc({
        uid: 'uid_newrep',
        companyId: COMP_A,
        fullName: 'Nina NewRep',
        email: 'newrep@alpha.test',
        role: 'sales_rep',
        createdAt: serverTs(),
        updatedAt: serverTs(),
      })
    );
    joinBatch.set(newRep.doc(`userDirectory/uid_newrep`), {
      uid: 'uid_newrep',
      companyId: COMP_A,
      role: 'sales_rep',
      email: 'newrep@alpha.test',
      createdAt: serverTs(),
    });
    await assertSucceeds(joinBatch.commit());
  });

  it('10. Atomic onboarding writeBatch succeeds for verified founder and rejects forged ownerId', async () => {
    const founderUid = 'uid_founder_gamma';
    const founder = testEnv
      .authenticatedContext(founderUid, {
        email: 'founder@gamma.test',
        email_verified: true,
      })
      .firestore();

    const batch = founder.batch();
    batch.set(founder.doc('companies/comp_gamma'), {
      id: 'comp_gamma',
      name: 'Gamma Cloud',
      domain: 'gamma.test',
      ownerId: founderUid,
      createdAt: serverTs(),
      updatedAt: serverTs(),
    });
    batch.set(
      founder.doc(`companies/comp_gamma/users/${founderUid}`),
      buildCompanyUserDoc({
        uid: founderUid,
        companyId: 'comp_gamma',
        fullName: 'Gabe Founder',
        email: 'founder@gamma.test',
        role: 'company_admin',
        createdAt: serverTs(),
        updatedAt: serverTs(),
      })
    );
    batch.set(founder.doc('companies/comp_gamma/settings/general'), {
      id: 'general',
      companyId: 'comp_gamma',
      workspaceName: 'Gamma Cloud',
      companyDomain: 'gamma.test',
      currency: 'USD',
      fiscalYearStart: 'January',
      defaultPipelineView: 'kanban',
      leadAssignmentMode: 'Round Robin',
      digestNotifications: true,
      dealAlerts: true,
      initialized: true,
      updatedAt: serverTs(),
    });
    batch.set(founder.doc(`userDirectory/${founderUid}`), {
      uid: founderUid,
      companyId: 'comp_gamma',
      role: 'company_admin',
      email: 'founder@gamma.test',
      createdAt: serverTs(),
    });
    await assertSucceeds(batch.commit());

    // Forged standalone company creation without atomic onboarding docs fails
    const attacker = testEnv
      .authenticatedContext('uid_attacker_delta', {
        email: 'attacker@delta.test',
        email_verified: true,
      })
      .firestore();
    await assertFails(
      attacker.doc('companies/comp_delta').set({
        id: 'comp_delta',
        name: 'Delta Hijack',
        domain: 'delta.test',
        ownerId: 'uid_attacker_delta',
        createdAt: serverTs(),
        updatedAt: serverTs(),
      })
    );
  });

  it('11. Backend-only platformSecurity rate-limit buckets are strictly denied to all Client SDK callers', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().doc('platformSecurity/rateLimits/buckets/rl_test_1').set({
        bucketId: 'rl_test_1',
        scope: 'agent_api',
        action: 'agent_synth',
        actorUidHash: 'hash_abc',
        tenantScope: 'uid_scoped',
        count: 1,
        limit: 15,
        windowMs: 60000,
        windowStartMs: 1770000000000,
        windowEndMs: 1770000060000,
        expiresAt: fixedTs,
        updatedAt: fixedTs,
      });
    });

    const unauth = testEnv.unauthenticatedContext().firestore();
    const rep1 = testEnv
      .authenticatedContext(UID_REP_A1, {
        email: 'rep1@alpha.test',
        email_verified: true,
      })
      .firestore();
    const adminA = testEnv
      .authenticatedContext(UID_ADMIN_A, {
        email: 'admin@alpha.test',
        email_verified: true,
      })
      .firestore();
    const owner = testEnv
      .authenticatedContext(UID_OWNER, {
        email: 'owner@smartsales.platform',
        email_verified: true,
      })
      .firestore();

    for (const db of [unauth, rep1, adminA, owner]) {
      await assertFails(db.doc('platformSecurity/rateLimits').get());
      await assertFails(db.doc('platformSecurity/rateLimits').set({ count: 0 }));
      await assertFails(
        db.doc('platformSecurity/rateLimits/buckets/rl_test_1').get()
      );
      await assertFails(
        db.collection('platformSecurity/rateLimits/buckets').get()
      );
      await assertFails(
        db.doc('platformSecurity/rateLimits/buckets/rl_test_1').set({
          count: 0,
        })
      );
      await assertFails(
        db.doc('platformSecurity/rateLimits/buckets/rl_test_1').delete()
      );
    }
  });
});
