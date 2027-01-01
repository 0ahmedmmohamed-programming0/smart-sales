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
  isWrongBackendFirebaseProject,
  resolveCallerMembershipFromFirestore,
  resolveFirebaseProjectId,
  validateFirebaseProjectAlignment,
  verifyFirebaseBearerToken,
} from './agentGovernance.ts';
import type { ServerCallerMembership, VerifiedCallerIdentity } from './agentGovernance.ts';
import { AdminSdkPlatformDelegationStore } from './adminPlatformDelegation.ts';
import { checkCompanyExistsViaAdminSdk } from './adminPlatformDelegation.ts';
import { InMemoryPlatformDelegationStore } from './platformDelegation.ts';
import type {
  DelegatedOperation,
  DelegatedResourceCategory,
  PlatformDelegationStore,
} from './platformDelegation.ts';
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
  FirestorePendingOAuthStateStore,
  GMAIL_OAUTH_STATE_COOKIE,
  consumeGmailOAuthStateAsync,
  createGmailOAuthStateAsync,
  invalidateGmailOAuthStateAsync,
  renderGmailOAuthCallbackHtml,
  sanitizeOAuthErrorMessage,
  setGmailOAuthStateStore,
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
import { authorizeAgentAccess } from '../services/agents/agentAuthorization.ts';
import type { UnifiedAgentId } from '../services/agents/agentAuthorization.ts';
import { loadCompanyAgentPermissionPolicyFromFirestore } from './adminGovernancePersistence.ts';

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
    resourceCategory?: DelegatedResourceCategory;
    resourceId?: string;
    operation?: DelegatedOperation;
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
  if (membership.isSuperAdmin || membership.role === 'super_admin') {
    return Boolean(membership.delegated);
  }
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
  const enforceIntended =
    options.enforceIntendedProject ?? options.projectId === undefined;
  const wrongBackendProject = isWrongBackendFirebaseProject(
    alignment,
    enforceIntended
  );
  const projectId = wrongBackendProject
    ? ''
    : options.projectId?.trim() ||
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
    resourceCategory?: DelegatedResourceCategory;
    resourceId?: string;
    operation?: DelegatedOperation;
  }): Promise<ServerCallerMembership> => {
    if (options.resolveMembershipFn) {
      return options.resolveMembershipFn(params);
    }
    return resolveCallerMembershipFromFirestore({
      projectId,
      identity: params.identity,
      requestedCompanyId: params.requestedCompanyId,
      delegationId: params.delegationId,
      resourceCategory: params.resourceCategory,
      resourceId: params.resourceId,
      operation: params.operation,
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
    msg.startsWith('LEAD_NOT_FOUND:') ||
    msg.startsWith('CONVERSATION_NOT_FOUND:')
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
    msg.startsWith('PERMISSION_DENIED:') ||
    msg.startsWith('DELEGATION_') ||
    msg.startsWith('NOT_PLATFORM_OWNER:') ||
    msg.includes('Cross-company') ||
    msg.includes('does not belong to') ||
    msg.includes('not a member') ||
    msg.includes('not an active member') ||
    msg.includes('membership') ||
    msg.toLowerCase().includes('permission denied')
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

function handleMembershipError(res: Response, err: unknown) {
  const msg = err instanceof Error ? err.message : 'Authorization failed.';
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
  const codeMatch = msg.match(
    /^(TENANT_ISOLATION_VIOLATION|PERMISSION_DENIED|DELEGATION_[A-Z_]+|TENANT_NOT_FOUND|NOT_PLATFORM_OWNER):/
  );
  const code = msg.includes('Cross-company')
    ? 'TENANT_ISOLATION_VIOLATION'
    : codeMatch?.[1] || 'PERMISSION_DENIED';
  res.status(403).json({ ok: false, code, error: msg });
}

export function createGmailIntegrationRouter(options: EnterpriseRouterOptions = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '128kb' }));
  const deps = buildRouterSharedDeps(options);
  const maxPerMin = options.rateLimitMaxPerMinute ?? 60;

  // Pending Gmail OAuth states are shared, not process-local: the callback can
  // land on a different instance or a freshly started container than the one
  // that issued the state. Firestore is the durable store; the in-memory map is
  // only a fallback for local development without Admin SDK credentials.
  try {
    setGmailOAuthStateStore(new FirestorePendingOAuthStateStore(deps.getDb()));
  } catch {
    setGmailOAuthStateStore(null);
  }

  const authenticateManager = async (
    req: Request,
    res: Response,
    opts: { operation: DelegatedOperation; resourceId?: string } = { operation: 'read' }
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
      action: 'gmail_integration',
      uid: identity.uid,
      maxRequests: maxPerMin,
      failClosed: true,
    });
    if (decision.unavailable && !decision.allowed) {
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
        resourceCategory: 'workspace_settings',
        resourceId: opts.resourceId,
        operation: opts.operation,
      });
    } catch (err) {
      handleMembershipError(res, err);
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
    const auth = await authenticateManager(req, res, { operation: 'read' });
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
    const auth = await authenticateManager(req, res, { operation: 'write' });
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

    const { state, nonce } = await createGmailOAuthStateAsync({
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
      await invalidateGmailOAuthStateAsync(incomingState);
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

    const pending = await consumeGmailOAuthStateAsync({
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
    const auth = await authenticateManager(req, res, { operation: 'write' });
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
    const auth = await authenticateManager(req, res, { operation: 'read' });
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
    const auth = await authenticateManager(req, res, {
      operation: 'write',
      resourceId: String(req.params.queueId ?? '').trim() || undefined,
    });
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
    opts: {
      requireManagerOrAdmin: boolean;
      rateAction: string;
      maxRate?: number;
      resourceCategory: DelegatedResourceCategory;
      resourceId?: string;
      operation: DelegatedOperation;
    }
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
    if (decision.unavailable && !decision.allowed) {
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
        resourceCategory: opts.resourceCategory,
        resourceId: opts.resourceId,
        operation: opts.operation,
      });
    } catch (err) {
      handleMembershipError(res, err);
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

    if ((membership.isSuperAdmin || membership.role === 'super_admin') && !membership.delegated) {
      res.status(403).json({
        ok: false,
        code: 'DELEGATION_REQUIRED',
        error:
          'Platform Owner requires an active, company-scoped delegation grant to access tenant endpoints.',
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

  const authorizeEnterpriseAgent = async (
    req: Request,
    res: Response,
    opts: {
      agentId: UnifiedAgentId;
      resourceCategory: DelegatedResourceCategory;
      resourceId?: string;
      operation: 'read' | 'write';
      rateAction: string;
      maxRate?: number;
    }
  ) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: false,
      rateAction: opts.rateAction,
      maxRate: opts.maxRate,
      resourceCategory: opts.resourceCategory,
      resourceId: opts.resourceId,
      operation: opts.operation,
    });
    if (!auth) return null;

    let db: AdminFirestoreLike;
    try {
      db = deps.getDb();
    } catch (err) {
      handleRouteError(res, err, 'Database unavailable.');
      return null;
    }

    try {
      const policy = await loadCompanyAgentPermissionPolicyFromFirestore(
        db,
        auth.membership.companyId,
        new Date(deps.nowMs()).toISOString()
      );
      const decision = authorizeAgentAccess({
        companyId: auth.membership.companyId,
        role: auth.membership.role,
        uid: auth.membership.uid,
        agentId: opts.agentId,
        isSuperAdmin: auth.membership.isSuperAdmin,
        delegated: Boolean(auth.membership.delegated),
        policy,
      });
      if (!decision.allowed) {
        try {
          await appendEnterpriseAuditEntry({
            db,
            companyId: auth.membership.companyId,
            actorUid: auth.membership.uid,
            actorName: auth.membership.fullName,
            actorRole: auth.membership.role,
            category: 'settings',
            action: 'permission_denied',
            details: `Blocked ${auth.membership.role} access to "${opts.agentId}": ${decision.reason}`,
            nowMs: deps.nowMs,
          });
        } catch {
          // Non-fatal
        }
        res.status(403).json({
          ok: false,
          code: decision.code || 'PERMISSION_DENIED',
          error: decision.reason,
        });
        return null;
      }
      return { ...auth, db, policy };
    } catch (err) {
      handleRouteError(res, err, 'Failed to verify agent permissions.');
      return null;
    }
  };

  // =========================================================================
  // Workspace Enterprise Settings (timezone & alert preferences)
  // =========================================================================
  router.get('/settings', async (req: Request, res: Response) => {
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: true,
      rateAction: 'enterprise_settings_read',
      resourceCategory: 'workspace_settings',
      operation: 'read',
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
      resourceCategory: 'workspace_settings',
      operation: 'write',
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'meeting_coordinator',
      resourceCategory: 'crm_follow_ups',
      operation: 'read',
      rateAction: 'enterprise_meetings_read',
    });
    if (!auth) return;
    try {
      const db = auth.db;
      const isRep = auth.membership.role === 'sales_rep';
      const [meetings, team, gmailStatus, config] = await Promise.all([
        listCompanyMeetings({ db, companyId: auth.membership.companyId }),
        listCompanyTeamForMeetings(db, auth.membership.companyId),
        isRep
          ? Promise.resolve({
              connected: false,
              configured: false,
              provider: 'google_gmail' as const,
            })
          : getCompanyGmailStatus({
              db,
              companyId: auth.membership.companyId,
              appUrlOverride: options.appUrl,
              oauthConfigOverride: options.gmailOAuthConfigOverride,
            }),
        getEnterpriseWorkspaceConfig(db, auth.membership.companyId),
      ]);
      const visibleMeetings = isRep
        ? meetings.filter((m) => m.assignedEmployeeUid === auth.membership.uid)
        : meetings;
      const visibleTeam = isRep
        ? team.filter((m) => m.uid === auth.membership.uid)
        : team;
      res.json({
        ok: true,
        meetings: visibleMeetings,
        teamMembers: visibleTeam.map((m) => ({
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'meeting_coordinator',
      resourceCategory: 'ai_synthesis',
      operation: 'write',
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
      const db = auth.db;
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
        actorRole: auth.membership.role,
        nowMs: deps.nowMs,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
      });
      if (auth.membership.role === 'sales_rep') {
        draft.matchedEmployeeUid = auth.membership.uid;
        draft.matchedEmployeeName = auth.membership.fullName;
      }
      res.json({ ok: true, draft });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/meetings/check-conflicts', async (req: Request, res: Response) => {
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'meeting_coordinator',
      resourceCategory: 'crm_follow_ups',
      operation: 'read',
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
      const db = auth.db;
      const isRep = auth.membership.role === 'sales_rep';
      const [existingMeetings, config] = await Promise.all([
        listCompanyMeetings({ db, companyId: auth.membership.companyId }),
        getEnterpriseWorkspaceConfig(db, auth.membership.companyId),
      ]);
      const scopedMeetings = isRep
        ? existingMeetings.filter((m) => m.assignedEmployeeUid === auth.membership.uid)
        : existingMeetings;
      const conflictInfo = checkMeetingConflicts({
        existingMeetings: scopedMeetings,
        startAtIso,
        durationMinutes: Number(body.durationMinutes ?? 30),
        participantEmails: Array.isArray(body.participantEmails)
          ? (body.participantEmails as string[])
          : [],
        assignedEmployeeUid: isRep
          ? auth.membership.uid
          : typeof body.assignedEmployeeUid === 'string'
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'meeting_coordinator',
      resourceCategory: 'crm_follow_ups',
      operation: 'write',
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
      const db = auth.db;
      const leadId =
        typeof body.leadId === 'string' && body.leadId ? body.leadId.trim() : undefined;

      if (auth.membership.role === 'sales_rep') {
        if (assignedEmployeeUid !== auth.membership.uid) {
          res.status(403).json({
            ok: false,
            code: 'PERMISSION_DENIED',
            error: 'Sales representatives may only schedule meetings assigned to themselves.',
          });
          return;
        }
        if (Boolean(body.sendEmailInvite)) {
          res.status(403).json({
            ok: false,
            code: 'PERMISSION_DENIED',
            error: 'Sales representatives cannot send company-wide Gmail meeting invitations.',
          });
          return;
        }
        if (typeof body.meetingId === 'string' && body.meetingId.trim()) {
          const safeMeetingId = assertValidFirestoreId(body.meetingId.trim(), 'meetingId');
          const mtgSnap = await db
            .doc(`companies/${auth.membership.companyId}/meetings/${safeMeetingId}`)
            .get();
          if (
            mtgSnap.exists &&
            String((mtgSnap.data() ?? {}).assignedEmployeeUid ?? '') !== auth.membership.uid
          ) {
            res.status(403).json({
              ok: false,
              code: 'PERMISSION_DENIED',
              error: 'Sales representatives may only modify their own meetings.',
            });
            return;
          }
        }
        if (leadId) {
          const safeLeadId = assertValidFirestoreId(leadId, 'leadId');
          const leadSnap = await db
            .doc(`companies/${auth.membership.companyId}/leads/${safeLeadId}`)
            .get();
          if (!leadSnap.exists) {
            res.status(404).json({
              ok: false,
              code: 'LEAD_NOT_FOUND',
              error: 'Lead record was not found.',
            });
            return;
          }
          const leadData = leadSnap.data() ?? {};
          if (
            String(leadData.assignedTo ?? '') !== auth.membership.uid &&
            String(leadData.createdBy ?? '') !== auth.membership.uid
          ) {
            res.status(403).json({
              ok: false,
              code: 'TENANT_ISOLATION_VIOLATION',
              error: 'Sales representatives may only schedule meetings for their own leads.',
            });
            return;
          }
        }
      }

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
          leadId,
          assignedEmployeeUid,
          participants: Array.isArray(body.participants)
            ? (body.participants as MeetingParticipant[])
            : undefined,
          sendEmailInvite:
            auth.membership.role === 'sales_rep' ? false : Boolean(body.sendEmailInvite),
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'meeting_coordinator',
      resourceCategory: 'crm_follow_ups',
      resourceId: String(req.params.meetingId ?? '').trim() || undefined,
      operation: 'write',
      rateAction: 'enterprise_meetings_write',
    });
    if (!auth) return;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const db = auth.db;
      const safeMeetingId = assertValidFirestoreId(String(req.params.meetingId ?? ''), 'meetingId');
      if (auth.membership.role === 'sales_rep') {
        if (Boolean(body.sendCancelEmail)) {
          res.status(403).json({
            ok: false,
            code: 'PERMISSION_DENIED',
            error: 'Sales representatives cannot send company Gmail cancellation notices.',
          });
          return;
        }
        const mtgSnap = await db
          .doc(`companies/${auth.membership.companyId}/meetings/${safeMeetingId}`)
          .get();
        if (!mtgSnap.exists) {
          res.status(404).json({
            ok: false,
            code: 'MEETING_NOT_FOUND',
            error: 'Meeting record not found.',
          });
          return;
        }
        if (String((mtgSnap.data() ?? {}).assignedEmployeeUid ?? '') !== auth.membership.uid) {
          res.status(403).json({
            ok: false,
            code: 'PERMISSION_DENIED',
            error: 'Sales representatives may only cancel their own meetings.',
          });
          return;
        }
      }
      const result = await cancelCompanyMeeting({
        db,
        companyId: auth.membership.companyId,
        meetingId: safeMeetingId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        sendCancelEmail:
          auth.membership.role === 'sales_rep' ? false : Boolean(body.sendCancelEmail),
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'meeting_coordinator',
      resourceCategory: 'crm_follow_ups',
      resourceId: String(req.params.meetingId ?? '').trim() || undefined,
      operation: 'write',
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
      const db = auth.db;
      const safeMeetingId = assertValidFirestoreId(String(req.params.meetingId ?? ''), 'meetingId');
      if (auth.membership.role === 'sales_rep') {
        const mtgSnap = await db
          .doc(`companies/${auth.membership.companyId}/meetings/${safeMeetingId}`)
          .get();
        if (!mtgSnap.exists) {
          res.status(404).json({
            ok: false,
            code: 'MEETING_NOT_FOUND',
            error: 'Meeting record not found.',
          });
          return;
        }
        if (String((mtgSnap.data() ?? {}).assignedEmployeeUid ?? '') !== auth.membership.uid) {
          res.status(403).json({
            ok: false,
            code: 'PERMISSION_DENIED',
            error: 'Sales representatives may only record outcomes for their own meetings.',
          });
          return;
        }
      }
      const result = await recordMeetingOutcomeAndFollowUp({
        db,
        companyId: auth.membership.companyId,
        meetingId: safeMeetingId,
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
  const parseEnterpriseAgentId = (
    raw: unknown,
    fallback: EnterpriseAgentId | null = 'sales_marketing_copilot'
  ): EnterpriseAgentId | null => {
    if (raw === undefined || raw === null || raw === '') {
      return fallback;
    }
    if (
      raw === 'sales_marketing_copilot' ||
      raw === 'meeting_coordinator' ||
      raw === 'follow_up'
    ) {
      return raw;
    }
    return null;
  };

  router.get('/copilot/conversations', async (req: Request, res: Response) => {
    const requestedAgentId = parseEnterpriseAgentId(
      req.query.agentId,
      'sales_marketing_copilot'
    );
    if (!requestedAgentId) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_AGENT',
        error: 'Unknown or unsupported AI agent identifier.',
      });
      return;
    }
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: requestedAgentId,
      resourceCategory: 'ai_synthesis',
      operation: 'read',
      rateAction: 'enterprise_copilot_read',
    });
    if (!auth) return;
    try {
      const db = auth.db;
      const agentId =
        typeof req.query.agentId === 'string' && req.query.agentId
          ? requestedAgentId
          : undefined;
      const conversations = await listCopilotConversations({
        db,
        companyId: auth.membership.companyId,
        agentId,
        viewerUid: auth.membership.uid,
        viewerRole: auth.membership.role,
      });
      res.json({ ok: true, conversations });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get(
    '/copilot/conversations/:conversationId/messages',
    async (req: Request, res: Response) => {
      const rawConvId = String(req.params.conversationId ?? '').trim();
      const auth = await authenticateCaller(req, res, {
        requireManagerOrAdmin: false,
        rateAction: 'enterprise_copilot_read',
        resourceCategory: 'ai_synthesis',
        resourceId: rawConvId || undefined,
        operation: 'read',
      });
      if (!auth) return;
      try {
        const db = deps.getDb();
        const safeConvId = assertValidFirestoreId(rawConvId, 'conversationId');
        const convSnap = await db
          .doc(`companies/${auth.membership.companyId}/aiConversations/${safeConvId}`)
          .get();
        if (!convSnap.exists) {
          res.status(404).json({
            ok: false,
            code: 'CONVERSATION_NOT_FOUND',
            error: 'AI conversation was not found in this company workspace.',
          });
          return;
        }
        const rawAgentId = String((convSnap.data() ?? {}).agentId ?? '');
        const targetAgentId = parseEnterpriseAgentId(rawAgentId, null);
        if (!targetAgentId) {
          res.status(403).json({
            ok: false,
            code: 'PERMISSION_DENIED',
            error: 'Conversation agent metadata is missing or invalid; access failed closed.',
          });
          return;
        }

        const policy = await loadCompanyAgentPermissionPolicyFromFirestore(
          db,
          auth.membership.companyId,
          new Date(deps.nowMs()).toISOString()
        );
        const decision = authorizeAgentAccess({
          companyId: auth.membership.companyId,
          role: auth.membership.role,
          uid: auth.membership.uid,
          agentId: targetAgentId,
          isSuperAdmin: auth.membership.isSuperAdmin,
          delegated: Boolean(auth.membership.delegated),
          policy,
        });
        if (!decision.allowed) {
          res.status(403).json({
            ok: false,
            code: decision.code || 'PERMISSION_DENIED',
            error: decision.reason,
          });
          return;
        }

        const messages = await listConversationMessages({
          db,
          companyId: auth.membership.companyId,
          conversationId: safeConvId,
          viewerUid: auth.membership.uid,
          viewerRole: auth.membership.role,
        });
        res.json({ ok: true, messages });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post('/copilot/chat', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const agentId = parseEnterpriseAgentId(body.agentId, 'sales_marketing_copilot');
    if (!agentId) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_AGENT',
        error: 'Unknown or unsupported AI agent identifier.',
      });
      return;
    }

    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId,
      resourceCategory: 'ai_synthesis',
      resourceId:
        typeof body.conversationId === 'string' && body.conversationId.trim()
          ? body.conversationId.trim()
          : undefined,
      operation: 'write',
      rateAction: 'enterprise_copilot_chat',
      maxRate: maxAiPerMin,
    });
    if (!auth) return;

    // Follow-up and meeting organization act on the whole team's workload.
    if (
      (agentId === 'follow_up' || agentId === 'meeting_coordinator') &&
      auth.membership.role !== 'company_admin' &&
      auth.membership.role !== 'sales_manager'
    ) {
      res.status(403).json({
        ok: false,
        code: 'AGENT_NOT_PERMITTED',
        error: 'This agent is available to company admins and sales managers only.',
      });
      return;
    }

    try {
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_MESSAGE',
          error: 'Chat message is required.',
        });
        return;
      }

      const db = auth.db;
      const meetingDecision =
        agentId === 'meeting_coordinator'
          ? { allowed: true }
          : authorizeAgentAccess({
              companyId: auth.membership.companyId,
              role: auth.membership.role,
              uid: auth.membership.uid,
              agentId: 'meeting_coordinator',
              isSuperAdmin: auth.membership.isSuperAdmin,
              delegated: Boolean(auth.membership.delegated),
              policy: auth.policy,
            });
      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      const result = await sendEnterpriseCopilotTurn({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorRole: auth.membership.role,
        agentId,
        conversationId:
          typeof body.conversationId === 'string' && body.conversationId
            ? body.conversationId
            : undefined,
        message,
        timezone: config.timezone,
        allowScheduleMeeting: meetingDecision.allowed,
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
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawConvId = String(body.conversationId ?? '').trim();
    const rawMsgId = String(body.messageId ?? '').trim();
    const rawActionId = String(body.actionId ?? '').trim();
    const auth = await authenticateCaller(req, res, {
      requireManagerOrAdmin: false,
      rateAction: 'enterprise_copilot_confirm',
      resourceCategory: 'ai_synthesis',
      resourceId: rawConvId || undefined,
      operation: 'write',
    });
    if (!auth) return;
    if (!rawConvId || !rawMsgId || !rawActionId) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_ACTION_INPUT',
        error: 'conversationId, messageId, and actionId are required.',
      });
      return;
    }
    try {
      const db = deps.getDb();
      const safeConvId = assertValidFirestoreId(rawConvId, 'conversationId');
      const safeMsgId = assertValidFirestoreId(rawMsgId, 'messageId');
      const convSnap = await db
        .doc(`companies/${auth.membership.companyId}/aiConversations/${safeConvId}`)
        .get();
      if (!convSnap.exists) {
        res.status(404).json({
          ok: false,
          code: 'CONVERSATION_NOT_FOUND',
          error: 'AI conversation was not found in this company workspace.',
        });
        return;
      }
      const targetAgentId = parseEnterpriseAgentId(
        (convSnap.data() ?? {}).agentId,
        null
      );
      if (!targetAgentId) {
        res.status(403).json({
          ok: false,
          code: 'PERMISSION_DENIED',
          error: 'Conversation agent metadata is missing or invalid; access failed closed.',
        });
        return;
      }

      const policy = await loadCompanyAgentPermissionPolicyFromFirestore(
        db,
        auth.membership.companyId,
        new Date(deps.nowMs()).toISOString()
      );
      const decision = authorizeAgentAccess({
        companyId: auth.membership.companyId,
        role: auth.membership.role,
        uid: auth.membership.uid,
        agentId: targetAgentId,
        isSuperAdmin: auth.membership.isSuperAdmin,
        delegated: Boolean(auth.membership.delegated),
        policy,
      });
      if (!decision.allowed) {
        res.status(403).json({
          ok: false,
          code: decision.code || 'PERMISSION_DENIED',
          error: decision.reason,
        });
        return;
      }

      const msgSnap = await db
        .doc(`companies/${auth.membership.companyId}/aiConversations/${safeConvId}/messages/${safeMsgId}`)
        .get();
      if (!msgSnap.exists) {
        res.status(404).json({
          ok: false,
          code: 'MESSAGE_NOT_FOUND',
          error: 'Copilot message was not found.',
        });
        return;
      }
      const proposedList = Array.isArray((msgSnap.data() ?? {}).proposedActions)
        ? ((msgSnap.data() ?? {}).proposedActions as Array<{ id?: string; kind?: string }>)
        : [];
      const targetAction = proposedList.find((a) => a.id === rawActionId);
      if (!targetAction) {
        res.status(404).json({
          ok: false,
          code: 'ACTION_NOT_FOUND',
          error: 'Proposed action was not found.',
        });
        return;
      }

      const meetingDecision =
        targetAgentId === 'meeting_coordinator'
          ? { allowed: true }
          : authorizeAgentAccess({
              companyId: auth.membership.companyId,
              role: auth.membership.role,
              uid: auth.membership.uid,
              agentId: 'meeting_coordinator',
              isSuperAdmin: auth.membership.isSuperAdmin,
              delegated: Boolean(auth.membership.delegated),
              policy,
            });
      if (targetAction.kind === 'schedule_meeting' && !meetingDecision.allowed) {
        try {
          await appendEnterpriseAuditEntry({
            db,
            companyId: auth.membership.companyId,
            actorUid: auth.membership.uid,
            actorName: auth.membership.fullName,
            actorRole: auth.membership.role,
            category: 'copilot',
            action: 'permission_denied',
            details: `Blocked ${auth.membership.role} Copilot confirm-action schedule_meeting without Meeting Coordinator grant.`,
            targetId: rawActionId,
            nowMs: deps.nowMs,
          });
        } catch {
          // Non-fatal
        }
        res.status(403).json({
          ok: false,
          code: 'PERMISSION_DENIED',
          error:
            'Scheduling meetings via Copilot confirmation requires explicit Meeting Coordinator agent permission.',
        });
        return;
      }

      const config = await getEnterpriseWorkspaceConfig(db, auth.membership.companyId);
      const result = await executeConfirmedCopilotAction({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorName: auth.membership.fullName,
        actorEmail: auth.identity.email,
        actorRole: auth.membership.role,
        canScheduleMeeting: meetingDecision.allowed,
        conversationId: safeConvId,
        messageId: safeMsgId,
        actionId: rawActionId,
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'sales_intelligence',
      resourceCategory: 'crm_leads',
      operation: 'read',
      rateAction: 'enterprise_intelligence_report',
    });
    if (!auth) return;
    try {
      const db = auth.db;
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
        actorRole: auth.membership.role,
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
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'sales_intelligence',
      resourceCategory: 'ai_synthesis',
      operation: 'read',
      rateAction: 'enterprise_daily_briefing',
    });
    if (!auth) return;
    try {
      const db = auth.db;
      const briefing = await generateDailySalesBriefing({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorRole: auth.membership.role,
        nowMs: deps.nowMs,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
      });
      res.json({ ok: true, briefing });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  /**
   * Client-supplied briefing: the browser already holds the company datasets it
   * renders on the dashboard, so it sends them here instead of making the server
   * read Firestore with the Admin SDK. This keeps the AI narrative on the server
   * (same prompt, same model) while removing the Admin SDK from the path
   * entirely - the published runtime has no Firestore admin access.
   */
  router.post('/briefings/daily', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await deps.verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    const decision = await deps.rateLimiter.checkAndConsume({
      scope: 'platform_api',
      action: 'enterprise_daily_briefing',
      uid: identity.uid,
      maxRequests: maxAiPerMin,
    });
    res.setHeader('X-RateLimit-Limit', String(decision.limit));
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
    if (decision.unavailable && !decision.allowed) {
      res.status(503).json({
        ok: false,
        code: 'RATE_LIMITER_UNAVAILABLE',
        error: decision.error || 'Rate limiter unavailable.',
      });
      return;
    }
    if (!decision.allowed) {
      res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Too many requests; retry shortly.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const datasets = (body.datasets ?? {}) as Record<string, unknown>;
    const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value.slice(0, 400) : []);
    const companyId = typeof body.companyId === 'string' ? body.companyId.trim() : '';
    if (!companyId) {
      res.status(400).json({ ok: false, code: 'INVALID_REQUEST', error: 'companyId is required.' });
      return;
    }
    if (!Array.isArray(datasets.leads)) {
      res.status(400).json({ ok: false, code: 'INVALID_REQUEST', error: 'datasets.leads must be an array.' });
      return;
    }

    try {
      const briefing = await generateDailySalesBriefing({
        companyId,
        actorUid: identity.uid,
        actorRole: (typeof body.actorRole === 'string' ? body.actorRole : 'company_admin') as never,
        nowMs: deps.nowMs,
        geminiApiKeyOverride: options.geminiApiKeyOverride,
        timezoneOverride: typeof body.timezone === 'string' ? body.timezone : undefined,
        datasetsOverride: {
          leads: asArray(datasets.leads),
          activities: asArray(datasets.activities),
          followUps: asArray(datasets.followUps),
          teamMembers: asArray(datasets.teamMembers),
          meetings: asArray(datasets.meetings),
        } as never,
      });
      res.json({ ok: true, briefing });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/nl-query', async (req: Request, res: Response) => {
    const auth = await authorizeEnterpriseAgent(req, res, {
      agentId: 'sales_intelligence',
      resourceCategory: 'ai_synthesis',
      operation: 'write',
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
      const db = auth.db;
      const result = await executeNlCrmQuery({
        db,
        companyId: auth.membership.companyId,
        actorUid: auth.membership.uid,
        actorRole: auth.membership.role,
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
      resourceCategory: 'crm_follow_ups',
      operation: 'read',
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
      resourceCategory: 'crm_follow_ups',
      operation: 'write',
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
      resourceCategory: 'agent_audit',
      operation: 'read',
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
