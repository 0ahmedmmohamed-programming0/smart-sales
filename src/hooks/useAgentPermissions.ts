import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildDefaultCompanyAgentPermissionPolicy,
  computeEffectiveAgentPermissions,
} from '../services/agents/agentAuthorization';
import type {
  CompanyAgentPermissionPolicy,
  EffectiveAgentPermissions,
  RepAgentPermissionOverride,
  UnifiedAgentId,
} from '../services/agents/agentAuthorization';
import {
  fetchCompanyAgentPermissions,
  updateCompanyAgentPermissions,
} from '../services/enterpriseApi';
import type { TeamMember } from '../types/crm';

interface UseAgentPermissionsParams {
  companyId: string | null;
  currentMember: TeamMember | null;
  onNotify?: (message: string) => void;
}

export function useAgentPermissions({
  companyId,
  currentMember,
  onNotify,
}: UseAgentPermissionsParams) {
  const [permissionPolicy, setPermissionPolicy] =
    useState<CompanyAgentPermissionPolicy | null>(null);
  const [serverEffectivePermissions, setServerEffectivePermissions] =
    useState<EffectiveAgentPermissions | null>(null);
  const [permissionsLoading, setPermissionsLoading] = useState(false);
  const [savingPermissions, setSavingPermissions] = useState(false);
  const [permissionsError, setPermissionsError] = useState<string | null>(null);

  useEffect(() => {
    setPermissionPolicy(null);
    setServerEffectivePermissions(null);
    setPermissionsError(null);

    if (!companyId || !currentMember?.uid || currentMember.role === 'super_admin') {
      setPermissionsLoading(false);
      return;
    }

    let cancelled = false;
    setPermissionsLoading(true);

    void fetchCompanyAgentPermissions(companyId)
      .then((res) => {
        if (cancelled) return;
        setPermissionPolicy(res.agentPermissions);
        setServerEffectivePermissions(res.effectivePermissions);
      })
      .catch(() => {
        // Keep conservative fail-closed default effectivePermissions on transient backend/network unavailability
      })
      .finally(() => {
        if (!cancelled) {
          setPermissionsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [companyId, currentMember?.uid, currentMember?.role]);

  const effectivePermissions: EffectiveAgentPermissions | null = useMemo(() => {
    if (!companyId || !currentMember?.uid) return null;
    if (
      serverEffectivePermissions &&
      serverEffectivePermissions.companyId === companyId &&
      serverEffectivePermissions.uid === currentMember.uid &&
      serverEffectivePermissions.role === currentMember.role
    ) {
      return serverEffectivePermissions;
    }
    const basePolicy =
      permissionPolicy ?? buildDefaultCompanyAgentPermissionPolicy(companyId);
    return computeEffectiveAgentPermissions({
      companyId,
      role: currentMember.role,
      uid: currentMember.uid,
      isSuperAdmin: currentMember.role === 'super_admin',
      policy: basePolicy,
    });
  }, [companyId, currentMember, permissionPolicy, serverEffectivePermissions]);

  const updateAgentPermissionPolicy = useCallback(
    async (updates: {
      salesRepEnabledAgents?: UnifiedAgentId[];
      repOverrides?: Record<string, RepAgentPermissionOverride>;
    }) => {
      if (!companyId || !currentMember) return;
      if (currentMember.role !== 'company_admin') {
        setPermissionsError('Only Company Admins can update AI Workspace permissions.');
        return;
      }
      setPermissionsError(null);
      setSavingPermissions(true);
      try {
        const res = await updateCompanyAgentPermissions({
          companyId,
          ...updates,
        });
        setPermissionPolicy(res.agentPermissions);
        setServerEffectivePermissions(res.effectivePermissions);
        onNotify?.('AI Workspace permissions updated');
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to update AI Workspace permissions.';
        setPermissionsError(msg);
        throw err;
      } finally {
        setSavingPermissions(false);
      }
    },
    [companyId, currentMember, onNotify]
  );

  return {
    permissionPolicy,
    effectivePermissions,
    permissionsLoading,
    savingPermissions,
    permissionsError,
    clearPermissionsError: () => setPermissionsError(null),
    updateAgentPermissionPolicy,
  };
}
