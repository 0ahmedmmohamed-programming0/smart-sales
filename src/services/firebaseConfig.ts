import { getApps, initializeApp } from 'firebase/app';
import type { FirebaseApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, setPersistence } from 'firebase/auth';
import type { Auth } from 'firebase/auth';
import {
  Firestore,
  doc,
  getDocFromServer,
  initializeFirestore,
} from 'firebase/firestore';

export const INTENDED_FIREBASE_PROJECT_ID = 'smart-6caa7';
export const LEGACY_FIREBASE_PROJECT_ID = 'ultra-calculus-01w5c';

export interface FirebaseClientConfig {
  apiKey: string;
  authDomain: string;
  databaseURL?: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
  firestoreDatabaseId?: string;
}

// Authoritative Web App ("smartsales") fallback configuration for project "smart-6caa7"
const SMARTSALES_WEB_APP_CONFIG: FirebaseClientConfig = {
  apiKey: 'AIzaSyAB9RFQEn7_ADbwYhMZ-wukr0Fi8xKqGnA',
  authDomain: 'smart-6caa7.firebaseapp.com',
  databaseURL: 'https://smart-6caa7-default-rtdb.firebaseio.com',
  projectId: 'smart-6caa7',
  storageBucket: 'smart-6caa7.firebasestorage.app',
  messagingSenderId: '1056689007484',
  appId: '1:1056689007484:web:3b0034d584db31920952f9',
  measurementId: 'G-JRVKSHMJFH',
};

export const FIRESTORE_COLLECTIONS = {
  superAdmins: 'superAdmins',
  userDirectory: 'userDirectory',
  companies: 'companies',
  users: 'users',
  leads: 'leads',
  activities: 'activities',
  followUps: 'followUps',
  settings: 'settings',
  invites: 'invites',
} as const;

function normalizeDatabaseId(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === '(default)') return undefined;
  return trimmed;
}

function readEnvConfig(): Partial<FirebaseClientConfig> {
  const hasImportMetaEnv =
    typeof import.meta !== 'undefined' &&
    Boolean((import.meta as { env?: Record<string, string | undefined> }).env);

  return {
    apiKey:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_API_KEY : undefined)?.trim() ||
      undefined,
    authDomain:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_AUTH_DOMAIN : undefined)?.trim() ||
      undefined,
    databaseURL:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_DATABASE_URL : undefined)?.trim() ||
      undefined,
    projectId:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_PROJECT_ID : undefined)?.trim() ||
      undefined,
    storageBucket:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_STORAGE_BUCKET : undefined)?.trim() ||
      undefined,
    messagingSenderId:
      (hasImportMetaEnv
        ? import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID
        : undefined
      )?.trim() || undefined,
    appId:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_APP_ID : undefined)?.trim() ||
      undefined,
    measurementId:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_MEASUREMENT_ID : undefined)?.trim() ||
      undefined,
    firestoreDatabaseId:
      (hasImportMetaEnv ? import.meta.env.VITE_FIREBASE_DATABASE_ID : undefined)?.trim() ||
      undefined,
  };
}

function resolveFirebaseConfig(): {
  config: FirebaseClientConfig;
  source: 'env' | 'smartsales-config';
} {
  const envCfg = readEnvConfig();
  const hasFullEnv = Boolean(
    envCfg.apiKey &&
      envCfg.authDomain &&
      envCfg.projectId &&
      envCfg.appId &&
      envCfg.projectId !== LEGACY_FIREBASE_PROJECT_ID &&
      envCfg.projectId !== 'remixed-project-id'
  );

  if (hasFullEnv) {
    return {
      source: 'env',
      config: {
        apiKey: envCfg.apiKey!,
        authDomain: envCfg.authDomain!,
        ...(envCfg.databaseURL ? { databaseURL: envCfg.databaseURL } : {}),
        projectId: envCfg.projectId!,
        storageBucket: envCfg.storageBucket || '',
        messagingSenderId: envCfg.messagingSenderId || '',
        appId: envCfg.appId!,
        ...(envCfg.measurementId ? { measurementId: envCfg.measurementId } : {}),
        firestoreDatabaseId: normalizeDatabaseId(envCfg.firestoreDatabaseId),
      },
    };
  }

  return {
    source: 'smartsales-config',
    config: { ...SMARTSALES_WEB_APP_CONFIG },
  };
}

const resolved = resolveFirebaseConfig();
const resolvedConfig = resolved.config;

let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
let firestoreDb: Firestore | null = null;

if (resolvedConfig) {
  firebaseApp =
    getApps().length > 0 ? getApps()[0] : initializeApp(resolvedConfig);
  firebaseAuth = getAuth(firebaseApp);
  setPersistence(firebaseAuth, browserLocalPersistence).catch(() => {
    // Fallback to default memory/session persistence if browser blocks IndexedDB
  });
  const targetDatabaseId = normalizeDatabaseId(resolvedConfig.firestoreDatabaseId);
  // Long-polling transport: the hosted environments we run behind (a dev proxy
  // in front of the app) buffer the streaming WebChannel, so the default
  // transport spends ~35s retrying before a read resolves. Long-polling uses
  // ordinary request/response pairs and connects on the first try.
  const firestoreSettings = {
    experimentalForceLongPolling: true,
    experimentalAutoDetectLongPolling: false,
  } as unknown as Parameters<typeof initializeFirestore>[1];
  firestoreDb = targetDatabaseId
    ? initializeFirestore(firebaseApp, firestoreSettings, targetDatabaseId)
    : initializeFirestore(firebaseApp, firestoreSettings);
}

export const app = firebaseApp;
export const auth = firebaseAuth;
export const db = firestoreDb;

export function isFirebaseConfigured(): boolean {
  return Boolean(firebaseApp && firebaseAuth && firestoreDb);
}

export async function testFirestoreConnection(): Promise<{
  ok: boolean;
  error?: string;
}> {
  if (!firestoreDb) {
    return {
      ok: false,
      error: 'Firebase configuration is missing. Provide VITE_FIREBASE_* environment variables.',
    };
  }
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      return {
        ok: false,
        error: 'Unable to reach Cloud Firestore. Check your network or Firebase project configuration.',
      };
    }
    // Permission denied on nonexistent test/connection doc still proves live connectivity
    return { ok: true };
  }
}

export interface IntegrationReadiness {
  firebaseAuthConfigured: boolean;
  firestoreConfigured: boolean;
  projectId: string | null;
  appId: string | null;
  intendedProjectId: string;
  projectAligned: boolean;
  projectMismatchWarning?: string;
  missingIntendedWebConfigVars?: string[];
  databaseId: string | null;
  configSource: 'env' | 'smartsales-config' | 'unconfigured';
  requiredEnvVars: string[];
}

export function getFirebaseIntegrationStatus(): IntegrationReadiness {
  const activeProjectId = resolvedConfig?.projectId ?? null;
  const activeAppId = resolvedConfig?.appId ?? null;
  const projectAligned = activeProjectId === INTENDED_FIREBASE_PROJECT_ID;
  const missingIntendedWebConfigVars = projectAligned
    ? undefined
    : [
        'VITE_FIREBASE_API_KEY',
        'VITE_FIREBASE_AUTH_DOMAIN',
        'VITE_FIREBASE_DATABASE_URL',
        'VITE_FIREBASE_PROJECT_ID',
        'VITE_FIREBASE_STORAGE_BUCKET',
        'VITE_FIREBASE_MESSAGING_SENDER_ID',
        'VITE_FIREBASE_APP_ID',
        'VITE_FIREBASE_MEASUREMENT_ID',
      ];
  const projectMismatchWarning =
    activeProjectId && !projectAligned
      ? `Active client Web SDK configuration targets "${activeProjectId}" while Smart Sales Phase 8.2 targets "${INTENDED_FIREBASE_PROJECT_ID}". Provide Web App credentials belonging to "${INTENDED_FIREBASE_PROJECT_ID}" via VITE_FIREBASE_* (never reuse legacy API keys or OAuth clients).`
      : !activeProjectId
        ? `Firebase client configuration is missing; configure Web App credentials for "${INTENDED_FIREBASE_PROJECT_ID}".`
        : undefined;

  return {
    firebaseAuthConfigured: isFirebaseConfigured(),
    firestoreConfigured: isFirebaseConfigured(),
    projectId: activeProjectId,
    appId: activeAppId,
    intendedProjectId: INTENDED_FIREBASE_PROJECT_ID,
    projectAligned,
    projectMismatchWarning,
    missingIntendedWebConfigVars,
    databaseId: resolvedConfig
      ? resolvedConfig.firestoreDatabaseId || '(default)'
      : null,
    configSource: resolvedConfig ? resolved.source : 'unconfigured',
    requiredEnvVars: [
      'VITE_FIREBASE_API_KEY',
      'VITE_FIREBASE_AUTH_DOMAIN',
      'VITE_FIREBASE_DATABASE_URL',
      'VITE_FIREBASE_PROJECT_ID',
      'VITE_FIREBASE_STORAGE_BUCKET',
      'VITE_FIREBASE_MESSAGING_SENDER_ID',
      'VITE_FIREBASE_APP_ID',
      'VITE_FIREBASE_MEASUREMENT_ID',
      'VITE_FIREBASE_DATABASE_ID',
    ],
  };
}
