import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  reauthenticateWithPopup,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { IntegrationError } from '../../types/integrations.ts';
import { auth } from '../firebaseConfig.ts';

export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets.readonly',
] as const;

interface InMemoryOAuthTokenEntry {
  accessToken: string;
  accountEmail: string | null;
  grantedAt: string;
  scopes: string[];
}

// Security invariant: sensitive OAuth tokens are held strictly in volatile memory
// and cleared immediately on sign-out or explicit disconnect. Never stored in web storage.
const inMemoryTokenByUid = new Map<string, InMemoryOAuthTokenEntry>();
let authListenerInitialized = false;

export function ensureGoogleWorkspaceAuthListener(): void {
  if (authListenerInitialized || !auth) return;
  authListenerInitialized = true;
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      inMemoryTokenByUid.clear();
      return;
    }
    for (const key of Array.from(inMemoryTokenByUid.keys())) {
      if (key !== user.uid) {
        inMemoryTokenByUid.delete(key);
      }
    }
  });
}

export function getInMemoryGoogleSheetsSession(uid: string): {
  hasToken: boolean;
  accountEmail: string | null;
  grantedAt: string | null;
  scopes: string[];
} {
  ensureGoogleWorkspaceAuthListener();
  const entry = inMemoryTokenByUid.get(uid);
  if (!entry) {
    return {
      hasToken: false,
      accountEmail: null,
      grantedAt: null,
      scopes: [],
    };
  }
  return {
    hasToken: true,
    accountEmail: entry.accountEmail,
    grantedAt: entry.grantedAt,
    scopes: [...entry.scopes],
  };
}

export function getInMemoryGoogleSheetsAccessToken(uid: string): string | null {
  ensureGoogleWorkspaceAuthListener();
  return inMemoryTokenByUid.get(uid)?.accessToken ?? null;
}

export function clearInMemoryGoogleSheetsToken(uid?: string): void {
  if (uid) {
    inMemoryTokenByUid.delete(uid);
  } else {
    inMemoryTokenByUid.clear();
  }
}

export function setInMemoryGoogleSheetsTokenForTest(
  uid: string,
  accessToken: string,
  accountEmail = 'test@example.com'
): void {
  inMemoryTokenByUid.set(uid, {
    accessToken,
    accountEmail,
    grantedAt: new Date().toISOString(),
    scopes: [...GOOGLE_SHEETS_SCOPES],
  });
}

function buildGoogleSheetsProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_SHEETS_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return provider;
}

function extractFirebaseAuthErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return 'Google authorization did not complete.';
  const code = (err as { code?: string }).code ?? '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Google authorization popup was closed before completing consent.';
    case 'auth/popup-blocked':
      return 'Browser blocked the Google authorization popup. Allow popups for this site and try again.';
    case 'auth/cancelled-popup-request':
      return 'Authorization request was superseded by another popup.';
    case 'auth/credential-already-in-use':
      return 'That Google account is already linked to a different login. Sign in with Google directly or select the Google account matching your workspace login.';
    case 'auth/account-exists-with-different-credential':
      return 'Use the sign-in method associated with this email address or link a matching Google account.';
    case 'auth/provider-already-linked':
      return 'Google provider is already linked; retry authorization to refresh your access token.';
    default:
      return err.message || 'Google authorization failed.';
  }
}

/**
 * Initiates an interactive Firebase Google OAuth flow to obtain a read-only
 * Google Sheets access token stored strictly in volatile memory.
 * Preserves the signed-in CRM user identity without switching accounts.
 */
export async function connectGoogleSheetsOAuth(): Promise<{
  uid: string;
  accountEmail: string | null;
  grantedAt: string;
  scopes: string[];
}> {
  if (!auth || !auth.currentUser) {
    throw new IntegrationError({
      code: 'AUTH_REQUIRED',
      providerId: 'google_sheets',
      message: 'Sign in to Smart Sales before connecting Google Sheets.',
    });
  }

  ensureGoogleWorkspaceAuthListener();
  const user: User = auth.currentUser;
  const provider = buildGoogleSheetsProvider();
  const hasGoogleLinked = user.providerData.some(
    (p) => p.providerId === 'google.com'
  );

  try {
    const result = hasGoogleLinked
      ? await reauthenticateWithPopup(user, provider)
      : await linkWithPopup(user, provider);

    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new IntegrationError({
        code: 'AUTH_FAILED',
        providerId: 'google_sheets',
        message:
          'Google sign-in completed, but no Google Sheets OAuth access token was returned.',
      });
    }

    const grantedAt = new Date().toISOString();
    const accountEmail =
      result.user.email ?? user.email ?? null;
    inMemoryTokenByUid.set(user.uid, {
      accessToken: credential.accessToken,
      accountEmail,
      grantedAt,
      scopes: [...GOOGLE_SHEETS_SCOPES],
    });

    return {
      uid: user.uid,
      accountEmail,
      grantedAt,
      scopes: [...GOOGLE_SHEETS_SCOPES],
    };
  } catch (err) {
    if (err instanceof IntegrationError) throw err;
    throw new IntegrationError({
      code: 'AUTH_FAILED',
      providerId: 'google_sheets',
      message: extractFirebaseAuthErrorMessage(err),
    });
  }
}
