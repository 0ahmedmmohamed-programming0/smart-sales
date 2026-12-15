import express from 'express';
import type { Request, Response } from 'express';
import {
  DEFAULT_FIRESTORE_DATABASE_ID,
  assertValidFirestoreId,
  initializeAdminSdkAppAndFirestore,
  isMissingAdcError,
} from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  resolveCallerMembershipFromFirestore,
  resolveFirebaseProjectId,
  validateFirebaseProjectAlignment,
  verifyFirebaseBearerToken,
} from './agentGovernance.ts';
import type { ServerCallerMembership, VerifiedCallerIdentity } from './agentGovernance.ts';
import { AdminSdkPlatformDelegationStore } from './adminPlatformDelegation.ts';
import { checkCompanyExistsViaAdminSdk } from './adminPlatformDelegation.ts';
import { InMemoryPlatformDelegationStore } from './platformDelegation.ts';
import type { PlatformDelegationStore } from './platformDelegation.ts';
import { FirestoreRateLimiter, InMemoryRateLimiter } from './rateLimiter.ts';
import type { RateLimiter } from './rateLimiter.ts';
import { GeminiUnavailableError } from './geminiClient.ts';
import {
  buildGmailAuthorizationUrl,
  completeGmailOAuthCallback,
  disconnectCompanyGmail,
  enqueueAndSendMeetingEmail,
  getCompanyGmailStatus,
  listCompanyEmailQueue,
  resolveGmailOAuthConfig,
} from './gmailService.ts';
import type { GmailOAuthConfig } from './gmailService.ts';
import {
  GMAIL_OAUTH_STATE_COOKIE,
  consumeGmailOAuthState,
  createGmailOAuthState,
  invalidateGmailOAuthState,
  renderGmailOAuthCallbackHtml,
  sanitizeOAuthErrorMessage,
} from './oauthCrypto.ts';
import {
  cancelCompanyMeeting,
  checkMeetingConflicts,
  createOrUpdateMeeting,
  listCompanyMeetings,
  listCompanyTeamForMeetings,
  parseNaturalLanguageMeeting,
  recordMeetingOutcomeAndFollowUp,
} from './meetingService.ts';
import {
  executeConfirmedCopilotAction,
  listConversationMessages,
  listCopilotConversations,
  sendEnterpriseCopilotTurn,
} from './copilotService.ts';
import {
  appendEnterpriseAuditEntry,
  executeNlCrmQuery,
  generateDailySalesBriefing,
  generateEnterpriseIntelligenceReport,
  getEnterpriseWorkspaceConfig,
  listEnterpriseAuditEntries,
  markSmartAlertsRead,
  saveEnterpriseWorkspaceConfig,
  syncAndListSmartAlerts,
} from './intelligenceService.ts';
import type {
  EnterpriseAgentId,
  MeetingOutcome,
  MeetingParticipant,
  MeetingRecord,
  MeetingType,
  ReportingPeriodPreset,
} from '../types/enterprise.ts';

export interface EnterpriseRouterOptions {
  isProduction?: boolean;
  projectId?: string;
  clientProjectId?: string | null;
  enforceIntendedProject?: boolean;
  appUrl?: string;
  delegationStore?: PlatformDelegationStore;
  rateLimiter?: RateLimiter;
  firestoreClient?: AdminFirestoreLike;
  rateLimitMaxPerMinute?: number;
  aiRateLimitPerMinute?: number;
  geminiApiKeyOverride?: string | null;
  gmailOAuthConfigOverride?: Partial<GmailOAuthConfig>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  verifyTokenFn?: (
    authHeader: string | undefined
  ) => Promise<VerifiedCallerIdentity>;
  resolveMembershipFn?: (params: {
    identity: VerifiedCallerIdentity;
    requestedCompanyId?: string;
    delegationId?: string;
  }) => Promise<ServerCallerMembership>;
  companyExistsFn?: (companyId: string) => Promise<boolean>;
}

function extractDelegationId(req: Request): string | undefined {
  const headerVal = req.headers['x-delegation-id'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const queryVal =
    typeof req.query.delegationId === 'string' ? req.query.delegationId : undefined;
  const cleaned = (rawHeader || queryVal || '').trim();
  return cleaned || undefined;
}

function extractCompanyIdHint(req: Request): string | undefined {
  const bodyCid =
    req.body && typeof (req.body as { companyId?: unknown }).companyId === 'string'
      ? (req.body as { companyId: string }).companyId.trim()
      : undefined;
  const queryCid =
    typeof req.query.companyId === 'string' ? req.query.companyId.trim() : undefined;
  return bodyCid || queryCid || undefined;
}

function isManagerOrAdmin(membership: ServerCallerMembership): boolean {
  return (
    membership.role === 'company_admin' ||
    membership.role === 'sales_manager'
  );
}

function buildRouterSharedDeps(options: EnterpriseRouterOptions) {
  const nowMs = options.nowMs ?? (() => Date.now());
  const alignment = validateFirebaseProjectAlignment({
    backendProjectId: options.projectId,
    clientProjectId: options.clientProjectId,
    enforceIntendedProject: options.enforceIntendedProject,
  });
  const projectId =
    options.projectId?.trim() ||
    alignment.backendProjectId ||
    resolveFirebaseProjectId();

  const delegationStore: PlatformDelegationStore =
    options.delegationStore ??
    (alignment.aligned && projectId
      ? new AdminSdkPlatformDelegationStore({
          projectId,
          databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
          nowMs,
          firestoreClient: options.firestoreClient,
        })
      : new InMemoryPlatformDelegationStore({ nowMs }));

  const sharedFirestoreClient =
    options.firestoreClient ??
    (delegationStore instanceof AdminSdkPlatformDelegationStore
      ? delegationStore.getFirestoreClientOrNull()
      : null) ??
    undefined;

  const getDb = (): AdminFirestoreLike => {
    if (sharedFirestoreClient) return sharedFirestoreClient;
    if (!projectId) {
      throw new Error(
        'DURABLE_PERSISTENCE_UNAVAILABLE: FIREBASE_PROJECT_ID is not configured.'
      );
    }
    try {
      return initializeAdminSdkAppAndFirestore({
        projectId,
        databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
      }).db;
    } catch (err) {
      if (isMissingAdcError(err)) {
        throw new Error(
          'DURABLE_PERSISTENCE_UNAVAILABLE: Admin SDK credentials (ADC) missing.'
        );
      }
      throw err;
    }
  };

  const rateLimiter: RateLimiter =
    options.rateLimiter ??
    (sharedFirestoreClient || projectId
      ? new FirestoreRateLimiter({
          projectId,
          databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
          nowMs,
          firestoreClient: sharedFirestoreClient,
        })
      : new InMemoryRateLimiter({ nowMs }));

  const defaultCompanyExistsFn =
    options.companyExistsFn ??
    (async (companyId: string) => {
      if (!projectId && !sharedFirestoreClient) return false;
      return checkCompanyExistsViaAdminSdk({
        projectId,
        databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
        companyId,
        firestoreClient: sharedFirestoreClient,
      });
    });

  const verifyCaller = async (req: Request): Promise<VerifiedCallerIdentity> => {
    if (options.verifyTokenFn) {
      return options.verifyTokenFn(req.headers.authorization);
    }
    return verifyFirebaseBearerToken(req.headers.authorization, {
      projectId,
      nowMs,
    });
  };

  const resolveCaller = async (params: {
    identity: VerifiedCallerIdentity;
    requestedCompanyId?: string;
    delegationId?: string;
  }): Promise<ServerCallerMembership> => {
    if (options.resolveMembershipFn) {
      return options.resolveMembershipFn(params);
    }
    return resolveCallerMembershipFromFirestore({
      projectId,
      identity: params.identity,
      requestedCompanyId: params.requestedCompanyId,
      delegationId: params.delegationId,
      delegationStore,
      companyExistsFn: defaultCompanyExistsFn,
      firestoreClient: sharedFirestoreClient,
    });
  };

  return {
    nowMs,
    projectId,
    getDb,
    rateLimiter,
    verifyCaller,
    resolveCaller,
  };
}

function handleRouteError(res: Response, err: unknown, fallback = 'Request failed.') {
  if (err instanceof GeminiUnavailableError) {
    res.status(err.code === 'GEMINI_NOT_CONFIGURED' ? 503 : 502).json({
      ok: false,
      code: err.code,
      error: err.message,
    });
    return;
  }
  const msg = err instanceof Error ? err.message : fallback;
  if (
    msg.startsWith('ADMIN_SDK_UNAVAILABLE:') ||
    msg.startsWith('DURABLE_PERSISTENCE_UNAVAILABLE:')
  ) {
    res.status(503).json({
      ok: false,
      code: 'DURABLE_PERSISTENCE_UNAVAILABLE',
      error: msg,
    });
    return;
  }
  if (
    msg.startsWith('MEETING_NOT_FOUND:') ||
    msg.startsWith('MESSAGE_NOT_FOUND:') ||
    msg.startsWith('ACTION_NOT_FOUND:') ||
    msg.startsWith('LEAD_NOT_FOUND:')
  ) {
    res.status(404).json({ ok: false, code: msg.split(':')[0], error: msg });
    return;
  }
  if (
    msg.startsWith('INVALID_') ||
    msg.startsWith('LEAD_REQUIRED:')
  ) {
    res.status(400).json({ ok: false, code: msg.split(':')[0], error: msg });
    return;
  }
  if (
    msg.startsWith('TENANT_ISOLATION_VIOLATION:') ||
    msg.startsWith('DELEGATION_') ||
    msg.startsWith('NOT_PLATFORM_OWNER:') ||
    msg.includes('Cross-company') ||
    msg.includes('does not belong to') ||
    msg.includes('not a member') ||
    msg.includes('membership')
  ) {
    const code = msg.includes('Cross-company')
      ? 'TENANT_ISOLATION_VIOLATION'
      : msg.includes(':')
        ? msg.split(':')[0]
        : 'PERMISSION_DENIED';
    res.status(403).json({ ok: false, code, error: msg });
    return;
  }
  res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', error: msg });
}

export function createGmailIntegrationRouter(options: EnterpriseRouterOptions = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '128kb' }));
  const deps = buildRouterSharedDeps(options);
  const maxPerMin = options.rateLimitMaxPerMinute ?? 60;

  const authenticateManager = async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await deps.verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return null;
    }

    const decision = await deps.rateLimiter.checkAndConsume({
      scope: 'platform_api',
      action: 'gmail_integration',
      uid: identity.uid,
      maxRequests: maxPerMin,
      failClosed: true,
    });
    if (decision.unavailable) {
      res.status(503).json({
        ok: false,
        code: 'RATE_LIMITER_UNAVAILABLE',
        error: decision.error || 'Rate limiter unavailable.',
      });
      return null;
    }
    if (!decision.allowed) {
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Rate limit exceeded.',
      });
      return null;
    }

    let membership: ServerCallerMembership;
    try {
      membership = await deps.resolveCaller({
        identity,
        requestedCompanyId: extractCompanyIdHint(req),
        delegationId: extractDelegationId(req),
      });
    } catch (err) {
      handleRouteError(res, err, 'Authorization failed.');
      return null;
    }

    if (!membership.companyId) {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error: 'Verified company membership is required.',
      });
      return null;
    }
    if (!isManagerOrAdmin(membership)) {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error:
          'Only Company Admins and Sales Managers may access company Gmail integration.',
      });
      return null;
    }

    return { identity, membership };
  };

  router.get('/status', async (req: Request, res: Response) => {
    const auth = await authenticateManager(req, res);
    if (!auth) return;
    try {
      const db = deps.getDb();
      const status = await getCompanyGmailStatus({
        db,
        companyId: auth.membership.companyId,
        appUrlOverride: options.appUrl,
        isProduction: options.isProduction,
        oauthConfigOverride: options.gmailOAuthConfigOverride,
      });
      res.json({ ok: true, status });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/oauth/url', async (req: Request, res: Response) => {
    const auth = await authenticateManager(req, res);
    if (!auth) return;

    const resolved = resolveGmailOAuthConfig(options.gmailOAuthConfigOverride, {
      appUrlOverride: options.appUrl,
      isProduction: options.isProduction,
    });
    const redirectUri = resolved.redirectUri;
    if (!resolved.configured || !resolved.config || !redirectUri) {
      res.status(400).json({
        ok: false,
        code: 'GMAIL_OAUTH_NOT_CONFIGURED',
        error: `Gmail OAuth requires ${resolved.missingEnvVars.join(', ')} configured on the server.`,
        missingEnvVars: resolved.missingEnvVars,
        redirectUri,
      });
      return;
    }

    const { state, nonce } = createGmailOAuthState({
      companyId: auth.membership.companyId,
      uid: auth.membership.uid,
      fullName: auth.membership.fullName,
      actorRole: auth.membership.role,
      nowMs: deps.nowMs(),
    });

    res.cookie(GMAIL_OAUTH_STATE_COOKIE, nonce, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      maxAge: 10 * 60 * 1000,
      path: '/',
    });

    const url = buildGmailAuthorizationUrl({
      clientId: resolved.config.clientId,
      redirectUri,
      state,
    });

    res.json({ ok: true, url, redirectUri });
  });

  const handleOAuthCallback = async (req: Request, res: Response) => {
    const incomingState =
      typeof req.query.state === 'string' ? req.query.state : undefined;

    res.clearCookie(GMAIL_OAUTH_STATE_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
    });

    const errorParam =
      typeof req.query.error === 'string' ? req.query.error : undefined;
    if (errorParam) {
      invalidateGmailOAuthState(incomingState);
      res
        .status(400)
        .type('html')
        .send(
          renderGmailOAuthCallbackHtml(
            false,
            `Google denied access: ${sanitizeOAuthErrorMessage(errorParam)}`
          )
        );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const cookieNonce = cookies[GMAIL_OAUTH_STATE_COOKIE];

    const pending = consumeGmailOAuthState({
      incomingState,
      cookieNonce,
      nowMs: deps.nowMs(),
    });

    if (!pending) {
      res
        .status(400)
        .type('html')
        .send(
          renderGmailOAuthCallbackHtml(
            false,
            'Invalid or expired OAuth state or missing browser session cookie.'
          )
        );
      return;
    }

    if (!code) {
      res
        .status(400)
        .type('html')
        .send(renderGmailOAuthCallbackHtml(false, 'Missing Google authorization code.'));
      return;
    }

    try {
      const db = deps.getDb();
      const result = await completeGmailOAuthCallback({
        db,
        companyId: pending.companyId,
        actorUid: pending.uid,
        actorName: pending.fullName,
        code,
        appUrlOverride: options.appUrl,
        isProduction: options.isProduction,
        oauthConfigOverride: options.gmailOAuthConfigOverride,
        fetchFn: options.fetchFn,
        nowMs: deps.nowMs,
      });

      await appendEnterpriseAuditEntry({
        db,
        companyId: pending.companyId,
        actorUid: pending.uid,
        actorName: pending.fullName,
        actorRole: pending.actorRole,
        category: 'gmail',
        action: 'gmail_connected',
        details: `Connected company Gmail sender (${result.connectedEmail}).`,
        nowMs: deps.nowMs,
      });

      res.status(200).type('html').send(renderGmailOAuthCallbackHtml(true));
    } catch (err) {
      const msg = sanitizeOAuthErrorMessage(
        err instanceof Error ? err.message : 'Unable to complete Gmail OAuth connection.'
      );
      res.status(500).type('html').send(renderGmailOAuthCallbackHtml(false, msg));
    }
  };

  router.get('/oauth/callback.js', (_req: Request, res: Response) => {
    res
      .status(200)
      .type('application/javascript')
      .send(`(function () {
  var root = document.getElementById('oauth-callback-root');
  var raw = root ? root.getAttribute('data-payload') : '';
  var msg = { type: 'GMAIL_OAUTH_ERROR', error: 'Authorization payload missing.' };
  try {
    if (raw) {
      var b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
      msg = JSON.parse(atob(b64));
    }
  } catch (e) {}
  if (window.opener) {
    window.opener.postMessage(msg, window.location.origin);
    window.close();
  } else {
    window.location.href = '/';
  }
})();`);
  });

  router.get('/oauth/callback', handleOAuthCallback);
  router.get('/oauth/callback/', handleOAuthCallback);

  router.post('/disconnect', async (req: Request, res: Response) => {
    const auth = await authenticateManager(req, res);
    if (!auth) return;
    try {
      const db = deps.getDb();
      await disconnectCompanyGmail({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        nowMs: deps.nowMs,
      });
      await appendEnterpriseAuditEntry({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        category: 'gmail',
        action: 'gmail_disconnected',
        details: 'Disconnected company Gmail integration and cleared encrypted tokens.',
        nowMs: deps.nowMs,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/queue', async (req: Request, res: Response) => {
    const auth = await authenticateManager(req, res);
    if (!auth) return;
    try {
      const db = deps.getDb();
      const queue = await listCompanyEmailQueue({
        db,
        companyId: auth.membership.companyId,
      });
      res.json({ ok: true, queue });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/queue/:queueId/retry', async (req: Request, res: Response) => {
    const auth = await authenticateManager(req, res);
    if (!auth) return;
    try {
      const db = deps.getDb();
      const safeQueueId = assertValidFirestoreId(String(req.params.queueId ?? ''), 'queueId');
      const queueSnap = await db
        .doc(`companies/${auth.membership.companyId}/emailQueue/${safeQueueId}`)
        .get();
      if (!queueSnap.exists) {
        res.status(404).json({ ok: false, code: 'QUEUE_ITEM_NOT_FOUND', error: 'Queue entry not found.' });
        return;
      }
      const qItem = queueSnap.data() ?? {};
      const meetingId = assertValidFirestoreId(String(qItem.meetingId ?? ''), 'meetingId');
      const mtgSnap = await db
        .doc(`companies/${auth.membership.companyId}/meetings/${meetingId}`)
        .get();
      if (!mtgSnap.exists) {
        res.status(404).json({ ok: false, code: 'MEETING_NOT_FOUND', error: 'Meeting record not found.' });
        return;
      }
      const meeting = mtgSnap.data() as unknown as MeetingRecord;
      const retried = await enqueueAndSendMeetingEmail({
        db,
        companyId: auth.membership.companyId,
        meeting,
        eventType: (qItem.eventType as 'invite' | 'update' | 'cancel' | 'reminder') ?? 'invite',
        actorUid: auth.membership.uid,
        oauthConfigOverride: options.gmailOAuthConfigOverride,
        fetchFn: options.fetchFn,
        nowMs: deps.nowMs,
      });
      await db
        .doc(`companies/${auth.membership.companyId}/meetings/${meetingId}`)
        .set(
          {
            emailDeliveryStatus: retried.status === 'sending' ? 'queued' : retried.status,
            lastEmailError: retried.lastError || '',
            updatedAt: new Date(deps.nowMs()).toISOString(),
          },
          { merge: true }
        );
      res.json({ ok: true, emailQueue: retried });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  return router;
}

export function createEnterpriseApiRouter(options: EnterpriseRouterOptions = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '256kb' }));
  const deps = buildRouterSharedDeps(options);

  const maxStandardPerMin = options.rateLimitMaxPerMinute ?? 80;
  const maxAiPerMin = options.aiRateLimitPerMinute ?? 30;

  const authenticateCaller = async (
    req: Request,
    res: Response,
    opts: { requireManagerOrAdmin: boolean; rateAction: string; maxRate?: number }
  ) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await deps.verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return null;
    }

    const decision = await deps.rateLimiter.checkAndConsume({
      scope: 'platform_api',
      action: opts.rateAction,
      uid: identity.uid,
      maxRequests: opts.maxRate ?? maxStandardPerMin,
      failClosed: true,
    });
    res.setHeader('X-RateLimit-Limit', String(decision.limit));
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
    if (decision.unavailable) {
      res.status(503).json({
        ok: false,
        code: 'RATE_LIMITER_UNAVAILABLE',
        error: decision.error || 'Rate limiter unavailable.',
      });
      return null;
    }
    if (!decision.allowed) {
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Too many requests; retry shortly.',
      });
      return null;
    }

    let membership: ServerCallerMembership;
    try {
      membership = await deps.resolveCaller({
        identity,
        requestedCompanyId: extractCompanyIdHint(req),
        delegationId: extractDelegationId(req),
      });
    } catch (err) {
      handleRouteError(res, err, 'Authorization failed.');
      return null;
    }

    if (!membership.companyId) {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error: 'Verified company membership is required.',
      });
      return null;
    }

    if (opts.requireManagerOrAdmin && !isManagerOrAdmin(membership)) {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error:
          'This Enterprise AI & Management capability is restricted strictly to Company Admins and Sales Managers.',
      });
      return null;
    }

    return { identity, membership };
  };

  // =========================================================================
  // Workspace Enterprise Settings (timezone & alert preferences)
  // =========================================================================
  router.get('/settings', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_settings_read',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      res.json({ ok: true, config });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.put('/settings', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_settings_write',
    });
    if (!auth) return;
    if (auth.membership.role !== 'company_admin') {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error: 'Only Company Admins may modify workspace timezone and alert preferences.',
      });
      return;
    }
    try {
      const db = deps.getDb();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const config = await saveEnterpriseWorkspaceConfig({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
        alertPreferences:
          body.alertPreferences && typeof body.alertPreferences === 'object'
            ? (body.alertPreferences as Record<string, boolean>)
            : undefined,
        nowMs: deps.nowMs,
      });
      await appendEnterpriseAuditEntry({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        category: 'settings',
        action: 'enterprise_settings_updated',
        details: `Updated timezone=${config.timezone}.`,
        nowMs: deps.nowMs,
      });
      res.json({ ok: true, config });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // =========================================================================
  // Agent 1 — Meeting Coordinator
  // =========================================================================
  router.get('/meetings', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_meetings_read',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const [meetings, team, gmailStatus, config] = await Promise.all([
        listCompanyMeetings({ db, companyId: auth.membership.companyId }),
        listCompanyTeamForMeetings(db, auth.membership.companyId),
        getCompanyGmailStatus({
          db,
          companyId: auth.membership.companyId,
          appUrlOverride: options.appUrl,
          oauthConfigOverride: options.gmailOAuthConfigOverride,
        }),
        getEnterpriseWorkspaceConfig(db, auth.membership.companyId),
      ]);
      res.json({
        ok: true,
        meetings,
        teamMembers: team.map((m) => ({
          uid: m.uid,
          fullName: m.fullName,
          email: m.email,
          role: m.role,
          region: m.region,
        })),
        gmailStatus,
        timezone: config.timezone,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/meetings/parse', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_meetings_parse',
      maxRate: maxAiPerMin,
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_PROMPT',
          error: 'Natural language meeting description is required.',
        });
        return;
      }
      const db = deps.getDb();
      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      const draft = await parseNaturalLanguageMeeting({
        db,
        companyId: auth.membership.companyId,
        prompt,
        timezone:
          typeof body.timezone === 'string' && body.timezone.trim()
            ? body.timezone.trim()
            : config.timezone,
        actorUid: auth.membership.uid,
        nowMs: deps.nowMs,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
      });
      res.json({ ok: true, draft });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/meetings/check-conflicts', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_meetings_conflict_check',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const startAtIso = typeof body.startAtIso === 'string' ? body.startAtIso : '';
      if (!startAtIso || Number.isNaN(new Date(startAtIso).getTime())) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MEETING_TIME',
          error: 'Valid startAtIso timestamp is required.',
        });
        return;
      }
      const db = deps.getDb();
      const [existingMeetings, config] = await Promise.all([
        listCompanyMeetings({ db, companyId: auth.membership.companyId }),
        getEnterpriseWorkspaceConfig(db, auth.membership.companyId),
      ]);
      const conflictInfo = checkMeetingConflicts({
        existingMeetings,
        startAtIso,
        durationMinutes: Number(body.durationMinutes ?? 30),
        participantEmails: Array.isArray(body.participantEmails)
          ? (body.participantEmails as string[])
          : [],
        assignedEmployeeUid:
          typeof body.assignedEmployeeUid === 'string'
            ? body.assignedEmployeeUid
            : undefined,
        excludeMeetingId:
          typeof body.excludeMeetingId === 'string'
            ? body.excludeMeetingId
            : undefined,
        timezone:
          typeof body.timezone === 'string' && body.timezone.trim()
            ? body.timezone.trim()
            : config.timezone,
      });
      res.json({ ok: true, conflictInfo });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/meetings', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_meetings_write',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const assignedEmployeeUid =
        typeof body.assignedEmployeeUid === 'string'
          ? body.assignedEmployeeUid.trim()
          : '';
      if (!title || !assignedEmployeeUid) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MEETING_INPUT',
          error: 'Meeting title and assigned company employee are required.',
        });
        return;
      }
      const db = deps.getDb();
      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      const result = await createOrUpdateMeeting({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorEmail: auth.identity.email,
        input: {
          meetingId: typeof body.meetingId === 'string' ? body.meetingId : undefined,
          title,
          description:
            typeof body.description === 'string' ? body.description : undefined,
          meetingType: (body.meetingType as MeetingType) || 'discovery',
          startAtIso: String(body.startAtIso ?? ''),
          durationMinutes: Number(body.durationMinutes ?? 30),
          timezone:
            typeof body.timezone === 'string' && body.timezone.trim()
              ? body.timezone.trim()
              : config.timezone,
          locationOrLink:
            typeof body.locationOrLink === 'string' ? body.locationOrLink : undefined,
          leadId: typeof body.leadId === 'string' && body.leadId ? body.leadId : undefined,
          assignedEmployeeUid,
          participants: Array.isArray(body.participants)
            ? (body.participants as MeetingParticipant[])
            : undefined,
          sendEmailInvite: Boolean(body.sendEmailInvite),
          allowOverlapOverride: Boolean(body.allowOverlapOverride),
        },
        oauthConfigOverride: options.gmailOAuthConfigOverride,
        fetchFn: options.fetchFn,
        nowMs: deps.nowMs,
      });

      if (!result.blockedByConflict) {
        await appendEnterpriseAuditEntry({
          db,
          companyId: auth.membership.companyId,
          actorUid: auth.membership.uid,
          actorName: auth.membership.fullName,
          actorRole: auth.membership.role,
          category: 'meeting',
          action: body.meetingId ? 'meeting_updated' : 'meeting_scheduled',
          details: `Meeting "${result.meeting.title}" (${result.meeting.startAtIso}), emailStatus=${result.meeting.emailDeliveryStatus}`,
          targetId: result.meeting.id,
          nowMs: deps.nowMs,
        });
      }

      res.status(result.blockedByConflict ? 409 : 201).json({
        ok: !result.blockedByConflict,
        ...result,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/meetings/:meetingId/cancel', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_meetings_write',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const db = deps.getDb();
      const result = await cancelCompanyMeeting({
        db,
        companyId: auth.membership.companyId,
        meetingId: String(req.params.meetingId ?? ''),
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        sendCancelEmail: Boolean(body.sendCancelEmail),
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        oauthConfigOverride: options.gmailOAuthConfigOverride,
        fetchFn: options.fetchFn,
        nowMs: deps.nowMs,
      });
      await appendEnterpriseAuditEntry({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        category: 'meeting',
        action: 'meeting_cancelled',
        details: `Cancelled meeting "${result.meeting.title}".`,
        targetId: result.meeting.id,
        nowMs: deps.nowMs,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/meetings/:meetingId/outcome', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_meetings_write',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
      if (!summary) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_OUTCOME',
          error: 'Meeting outcome summary is required.',
        });
        return;
      }
      const db = deps.getDb();
      const result = await recordMeetingOutcomeAndFollowUp({
        db,
        companyId: auth.membership.companyId,
        meetingId: String(req.params.meetingId ?? ''),
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        attendance:
          (body.attendance as MeetingOutcome['attendance']) || 'attended',
        summary,
        keyDecisions: Array.isArray(body.keyDecisions)
          ? (body.keyDecisions as string[])
          : undefined,
        nextSteps: Array.isArray(body.nextSteps)
          ? (body.nextSteps as string[])
          : undefined,
        createFollowUpTask: Boolean(body.createFollowUpTask),
        followUpTitle:
          typeof body.followUpTitle === 'string' ? body.followUpTitle : undefined,
        followUpDueDate:
          typeof body.followUpDueDate === 'string' ? body.followUpDueDate : undefined,
        nowMs: deps.nowMs,
      });
      await appendEnterpriseAuditEntry({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        category: 'meeting',
        action: 'meeting_outcome_recorded',
        details: `Recorded "${result.meeting.outcome?.attendance}" outcome for "${result.meeting.title}".`,
        targetId: result.meeting.id,
        nowMs: deps.nowMs,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // =========================================================================
  // Agent 2 — Sales & Marketing Copilot & Unified AI Workspace Threads
  // =========================================================================
  router.get('/copilot/conversations', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_copilot_read',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const agentId =
        typeof req.query.agentId === 'string'
          ? (req.query.agentId as EnterpriseAgentId)
          : undefined;
      const conversations = await listCopilotConversations({
        db,
        companyId: auth.membership.companyId,
        agentId,
      });
      res.json({ ok: true, conversations });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get(
    '/copilot/conversations/:conversationId/messages',
    async (req: Request, res: Response) => {
      const auth = await authenticateCaller(req, res, {
        requireManagerOrAdmin: true,
        rateAction: 'enterprise_copilot_read',
      });
      if (!auth) return;
      try {
        const db = deps.getDb();
        const messages = await listConversationMessages({
          db,
          companyId: auth.membership.companyId,
          conversationId: String(req.params.conversationId ?? ''),
        });
        res.json({ ok: true, messages });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post('/copilot/chat', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_copilot_chat',
      maxRate: maxAiPerMin,
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MESSAGE',
          error: 'Chat message is required.',
        });
        return;
      }
      const agentId: EnterpriseAgentId =
        body.agentId === 'meeting_coordinator' || body.agentId === 'sales_intelligence'
          ? body.agentId
          : 'sales_marketing_copilot';

      const db = deps.getDb();
      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      const result = await sendEnterpriseCopilotTurn({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role as 'company_admin' | 'sales_manager',
        agentId,
        conversationId:
          typeof body.conversationId === 'string' && body.conversationId
            ? body.conversationId
            : undefined,
        message,
        timezone: config.timezone,
        nowMs: deps.nowMs,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
      });

      await appendEnterpriseAuditEntry({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        category: 'copilot',
        action: 'copilot_turn',
        details: `Agent=${agentId}, tools=${result.assistantMessage.toolsUsed?.join(',') || 'none'}`,
        targetId: result.conversation.id,
        nowMs: deps.nowMs,
      });

      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/copilot/confirm-action', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_copilot_confirm',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const db = deps.getDb();
      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      const result = await executeConfirmedCopilotAction({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorEmail: auth.identity.email,
        conversationId: String(body.conversationId ?? ''),
        messageId: String(body.messageId ?? ''),
        actionId: String(body.actionId ?? ''),
        timezone: config.timezone,
        nowMs: deps.nowMs,
      });

      await appendEnterpriseAuditEntry({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        category: 'copilot',
        action: 'copilot_action_confirmed',
        details: result.executionResult,
        targetId: result.createdId,
        nowMs: deps.nowMs,
      });

      res.json({ ...result, ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // =========================================================================
  // Agent 3 — Sales Intelligence, Daily Briefing, Smart Alerts & NL Query
  // =========================================================================
  router.get('/intelligence/report', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_intelligence_report',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const rawPeriod = String(req.query.period ?? '30d');
      const period: ReportingPeriodPreset =
        rawPeriod === 'today' ||
        rawPeriod === '7d' ||
        rawPeriod === '30d' ||
        rawPeriod === '90d' ||
        rawPeriod === 'custom'
          ? rawPeriod
          : '30d';

      const report = await generateEnterpriseIntelligenceReport({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorRole: auth.membership.role as 'company_admin' | 'sales_manager',
        period,
        customStartIso:
          typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        customEndIso:
          typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        nowMs: deps.nowMs,
      });
      res.json({ ok: true, report });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/briefings/daily', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_daily_briefing',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const briefing = await generateDailySalesBriefing({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorRole: auth.membership.role as 'company_admin' | 'sales_manager',
        nowMs: deps.nowMs,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
      });
      res.json({ ok: true, briefing });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/nl-query', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_nl_query',
      maxRate: maxAiPerMin,
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const queryText =
        typeof body.queryText === 'string' ? body.queryText.trim() : '';
      if (!queryText) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_QUERY',
          error: 'Natural language query text is required.',
        });
        return;
      }
      const db = deps.getDb();
      const result = await executeNlCrmQuery({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorRole: auth.membership.role as 'company_admin' | 'sales_manager',
        queryText,
        offset: typeof body.offset === 'number' ? body.offset : 0,
        limit: typeof body.limit === 'number' ? body.limit : 20,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
        nowMs: deps.nowMs,
      });
      res.json({ ok: true, result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Smart Alerts: readable by all verified tenant employees (sales_rep receives personal scoped alerts only)
  router.get('/alerts', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: false,
      rateAction: 'enterprise_alerts_read',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const alerts = await syncAndListSmartAlerts({
        db,
        companyId: auth.membership.companyId,
        viewerUid: auth.membership.uid,
        viewerRole: auth.membership.role,
        nowMs: deps.nowMs,
      });
      res.json({ ok: true, alerts });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/alerts/read', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: false,
      rateAction: 'enterprise_alerts_write',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const db = deps.getDb();
      const updated = await markSmartAlertsRead({
        db,
        companyId: auth.membership.companyId,
        viewerUid: auth.membership.uid,
        alertIds: Array.isArray(body.alertIds)
          ? (body.alertIds as string[])
          : undefined,
        markAll: Boolean(body.markAll),
      });
      res.json({ ok: true, updated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/audit', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_audit_read',
    });
    if (!auth) return;
    try {
      const db = deps.getDb();
      const entries = await listEnterpriseAuditEntries({
        db,
        companyId: auth.membership.companyId,
      });
      res.json({ ok: true, entries });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  return router;
}
