import type { User } from 'firebase/auth';
import { useCallback, useEffect, useState } from 'react';
import {
  reloadCurrentUser,
  subscribeToAuthChanges,
} from '../services/authService';
import {
  listAllCompaniesForSuperAdmin,
  resolveUserMembership,
} from '../services/companyService';
import type { ResolvedMembership } from '../services/companyService';
import {
  isFirebaseConfigured,
  testFirestoreConnection,
} from '../services/firebaseConfig';
import { formatFirebaseError } from '../services/firestoreError';
import type { Company } from '../types/crm';

export interface AuthSessionState {
  configured: boolean;
  authReady: boolean;
  user: User | null;
  membership: ResolvedMembership | null;
  membershipLoading: boolean;
  membershipError: string | null;
  connectionError: string | null;
  superAdminCompanies: Company[];
  activeCompanyId: string | null;
  setActiveCompanyId: (companyId: string) => void;
  refreshSession: () => Promise<void>;
}

export function useAuthSession(): AuthSessionState {
  const configured = isFirebaseConfigured();
  const [authReady, setAuthReady] = useState(!configured);
  const [user, setUser] = useState<User | null>(null);
  const [membership, setMembership] = useState<ResolvedMembership | null>(null);
  const [membershipLoading, setMembershipLoading] = useState(false);
  const [membershipError, setMembershipError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [superAdminCompanies, setSuperAdminCompanies] = useState<Company[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [, setSessionTick] = useState(0);

  useEffect(() => {
    if (!configured) return;
    testFirestoreConnection().then((res) => {
      if (!res.ok && res.error) {
        setConnectionError(res.error);
      }
    });
  }, [configured]);

  const loadMembership = useCallback(async (currentUser: User | null) => {
    if (!currentUser || !currentUser.emailVerified) {
      setMembership(null);
      setMembershipError(null);
      setMembershipLoading(false);
      setSuperAdminCompanies([]);
      setSelectedCompanyId(null);
      return;
    }

    setMembershipLoading(true);
    setMembershipError(null);
    try {
      const resolved = await resolveUserMembership(currentUser.uid);
      setMembership(resolved);

      if (resolved.isSuperAdmin) {
        try {
          const companies = await listAllCompaniesForSuperAdmin();
          setSuperAdminCompanies(companies);
        } catch {
          setSuperAdminCompanies([]);
        }
        // Option 1 Zero-Trust: Platform Owner never auto-selects a tenant company in Client SDK.
        setSelectedCompanyId(null);
      } else {
        setSuperAdminCompanies([]);
        setSelectedCompanyId(resolved.company?.id ?? null);
      }
    } catch (err) {
      setMembershipError(formatFirebaseError(err));
    } finally {
      setMembershipLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!configured) {
      setAuthReady(true);
      return;
    }
    const unsubscribe = subscribeToAuthChanges((firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      loadMembership(firebaseUser);
    });
    return unsubscribe;
  }, [configured, loadMembership]);

  const refreshSession = useCallback(async () => {
    if (!configured) return;
    const reloaded = await reloadCurrentUser();
    setUser(reloaded);
    setSessionTick((t) => t + 1);
    await loadMembership(reloaded);
  }, [configured, loadMembership]);

  return {
    configured,
    authReady,
    user,
    membership,
    membershipLoading,
    membershipError,
    connectionError,
    superAdminCompanies,
    activeCompanyId: membership?.isSuperAdmin
      ? selectedCompanyId
      : selectedCompanyId ?? membership?.company?.id ?? null,
    setActiveCompanyId: setSelectedCompanyId,
    refreshSession,
  };
}
