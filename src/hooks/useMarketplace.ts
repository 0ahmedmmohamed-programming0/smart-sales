import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type TeamMember,
  type WorkspaceSettings,
} from '../types/crm';
import { type LeadIntelligence } from '../types/intelligence';
import {
  type ExternalLeadProvenance,
  type IntegrationConnectionState,
  type IntegrationProviderId,
} from '../types/integrations';
import {
  type CompanyMarketplaceStore,
  type ExtensionPermission,
  type ExtensionPointType,
  type ExtensionSdkContext,
  type ExtensionSdkCreateFollowUpInput,
  type PlatformApprovalStatus,
  type PlatformMarketplaceStore,
  type ResolvedCatalogExtension,
} from '../types/marketplace';
import { type PerformanceIntelligenceReport } from '../types/performanceIntelligence';
import { type PredictiveIntelligenceReport } from '../types/predictive';
import { getControlledExtensionModule } from '../services/marketplace/extensionCatalog';
import {
  configureCompanyExtension,
  installCompanyExtension,
  recordExtensionRuntimeError,
  resolveCatalogExtensions,
  setCompanyExtensionEnabled,
  uninstallCompanyExtension,
  updateCompanyExtensionPermissions,
  updateCompanyExtensionVersion,
  updatePlatformExtensionGovernance,
} from '../services/marketplace/marketplaceEngine';
import {
  emptyCompanyMarketplaceStore,
  loadCompanyMarketplaceStore,
  loadPlatformMarketplaceStore,
} from '../services/marketplace/marketplaceStorage';
import { createScopedExtensionSdkContext } from '../services/marketplace/permissionGuard';

interface UseMarketplaceParams {
  companyId: string | null;
  currentMember: TeamMember | null;
  currency: WorkspaceSettings['currency'];
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  intelligenceMap: Map<string, LeadIntelligence>;
  performanceReport: PerformanceIntelligenceReport;
  predictiveReport: PredictiveIntelligenceReport;
  integrationConnections?: Partial<
    Record<IntegrationProviderId, IntegrationConnectionState>
  >;
  provenanceMap?: Map<string, ExternalLeadProvenance>;
  onScheduleFollowUp?: (params: {
    lead: Lead;
    assignedTo: string;
    type: ExtensionSdkCreateFollowUpInput['type'];
    priority: ExtensionSdkCreateFollowUpInput['priority'];
    title: string;
    dueDate: string;
    dueTime: string;
  }) => Promise<string>;
  onNotify?: (message: string) => void;
}

export function useMarketplace({
  companyId,
  currentMember,
  currency,
  leads,
  activities,
  followUps,
  intelligenceMap,
  performanceReport,
  predictiveReport,
  integrationConnections,
  provenanceMap,
  onScheduleFollowUp,
  onNotify,
}: UseMarketplaceParams) {
  const [companyStore, setCompanyStore] = useState<CompanyMarketplaceStore>(() =>
    companyId
      ? loadCompanyMarketplaceStore(companyId)
      : emptyCompanyMarketplaceStore('')
  );
  const [platformStore, setPlatformStore] = useState<PlatformMarketplaceStore>(() =>
    loadPlatformMarketplaceStore()
  );

  useEffect(() => {
    if (!companyId) {
      setCompanyStore(emptyCompanyMarketplaceStore(''));
      return;
    }
    setCompanyStore(loadCompanyMarketplaceStore(companyId));
  }, [companyId]);

  const viewerRole = currentMember?.role ?? 'sales_rep';
  const viewerUid = currentMember?.uid ?? '';
  const viewerName = currentMember?.fullName ?? 'Workspace User';

  const catalogExtensions: ResolvedCatalogExtension[] = useMemo(
    () =>
      resolveCatalogExtensions({
        companyStore,
        platformStore,
        viewerRole,
      }),
    [companyStore, platformStore, viewerRole]
  );

  const activeInstalledExtensions = useMemo(
    () =>
      catalogExtensions.filter(
        (item) =>
          item.installation?.enabled &&
          item.governance.approvalStatus === 'approved' &&
          item.compatibility.compatible
      ),
    [catalogExtensions]
  );

  const installExtension = useCallback(
    (params: {
      extensionId: string;
      approvedPermissions: ExtensionPermission[];
      initialConfig?: Record<string, unknown>;
    }) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const next = installCompanyExtension({
        companyId,
        extensionId: params.extensionId,
        approvedPermissions: params.approvedPermissions,
        initialConfig: params.initialConfig,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
      onNotify?.('Extension installed for workspace');
      return next;
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const toggleExtensionEnabled = useCallback(
    (extensionId: string, enabled: boolean) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const next = setCompanyExtensionEnabled({
        companyId,
        extensionId,
        enabled,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
      onNotify?.(enabled ? 'Extension enabled' : 'Extension disabled');
      return next;
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const saveExtensionConfig = useCallback(
    (extensionId: string, rawConfig: Record<string, unknown>) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const next = configureCompanyExtension({
        companyId,
        extensionId,
        rawConfig,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
      onNotify?.('Extension settings saved');
      return next;
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const saveExtensionPermissions = useCallback(
    (extensionId: string, grantedPermissions: ExtensionPermission[]) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const next = updateCompanyExtensionPermissions({
        companyId,
        extensionId,
        grantedPermissions,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
      onNotify?.('Extension permissions updated');
      return next;
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const upgradeExtensionVersion = useCallback(
    (extensionId: string, targetVersion: string) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const next = updateCompanyExtensionVersion({
        companyId,
        extensionId,
        targetVersion,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
      onNotify?.(`Updated extension to v${targetVersion}`);
      return next;
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const uninstallExtension = useCallback(
    (extensionId: string) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const next = uninstallCompanyExtension({
        companyId,
        extensionId,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
      onNotify?.('Extension uninstalled (CRM data preserved)');
      return next;
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const updatePlatformGovernance = useCallback(
    (params: {
      extensionId: string;
      approvalStatus?: PlatformApprovalStatus;
      visibleInCatalog?: boolean;
      developerVerifiedOverride?: boolean;
      reviewNote?: string;
    }) => {
      if (!currentMember) {
        throw new Error('Authentication required.');
      }
      const next = updatePlatformExtensionGovernance({
        ...params,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setPlatformStore(next);
      onNotify?.('Platform governance updated');
      return next;
    },
    [currentMember, viewerUid, viewerName, viewerRole, onNotify]
  );

  const reportExtensionError = useCallback(
    (extensionId: string, errorMessage: string) => {
      if (!companyId || !currentMember) return;
      const next = recordExtensionRuntimeError({
        companyId,
        extensionId,
        errorMessage,
        actorUid: viewerUid,
        actorName: viewerName,
        actorRole: viewerRole,
      });
      setCompanyStore(next);
    },
    [companyId, currentMember, viewerUid, viewerName, viewerRole]
  );

  const buildSdkContextForExtension = useCallback(
    (entry: ResolvedCatalogExtension): ExtensionSdkContext | null => {
      if (!companyId || !entry.installation) return null;
      return createScopedExtensionSdkContext({
        companyId,
        viewerUid,
        viewerRole,
        currency,
        installation: entry.installation,
        governance: entry.governance,
        leads,
        activities,
        followUps,
        intelligenceMap,
        performanceReport,
        predictiveReport,
        integrationConnections,
        provenanceMap,
        onScheduleFollowUp,
      });
    },
    [
      companyId,
      viewerUid,
      viewerRole,
      currency,
      leads,
      activities,
      followUps,
      intelligenceMap,
      performanceReport,
      predictiveReport,
      integrationConnections,
      provenanceMap,
      onScheduleFollowUp,
    ]
  );

  const getExtensionsForSlot = useCallback(
    (slot: ExtensionPointType) =>
      activeInstalledExtensions
        .filter((entry) => entry.manifest.extensionPoints.includes(slot))
        .map((entry) => ({
          entry,
          module: getControlledExtensionModule(entry.manifest.id),
        }))
        .filter((pair) => pair.module !== null),
    [activeInstalledExtensions]
  );

  return {
    catalogExtensions,
    activeInstalledExtensions,
    companyAuditLogs: companyStore.auditLogs,
    platformAuditLogs: platformStore.auditLogs,
    installExtension,
    toggleExtensionEnabled,
    saveExtensionConfig,
    saveExtensionPermissions,
    upgradeExtensionVersion,
    uninstallExtension,
    updatePlatformGovernance,
    reportExtensionError,
    buildSdkContextForExtension,
    getExtensionsForSlot,
  };
}
