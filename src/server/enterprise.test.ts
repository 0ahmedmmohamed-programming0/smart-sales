import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import {
  AdminSdkGovernancePersistenceAdapter,
  DEFAULT_FIRESTORE_DATABASE_ID,
  INTENDED_FIREBASE_PROJECT_ID,
} from './adminGovernancePersistence.ts';
import type {
  AdminBatchLike,
  AdminDocRefLike,
  AdminDocSnapshotLike,
  AdminFirestoreLike,
  AdminQueryLike,
  AdminTransactionLike,
} from './adminGovernancePersistence.ts';
import { resolveCallerMembershipFromFirestore } from './agentGovernance.ts';
import type {
  ServerCallerMembership,
  VerifiedCallerIdentity,
} from './agentGovernance.ts';
import { createProductionApp } from './app.ts';
import { InMemoryGovernancePersistenceAdapter } from './governancePersistence.ts';
import {
  buildMeetingIcsContent,
  completeGmailOAuthCallback,
  enqueueAndSendMeetingEmail,
  getCompanyGmailStatus,
} from './gmailService.ts';
import {
  executeNlCrmQuery,
  generateDailySalesBriefing,
  generateEnterpriseIntelligenceReport,
  getEnterpriseWorkspaceConfig,
  markSmartAlertsRead,
  saveEnterpriseWorkspaceConfig,
  syncAndListSmartAlerts,
} from './intelligenceService.ts';
import {
  cancelCompanyMeeting,
  checkMeetingConflicts,
  createOrUpdateMeeting,
  listCompanyMeetings,
  recordMeetingOutcomeAndFollowUp,
} from './meetingService.ts';
import {
  consumeGmailOAuthState,
  createGmailOAuthState,
  decryptOAuthToken,
  encryptOAuthToken,
  getGmailRedirectUri,
  renderGmailOAuthCallbackHtml,
} from './oauthCrypto.ts';
import { InMemoryPlatformDelegationStore } from './platformDelegation.ts';
import { InMemoryRateLimiter } from './rateLimiter.ts';
import { computeApprovalPayloadHash } from '../services/agents/toolRegistry.ts';
import { canRunAgents } from '../services/permissions.ts';
import { buildEnterpriseReportXlsxBytes } from '../utils/exportReports.ts';
import type { MeetingRecord } from '../types/enterprise.ts';

const COMPANY_A = 'comp_ent_alpha';
const COMPANY_B = 'comp_ent_beta';
const TEST_ENC_SECRET = 'ent_test_secret_key_0123456789abcdef';

interface ActorFixture {
  uid: string;
  email: string;
  companyId: string;
  role: ServerCallerMembership['role'];
  fullName: string;
}

const ACTORS: Record<string, ActorFixture> = {
  tok_admin_a: {
    uid: 'uid_ent_admin_a',
    email: 'admin@alpha.test',
    companyId: COMPANY_A,
    role: 'company_admin',
    fullName: 'Alice Alpha Admin',
  },
  tok_mgr_a: {
    uid: 'uid_ent_mgr_a',
    email: 'manager@alpha.test',
    companyId: COMPANY_A,
    role: 'sales_manager',
    fullName: 'Sam Alpha Manager',
  },
  tok_rep_a: {
    uid: 'uid_ent_rep_a',
    email: 'rep@alpha.test',
    companyId: COMPANY_A,
    role: 'sales_rep',
    fullName: 'Rita Alpha Rep',
  },
  tok_admin_b: {
    uid: 'uid_ent_admin_b',
    email: 'admin@beta.test',
    companyId: COMPANY_B,
    role: 'company_admin',
    fullName: 'Bob Beta Admin',
  },
};

function createEnterpriseMockFirestore(
  seed: Record<string, Record<string, unknown>> = {}
): {
  db: AdminFirestoreLike;
  rawDocs: Map<string, Record<string, unknown>>;
} {
  const docs = new Map<string, Record<string, unknown>>(
    Object.entries(seed).map(([k, v]) => [k, { ...v }])
  );
  const versions = new Map<string, number>();
  for (const k of docs.keys()) versions.set(k, 1);
  const bump = (k: string) => versions.set(k, (versions.get(k) ?? 0) + 1);

  const normalizeComparable = (val: unknown): number | string | boolean | null => {
    if (val instanceof Timestamp) return val.toMillis();
    if (
      val &&
      typeof val === 'object' &&
      typeof (val as { toMillis?: () => number }).toMillis === 'function'
    ) {
      return (val as { toMillis: () => number }).toMillis();
    }
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return val;
    }
    return null;
  };

  const buildQuery = (
    matchFn: (docPath: string) => boolean,
    filters: Array<{
      field: string;
      op: '==' | 'in' | '<' | '<=' | '>' | '>=';
      value: unknown;
    }> = [],
    orders: Array<{ field: string; dir: 'asc' | 'desc' }> = [],
    limitCount?: number
  ): AdminQueryLike => ({
    where: (field, op, value) =>
      buildQuery(matchFn, [...filters, { field, op, value }], orders, limitCount),
    orderBy: (field, dir = 'asc') =>
      buildQuery(matchFn, filters, [...orders, { field, dir }], limitCount),
    limit: (n) => buildQuery(matchFn, filters, orders, n),
    get: async () => {
      let matched = Array.from(docs.entries())
        .filter(([p]) => matchFn(p))
        .map(([p, d]) => ({ id: p.split('/').pop() ?? p, data: { ...d } }));

      for (const f of filters) {
        matched = matched.filter(({ data }) => {
          const val = data[f.field];
          if (f.op === '==') return val === f.value;
          if (f.op === 'in' && Array.isArray(f.value)) return f.value.includes(val);
          const av = normalizeComparable(val);
          const bv = normalizeComparable(f.value);
          if (av === null || bv === null) return false;
          if (f.op === '<') return av < bv;
          if (f.op === '<=') return av <= bv;
          if (f.op === '>') return av > bv;
          if (f.op === '>=') return av >= bv;
          return false;
        });
      }

      for (const o of orders) {
        matched.sort((a, b) => {
          const av = normalizeComparable(a.data[o.field]);
          const bv = normalizeComparable(b.data[o.field]);
          if (av === bv) return 0;
          if (av === null) return 1;
          if (bv === null) return -1;
          const cmp = av < bv ? -1 : 1;
          return o.dir === 'desc' ? -cmp : cmp;
        });
      }

      if (typeof limitCount === 'number') matched = matched.slice(0, limitCount);
      return {
        docs: matched.map((m) => ({
          exists: true,
          id: m.id,
          data: () => ({ ...m.data }),
        })),
      };
    },
  });

  const makeRef = (docPath: string): AdminDocRefLike => ({
    id: docPath.split('/').pop() ?? docPath,
    path: docPath,
    get: async (): Promise<AdminDocSnapshotLike> => {
      const found = docs.get(docPath);
      return {
        exists: Boolean(found),
        id: docPath.split('/').pop() ?? docPath,
        data: () => (found ? { ...found } : undefined),
      };
    },
    set: async (data, options) => {
      const existing = options?.merge ? docs.get(docPath) ?? {} : {};
      docs.set(docPath, { ...existing, ...data });
      bump(docPath);
    },
    create: async (data) => {
      if (docs.has(docPath)) {
        const err = new Error(`ALREADY_EXISTS: ${docPath}`) as Error & { code?: number };
        err.code = 6;
        throw err;
      }
      docs.set(docPath, { ...data });
      bump(docPath);
    },
    delete: async () => {
      docs.delete(docPath);
      bump(docPath);
    },
  });

  const db: AdminFirestoreLike = {
    doc: (docPath) => makeRef(docPath),
    collection: (collectionPath) => {
      const prefix = `${collectionPath}/`;
      const depth = collectionPath.split('/').length + 1;
      return buildQuery((p) => p.startsWith(prefix) && p.split('/').length === depth);
    },
    collectionGroup: (collectionId) =>
      buildQuery((p) => {
        const parts = p.split('/');
        return parts.length >= 2 && parts[parts.length - 2] === collectionId;
      }),
    runTransaction: async <T>(fn: (tx: AdminTransactionLike) => Promise<T>) => {
      const ops: Array<() => void> = [];
      const tx: AdminTransactionLike = {
        get: async (ref) => ref.get(),
        set: (ref, data, options) => {
          ops.push(() => {
            const existing = options?.merge ? docs.get(ref.path) ?? {} : {};
            docs.set(ref.path, { ...existing, ...data });
            bump(ref.path);
          });
        },
        create: (ref, data) => {
          ops.push(() => {
            docs.set(ref.path, { ...data });
            bump(ref.path);
          });
        },
      };
      const result = await fn(tx);
      for (const op of ops) op();
      return result;
    },
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (ref, data, options) => {
          ops.push(() => {
            const existing = options?.merge ? docs.get(ref.path) ?? {} : {};
            docs.set(ref.path, { ...existing, ...data });
            bump(ref.path);
          });
        },
        create: (ref, data) => {
          ops.push(() => {
            docs.set(ref.path, { ...data });
            bump(ref.path);
          });
        },
        delete: (ref) => {
          ops.push(() => {
            docs.delete(ref.path);
            bump(ref.path);
          });
        },
        commit: async () => {
          for (const op of ops) op();
        },
      };
    },
  };

  return { db, rawDocs: docs };
}

function buildSeededDataset(nowIso: string, pastDueIso: string, upcomingMeetingIso: string) {
  const endUpcomingIso = new Date(new Date(upcomingMeetingIso).getTime() + 30 * 60_000).toISOString();
  return {
    [`companies/${COMPANY_A}`]: { id: COMPANY_A, name: 'Alpha Enterprise' },
    [`companies/${COMPANY_B}`]: { id: COMPANY_B, name: 'Beta Enterprise' },
    [`companies/${COMPANY_A}/users/uid_ent_admin_a`]: {
      uid: 'uid_ent_admin_a',
      companyId: COMPANY_A,
      fullName: 'Alice Alpha Admin',
      email: 'admin@alpha.test',
      role: 'company_admin',
      region: 'Cairo',
      status: 'Active',
    },
    [`companies/${COMPANY_A}/users/uid_ent_mgr_a`]: {
      uid: 'uid_ent_mgr_a',
      companyId: COMPANY_A,
      fullName: 'Sam Alpha Manager',
      email: 'manager@alpha.test',
      role: 'sales_manager',
      region: 'Alexandria',
      status: 'Active',
    },
    [`companies/${COMPANY_A}/users/uid_ent_rep_a`]: {
      uid: 'uid_ent_rep_a',
      companyId: COMPANY_A,
      fullName: 'Rita Alpha Rep',
      email: 'rep@alpha.test',
      role: 'sales_rep',
      region: 'Cairo',
      status: 'Active',
    },
    [`companies/${COMPANY_B}/users/uid_ent_admin_b`]: {
      uid: 'uid_ent_admin_b',
      companyId: COMPANY_B,
      fullName: 'Bob Beta Admin',
      email: 'admin@beta.test',
      role: 'company_admin',
      region: 'Riyadh',
      status: 'Active',
    },
    [`companies/${COMPANY_A}/leads/lead_1`]: {
      id: 'lead_1',
      companyId: COMPANY_A,
      fullName: 'Nadia Mansour',
      accountName: 'Nile Logistics',
      email: 'nadia@nile.test',
      source: 'Inbound Web',
      status: 'Negotiation',
      assignedTo: 'uid_ent_rep_a',
      budget: 25000,
      priority: 'High',
      createdAt: nowIso,
      updatedAt: nowIso,
      lastContactAt: null,
    },
    [`companies/${COMPANY_A}/leads/lead_2`]: {
      id: 'lead_2',
      companyId: COMPANY_A,
      fullName: 'Karim Adel',
      accountName: 'Delta Retail',
      email: 'karim@delta.test',
      source: 'LinkedIn',
      status: 'Won',
      assignedTo: 'uid_ent_mgr_a',
      budget: 40000,
      priority: 'High',
      createdAt: nowIso,
      updatedAt: nowIso,
      lastContactAt: nowIso,
    },
    [`companies/${COMPANY_A}/leads/lead_uncontacted`]: {
      id: 'lead_uncontacted',
      companyId: COMPANY_A,
      fullName: 'Omar Hassan',
      accountName: 'Red Sea Foods',
      email: 'omar@redsea.test',
      source: 'Outbound',
      status: 'New',
      assignedTo: 'uid_ent_rep_a',
      budget: 18000,
      priority: 'High',
      createdAt: nowIso,
      updatedAt: nowIso,
      lastContactAt: null,
    },
    [`companies/${COMPANY_A}/followUps/fu_overdue`]: {
      id: 'fu_overdue',
      companyId: COMPANY_A,
      leadId: 'lead_1',
      leadName: 'Nadia Mansour',
      assignedTo: 'uid_ent_rep_a',
      type: 'Call',
      priority: 'High',
      title: 'Send revised pricing tier',
      dueDate: pastDueIso.slice(0, 10),
      dueTime: '10:00 AM',
      dueAt: pastDueIso,
      completed: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    [`companies/${COMPANY_A}/activities/act_1`]: {
      id: 'act_1',
      companyId: COMPANY_A,
      leadId: 'lead_2',
      leadName: 'Karim Adel',
      type: 'status_change',
      summary: 'Closed deal Won',
      createdBy: 'uid_ent_mgr_a',
      createdByName: 'Sam Alpha Manager',
      createdAt: nowIso,
    },
    [`companies/${COMPANY_A}/meetings/mtg_existing`]: {
      id: 'mtg_existing',
      companyId: COMPANY_A,
      title: 'Existing Executive Sync',
      description: 'Pre-existing calendar block',
      meetingType: 'discovery',
      status: 'scheduled',
      startAtIso: upcomingMeetingIso,
      endAtIso: endUpcomingIso,
      durationMinutes: 30,
      timezone: 'Africa/Cairo',
      locationOrLink: 'Google Meet',
      assignedEmployeeUid: 'uid_ent_mgr_a',
      assignedEmployeeName: 'Sam Alpha Manager',
      organizerUid: 'uid_ent_admin_a',
      organizerName: 'Alice Alpha Admin',
      participants: [
        {
          uid: 'uid_ent_mgr_a',
          name: 'Sam Alpha Manager',
          email: 'manager@alpha.test',
          kind: 'employee',
          rsvpStatus: 'accepted',
        },
        {
          name: 'Nadia Mansour',
          email: 'nadia@nile.test',
          kind: 'lead',
          rsvpStatus: 'pending',
        },
      ],
      icsUid: 'mtg_existing@smartsales.ai',
      sequence: 0,
      emailDeliveryStatus: 'not_requested',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

test('Enterprise 1: AES-256-GCM OAuth token encryption, fail-closed missing secret, and browser-bound CSRF state', () => {
  const prevEnc = process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
  const prevGov = process.env.AGENT_GOVERNANCE_SECRET;
  delete process.env.OAUTH_TOKEN_ENCRYPTION_KEY;
  delete process.env.AGENT_GOVERNANCE_SECRET;

  try {
    assert.throws(
      () => encryptOAuthToken('1//0g_sample_refresh_token'),
      /OAUTH_ENCRYPTION_KEY_MISSING/
    );
  } finally {
    if (prevEnc !== undefined) process.env.OAUTH_TOKEN_ENCRYPTION_KEY = prevEnc;
    if (prevGov !== undefined) process.env.AGENT_GOVERNANCE_SECRET = prevGov;
  }

  const plaintext = '1//0g_real_refresh_token_xyz_9988';
  const ciphertext = encryptOAuthToken(plaintext, TEST_ENC_SECRET);
  assert.equal(ciphertext.startsWith('v1:'), true);
  assert.equal(ciphertext.includes(plaintext), false);
  assert.equal(decryptOAuthToken(ciphertext, TEST_ENC_SECRET), plaintext);

  // Tampered authTag rejected
  const parts = ciphertext.split(':');
  const tampered = `${parts[0]}:${parts[1]}:${Buffer.from('badtag123456').toString('base64url')}:${parts[3]}`;
  assert.throws(() => decryptOAuthToken(tampered, TEST_ENC_SECRET));

  // CSRF state & browser-bound nonce cookie
  const now = 1_780_000_000_000;
  const { state, nonce } = createGmailOAuthState({
    companyId: COMPANY_A,
    uid: 'uid_ent_admin_a',
    fullName: 'Alice Alpha Admin',
    nowMs: now,
  });

  // Wrong cookie nonce fails and consumes state
  assert.equal(
    consumeGmailOAuthState({
      incomingState: state,
      cookieNonce: 'wrong_nonce_value',
      nowMs: now + 1000,
    }),
    null
  );
  // Replay rejected
  assert.equal(
    consumeGmailOAuthState({
      incomingState: state,
      cookieNonce: nonce,
      nowMs: now + 2000,
    }),
    null
  );

  const validPair = createGmailOAuthState({
    companyId: COMPANY_A,
    uid: 'uid_ent_admin_a',
    fullName: 'Alice Alpha Admin',
    nowMs: now,
  });
  const consumed = consumeGmailOAuthState({
    incomingState: validPair.state,
    cookieNonce: validPair.nonce,
    nowMs: now + 5000,
  });
  assert.equal(consumed?.companyId, COMPANY_A);
  assert.equal(consumed?.uid, 'uid_ent_admin_a');

  // Callback HTML uses external script (strict CSP compliant, zero inline <script> body)
  const html = renderGmailOAuthCallbackHtml(true);
  assert.match(html, /src="\/api\/integrations\/gmail\/oauth\/callback\.js"/);
  assert.doesNotMatch(html, /<script>[^<]+<\/script>/);
});

test('Enterprise 2: Gmail OAuth callback encrypts refresh token, generates Africa/Cairo .ics, supports retries, idempotency, and handles invalid_grant', async () => {
  const now = 1_780_000_000_000;
  const { db, rawDocs } = createEnterpriseMockFirestore();

  // Before configuration
  const unconf = await getCompanyGmailStatus({
    db,
    companyId: COMPANY_A,
    oauthConfigOverride: { clientId: '', clientSecret: '', encryptionKey: '' },
  });
  assert.equal(unconf.oauthConfigured, false);
  assert.equal(unconf.status, 'not_configured');

  const oauthCfg = {
    clientId: 'client-id-123.apps.googleusercontent.com',
    clientSecret: 'client-secret-abc',
    encryptionKey: TEST_ENC_SECRET,
  };

  let gmailSendAttempt = 0;
  let forceInvalidGrant = false;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      if (forceInvalidGrant) {
        return new Response(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Token has been expired or revoked.',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          access_token: 'ya29.mock_access_token',
          refresh_token: '1//mock_refresh_token',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('userinfo')) {
      return new Response(
        JSON.stringify({ email: 'sales-ops@alpha.test', verified_email: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('gmail.googleapis.com')) {
      gmailSendAttempt += 1;
      if (gmailSendAttempt === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Temporary Gmail upstream error' } }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ id: 'gmail_msg_9876' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const cbResult = await completeGmailOAuthCallback({
    db,
    companyId: COMPANY_A,
    actorUid: 'uid_ent_admin_a',
    actorName: 'Alice Alpha Admin',
    code: 'auth_code_123',
    appUrlOverride: 'https://smartsales.example.com',
    oauthConfigOverride: oauthCfg,
    fetchFn: mockFetch,
    nowMs: () => now,
  });
  assert.equal(cbResult.connectedEmail, 'sales-ops@alpha.test');

  const storedDoc = rawDocs.get(`companies/${COMPANY_A}/gmailIntegrations/default`);
  assert.ok(storedDoc);
  assert.equal(String(storedDoc.encryptedRefreshToken).startsWith('v1:'), true);
  assert.notEqual(storedDoc.encryptedRefreshToken, '1//mock_refresh_token');

  const meeting: MeetingRecord = {
    id: 'mtg_test_1',
    companyId: COMPANY_A,
    title: 'Alpha Enterprise Demo',
    description: 'Walk through Enterprise Sales OS',
    meetingType: 'demo',
    status: 'scheduled',
    startAtIso: new Date(now + 4 * 3600_000).toISOString(),
    endAtIso: new Date(now + 4.5 * 3600_000).toISOString(),
    durationMinutes: 30,
    timezone: 'Africa/Cairo',
    locationOrLink: 'Google Meet',
    assignedEmployeeUid: 'uid_ent_mgr_a',
    assignedEmployeeName: 'Sam Alpha Manager',
    organizerUid: 'uid_ent_admin_a',
    organizerName: 'Alice Alpha Admin',
    organizerEmail: 'sales-ops@alpha.test',
    createdByUid: 'uid_ent_admin_a',
    createdByName: 'Alice Alpha Admin',
    participants: [
      {
        name: 'Sam Alpha Manager',
        email: 'manager@alpha.test',
        kind: 'employee',
        rsvpStatus: 'accepted',
      },
      {
        name: 'Nadia Mansour',
        email: 'nadia@nile.test',
        kind: 'lead',
        rsvpStatus: 'pending',
      },
    ],
    icsUid: 'mtg_test_1@smartsales.ai',
    sequence: 0,
    emailDeliveryStatus: 'queued',
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };

  const ics = buildMeetingIcsContent({
    meeting,
    method: 'REQUEST',
    organizerEmail: 'sales-ops@alpha.test',
  });
  assert.match(ics, /X-WR-TIMEZONE:Africa\/Cairo/);
  assert.match(ics, /METHOD:REQUEST/);
  assert.match(ics, /ATTENDEE;CN=Nadia Mansour;RSVP=TRUE:mailto:nadia@nile\.test/);

  // First call retries 500 -> 200 on attempt 2
  const firstSend = await enqueueAndSendMeetingEmail({
    db,
    companyId: COMPANY_A,
    meeting,
    eventType: 'invite',
    actorUid: 'uid_ent_admin_a',
    oauthConfigOverride: oauthCfg,
    fetchFn: mockFetch,
    nowMs: () => now,
  });
  assert.equal(firstSend.status, 'sent');
  assert.equal(firstSend.attempts, 2);
  assert.equal(firstSend.gmailMessageId, 'gmail_msg_9876');

  // Duplicate call with identical idempotency key skips sending
  const countBeforeDup = gmailSendAttempt;
  const dupSend = await enqueueAndSendMeetingEmail({
    db,
    companyId: COMPANY_A,
    meeting,
    eventType: 'invite',
    actorUid: 'uid_ent_admin_a',
    oauthConfigOverride: oauthCfg,
    fetchFn: mockFetch,
    nowMs: () => now,
  });
  assert.equal(dupSend.status, 'sent');
  assert.equal(gmailSendAttempt, countBeforeDup);

  // Simulate expired access token + revoked refresh token -> status flips to reconnect_required
  await db.doc(`companies/${COMPANY_A}/gmailIntegrations/default`).set(
    { accessTokenExpiresAt: new Date(now - 60_000).toISOString() },
    { merge: true }
  );
  forceInvalidGrant = true;
  const revokedSend = await enqueueAndSendMeetingEmail({
    db,
    companyId: COMPANY_A,
    meeting: { ...meeting, sequence: 1 },
    eventType: 'update',
    actorUid: 'uid_ent_admin_a',
    oauthConfigOverride: oauthCfg,
    fetchFn: mockFetch,
    nowMs: () => now,
  });
  assert.equal(revokedSend.status, 'failed');
  const statusAfterRevoke = await getCompanyGmailStatus({
    db,
    companyId: COMPANY_A,
    oauthConfigOverride: oauthCfg,
  });
  assert.equal(statusAfterRevoke.status, 'reconnect_required');
  assert.equal(statusAfterRevoke.connected, false);
});

test('Enterprise 3: Meeting Coordinator conflict detection, alternative slots, outcome auto-follow-up & cancellation', async () => {
  const now = 1_780_000_000_000;
  const nowIso = new Date(now).toISOString();
  const pastDueIso = new Date(now - 48 * 3600_000).toISOString();
  const upcomingIso = new Date(now + 4 * 3600_000).toISOString();

  const { db, rawDocs } = createEnterpriseMockFirestore(
    buildSeededDataset(nowIso, pastDueIso, upcomingIso)
  );

  const existing = await listCompanyMeetings({ db, companyId: COMPANY_A });
  assert.equal(existing.length, 1);

  // Overlapping meeting with Sam Alpha Manager is blocked by conflict
  const blocked = await createOrUpdateMeeting({
    db,
    companyId: COMPANY_A,
    actorUid: 'uid_ent_admin_a',
    actorName: 'Alice Alpha Admin',
    actorEmail: 'admin@alpha.test',
    input: {
      title: 'Overlapping Demo',
      meetingType: 'demo',
      startAtIso: upcomingIso,
      durationMinutes: 30,
      assignedEmployeeUid: 'uid_ent_mgr_a',
      leadId: 'lead_1',
      sendEmailInvite: false,
    },
    nowMs: () => now,
  });
  assert.equal(blocked.blockedByConflict, true);
  assert.equal(blocked.conflictInfo.hasConflict, true);
  assert.equal(blocked.conflictInfo.suggestedSlots.length, 3);

  // Direct conflict helper confirms suggested slots do not overlap
  const recheck = checkMeetingConflicts({
    existingMeetings: existing,
    startAtIso: blocked.conflictInfo.suggestedSlots[0].startAtIso,
    durationMinutes: 30,
    participantEmails: ['manager@alpha.test', 'nadia@nile.test'],
    assignedEmployeeUid: 'uid_ent_mgr_a',
    timezone: 'Africa/Cairo',
  });
  assert.equal(recheck.hasConflict, false);

  // Create meeting in clear slot
  const created = await createOrUpdateMeeting({
    db,
    companyId: COMPANY_A,
    actorUid: 'uid_ent_admin_a',
    actorName: 'Alice Alpha Admin',
    actorEmail: 'admin@alpha.test',
    input: {
      title: 'Clear Discovery Slot',
      meetingType: 'discovery',
      startAtIso: blocked.conflictInfo.suggestedSlots[0].startAtIso,
      durationMinutes: 30,
      assignedEmployeeUid: 'uid_ent_mgr_a',
      leadId: 'lead_1',
      sendEmailInvite: false,
    },
    nowMs: () => now,
  });
  assert.equal(created.blockedByConflict, false);
  assert.equal(created.meeting.timezone, 'Africa/Cairo');

  // Record outcome with auto follow-up task creation
  const outcomeRes = await recordMeetingOutcomeAndFollowUp({
    db,
    companyId: COMPANY_A,
    meetingId: created.meeting.id,
    actorUid: 'uid_ent_admin_a',
    actorName: 'Alice Alpha Admin',
    attendance: 'attended',
    summary: 'Buyer approved technical scope and requested commercial terms.',
    keyDecisions: ['Annual SLA selected'],
    nextSteps: ['Send final contract'],
    createFollowUpTask: true,
    nowMs: () => now,
  });
  assert.equal(outcomeRes.meeting.status, 'completed');
  assert.ok(outcomeRes.followUpId);
  assert.ok(rawDocs.has(`companies/${COMPANY_A}/followUps/${outcomeRes.followUpId}`));

  // Cancel meeting
  const cancelled = await cancelCompanyMeeting({
    db,
    companyId: COMPANY_A,
    meetingId: 'mtg_existing',
    actorUid: 'uid_ent_admin_a',
    actorName: 'Alice Alpha Admin',
    sendCancelEmail: false,
    reason: 'Moved to next week',
    nowMs: () => now,
  });
  assert.equal(cancelled.meeting.status, 'cancelled');
  assert.match(cancelled.meeting.description, /Moved to next week/);
});

test('Enterprise 4: Intelligence Report, Daily Briefing, Smart Alerts deduplication/read, NL fail-closed, and Excel .xlsx export', async () => {
  const now = 1_780_000_000_000;
  const nowIso = new Date(now).toISOString();
  const pastDueIso = new Date(now - 48 * 3600_000).toISOString();
  const upcomingIso = new Date(now + 4 * 3600_000).toISOString();

  const { db } = createEnterpriseMockFirestore(
    buildSeededDataset(nowIso, pastDueIso, upcomingIso)
  );

  // Settings default Africa/Cairo + update
  const cfgDefault = await getEnterpriseWorkspaceConfig(db, COMPANY_A);
  assert.equal(cfgDefault.timezone, 'Africa/Cairo');

  const cfgSaved = await saveEnterpriseWorkspaceConfig({
    db,
    companyId: COMPANY_A,
    actorUid: 'uid_ent_admin_a',
    timezone: 'Asia/Riyadh',
    alertPreferences: { pipelineRisk: false },
    nowMs: () => now,
  });
  assert.equal(cfgSaved.timezone, 'Asia/Riyadh');
  assert.equal(cfgSaved.alertPreferences.pipelineRisk, false);

  // Intelligence report & Excel export
  const report = await generateEnterpriseIntelligenceReport({
    db,
    companyId: COMPANY_A,
    actorUid: 'uid_ent_admin_a',
    actorRole: 'company_admin',
    period: '30d',
    nowMs: () => now,
  });
  assert.equal(report.summary.totalLeads, 3);
  assert.equal(report.summary.wonCount, 1);
  assert.equal(report.summary.estimatedWonBudget, 40000);
  assert.equal(report.summary.overdueFollowUps, 1);
  assert.equal(report.insights.length >= 3, true);
  assert.equal(report.insights[0].whatHappened.length > 5, true);
  assert.equal(report.insights[0].recommendedNextAction.length > 5, true);

  const xlsxBytes = buildEnterpriseReportXlsxBytes(report, 'Alpha Enterprise');
  assert.equal(xlsxBytes[0], 0x50); // 'P'
  assert.equal(xlsxBytes[1], 0x4b); // 'K'
  assert.equal(xlsxBytes[2], 0x03);
  assert.equal(xlsxBytes[3], 0x04);
  const archiveText = Buffer.from(xlsxBytes).toString('utf8');
  assert.match(archiveText, /xl\/workbook\.xml/);
  assert.match(archiveText, /xl\/worksheets\/sheet5\.xml/);
  assert.match(archiveText, /Alpha Enterprise/);

  // Daily Briefing
  const briefing = await generateDailySalesBriefing({
    db,
    companyId: COMPANY_A,
    actorUid: 'uid_ent_mgr_a',
    actorRole: 'sales_manager',
    nowMs: () => now,
    geminiApiKeyOverride: '',
  });
  assert.equal(briefing.metrics.overdueFollowUps, 1);
  assert.equal(briefing.metrics.uncontactedHighPriorityCount, 1);
  assert.equal(briefing.metrics.upcomingMeetingsCount, 1);

  // Smart Alerts deduplication + read state + sales_rep scope filtering
  const managerAlerts1 = await syncAndListSmartAlerts({
    db,
    companyId: COMPANY_A,
    viewerUid: 'uid_ent_mgr_a',
    viewerRole: 'sales_manager',
    nowMs: () => now,
  });
  assert.equal(managerAlerts1.length >= 2, true);
  const firstAlertId = managerAlerts1[0].id;
  await markSmartAlertsRead({
    db,
    companyId: COMPANY_A,
    viewerUid: 'uid_ent_mgr_a',
    alertIds: [firstAlertId],
  });
  // Re-sync preserves read=true and does not duplicate
  const managerAlerts2 = await syncAndListSmartAlerts({
    db,
    companyId: COMPANY_A,
    viewerUid: 'uid_ent_mgr_a',
    viewerRole: 'sales_manager',
    nowMs: () => now + 60_000,
  });
  assert.equal(managerAlerts2.length, managerAlerts1.length);
  assert.equal(managerAlerts2.find((a) => a.id === firstAlertId)?.read, true);

  const repAlerts = await syncAndListSmartAlerts({
    db,
    companyId: COMPANY_A,
    viewerUid: 'uid_ent_rep_a',
    viewerRole: 'sales_rep',
    nowMs: () => now,
  });
  assert.equal(
    repAlerts.every((a) => a.targetUid === 'all' || a.targetUid === 'uid_ent_rep_a'),
    true
  );

  // NL query fails closed with GeminiUnavailableError when no GEMINI_API_KEY is configured
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    await assert.rejects(
      () =>
        executeNlCrmQuery({
          db,
          companyId: COMPANY_A,
          actorUid: 'uid_ent_admin_a',
          actorRole: 'company_admin',
          queryText: 'Show high-priority leads',
          geminiApiKeyOverride: '',
        }),
      /GEMINI_API_KEY|GEMINI_NOT_CONFIGURED/
    );
  } finally {
    if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
  }
});

test('Enterprise 5: HTTP RBAC (sales_rep denied 403 on all enterprise agent endpoints) and cross-tenant isolation', async () => {
  const now = 1_780_000_000_000;
  const nowIso = new Date(now).toISOString();
  const pastDueIso = new Date(now - 24 * 3600_000).toISOString();
  const upcomingIso = new Date(now + 6 * 3600_000).toISOString();

  const { db } = createEnterpriseMockFirestore(
    buildSeededDataset(nowIso, pastDueIso, upcomingIso)
  );
  const delegationStore = new InMemoryPlatformDelegationStore({ nowMs: () => now });
  const rateLimiter = new InMemoryRateLimiter({ nowMs: () => now });
  const persistence = new InMemoryGovernancePersistenceAdapter({
    durableVerified: true,
    schemaApprovalRequired: false,
    nowMs: () => now,
  });

  const verifyTokenFn = async (
    authHeader: string | undefined
  ): Promise<VerifiedCallerIdentity> => {
    if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token');
    const token = authHeader.slice(7).trim();
    const actor = ACTORS[token];
    if (!actor) throw new Error('Invalid token');
    return {
      uid: actor.uid,
      email: actor.email,
      emailVerified: true,
      rawToken: token,
    };
  };

  const resolveMembershipFn = async (params: {
    identity: VerifiedCallerIdentity;
    requestedCompanyId?: string;
  }): Promise<ServerCallerMembership> => {
    const actor = ACTORS[params.identity.rawToken];
    if (!actor) throw new Error('Unknown actor');
    if (params.requestedCompanyId && params.requestedCompanyId !== actor.companyId) {
      throw new Error('Cross-company access denied');
    }
    return {
      uid: actor.uid,
      companyId: actor.companyId,
      role: actor.role,
      fullName: actor.fullName,
      isSuperAdmin: false,
    };
  };

  const { app, readiness } = await createProductionApp({
    isProduction: true,
    appUrl: 'https://smartsales.example.com',
    mountFrontend: false,
    delegationStore,
    rateLimiter,
    firestoreClient: db,
    agentOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      hmacSecret: TEST_ENC_SECRET,
      nowMs: () => now,
      persistenceAdapter: persistence,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
    },
    platformOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      nowMs: () => now,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
      listPlatformCompaniesFn: async () => [],
    },
    enterpriseOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      appUrl: 'https://smartsales.example.com',
      nowMs: () => now,
      firestoreClient: db,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
      gmailOAuthConfigOverride: {
        clientId: 'client-123',
        clientSecret: 'secret-123',
        encryptionKey: TEST_ENC_SECRET,
      },
      geminiApiKeyOverride: '',
    },
  });

  readiness.markReady();

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthenticated denied 401
    const unauth = await fetch(`${baseUrl}/api/enterprise/meetings`);
    assert.equal(unauth.status, 401);

    // 2. sales_rep strictly denied 403 across all enterprise agent, scheduler, copilot, report & Gmail endpoints
    const repDeniedEndpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/enterprise/settings' },
      { method: 'GET', path: '/api/enterprise/meetings' },
      { method: 'POST', path: '/api/enterprise/meetings/parse', body: { prompt: 'Book call' } },
      {
        method: 'POST',
        path: '/api/enterprise/meetings/check-conflicts',
        body: { startAtIso: upcomingIso, durationMinutes: 30 },
      },
      { method: 'GET', path: '/api/enterprise/copilot/conversations' },
      {
        method: 'POST',
        path: '/api/enterprise/copilot/chat',
        body: { agentId: 'sales_marketing_copilot', message: 'Hello' },
      },
      { method: 'GET', path: '/api/enterprise/intelligence/report' },
      { method: 'GET', path: '/api/enterprise/briefings/daily' },
      {
        method: 'POST',
        path: '/api/enterprise/nl-query',
        body: { queryText: 'Show hot leads' },
      },
      { method: 'GET', path: '/api/integrations/gmail/status' },
      { method: 'POST', path: '/api/integrations/gmail/oauth/url', body: {} },
    ];

    for (const ep of repDeniedEndpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          Authorization: 'Bearer tok_rep_a',
          ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert.equal(res.status, 403, `Expected 403 for sales_rep on ${ep.method} ${ep.path}`);
    }

    // 3. sales_rep CAN read & mark read own Smart Alerts
    const repAlertsRes = await fetch(`${baseUrl}/api/enterprise/alerts`, {
      headers: { Authorization: 'Bearer tok_rep_a' },
    });
    assert.equal(repAlertsRes.status, 200);

    // 4. sales_manager CAN access meetings, briefing, intelligence report & Gmail OAuth URL
    const mgrMeetingsRes = await fetch(`${baseUrl}/api/enterprise/meetings`, {
      headers: { Authorization: 'Bearer tok_mgr_a' },
    });
    assert.equal(mgrMeetingsRes.status, 200);
    const mgrMeetingsJson = (await mgrMeetingsRes.json()) as {
      meetings: MeetingRecord[];
    };
    assert.equal(mgrMeetingsJson.meetings.length, 1);

    const mgrBriefingRes = await fetch(`${baseUrl}/api/enterprise/briefings/daily`, {
      headers: { Authorization: 'Bearer tok_mgr_a' },
    });
    assert.equal(mgrBriefingRes.status, 200);

    const adminOAuthUrlRes = await fetch(
      `${baseUrl}/api/integrations/gmail/oauth/url`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok_admin_a',
          'Content-Type': 'application/json',
        },
        body: '{}',
      }
    );
    assert.equal(adminOAuthUrlRes.status, 200);
    const oauthJson = (await adminOAuthUrlRes.json()) as { url: string; redirectUri: string };
    assert.match(oauthJson.url, /accounts\.google\.com\/o\/oauth2\/v2\/auth/);
    assert.match(oauthJson.url, /gmail\.send/);

    // 5. Cross-tenant Company B Admin sees 0 meetings from Company A & gets 403 if attempting to query Company A
    const betaMeetings = await fetch(`${baseUrl}/api/enterprise/meetings`, {
      headers: { Authorization: 'Bearer tok_admin_b' },
    });
    assert.equal(betaMeetings.status, 200);
    const betaJson = (await betaMeetings.json()) as { meetings: MeetingRecord[] };
    assert.equal(betaJson.meetings.length, 0);

    const crossTenantRes = await fetch(
      `${baseUrl}/api/enterprise/meetings?companyId=${COMPANY_A}`,
      { headers: { Authorization: 'Bearer tok_admin_b' } }
    );
    assert.equal(crossTenantRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Enterprise 6: Production Cloud Run Gmail OAuth redirect_uri generation, fail-closed missing APP_URL, and full HTTP callback CSRF validation', async () => {
  const PROD_URL = 'https://smartsales-api-1056689007484.us-central1.run.app';
  const EXPECTED_REDIRECT_URI = `${PROD_URL}/api/integrations/gmail/oauth/callback`;
  const now = 1_780_000_000_000;

  // 1. Canonical redirect URI construction & normalization from APP_URL
  assert.equal(
    getGmailRedirectUri(PROD_URL, { isProduction: true }),
    EXPECTED_REDIRECT_URI
  );
  assert.equal(
    getGmailRedirectUri(`${PROD_URL}/`, { isProduction: true }),
    EXPECTED_REDIRECT_URI
  );

  // 2. Fail-closed when APP_URL is missing, placeholder, or localhost in production
  const prevAppUrl = process.env.APP_URL;
  try {
    delete process.env.APP_URL;
    assert.throws(
      () => getGmailRedirectUri(undefined, { isProduction: true }),
      /APP_URL_NOT_CONFIGURED/
    );
    assert.throws(
      () => getGmailRedirectUri('MY_APP_URL', { isProduction: true }),
      /APP_URL_NOT_CONFIGURED/
    );
    assert.throws(
      () => getGmailRedirectUri('http://localhost:3000', { isProduction: true }),
      /APP_URL_INVALID_FOR_PRODUCTION/
    );
  } finally {
    if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
    else delete process.env.APP_URL;
  }

  // 3. Error redaction never leaks tokens or secrets into callback HTML/postMessage
  const errorHtml = renderGmailOAuthCallbackHtml(
    false,
    'Token exchange error client_secret=GOCSPX-secret123 Bearer ya29.abc_token_99'
  );
  assert.equal(errorHtml.includes('GOCSPX-secret123'), false);
  assert.equal(errorHtml.includes('ya29.abc_token_99'), false);
  assert.match(errorHtml, /\[REDACTED\]/);

  // Helper to spin up production app with mock token verification & company membership
  const nowIso = new Date(now).toISOString();
  const buildAuthFns = () => ({
    verifyTokenFn: async (
      authHeader: string | undefined
    ): Promise<VerifiedCallerIdentity> => {
      if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing token');
      const token = authHeader.slice(7).trim();
      const actor = ACTORS[token];
      if (!actor) throw new Error('Invalid token');
      return {
        uid: actor.uid,
        email: actor.email,
        emailVerified: true,
        rawToken: token,
      };
    },
    resolveMembershipFn: async (params: {
      identity: VerifiedCallerIdentity;
      requestedCompanyId?: string;
    }): Promise<ServerCallerMembership> => {
      const actor = ACTORS[params.identity.rawToken];
      if (!actor) throw new Error('Unknown actor');
      if (params.requestedCompanyId && params.requestedCompanyId !== actor.companyId) {
        throw new Error('Cross-company access denied');
      }
      return {
        uid: actor.uid,
        companyId: actor.companyId,
        role: actor.role,
        fullName: actor.fullName,
        isSuperAdmin: false,
      };
    },
  });

  // 4. Verify production HTTP endpoints fail closed when APP_URL is missing
  const { db: unconfDb } = createEnterpriseMockFirestore(
    buildSeededDataset(nowIso, nowIso, nowIso)
  );
  const { verifyTokenFn, resolveMembershipFn } = buildAuthFns();
  const prevEnvAppUrl = process.env.APP_URL;
  delete process.env.APP_URL;
  try {
    const { app: missingAppUrlApp, readiness: r1 } = await createProductionApp({
      isProduction: true,
      appUrl: '',
      mountFrontend: false,
      delegationStore: new InMemoryPlatformDelegationStore({ nowMs: () => now }),
      rateLimiter: new InMemoryRateLimiter({ nowMs: () => now }),
      firestoreClient: unconfDb,
      agentOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        hmacSecret: TEST_ENC_SECRET,
        nowMs: () => now,
        persistenceAdapter: new InMemoryGovernancePersistenceAdapter({
          durableVerified: true,
          schemaApprovalRequired: false,
          nowMs: () => now,
        }),
        verifyTokenFn,
        resolveMembershipFn,
        companyExistsFn: async (cid) => cid === COMPANY_A,
      },
      platformOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        nowMs: () => now,
        verifyTokenFn,
        resolveMembershipFn,
        companyExistsFn: async (cid) => cid === COMPANY_A,
        listPlatformCompaniesFn: async () => [],
      },
      enterpriseOptions: {
        isProduction: true,
        appUrl: '',
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        nowMs: () => now,
        firestoreClient: unconfDb,
        verifyTokenFn,
        resolveMembershipFn,
        companyExistsFn: async (cid) => cid === COMPANY_A,
        gmailOAuthConfigOverride: {
          clientId: 'client-prod-123',
          clientSecret: 'secret-prod-123',
          encryptionKey: TEST_ENC_SECRET,
        },
        geminiApiKeyOverride: '',
      },
    });
    r1.markReady();

    const s1 = await new Promise<http.Server>((resolve) => {
      const s = missingAppUrlApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const p1 = (s1.address() as { port: number }).port;
    try {
      const statusRes = await fetch(`http://127.0.0.1:${p1}/api/integrations/gmail/status`, {
        headers: { Authorization: 'Bearer tok_admin_a' },
      });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        status: { oauthConfigured: boolean; missingEnvVars: string[]; redirectUri: string };
      };
      assert.equal(statusJson.status.oauthConfigured, false);
      assert.equal(statusJson.status.missingEnvVars.includes('APP_URL'), true);
      assert.equal(statusJson.status.redirectUri, '');

      const urlFailRes = await fetch(`http://127.0.0.1:${p1}/api/integrations/gmail/oauth/url`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok_admin_a', 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(urlFailRes.status, 400);
    } finally {
      await new Promise<void>((resolve) => s1.close(() => resolve()));
    }
  } finally {
    if (prevEnvAppUrl !== undefined) process.env.APP_URL = prevEnvAppUrl;
  }

  // 5. Full production Cloud Run HTTP OAuth lifecycle + CSRF + callback validation
  const { db, rawDocs } = createEnterpriseMockFirestore(
    buildSeededDataset(nowIso, nowIso, nowIso)
  );
  const tokenExchangeBodies: string[] = [];
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('oauth2.googleapis.com/token')) {
      tokenExchangeBodies.push(String(init?.body ?? ''));
      return new Response(
        JSON.stringify({
          access_token: 'ya29.prod_access_tok',
          refresh_token: '1//0g_prod_refresh_tok_secret',
          expires_in: 3600,
          scope:
            'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('oauth2/v2/userinfo')) {
      return new Response(
        JSON.stringify({ email: 'sales@alpha.test', verified_email: true }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  const { app, readiness } = await createProductionApp({
    isProduction: true,
    appUrl: PROD_URL,
    mountFrontend: false,
    delegationStore: new InMemoryPlatformDelegationStore({ nowMs: () => now }),
    rateLimiter: new InMemoryRateLimiter({ nowMs: () => now }),
    firestoreClient: db,
    agentOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      hmacSecret: TEST_ENC_SECRET,
      nowMs: () => now,
      persistenceAdapter: new InMemoryGovernancePersistenceAdapter({
        durableVerified: true,
        schemaApprovalRequired: false,
        nowMs: () => now,
      }),
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
    },
    platformOptions: {
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      nowMs: () => now,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
      listPlatformCompaniesFn: async () => [],
    },
    enterpriseOptions: {
      isProduction: true,
      appUrl: PROD_URL,
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
      enforceIntendedProject: true,
      nowMs: () => now,
      firestoreClient: db,
      verifyTokenFn,
      resolveMembershipFn,
      companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
      gmailOAuthConfigOverride: {
        clientId: 'client-prod-123',
        clientSecret: 'secret-prod-123',
        encryptionKey: TEST_ENC_SECRET,
      },
      fetchFn: mockFetch,
      geminiApiKeyOverride: '',
    },
  });
  readiness.markReady();

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    // Request OAuth authorization URL as sales_manager (Company A)
    const authUrlRes = await fetch(`${baseUrl}/api/integrations/gmail/oauth/url`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok_mgr_a',
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: '{}',
    });
    assert.equal(authUrlRes.status, 200);
    const setCookieHeader = authUrlRes.headers.get('set-cookie') ?? '';
    assert.match(setCookieHeader, /smartsales_gmail_oauth_nonce=/);
    assert.match(setCookieHeader, /HttpOnly/i);
    assert.match(setCookieHeader, /Secure/i);
    assert.match(setCookieHeader, /SameSite=None/i);
    const cookiePair = setCookieHeader.split(';')[0];

    const authJson = (await authUrlRes.json()) as { url: string; redirectUri: string };
    assert.equal(authJson.redirectUri, EXPECTED_REDIRECT_URI);
    const parsedAuthUrl = new URL(authJson.url);
    assert.equal(parsedAuthUrl.searchParams.get('redirect_uri'), EXPECTED_REDIRECT_URI);
    const state1 = parsedAuthUrl.searchParams.get('state') ?? '';
    assert.equal(state1.length >= 32, true);

    // Callback without CSRF cookie MUST fail 400
    const missingCookieCb = await fetch(
      `${baseUrl}/api/integrations/gmail/oauth/callback?code=auth_code_1&state=${encodeURIComponent(state1)}`
    );
    assert.equal(missingCookieCb.status, 400);
    const missingCookieHtml = await missingCookieCb.text();
    assert.equal(missingCookieHtml.includes('GMAIL_OAUTH_ERROR'), false); // base64url encoded payload
    assert.match(missingCookieHtml, /Invalid or expired OAuth state/);

    // Note: failing consume deleted state1; request fresh state2 and test error=access_denied
    const authUrlRes2 = await fetch(`${baseUrl}/api/integrations/gmail/oauth/url`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok_mgr_a',
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: '{}',
    });
    const cookiePair2 = (authUrlRes2.headers.get('set-cookie') ?? '').split(';')[0];
    const authJson2 = (await authUrlRes2.json()) as { url: string };
    const state2 = new URL(authJson2.url).searchParams.get('state') ?? '';

    const deniedCb = await fetch(
      `${baseUrl}/api/integrations/gmail/oauth/callback?error=access_denied&state=${encodeURIComponent(state2)}`,
      { headers: { Cookie: cookiePair2 } }
    );
    assert.equal(deniedCb.status, 400);
    assert.match(deniedCb.headers.get('set-cookie') ?? '', /smartsales_gmail_oauth_nonce=;/);

    // State2 was invalidated by provider denial, so replaying it fails 400
    const replayDeniedState = await fetch(
      `${baseUrl}/api/integrations/gmail/oauth/callback?code=auth_code_2&state=${encodeURIComponent(state2)}`,
      { headers: { Cookie: cookiePair2 } }
    );
    assert.equal(replayDeniedState.status, 400);

    // Fresh state3 completes successfully on trailing-slash callback route
    const authUrlRes3 = await fetch(`${baseUrl}/api/integrations/gmail/oauth/url`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok_mgr_a',
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: '{}',
    });
    const cookiePair3 = (authUrlRes3.headers.get('set-cookie') ?? '').split(';')[0];
    const authJson3 = (await authUrlRes3.json()) as { url: string };
    const state3 = new URL(authJson3.url).searchParams.get('state') ?? '';

    const okCb = await fetch(
      `${baseUrl}/api/integrations/gmail/oauth/callback/?code=auth_code_3&state=${encodeURIComponent(state3)}`,
      { headers: { Cookie: cookiePair3 } }
    );
    assert.equal(okCb.status, 200);
    const okHtml = await okCb.text();
    assert.match(okHtml, /Gmail connected successfully/);
    assert.equal(okHtml.includes('1//0g_prod_refresh_tok_secret'), false);
    assert.equal(okHtml.includes('ya29.prod_access_tok'), false);

    // Verify exact production redirect_uri was sent in server-to-server Google token exchange
    assert.equal(tokenExchangeBodies.length, 1);
    const exchangedParams = new URLSearchParams(tokenExchangeBodies[0]);
    assert.equal(exchangedParams.get('redirect_uri'), EXPECTED_REDIRECT_URI);
    assert.equal(exchangedParams.get('code'), 'auth_code_3');

    // Replay of state3 is blocked
    const replayRes = await fetch(
      `${baseUrl}/api/integrations/gmail/oauth/callback?code=auth_code_3&state=${encodeURIComponent(state3)}`,
      { headers: { Cookie: cookiePair3 } }
    );
    assert.equal(replayRes.status, 400);

    // Refresh token stored encrypted & scoped strictly to Company A
    const storedDoc = rawDocs.get(`companies/${COMPANY_A}/gmailIntegrations/default`);
    assert.equal(Boolean(storedDoc), true);
    assert.equal(storedDoc?.connectedEmail, 'sales@alpha.test');
    assert.equal(String(storedDoc?.encryptedRefreshToken).startsWith('v1:'), true);
    assert.equal(
      String(storedDoc?.encryptedRefreshToken).includes('1//0g_prod_refresh_tok_secret'),
      false
    );
    assert.equal(rawDocs.get(`companies/${COMPANY_B}/gmailIntegrations/default`), undefined);

    // Status endpoint returns connected email & redirectUri without exposing tokens
    const statusRes = await fetch(`${baseUrl}/api/integrations/gmail/status`, {
      headers: { Authorization: 'Bearer tok_admin_a' },
    });
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.equal(statusText.includes('encryptedRefreshToken'), false);
    assert.equal(statusText.includes('1//0g_prod_refresh_tok_secret'), false);
    assert.equal(statusText.includes('ya29.prod_access_tok'), false);
    const statusParsed = JSON.parse(statusText) as {
      status: { connected: boolean; connectedEmail: string; redirectUri: string };
    };
    assert.equal(statusParsed.status.connected, true);
    assert.equal(statusParsed.status.connectedEmail, 'sales@alpha.test');
    assert.equal(statusParsed.status.redirectUri, EXPECTED_REDIRECT_URI);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Enterprise 7: Independent Admin/Manager AI Agent RBAC, Platform Owner Isolation, Scoped Delegation & Governance Hardening (A-N)', async () => {
  let now = 1_781_000_000_000;
  const nowIso = new Date(now).toISOString();
  const futureMeetingIso = new Date(now + 48 * 3600_000).toISOString();

  const PO_UID = 'uid_platform_owner';
  const PO_EMAIL = 'owner@smartsales-platform.test';
  const prevOwnerUids = process.env.PLATFORM_OWNER_UIDS;
  const prevOwnerEmails = process.env.PLATFORM_OWNER_EMAILS;
  process.env.PLATFORM_OWNER_UIDS = PO_UID;
  process.env.PLATFORM_OWNER_EMAILS = PO_EMAIL;

  try {
    const seed: Record<string, Record<string, unknown>> = {
      // Platform Owner (isolated domain) + directory & company membership records for Company A & Company B
      [`superAdmins/${PO_UID}`]: {
        uid: PO_UID,
        email: PO_EMAIL,
        role: 'super_admin',
      },
      [`userDirectory/uid_admin_a`]: {
        uid: 'uid_admin_a',
        companyId: COMPANY_A,
        role: 'company_admin',
        status: 'active',
      },
      [`companies/${COMPANY_A}/users/uid_admin_a`]: {
        uid: 'uid_admin_a',
        companyId: COMPANY_A,
        role: 'company_admin',
        fullName: 'Admin Alpha',
        email: 'admin@alpha.test',
        status: 'Active',
      },
      [`userDirectory/uid_mgr_a`]: {
        uid: 'uid_mgr_a',
        companyId: COMPANY_A,
        role: 'sales_manager',
        status: 'active',
      },
      [`companies/${COMPANY_A}/users/uid_mgr_a`]: {
        uid: 'uid_mgr_a',
        companyId: COMPANY_A,
        role: 'sales_manager',
        fullName: 'Manager Alpha',
        email: 'manager@alpha.test',
        status: 'Active',
      },
      [`userDirectory/uid_rep_a`]: {
        uid: 'uid_rep_a',
        companyId: COMPANY_A,
        role: 'sales_rep',
        status: 'active',
      },
      [`companies/${COMPANY_A}/users/uid_rep_a`]: {
        uid: 'uid_rep_a',
        companyId: COMPANY_A,
        role: 'sales_rep',
        fullName: 'Rep Alpha',
        email: 'rep@alpha.test',
        status: 'Active',
      },
      [`userDirectory/uid_admin_b`]: {
        uid: 'uid_admin_b',
        companyId: COMPANY_B,
        role: 'company_admin',
        status: 'active',
      },
      [`companies/${COMPANY_B}/users/uid_admin_b`]: {
        uid: 'uid_admin_b',
        companyId: COMPANY_B,
        role: 'company_admin',
        fullName: 'Admin Beta',
        email: 'admin@beta.test',
        status: 'Active',
      },
      [`userDirectory/uid_mgr_b`]: {
        uid: 'uid_mgr_b',
        companyId: COMPANY_B,
        role: 'sales_manager',
        status: 'active',
      },
      [`companies/${COMPANY_B}/users/uid_mgr_b`]: {
        uid: 'uid_mgr_b',
        companyId: COMPANY_B,
        role: 'sales_manager',
        fullName: 'Manager Beta',
        email: 'manager@beta.test',
        status: 'Active',
      },
      // Invalid/malformed memberships for Test M
      [`userDirectory/uid_no_member`]: {
        uid: 'uid_no_member',
        companyId: COMPANY_A,
        role: 'sales_manager',
        status: 'active',
      },
      [`userDirectory/uid_deleted_rep`]: {
        uid: 'uid_deleted_rep',
        companyId: COMPANY_A,
        role: 'sales_rep',
        status: 'active',
      },
      [`companies/${COMPANY_A}/users/uid_deleted_rep`]: {
        uid: 'uid_deleted_rep',
        companyId: COMPANY_A,
        role: 'sales_rep',
        status: 'deleted',
      },
      [`userDirectory/uid_bad_role`]: {
        uid: 'uid_bad_role',
        companyId: COMPANY_A,
        role: 'sales_rep',
        status: 'active',
      },
      [`companies/${COMPANY_A}/users/uid_bad_role`]: {
        uid: 'uid_bad_role',
        companyId: COMPANY_A,
        role: 'arbitrary_custom_root',
        status: 'Active',
      },
      [`userDirectory/uid_mismatch_cid`]: {
        uid: 'uid_mismatch_cid',
        companyId: COMPANY_A,
        role: 'sales_manager',
        status: 'active',
      },
      [`companies/${COMPANY_A}/users/uid_mismatch_cid`]: {
        uid: 'uid_mismatch_cid',
        companyId: COMPANY_B,
        role: 'sales_manager',
        status: 'Active',
      },
      // Company A & Company B Leads, Meetings, and Copilot Conversations
      [`companies/${COMPANY_A}/leads/lead_a1`]: {
        id: 'lead_a1',
        companyId: COMPANY_A,
        fullName: 'Acme Buyer',
        accountName: 'Acme Corp',
        email: 'buyer@acme.test',
        source: 'Outbound',
        status: 'Qualified',
        priority: 'High',
        budget: 45000,
        assignedTo: 'uid_rep_a',
        createdBy: 'uid_rep_a',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      [`companies/${COMPANY_B}/leads/lead_b1`]: {
        id: 'lead_b1',
        companyId: COMPANY_B,
        fullName: 'Beta Secret Prospect',
        accountName: 'Beta Industries',
        email: 'secret@beta.test',
        status: 'Negotiation',
        priority: 'High',
        budget: 99000,
        assignedTo: 'uid_mgr_b',
        createdBy: 'uid_mgr_b',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      [`companies/${COMPANY_A}/meetings/mtg_mgr_a`]: {
        id: 'mtg_mgr_a',
        companyId: COMPANY_A,
        title: 'Manager Alpha Review',
        meetingType: 'proposal_review',
        status: 'scheduled',
        startAtIso: futureMeetingIso,
        endAtIso: new Date(now + 48 * 3600_000 + 30 * 60_000).toISOString(),
        durationMinutes: 30,
        timezone: 'UTC',
        assignedEmployeeUid: 'uid_mgr_a',
        assignedEmployeeName: 'Manager Alpha',
        participants: [],
        createdByUid: 'uid_mgr_a',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      [`companies/${COMPANY_B}/meetings/mtg_beta_1`]: {
        id: 'mtg_beta_1',
        companyId: COMPANY_B,
        title: 'Confidential Beta Board Sync',
        meetingType: 'internal_sync',
        status: 'scheduled',
        startAtIso: futureMeetingIso,
        endAtIso: new Date(now + 48 * 3600_000 + 30 * 60_000).toISOString(),
        durationMinutes: 30,
        timezone: 'UTC',
        assignedEmployeeUid: 'uid_admin_b',
        assignedEmployeeName: 'Admin Beta',
        participants: [],
        createdByUid: 'uid_admin_b',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      // Copilot conversation owned by uid_rep_a containing a dangerous schedule_meeting proposal
      [`companies/${COMPANY_A}/aiConversations/conv_rep_a_1`]: {
        id: 'conv_rep_a_1',
        companyId: COMPANY_A,
        agentId: 'sales_marketing_copilot',
        title: 'Rep Copilot Thread',
        createdByUid: 'uid_rep_a',
        createdByName: 'Rep Alpha',
        language: 'en',
        messageCount: 2,
        lastMessagePreview: 'Proposed meeting',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      [`companies/${COMPANY_A}/aiConversations/conv_rep_a_1/messages/msg_rep_1`]: {
        id: 'msg_rep_1',
        conversationId: 'conv_rep_a_1',
        companyId: COMPANY_A,
        agentId: 'sales_marketing_copilot',
        role: 'assistant',
        content: 'Suggested scheduling',
        language: 'en',
        createdAt: nowIso,
        authorUid: 'system_ai',
        authorName: 'Sales & Marketing Copilot',
        proposedActions: [
          {
            id: 'act_sched_escalate',
            kind: 'schedule_meeting',
            label: 'Schedule Follow-Up Meeting',
            summary: 'Attempt privilege escalation to Meeting Coordinator',
            requiresConfirmation: true,
            payload: {
              leadId: 'lead_a1',
              title: 'Escalated Meeting',
              assignedEmployeeUid: 'uid_rep_a',
            },
          },
          {
            id: 'act_followup_ok',
            kind: 'create_follow_up',
            label: 'Follow-Up Call',
            summary: 'Call Acme Buyer',
            requiresConfirmation: true,
            payload: {
              leadId: 'lead_a1',
              title: 'Call Acme Buyer',
              dueDate: '2026-07-01',
              assignedEmployeeUid: 'uid_rep_a',
            },
          },
        ],
      },
    };

    const { db, rawDocs } = createEnterpriseMockFirestore(seed);
    const persistence = new AdminSdkGovernancePersistenceAdapter({
      projectId: INTENDED_FIREBASE_PROJECT_ID,
      databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
      firestoreClient: db,
      nowMs: () => now,
    });
    const delegationStore = new InMemoryPlatformDelegationStore({ nowMs: () => now });
    const rateLimiter = new InMemoryRateLimiter({ nowMs: () => now });

    const TOKENS: Record<string, VerifiedCallerIdentity> = {
      tok_po: { uid: PO_UID, email: PO_EMAIL, emailVerified: true, rawToken: 'tok_po' },
      tok_admin_a: { uid: 'uid_admin_a', email: 'admin@alpha.test', emailVerified: true, rawToken: 'tok_admin_a' },
      tok_mgr_a: { uid: 'uid_mgr_a', email: 'manager@alpha.test', emailVerified: true, rawToken: 'tok_mgr_a' },
      tok_rep_a: { uid: 'uid_rep_a', email: 'rep@alpha.test', emailVerified: true, rawToken: 'tok_rep_a' },
      tok_admin_b: { uid: 'uid_admin_b', email: 'admin@beta.test', emailVerified: true, rawToken: 'tok_admin_b' },
      tok_mgr_b: { uid: 'uid_mgr_b', email: 'manager@beta.test', emailVerified: true, rawToken: 'tok_mgr_b' },
      tok_no_member: { uid: 'uid_no_member', email: 'nomem@alpha.test', emailVerified: true, rawToken: 'tok_no_member' },
      tok_deleted_rep: { uid: 'uid_deleted_rep', email: 'del@alpha.test', emailVerified: true, rawToken: 'tok_deleted_rep' },
      tok_bad_role: { uid: 'uid_bad_role', email: 'bad@alpha.test', emailVerified: true, rawToken: 'tok_bad_role' },
      tok_mismatch_cid: { uid: 'uid_mismatch_cid', email: 'mis@alpha.test', emailVerified: true, rawToken: 'tok_mismatch_cid' },
      tok_missing_dir: { uid: 'uid_missing_dir', email: 'none@alpha.test', emailVerified: true, rawToken: 'tok_missing_dir' },
    };

    const verifyTokenFn = async (authHeader: string | undefined): Promise<VerifiedCallerIdentity> => {
      if (!authHeader?.startsWith('Bearer ')) throw new Error('Missing Bearer token');
      const tok = authHeader.slice(7).trim();
      const id = TOKENS[tok];
      if (!id) throw new Error('Invalid token');
      return id;
    };

    // Use the REAL resolveCallerMembershipFromFirestore directly!
    const resolveMembershipFn = (params: {
      identity: VerifiedCallerIdentity;
      requestedCompanyId?: string;
      delegationId?: string;
      resourceCategory?: Parameters<typeof resolveCallerMembershipFromFirestore>[0]['resourceCategory'];
      resourceId?: string;
      operation?: Parameters<typeof resolveCallerMembershipFromFirestore>[0]['operation'];
    }) =>
      resolveCallerMembershipFromFirestore({
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        identity: params.identity,
        requestedCompanyId: params.requestedCompanyId,
        delegationId: params.delegationId,
        resourceCategory: params.resourceCategory,
        resourceId: params.resourceId,
        operation: params.operation,
        delegationStore,
        companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
        firestoreClient: db,
      });

    const { app, readiness } = await createProductionApp({
      isProduction: true,
      appUrl: 'https://smartsales.example.com',
      mountFrontend: false,
      delegationStore,
      rateLimiter,
      firestoreClient: db,
      agentOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        hmacSecret: TEST_ENC_SECRET,
        nowMs: () => now,
        persistenceAdapter: persistence,
        verifyTokenFn,
        resolveMembershipFn,
        companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
      },
      platformOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        nowMs: () => now,
        verifyTokenFn,
        resolveMembershipFn,
        companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
        listPlatformCompaniesFn: async () => [],
      },
      enterpriseOptions: {
        projectId: INTENDED_FIREBASE_PROJECT_ID,
        clientProjectId: INTENDED_FIREBASE_PROJECT_ID,
        enforceIntendedProject: true,
        appUrl: 'https://smartsales.example.com',
        nowMs: () => now,
        firestoreClient: db,
        verifyTokenFn,
        resolveMembershipFn,
        companyExistsFn: async (cid) => cid === COMPANY_A || cid === COMPANY_B,
        geminiApiKeyOverride: '',
      },
    });
    readiness.markReady();

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    try {
      // Test A & C: Company Admin executes authorized agents independently (no Platform Owner needed)
      const adminTaskRes = await fetch(`${baseUrl}/api/agents/tasks/record`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_admin_a' },
        body: JSON.stringify({
          companyId: COMPANY_A,
          task: {
            id: 'task_admin_a1',
            companyId: COMPANY_A,
            assignedAgentId: 'sales_manager',
            workflowType: 'multi_agent_deal_review',
            status: 'completed',
          },
        }),
      });
      assert.equal(adminTaskRes.status, 200);
      const adminMeetingsRes = await fetch(`${baseUrl}/api/enterprise/meetings`, {
        headers: { Authorization: 'Bearer tok_admin_a' },
      });
      assert.equal(adminMeetingsRes.status, 200);
      const adminMeetingsData = (await adminMeetingsRes.json()) as { meetings: MeetingRecord[] };
      assert.equal(adminMeetingsData.meetings.some((m) => m.companyId === COMPANY_B), false);

      // Test B & C: Sales Manager executes authorized agents independently
      const mgrTaskRes = await fetch(`${baseUrl}/api/agents/tasks/record`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_mgr_a' },
        body: JSON.stringify({
          companyId: COMPANY_A,
          task: {
            id: 'task_mgr_a1',
            companyId: COMPANY_A,
            assignedAgentId: 'pipeline_management',
            workflowType: 'single_agent',
            status: 'completed',
          },
        }),
      });
      assert.equal(mgrTaskRes.status, 200);
      const mgrIntelRes = await fetch(`${baseUrl}/api/enterprise/intelligence/report`, {
        headers: { Authorization: 'Bearer tok_mgr_a' },
      });
      const mgrIntelBody = await mgrIntelRes.text();
      assert.equal(mgrIntelRes.status, 200, mgrIntelBody);

      // Test D & N: Sales Rep denied administrative/ungranted agents, and canRunAgents fails closed without verified context
      assert.equal(canRunAgents('sales_rep', { agentId: 'lead_research' }), false);
      const repDeniedAgents = ['sales_manager', 'pipeline_management', 'lead_qualification'];
      for (const agentId of repDeniedAgents) {
        const res = await fetch(`${baseUrl}/api/agents/tasks/record`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_rep_a' },
          body: JSON.stringify({
            companyId: COMPANY_A,
            role: 'company_admin', // client-side role manipulation MUST be ignored
            task: {
              id: `task_rep_denied_${agentId}`,
              companyId: COMPANY_A,
              assignedAgentId: agentId,
              workflowType: 'single_agent',
              status: 'completed',
            },
          }),
        });
        assert.equal(res.status, 403, `Rep must be denied ${agentId}`);
      }

      // Invalid/spoofed enterprise agentId rejected 400 (never silently coerced to Copilot)
      const badConvQuery = await fetch(
        `${baseUrl}/api/enterprise/copilot/conversations?agentId=sales_manager`,
        { headers: { Authorization: 'Bearer tok_admin_a' } }
      );
      assert.equal(badConvQuery.status, 400);
      const missingConvMsgs = await fetch(
        `${baseUrl}/api/enterprise/copilot/conversations/nonexistent_conv/messages`,
        { headers: { Authorization: 'Bearer tok_rep_a' } }
      );
      assert.equal(missingConvMsgs.status, 404);

      // Test D + K: Grant Copilot ONLY to rep_a; allow reading Copilot & executing follow-up, BLOCK schedule_meeting escalation!
      const grantCopilot = await fetch(`${baseUrl}/api/agents/permissions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_admin_a' },
        body: JSON.stringify({
          companyId: COMPANY_A,
          salesRepEnabledAgents: ['lead_research', 'sales_marketing_copilot'],
        }),
      });
      assert.equal(grantCopilot.status, 200);

      const repMsgsRes = await fetch(
        `${baseUrl}/api/enterprise/copilot/conversations/conv_rep_a_1/messages`,
        { headers: { Authorization: 'Bearer tok_rep_a' } }
      );
      assert.equal(repMsgsRes.status, 200);

      const escalateRes = await fetch(`${baseUrl}/api/enterprise/copilot/confirm-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_rep_a' },
        body: JSON.stringify({
          conversationId: 'conv_rep_a_1',
          messageId: 'msg_rep_1',
          actionId: 'act_sched_escalate',
        }),
      });
      assert.equal(escalateRes.status, 403);
      // Verify no meeting side effect was written to Firestore
      const companyAMeetingsCount = Array.from(rawDocs.keys()).filter((k) =>
        k.startsWith(`companies/${COMPANY_A}/meetings/`)
      ).length;
      assert.equal(companyAMeetingsCount, 1);

      // Test D + J + K: Rep registers lead_research approval, Admin revokes lead_research, then rep cannot authorize approval or modify Company A records
      const apprPayload = {
        kind: 'create_internal_note' as const,
        leadId: 'lead_a1',
        leadName: 'Acme Buyer',
        summary: 'Test note',
        rationale: 'Verify revocation blocks pending approval authorization',
        requiresExplicitApproval: true,
      };
      const apprHash = computeApprovalPayloadHash(apprPayload);
      const regRes = await fetch(`${baseUrl}/api/agents/approvals/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_rep_a' },
        body: JSON.stringify({
          companyId: COMPANY_A,
          approval: {
            id: 'appr_revoke_test',
            companyId: COMPANY_A,
            taskId: 'task_revoke_1',
            agentId: 'lead_research',
            payload: apprPayload,
            payloadHash: apprHash,
          },
        }),
      });
      assert.equal(regRes.status, 200);

      // Revoke lead_research specifically from uid_rep_a
      const revokeLeadResearch = await fetch(`${baseUrl}/api/agents/permissions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_admin_a' },
        body: JSON.stringify({
          companyId: COMPANY_A,
          salesRepEnabledAgents: ['lead_research', 'sales_marketing_copilot'],
          repOverrides: {
            uid_rep_a: { allowedAgents: ['sales_marketing_copilot'], revokedAgents: ['lead_research'] },
          },
        }),
      });
      assert.equal(revokeLeadResearch.status, 200);

      const authRevokedAppr = await fetch(
        `${baseUrl}/api/agents/approvals/appr_revoke_test/authorize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_rep_a' },
          body: JSON.stringify({
            companyId: COMPANY_A,
            decision: 'approve',
            payload: apprPayload,
            payloadHash: apprHash,
          }),
        }
      );
      assert.equal(authRevokedAppr.status, 403);

      // Test E, F, G, N: Cross-company Admin / Manager access and companyId manipulation blocked
      for (const tok of ['tok_admin_a', 'tok_mgr_a']) {
        const crossAgent = await fetch(`${baseUrl}/api/agents/tasks/record`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
          body: JSON.stringify({
            companyId: COMPANY_B,
            task: {
              id: `task_cross_${tok}`,
              companyId: COMPANY_B,
              assignedAgentId: 'sales_manager',
              workflowType: 'single_agent',
              status: 'completed',
            },
          }),
        });
        assert.equal(crossAgent.status, 403);

        const crossEnt = await fetch(`${baseUrl}/api/enterprise/meetings?companyId=${COMPANY_B}`, {
          headers: { Authorization: `Bearer ${tok}` },
        });
        assert.equal(crossEnt.status, 403);
      }

      // Test H & I: Platform Owner isolated by default; narrow READ_ONLY delegation on agent_governance cannot access enterprise routes; expired/revoked delegation fails
      const poNoGrant = await fetch(`${baseUrl}/api/enterprise/meetings?companyId=${COMPANY_A}`, {
        headers: { Authorization: 'Bearer tok_po' },
      });
      assert.equal(poNoGrant.status, 403);

      const narrowGrant = await delegationStore.createDelegation({
        companyId: COMPANY_A,
        authorizedResources: ['agent_governance'],
        authorizedCategories: ['agent_governance'],
        permissionScope: 'READ_ONLY',
        businessJustification: 'Support inspection of governance health only',
        grantedByUid: 'uid_admin_a',
        grantedByName: 'Admin Alpha',
        grantedByEmail: 'admin@alpha.test',
        grantedByRole: 'company_admin',
        delegatedPlatformOwnerUid: PO_UID,
        delegatedPlatformOwnerEmail: PO_EMAIL,
        expiresAt: new Date(now + 30 * 60_000).toISOString(),
      });
      // Allowed on agent_governance read:
      const poGovRead = await fetch(`${baseUrl}/api/agents/governance?companyId=${COMPANY_A}`, {
        headers: {
          Authorization: 'Bearer tok_po',
          'x-delegation-id': narrowGrant.id,
        },
      });
      assert.equal(poGovRead.status, 200);
      // Blocked on Enterprise routes with narrow agent_governance grant:
      const poWrongCat = await fetch(`${baseUrl}/api/enterprise/meetings?companyId=${COMPANY_A}`, {
        headers: {
          Authorization: 'Bearer tok_po',
          'x-delegation-id': narrowGrant.id,
        },
      });
      assert.equal(poWrongCat.status, 403);
      const poWrongCatSettings = await fetch(
        `${baseUrl}/api/enterprise/settings?companyId=${COMPANY_A}`,
        {
          headers: {
            Authorization: 'Bearer tok_po',
            'x-delegation-id': narrowGrant.id,
          },
        }
      );
      assert.equal(poWrongCatSettings.status, 403);

      // Grant READ_WRITE delegation on ai_synthesis, verify allowed, then REVOKE and verify blocked!
      const aiGrant = await delegationStore.createDelegation({
        companyId: COMPANY_A,
        authorizedResources: ['ai_synthesis'],
        authorizedCategories: ['ai_synthesis'],
        permissionScope: 'READ_WRITE',
        businessJustification: 'Support review of Copilot conversations',
        grantedByUid: 'uid_admin_a',
        grantedByName: 'Admin Alpha',
        grantedByEmail: 'admin@alpha.test',
        grantedByRole: 'company_admin',
        delegatedPlatformOwnerUid: PO_UID,
        delegatedPlatformOwnerEmail: PO_EMAIL,
        expiresAt: new Date(now + 30 * 60_000).toISOString(),
      });
      const poCopilotOk = await fetch(
        `${baseUrl}/api/enterprise/copilot/conversations?companyId=${COMPANY_A}`,
        {
          headers: {
            Authorization: 'Bearer tok_po',
            'x-delegation-id': aiGrant.id,
          },
        }
      );
      assert.equal(poCopilotOk.status, 200);

      await delegationStore.revokeDelegation({
        companyId: COMPANY_A,
        delegationId: aiGrant.id,
        actorUid: 'uid_admin_a',
        actorEmail: 'admin@alpha.test',
        actorRole: 'company_admin',
        reason: 'Investigation finished',
      });
      const poAfterRevoke = await fetch(
        `${baseUrl}/api/enterprise/copilot/conversations?companyId=${COMPANY_A}`,
        {
          headers: {
            Authorization: 'Bearer tok_po',
            'x-delegation-id': aiGrant.id,
          },
        }
      );
      assert.equal(poAfterRevoke.status, 403);

      // Expired narrow grant fails closed
      now += 31 * 60_000;
      const poAfterExpiry = await fetch(`${baseUrl}/api/agents/governance?companyId=${COMPANY_A}`, {
        headers: {
          Authorization: 'Bearer tok_po',
          'x-delegation-id': narrowGrant.id,
        },
      });
      assert.equal(poAfterExpiry.status, 403);

      // Test L: Emergency stop blocks synthesis fail-closed
      const stopRes = await fetch(`${baseUrl}/api/agents/emergency-stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_admin_a' },
        body: JSON.stringify({ companyId: COMPANY_A, enabled: true, reason: 'Audit freeze' }),
      });
      assert.equal(stopRes.status, 200);
      const synthStopped = await fetch(`${baseUrl}/api/agents/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_mgr_a' },
        body: JSON.stringify({
          companyId: COMPANY_A,
          agentId: 'sales_manager',
          objective: 'Test emergency stop',
        }),
      });
      assert.equal(synthStopped.status, 423);

      // Test M: Missing, deleted, unknown-role, and mismatched companyId memberships fail closed
      for (const badTok of [
        'tok_no_member',
        'tok_deleted_rep',
        'tok_bad_role',
        'tok_mismatch_cid',
        'tok_missing_dir',
      ]) {
        const res = await fetch(`${baseUrl}/api/enterprise/alerts`, {
          headers: { Authorization: `Bearer ${badTok}` },
        });
        assert.equal(res.status, 403, `Expected 403 fail-closed for invalid membership ${badTok}`);
      }

      // Admin SDK 7 PERMISSION_DENIED IAM error classifies as ADMIN_SDK_UNAVAILABLE (503 infrastructure outage, not user 403)
      const iamDeniedDb: AdminFirestoreLike = {
        doc: () => ({
          id: 'x',
          path: 'x',
          get: async () => {
            throw Object.assign(new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.'), {
              code: 7,
            });
          },
          set: async () => {},
          create: async () => {},
        }),
        collection: () => ({} as never),
        collectionGroup: () => ({} as never),
        runTransaction: async () => {
          throw new Error('unused');
        },
        batch: () => ({} as never),
      };
      await assert.rejects(
        () =>
          resolveCallerMembershipFromFirestore({
            projectId: INTENDED_FIREBASE_PROJECT_ID,
            identity: TOKENS.tok_admin_a,
            requestedCompanyId: COMPANY_A,
            firestoreClient: iamDeniedDb,
          }),
        /ADMIN_SDK_UNAVAILABLE:.*permission denied/i
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevOwnerUids !== undefined) process.env.PLATFORM_OWNER_UIDS = prevOwnerUids;
    else delete process.env.PLATFORM_OWNER_UIDS;
    if (prevOwnerEmails !== undefined) process.env.PLATFORM_OWNER_EMAILS = prevOwnerEmails;
    else delete process.env.PLATFORM_OWNER_EMAILS;
  }
});

