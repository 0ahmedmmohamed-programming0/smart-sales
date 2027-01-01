import express from 'express';
import type { Request, Response } from 'express';
import {
  AdminSdkPlatformDelegationStore,
  checkCompanyExistsViaAdminSdk,
  createAdminSdkTenantResourceHandler,
  listPlatformCompaniesViaAdminSdk,
} from './adminPlatformDelegation.ts';
import {
  DEFAULT_FIRESTORE_DATABASE_ID,
  INTENDED_FIREBASE_PROJECT_ID,
  assertValidFirestoreId,
} from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  InMemoryPlatformDelegationStore,
  PROPOSED_DELEGATION_SCHEMA_SPEC,
  isValidDelegationFirestoreId,
} from './platformDelegation.ts';
import type {
  DelegatedOperation,
  DelegatedResourceCategory,
  DelegationPermissionScope,
  PlatformCompanyMetadata,
  PlatformDelegationStore,
} from './platformDelegation.ts';
import {
  isWrongBackendFirebaseProject,
  resolveCallerMembershipFromFirestore,
  resolveFirebaseProjectId,
  validateFirebaseProjectAlignment,
  verifyFirebaseBearerToken,
} from './agentGovernance.ts';
import type { ServerCallerMembership, VerifiedCallerIdentity } from './agentGovernance.ts';
import { FirestoreRateLimiter, InMemoryRateLimiter } from './rateLimiter.ts';
import type { RateLimiter } from './rateLimiter.ts';

export interface PlatformRouterOptions {
  projectId?: string;
  clientProjectId?: string | null;
  enforceIntendedProject?: boolean;
  delegationStore?: PlatformDelegationStore;
  rateLimiter?: RateLimiter;
  firestoreClient?: AdminFirestoreLike;
  rateLimitMaxPerMinute?: number;
  delegationWriteRateLimitPerMinute?: number;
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
  listPlatformCompaniesFn?: () => Promise<PlatformCompanyMetadata[]>;
  companyExistsFn?: (companyId: string) => Promise<boolean>;
  tenantResourceHandler?: {
    read(params: {
      companyId: string;
      category: DelegatedResourceCategory;
      resourceId?: string;
      actorUid: string;
      actorRole: ServerCallerMembership['role'];
      delegationId?: string;
    }): Promise<Record<string, unknown>>;
    write(params: {
      companyId: string;
      category: DelegatedResourceCategory;
      resourceId?: string;
      payload: Record<string, unknown>;
      actorUid: string;
      actorRole: ServerCallerMembership['role'];
      delegationId?: string;
    }): Promise<Record<string, unknown>>;
  };
}

function extractDelegationId(req: Request): string | undefined {
  const headerVal = req.headers['x-delegation-id'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const queryVal =
    typeof req.query.delegationId === 'string'
      ? req.query.delegationId
      : undefined;
  const bodyVal =
    req.body &&
    typeof (req.body as { delegationId?: unknown }).delegationId === 'string'
      ? (req.body as { delegationId: string }).delegationId
      : undefined;
  const cleaned = (rawHeader || queryVal || bodyVal || '').trim();
  return cleaned || undefined;
}

export function createPlatformApiRouter(options: PlatformRouterOptions = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '128kb' }));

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

  const useDurableRateLimiter =
    Boolean(options.firestoreClient) ||
    options.delegationStore instanceof AdminSdkPlatformDelegationStore ||
    (!wrongBackendProject &&
      projectId === INTENDED_FIREBASE_PROJECT_ID &&
      !(options.delegationStore instanceof InMemoryPlatformDelegationStore));

  const rateLimiter: RateLimiter =
    options.rateLimiter ??
    (useDurableRateLimiter
      ? new FirestoreRateLimiter({
          projectId,
          databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
          nowMs,
          firestoreClient: sharedFirestoreClient,
        })
      : new InMemoryRateLimiter({ nowMs }));

  const maxPlatformPerMin = options.rateLimitMaxPerMinute ?? 60;
  const maxDelegationWritePerMin = options.delegationWriteRateLimitPerMinute ?? 20;

  const enforceRateLimit = async (
    res: Response,
    uid: string,
    action: string,
    maxRequests: number
  ): Promise<boolean> => {
    const decision = await rateLimiter.checkAndConsume({
      scope: 'platform_api',
      action,
      uid,
      maxRequests,
      failClosed: true,
    });
    res.setHeader('X-RateLimit-Limit', String(decision.limit));
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
    res.setHeader(
      'X-RateLimit-Reset',
      String(Math.ceil(decision.resetAtMs / 1000))
    );
    if (decision.unavailable && !decision.allowed) {
      res.status(503).json({
        ok: false,
        code: 'RATE_LIMITER_UNAVAILABLE',
        error:
          decision.error ||
          'Durable rate-limit protection is temporarily unavailable.',
      });
      return false;
    }
    if (!decision.allowed) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((decision.resetAtMs - nowMs()) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Platform API rate limit exceeded; retry shortly.',
      });
      return false;
    }
    return true;
  };

  const defaultCompanyExistsFn =
    options.companyExistsFn ??
    (async (companyId: string) => {
      if (!projectId) return false;
      return checkCompanyExistsViaAdminSdk({
        projectId,
        databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
        companyId,
        firestoreClient: sharedFirestoreClient,
      });
    });

  const defaultTenantResourceHandler =
    options.tenantResourceHandler ??
    createAdminSdkTenantResourceHandler({
      projectId,
      databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
      nowMs,
      firestoreClient: sharedFirestoreClient,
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

  const respondResolveError = (res: Response, err: unknown, fallback: string) => {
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
    const structuredCode = msg.match(
      /^(DELEGATION_[A-Z_]+|TENANT_ISOLATION_VIOLATION|TENANT_NOT_FOUND|NOT_PLATFORM_OWNER):/
    )?.[1];
    const code =
      structuredCode ||
      (msg.includes('Cross-company')
        ? 'TENANT_ISOLATION_VIOLATION'
        : 'PERMISSION_DENIED');
    res.status(403).json({ ok: false, code, error: msg });
  };

  // Platform-level health & isolation metadata (requires verified caller; zero tenant PII)
  router.get('/health', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    if (
      !(await enforceRateLimit(
        res,
        identity.uid,
        'platform_health_read',
        maxPlatformPerMin
      ))
    ) {
      return;
    }

    res.json({
      ok: true,
      callerUid: identity.uid,
      firebaseProjectId: projectId || null,
      projectAligned: alignment.aligned,
      platformIsolationEnforced: true,
      zeroTrustOption: 'option_1_backend_only_admin_sdk',
      delegationRequiredForPlatformOwner: true,
      durableDelegationPersistence: delegationStore.isDurable(),
      durableRateLimiting: rateLimiter.isDurable(),
      delegationSchemaApproval: PROPOSED_DELEGATION_SCHEMA_SPEC,
    });
  });

  // Platform Owner-only metadata view of registered companies (NEVER includes tenant leads/activities/contacts/users/PII)
  router.get('/companies', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    if (
      !(await enforceRateLimit(
        res,
        identity.uid,
        'platform_companies_read',
        maxPlatformPerMin
      ))
    ) {
      return;
    }

    let membership: ServerCallerMembership;
    try {
      membership = await resolveCaller({ identity });
    } catch (err) {
      respondResolveError(res, err, 'Platform Owner verification failed.');
      return;
    }

    if (!membership.isSuperAdmin) {
      res.status(403).json({
        ok: false,
        code: 'PLATFORM_OWNER_REQUIRED',
        error:
          'Only the Platform Owner may list platform-level company metadata.',
      });
      return;
    }

    try {
      const rawCompanies = options.listPlatformCompaniesFn
        ? await options.listPlatformCompaniesFn()
        : await listPlatformCompaniesViaAdminSdk({
            projectId,
            databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
            firestoreClient: sharedFirestoreClient,
          });
      const sanitized = rawCompanies.map((c) => ({
        id: c.id,
        name: c.name,
        plan: c.plan,
        accountStatus: c.accountStatus,
        createdAt: c.createdAt,
      }));

      res.json({
        ok: true,
        companies: sanitized,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        code: 'PLATFORM_METADATA_UNAVAILABLE',
        error:
          err instanceof Error
            ? err.message
            : 'Unable to load platform company metadata.',
      });
    }
  });

  // List delegations for caller's own company (Company Admin) or granted to caller (Platform Owner)
  router.get('/delegations', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    if (
      !(await enforceRateLimit(
        res,
        identity.uid,
        'platform_delegations_read',
        maxPlatformPerMin
      ))
    ) {
      return;
    }

    let membership: ServerCallerMembership;
    try {
      membership = await resolveCaller({ identity });
    } catch (err) {
      respondResolveError(res, err, 'Authorization failed.');
      return;
    }

    try {
      if (membership.isSuperAdmin) {
        const delegations =
          await delegationStore.listDelegationsForPlatformOwner(identity.uid);
        res.json({
          ok: true,
          durablePersistenceApproved: delegationStore.isDurable(),
          delegations,
        });
        return;
      }

      if (membership.role !== 'company_admin') {
        res.status(403).json({
          ok: false,
          code: 'PERMISSION_DENIED',
          error: 'Only a Company Admin may inspect tenant delegations.',
        });
        return;
      }

      const delegations = await delegationStore.listCompanyDelegations(
        membership.companyId
      );
      res.json({
        ok: true,
        durablePersistenceApproved: delegationStore.isDurable(),
        delegations,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        code: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error:
          err instanceof Error ? err.message : 'Unable to list delegations.',
      });
    }
  });

  // Company Admin grants an explicit scoped/time-limited delegation to Platform Owner
  router.post('/delegations', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    if (
      !(await enforceRateLimit(
        res,
        identity.uid,
        'platform_delegation_write',
        maxDelegationWritePerMin
      ))
    ) {
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const requestedCompanyId =
      typeof body.companyId === 'string' ? body.companyId.trim() : undefined;

    let membership: ServerCallerMembership;
    try {
      membership = await resolveCaller({
        identity,
        requestedCompanyId,
      });
    } catch (err) {
      respondResolveError(res, err, 'Tenant verification failed.');
      return;
    }

    if (membership.isSuperAdmin || membership.role !== 'company_admin') {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error:
          'Only a verified tenant Company Admin may grant a delegation; Platform Owners cannot self-grant tenant access.',
      });
      return;
    }

    try {
      const grant = await delegationStore.createDelegation({
        companyId: membership.companyId,
        grantedByUid: membership.uid,
        grantedByName: membership.fullName,
        grantedByEmail: identity.email,
        grantedByRole: membership.role,
        delegatedPlatformOwnerUid: String(
          body.delegatedPlatformOwnerUid ?? ''
        ).trim(),
        delegatedPlatformOwnerEmail: String(
          body.delegatedPlatformOwnerEmail ?? ''
        ).trim(),
        authorizedCategories: Array.isArray(body.authorizedCategories)
          ? (body.authorizedCategories as DelegatedResourceCategory[])
          : [],
        authorizedResources: Array.isArray(body.authorizedResources)
          ? (body.authorizedResources as string[])
          : undefined,
        permissionScope: body.permissionScope as DelegationPermissionScope,
        permittedOperations: Array.isArray(body.permittedOperations)
          ? (body.permittedOperations as DelegatedOperation[])
          : undefined,
        businessJustification: String(body.businessJustification ?? ''),
        startsAt:
          typeof body.startsAt === 'string' ? body.startsAt : undefined,
        expiresAt: String(body.expiresAt ?? ''),
      });
      res.status(201).json({
        ok: true,
        durablePersistenceApproved: delegationStore.isDurable(),
        delegation: grant,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Invalid delegation request.';
      const status = msg.includes('DURABLE_PERSISTENCE_UNAVAILABLE') ? 503 : 400;
      res.status(status).json({
        ok: false,
        code:
          status === 503
            ? 'DURABLE_PERSISTENCE_UNAVAILABLE'
            : 'INVALID_DELEGATION',
        error: msg,
      });
    }
  });

  // Company Admin revokes a delegation immediately
  router.post('/delegations/:id/revoke', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    if (
      !(await enforceRateLimit(
        res,
        identity.uid,
        'platform_delegation_write',
        maxDelegationWritePerMin
      ))
    ) {
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const requestedCompanyId =
      typeof body.companyId === 'string' ? body.companyId.trim() : undefined;

    let membership: ServerCallerMembership;
    try {
      membership = await resolveCaller({
        identity,
        requestedCompanyId,
      });
    } catch (err) {
      respondResolveError(res, err, 'Tenant verification failed.');
      return;
    }

    if (membership.isSuperAdmin || membership.role !== 'company_admin') {
      res.status(403).json({
        ok: false,
        code: 'PERMISSION_DENIED',
        error: 'Only a tenant Company Admin may revoke delegations.',
      });
      return;
    }

    const delegationId = String(req.params.id ?? '').trim();
    if (!isValidDelegationFirestoreId(delegationId)) {
      res.status(400).json({
        ok: false,
        code: 'INVALID_DELEGATION_ID',
        error: 'Invalid delegation ID.',
      });
      return;
    }

    const reason =
      typeof body.reason === 'string' ? body.reason : undefined;

    try {
      const revoked = await delegationStore.revokeDelegation({
        delegationId,
        companyId: membership.companyId,
        actorUid: membership.uid,
        actorEmail: identity.email,
        actorRole: membership.role,
        reason,
      });
      res.json({ ok: true, delegation: revoked });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to revoke delegation.';
      const isIsolation = msg.includes('TENANT_ISOLATION_VIOLATION');
      res.status(isIsolation ? 403 : 404).json({
        ok: false,
        code: isIsolation ? 'TENANT_ISOLATION_VIOLATION' : 'DELEGATION_NOT_FOUND',
        error: msg,
      });
    }
  });

  // Delegation audit log (Company Admin sees own company only; Platform Owner sees own non-PII delegation events)
  router.get('/delegations/audit', async (req: Request, res: Response) => {
    let identity: VerifiedCallerIdentity;
    try {
      identity = await verifyCaller(req);
    } catch {
      res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Valid verified Firebase authentication is required.',
      });
      return;
    }

    if (
      !(await enforceRateLimit(
        res,
        identity.uid,
        'platform_delegations_audit_read',
        maxPlatformPerMin
      ))
    ) {
      return;
    }

    let membership: ServerCallerMembership;
    try {
      membership = await resolveCaller({ identity });
    } catch (err) {
      respondResolveError(res, err, 'Authorization failed.');
      return;
    }

    try {
      if (membership.isSuperAdmin) {
        const auditLogs = await delegationStore.getAuditLogs(undefined, {
          actorUid: identity.uid,
        });
        res.json({
          ok: true,
          auditLogs,
        });
        return;
      }

      if (membership.role !== 'company_admin') {
        res.status(403).json({
          ok: false,
          code: 'PERMISSION_DENIED',
          error: 'Only Company Admins may view tenant delegation audit logs.',
        });
        return;
      }

      const auditLogs = await delegationStore.getAuditLogs(
        membership.companyId
      );
      res.json({
        ok: true,
        auditLogs,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        code: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error:
          err instanceof Error
            ? err.message
            : 'Unable to load delegation audit logs.',
      });
    }
  });

  // Scoped tenant resource access endpoint enforcing strict tenant isolation & Platform Owner delegation
  router.get(
    '/tenants/:companyId/resources/:category',
    async (req: Request, res: Response) => {
      const targetCompanyId = String(req.params.companyId ?? '').trim();
      const category = String(
        req.params.category ?? ''
      ).trim() as DelegatedResourceCategory;
      const resourceId =
        typeof req.query.resourceId === 'string'
          ? req.query.resourceId.trim()
          : undefined;
      const delegationId = extractDelegationId(req);

      if (!isValidDelegationFirestoreId(targetCompanyId)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_COMPANY_ID',
          error: 'Invalid companyId parameter.',
        });
        return;
      }

      if (resourceId && !isValidDelegationFirestoreId(resourceId)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_RESOURCE_ID',
          error: 'Invalid resourceId parameter.',
        });
        return;
      }

      let identity: VerifiedCallerIdentity;
      try {
        identity = await verifyCaller(req);
      } catch {
        res.status(401).json({
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Valid verified Firebase authentication is required.',
        });
        return;
      }

      if (
        !(await enforceRateLimit(
          res,
          identity.uid,
          'platform_tenant_resource_read',
          maxPlatformPerMin
        ))
      ) {
        return;
      }

      let membership: ServerCallerMembership;
      try {
        membership = await resolveCaller({
          identity,
          requestedCompanyId: targetCompanyId,
          delegationId,
          resourceCategory: category,
          resourceId,
          operation: 'read',
        });
      } catch (err) {
        respondResolveError(res, err, 'Access denied.');
        return;
      }

      // Defense-in-depth fallback ONLY if custom resolveMembershipFn returned un-delegated super_admin
      if (membership.isSuperAdmin && !membership.delegated) {
        const authRes = await delegationStore.authorizeDelegatedAccess({
          delegationId: delegationId ?? membership.delegationId,
          actorUid: identity.uid,
          actorEmail: identity.email,
          isPlatformOwner: true,
          targetCompanyId,
          targetCompanyExists: await defaultCompanyExistsFn(targetCompanyId),
          resourceCategory: category,
          resourceId,
          operation: 'read',
        });
        if (!authRes.allowed || !authRes.grant) {
          res.status(403).json({
            ok: false,
            code: authRes.code,
            error: authRes.reason,
          });
          return;
        }
        membership = {
          ...membership,
          delegated: true,
          delegationId: authRes.grant.id,
        };
      } else if (
        !membership.isSuperAdmin &&
        category === 'team_members' &&
        membership.role === 'sales_rep'
      ) {
        res.status(403).json({
          ok: false,
          code: 'PERMISSION_DENIED',
          error:
            'Sales representatives cannot inspect full company employee directory.',
        });
        return;
      }

      try {
        assertValidFirestoreId(targetCompanyId, 'companyId');
        const data = await defaultTenantResourceHandler.read({
          companyId: targetCompanyId,
          category,
          resourceId,
          actorUid: membership.uid,
          actorRole: membership.role,
          delegationId: membership.delegationId ?? delegationId,
        });

        res.json({
          ok: true,
          companyId: targetCompanyId,
          category,
          actorRole: membership.role,
          impersonatedEmployee: false,
          delegatedAccess: Boolean(membership.isSuperAdmin),
          delegationId: membership.delegationId ?? delegationId ?? null,
          data,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to read tenant resource.';
        const status = msg.startsWith('PERMISSION_DENIED') ? 403 : 500;
        res.status(status).json({
          ok: false,
          code:
            status === 403 ? 'PERMISSION_DENIED' : 'RESOURCE_READ_FAILED',
          error: msg,
        });
      }
    }
  );

  router.post(
    '/tenants/:companyId/resources/:category',
    async (req: Request, res: Response) => {
      const targetCompanyId = String(req.params.companyId ?? '').trim();
      const category = String(
        req.params.category ?? ''
      ).trim() as DelegatedResourceCategory;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const resourceId =
        typeof body.resourceId === 'string' ? body.resourceId.trim() : undefined;
      const delegationId = extractDelegationId(req);

      if (!isValidDelegationFirestoreId(targetCompanyId)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_COMPANY_ID',
          error: 'Invalid companyId parameter.',
        });
        return;
      }

      if (resourceId && !isValidDelegationFirestoreId(resourceId)) {
        res.status(400).json({
          ok: false,
          code: 'INVALID_RESOURCE_ID',
          error: 'Invalid resourceId parameter.',
        });
        return;
      }

      let identity: VerifiedCallerIdentity;
      try {
        identity = await verifyCaller(req);
      } catch {
        res.status(401).json({
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Valid verified Firebase authentication is required.',
        });
        return;
      }

      if (
        !(await enforceRateLimit(
          res,
          identity.uid,
          'platform_tenant_resource_write',
          maxDelegationWritePerMin
        ))
      ) {
        return;
      }

      let membership: ServerCallerMembership;
      try {
        membership = await resolveCaller({
          identity,
          requestedCompanyId: targetCompanyId,
          delegationId,
          resourceCategory: category,
          resourceId,
          operation: 'write',
        });
      } catch (err) {
        respondResolveError(res, err, 'Access denied.');
        return;
      }

      if (membership.isSuperAdmin && !membership.delegated) {
        const authRes = await delegationStore.authorizeDelegatedAccess({
          delegationId: delegationId ?? membership.delegationId,
          actorUid: identity.uid,
          actorEmail: identity.email,
          isPlatformOwner: true,
          targetCompanyId,
          targetCompanyExists: await defaultCompanyExistsFn(targetCompanyId),
          resourceCategory: category,
          resourceId,
          operation: 'write',
        });
        if (!authRes.allowed || !authRes.grant) {
          res.status(403).json({
            ok: false,
            code: authRes.code,
            error: authRes.reason,
          });
          return;
        }
        membership = {
          ...membership,
          delegated: true,
          delegationId: authRes.grant.id,
        };
      } else if (
        !membership.isSuperAdmin &&
        (category === 'team_members' || category === 'workspace_settings') &&
        membership.role !== 'company_admin'
      ) {
        res.status(403).json({
          ok: false,
          code: 'PERMISSION_DENIED',
          error:
            'Only a Company Admin may modify team members or workspace settings.',
        });
        return;
      }

      try {
        const data = await defaultTenantResourceHandler.write({
          companyId: targetCompanyId,
          category,
          resourceId,
          payload: body,
          actorUid: membership.uid,
          actorRole: membership.role,
          delegationId: membership.delegationId ?? delegationId,
        });

        res.json({
          ok: true,
          companyId: targetCompanyId,
          category,
          actorRole: membership.role,
          impersonatedEmployee: false,
          delegatedAccess: Boolean(membership.isSuperAdmin),
          delegationId: membership.delegationId ?? delegationId ?? null,
          data,
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to write tenant resource.';
        const status = msg.startsWith('PERMISSION_DENIED')
          ? 403
          : msg.startsWith('NOT_FOUND')
            ? 404
            : 500;
        res.status(status).json({
          ok: false,
          code:
            status === 403
              ? 'PERMISSION_DENIED'
              : status === 404
                ? 'NOT_FOUND'
                : 'RESOURCE_WRITE_FAILED',
          error: msg,
        });
      }
    }
  );

  return router;
}
