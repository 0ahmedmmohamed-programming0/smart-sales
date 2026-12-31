import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import {
  createAgentApiRouter,
  isWrongBackendFirebaseProject,
  resolveHmacKeyRing,
  validateFirebaseProjectAlignment,
} from './agentGovernance.ts';
import type { AgentGovernanceOptions } from './agentGovernance.ts';
import {
  DEFAULT_FIRESTORE_DATABASE_ID,
  probeAdminFirestoreAccess,
} from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import { AdminSdkPlatformDelegationStore } from './adminPlatformDelegation.ts';
import {
  createEnterpriseApiRouter,
  createGmailIntegrationRouter,
} from './enterpriseRouter.ts';
import type { EnterpriseRouterOptions } from './enterpriseRouter.ts';
import { InMemoryPlatformDelegationStore } from './platformDelegation.ts';
import type { PlatformDelegationStore } from './platformDelegation.ts';
import { createPlatformApiRouter } from './platformRouter.ts';
import type { PlatformRouterOptions } from './platformRouter.ts';
import { FirestoreRateLimiter, InMemoryRateLimiter } from './rateLimiter.ts';
import type { RateLimiter } from './rateLimiter.ts';

export interface ProductionAppOptions {
  isProduction?: boolean;
  appUrl?: string;
  distDir?: string;
  delegationStore?: PlatformDelegationStore;
  rateLimiter?: RateLimiter;
  firestoreClient?: AdminFirestoreLike;
  agentOptions?: AgentGovernanceOptions;
  platformOptions?: PlatformRouterOptions;
  enterpriseOptions?: EnterpriseRouterOptions;
  mountFrontend?: boolean;
}

export interface ServerReadinessHandle {
  isReady(): boolean;
  isShuttingDown(): boolean;
  markReady(): void;
  markShuttingDown(): void;
}

function parseAllowedOrigins(appUrlRaw?: string): Set<string> {
  const raw = appUrlRaw ?? process.env.APP_URL ?? '';
  const origins = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === 'MY_APP_URL') continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        origins.add(url.origin);
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return origins;
}

export async function createProductionApp(
  options: ProductionAppOptions = {}
): Promise<{
  app: Express;
  readiness: ServerReadinessHandle;
  delegationStore: PlatformDelegationStore;
  rateLimiter: RateLimiter;
}> {
  const isProduction =
    options.isProduction ??
    (process.env.NODE_ENV === 'production' ||
      process.env.npm_lifecycle_event === 'start');

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(cookieParser());

  let ready = false;
  let shuttingDown = false;
  const readiness: ServerReadinessHandle = {
    isReady: () => ready && !shuttingDown,
    isShuttingDown: () => shuttingDown,
    markReady: () => {
      ready = true;
    },
    markShuttingDown: () => {
      shuttingDown = true;
    },
  };

  // HTTP Security Headers via Helmet (COOP allows Firebase Auth popups; strict CSP in production)
  app.use(
    helmet({
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginEmbedderPolicy: false,
      contentSecurityPolicy: isProduction
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: [
                "'self'",
                "'unsafe-inline'",
                'https://fonts.googleapis.com',
              ],
              fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
              imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
              connectSrc: [
                "'self'",
                'https://*.googleapis.com',
                'https://identitytoolkit.googleapis.com',
                'https://securetoken.googleapis.com',
                'https://firestore.googleapis.com',
                'https://*.firebaseio.com',
                'wss://*.firebaseio.com',
                'https://www.google-analytics.com',
              ],
              frameSrc: [
                "'self'",
                'https://smart-6caa7.firebaseapp.com',
                'https://accounts.google.com',
              ],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
            },
          }
        : false,
      hsts: isProduction
        ? { maxAge: 31536000, includeSubDomains: true }
        : false,
    })
  );

  // Strict APP_URL CORS Allowlist on /api/* (never Access-Control-Allow-Origin: *)
  const allowedOrigins = parseAllowedOrigins(options.appUrl);
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const requestOrigin = req.headers.origin;
    if (!requestOrigin) {
      next();
      return;
    }

    const host = req.get('host');
    const sameOriginCandidates = host
      ? new Set([`${req.protocol}://${host}`, `https://${host}`, `http://${host}`])
      : new Set<string>();

    const isAllowed =
      sameOriginCandidates.has(requestOrigin) ||
      allowedOrigins.has(requestOrigin);

    if (!isAllowed) {
      res.status(403).json({
        ok: false,
        code: 'CORS_ORIGIN_DENIED',
        error: 'Cross-origin API request denied by CORS policy.',
      });
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET,POST,PUT,PATCH,DELETE,OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization,Content-Type,X-Delegation-Id'
    );

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Cloud Run liveness/readiness endpoint: returns 200 only when ready & not shutting down; exposes zero secrets/PII.
  app.get('/healthz', (_req: Request, res: Response) => {
    if (!readiness.isReady()) {
      res.status(503).json({
        status: 'unavailable',
      });
      return;
    }
    res.status(200).json({
      status: 'ok',
    });
  });

  const alignment = validateFirebaseProjectAlignment({
    backendProjectId: options.agentOptions?.projectId,
    clientProjectId: options.agentOptions?.clientProjectId,
    enforceIntendedProject: options.agentOptions?.enforceIntendedProject,
    distDir: options.distDir,
  });
  if (!alignment.aligned && alignment.mismatchReason) {
    console.warn(
      `[AgentGovernance] Firebase Project Alignment Warning: ${alignment.mismatchReason}`
    );
  }
  const enforceIntended =
    options.agentOptions?.enforceIntendedProject ??
    options.agentOptions?.projectId === undefined;
  const wrongBackendProject = isWrongBackendFirebaseProject(
    alignment,
    enforceIntended
  );
  const effectiveBackendProjectId = wrongBackendProject
    ? ''
    : alignment.backendProjectId;

  const hmacStatus = resolveHmacKeyRing({
    hmacSecret: options.agentOptions?.hmacSecret,
    previousHmacSecrets: options.agentOptions?.previousHmacSecrets,
  });
  if (!hmacStatus.configured && hmacStatus.reason) {
    console.warn(
      `[AgentGovernance] HMAC Grant Readiness Warning: ${hmacStatus.reason}`
    );
  }

  const sharedNowMs =
    options.platformOptions?.nowMs ?? options.agentOptions?.nowMs;

  const delegationStore: PlatformDelegationStore =
    options.delegationStore ??
    (alignment.aligned && effectiveBackendProjectId
      ? new AdminSdkPlatformDelegationStore({
          projectId: effectiveBackendProjectId,
          databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
          firestoreClient: options.firestoreClient,
          nowMs: sharedNowMs,
        })
      : isProduction && !options.agentOptions?.persistenceAdapter
        ? new AdminSdkPlatformDelegationStore({
            projectId: effectiveBackendProjectId,
            databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
            firestoreClient: options.firestoreClient,
            nowMs: sharedNowMs,
          })
        : new InMemoryPlatformDelegationStore({ nowMs: sharedNowMs }));

  const sharedFirestoreClient =
    options.firestoreClient ??
    (delegationStore instanceof AdminSdkPlatformDelegationStore
      ? delegationStore.getFirestoreClientOrNull()
      : null) ??
    undefined;

  const useDurableRateLimiter =
    Boolean(options.firestoreClient) ||
    delegationStore instanceof AdminSdkPlatformDelegationStore ||
    (isProduction &&
      !options.delegationStore &&
      !options.agentOptions?.persistenceAdapter);

  const rateLimiter: RateLimiter =
    options.rateLimiter ??
    (useDurableRateLimiter
      ? new FirestoreRateLimiter({
          projectId: effectiveBackendProjectId,
          databaseId: DEFAULT_FIRESTORE_DATABASE_ID,
          firestoreClient: sharedFirestoreClient,
          nowMs: sharedNowMs,
        })
      : new InMemoryRateLimiter({ nowMs: sharedNowMs }));

  app.use(
    '/api/agents',
    createAgentApiRouter({
      delegationStore,
      rateLimiter,
      firestoreClient: sharedFirestoreClient,
      ...options.agentOptions,
    })
  );

  app.use(
    '/api/platform',
    createPlatformApiRouter({
      delegationStore,
      rateLimiter,
      firestoreClient: sharedFirestoreClient,
      ...options.platformOptions,
    })
  );

  const sharedEnterpriseOptions: EnterpriseRouterOptions = {
    isProduction,
    projectId: options.agentOptions?.projectId ?? options.platformOptions?.projectId,
    clientProjectId: options.agentOptions?.clientProjectId ?? options.platformOptions?.clientProjectId,
    enforceIntendedProject:
      options.agentOptions?.enforceIntendedProject ?? options.platformOptions?.enforceIntendedProject,
    appUrl: options.appUrl,
    delegationStore,
    rateLimiter,
    firestoreClient: sharedFirestoreClient,
    nowMs: sharedNowMs,
    ...options.enterpriseOptions,
  };

  app.use('/api/integrations/gmail', createGmailIntegrationRouter(sharedEnterpriseOptions));
  app.use('/api/enterprise', createEnterpriseApiRouter(sharedEnterpriseOptions));

  // TEMPORARY DIAGNOSTIC (remove once the production Admin SDK failure is
  // identified): reports which environment variable NAMES exist at runtime and
  // the real Admin SDK probe result. It never returns a secret value.
  app.get('/api/debug/env', async (_req: Request, res: Response) => {
    const projectId = (process.env['FIREBASE_PROJECT_ID'] ?? '').trim();
    let probe: unknown;
    try {
      probe = await probeAdminFirestoreAccess({ projectId });
    } catch (err) {
      probe = {
        ok: false,
        error: err instanceof Error ? err.message : 'probe threw',
      };
    }
    res.json({
      ok: true,
      envNames: Object.keys(process.env).sort(),
      hasFirebaseProjectId: Boolean(projectId),
      hasViteProjectId: Boolean((process.env['VITE_FIREBASE_PROJECT_ID'] ?? '').trim()),
      hasGoogleApplicationCredentials: Boolean(process.env['GOOGLE_APPLICATION_CREDENTIALS']),
      hasServiceAccountJson: Boolean(
        process.env['FIREBASE_SERVICE_ACCOUNT_JSON'] || process.env['GOOGLE_SERVICE_ACCOUNT_JSON']
      ),
      hasAgentGovernanceSecret: Boolean((process.env['AGENT_GOVERNANCE_SECRET'] ?? '').trim()),
      nodeEnv: process.env['NODE_ENV'] ?? null,
      probe,
    });
  });

  // Strict JSON 404 handler for unmatched /api/* routes (never fall through to HTML SPA fallback)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      ok: false,
      code: 'NOT_FOUND',
      error: 'API endpoint not found.',
    });
  });

  const shouldMountFrontend = options.mountFrontend ?? true;
  if (shouldMountFrontend) {
    if (isProduction) {
      const distDir = options.distDir ?? path.resolve(process.cwd(), 'dist');
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(distDir)) {
        app.use(
          express.static(distDir, {
            maxAge: '1h',
            setHeaders: (res, filePath) => {
              if (filePath.endsWith('index.html')) {
                res.setHeader('Cache-Control', 'no-cache');
              }
            },
          })
        );
      }
      app.get('*', (_req: Request, res: Response) => {
        if (!fs.existsSync(indexHtml)) {
          res.status(503).json({
            ok: false,
            code: 'FRONTEND_NOT_BUILT',
            error: 'Frontend build output (dist/index.html) is missing.',
          });
          return;
        }
        res.sendFile(indexHtml);
      });
    } else {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  }

  return { app, readiness, delegationStore, rateLimiter };
}
