import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Lead, TeamMember, UserRole } from '../types/crm';
import type {
  ExternalLeadProvenance,
  FieldMappingRule,
  IntegrationConnectionState,
  IntegrationHealthSummary,
  IntegrationProviderId,
  IntegrationStoreState,
  IntegrationSyncSettings,
  SyncOperationSummary,
} from '../types/integrations';
import type { CreateLeadInput } from '../services/leadsService';
import { canManageIntegrations } from '../services/permissions';
import type { ProviderResourceSummary } from '../services/integrations/adapterInterface';
import {
  clearInMemoryGoogleSheetsToken,
  connectGoogleSheetsOAuth,
  getInMemoryGoogleSheetsAccessToken,
  getInMemoryGoogleSheetsSession,
} from '../services/integrations/googleWorkspaceAuth';
import {
  appendIntegrationActivityLog,
  appendSyncOperationAndProvenance,
  loadIntegrationStore,
  upsertProviderConnectionState,
} from '../services/integrations/integrationStorage';
import {
  createDefaultConnectionState,
  getIntegrationAdapter,
  listIntegrationDefinitions,
} from '../services/integrations/providerRegistry';
import {
  computeIntegrationHealthSummary,
  mapMappingsFromDetectedHeaders,
  runProviderSynchronization,
} from '../services/integrations/syncEngine';
import type { RunSynchronizationResult } from '../services/integrations/syncEngine';
import { buildProvenanceMap } from '../services/integrations/externalIntelligenceBridge';

interface UseIntegrationsParams {
  companyId: string | null;
  currentMember: TeamMember | null;
  leads: Lead[];
  onCreateImportedLead: (input: CreateLeadInput) => Promise<string>;
  onUpdateImportedLead: (
    leadId: string,
    updates: Partial<CreateLeadInput>
  ) => Promise<void>;
  onNotify?: (message: string) => void;
}

export function useIntegrations({
  companyId,
  currentMember,
  leads,
  onCreateImportedLead,
  onUpdateImportedLead,
  onNotify,
}: UseIntegrationsParams) {
  const [store, setStore] = useState<IntegrationStoreState>(() =>
    companyId
      ? loadIntegrationStore(companyId)
      : { connections: {}, syncHistory: [], activityLogs: [], provenance: [] }
  );
  const [syncingProviderId, setSyncingProviderId] =
    useState<IntegrationProviderId | null>(null);
  const [authVersion, setAuthVersion] = useState(0);

  useEffect(() => {
    if (!companyId) {
      setStore({
        connections: {},
        syncHistory: [],
        activityLogs: [],
        provenance: [],
      });
      return;
    }
    setStore(loadIntegrationStore(companyId));
  }, [companyId]);

  const definitions = useMemo(() => listIntegrationDefinitions(), []);

  const connectionsMap = useMemo(() => {
    const map: Record<IntegrationProviderId, IntegrationConnectionState> =
      {} as Record<IntegrationProviderId, IntegrationConnectionState>;
    if (!companyId) return map;

    const googleSession = currentMember
      ? getInMemoryGoogleSheetsSession(currentMember.uid)
      : { hasToken: false, accountEmail: null, grantedAt: null, scopes: [] };

    for (const def of definitions) {
      const stored = store.connections[def.id];
      const base =
        stored ??
        createDefaultConnectionState({
          companyId,
          providerId: def.id,
          defaultAssigneeUid: currentMember?.uid ?? '',
        });

      let computedStatus = base.status;
      if (syncingProviderId === def.id) {
        computedStatus = 'Synchronizing';
      } else if (def.id === 'google_sheets') {
        if (googleSession.hasToken) {
          computedStatus = base.lastError ? 'Error' : 'Connected';
        } else if (base.status === 'Connected') {
          // Volatile token is gone after reload; reflect honest disconnected/re-auth state
          computedStatus = 'Disconnected';
        }
      } else if (!def.isLiveInCurrentRuntime) {
        computedStatus = 'Requires Configuration';
      }

      map[def.id] = {
        ...base,
        status: computedStatus,
        connectedAccountLabel:
          def.id === 'google_sheets' && googleSession.hasToken
            ? googleSession.accountEmail ?? base.connectedAccountLabel
            : base.connectedAccountLabel,
      };
    }

    return map;
    // authVersion triggers re-evaluation when in-memory token changes
  }, [companyId, definitions, store.connections, currentMember, syncingProviderId, authVersion]);

  const healthSummary: IntegrationHealthSummary = useMemo(() => {
    if (!companyId) {
      return {
        connectedCount: 0,
        requiresConfigCount: definitions.filter((d) => !d.isLiveInCurrentRuntime).length,
        errorCount: 0,
        totalExternalRecordsSynced: 0,
        totalImports: 0,
        totalUpdates: 0,
        totalDuplicatesDetected: 0,
        totalConflictsDetected: 0,
        totalFailedOperations: 0,
        lastSuccessfulSyncAt: null,
      };
    }
    return computeIntegrationHealthSummary(companyId, {
      ...store,
      connections: connectionsMap,
    });
  }, [companyId, store, connectionsMap, definitions]);

  const provenanceMap: Map<string, ExternalLeadProvenance> = useMemo(() => {
    if (!companyId) return new Map();
    return buildProvenanceMap(companyId, store.provenance);
  }, [companyId, store.provenance]);

  const requireManagePermission = useCallback(
    (role: UserRole | undefined) => {
      if (!role || !canManageIntegrations(role)) {
        throw new Error(
          'Only Super Admins, Company Admins, or Sales Managers can modify integrations.'
        );
      }
    },
    []
  );

  const connectGoogleSheets = useCallback(async () => {
    if (!companyId || !currentMember) return;
    requireManagePermission(currentMember.role);

    const authRes = await connectGoogleSheetsOAuth();
    setAuthVersion((v) => v + 1);

    const existing = connectionsMap.google_sheets;
    const now = new Date().toISOString();
    const updatedConn: IntegrationConnectionState = {
      ...existing,
      status: 'Connected',
      connectedAccountLabel: authRes.accountEmail ?? currentMember.email,
      connectedAt: authRes.grantedAt,
      lastError: null,
      updatedAt: now,
    };

    upsertProviderConnectionState(companyId, updatedConn);
    const nextStore = appendIntegrationActivityLog(companyId, {
      id: `ilog_${Date.now()}`,
      companyId,
      providerId: 'google_sheets',
      eventType: 'oauth_connected',
      message: `Connected Google Sheets read-only access (${authRes.accountEmail ?? 'Google Account'}).`,
      actorUid: currentMember.uid,
      actorName: currentMember.fullName,
      createdAt: now,
    });
    setStore(nextStore);
    onNotify?.('Google Sheets connected for this session');
  }, [companyId, currentMember, connectionsMap.google_sheets, onNotify, requireManagePermission]);

  const disconnectProvider = useCallback(
    (providerId: IntegrationProviderId) => {
      if (!companyId || !currentMember) return;
      requireManagePermission(currentMember.role);

      if (providerId === 'google_sheets') {
        clearInMemoryGoogleSheetsToken(currentMember.uid);
        setAuthVersion((v) => v + 1);
      }

      const existing = connectionsMap[providerId];
      const now = new Date().toISOString();
      const updatedConn: IntegrationConnectionState = {
        ...existing,
        status: getIntegrationAdapter(providerId).definition.isLiveInCurrentRuntime
          ? 'Disconnected'
          : 'Requires Configuration',
        connectedAccountLabel: null,
        lastError: null,
        updatedAt: now,
      };

      upsertProviderConnectionState(companyId, updatedConn);
      const nextStore = appendIntegrationActivityLog(companyId, {
        id: `ilog_${Date.now()}`,
        companyId,
        providerId,
        eventType: 'oauth_disconnected',
        message: `Disconnected ${getIntegrationAdapter(providerId).definition.name} session.`,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
        createdAt: now,
      });
      setStore(nextStore);
      onNotify?.(`${getIntegrationAdapter(providerId).definition.name} disconnected`);
    },
    [companyId, currentMember, connectionsMap, onNotify, requireManagePermission]
  );

  const updateProviderSettings = useCallback(
    (
      providerId: IntegrationProviderId,
      syncSettings: IntegrationSyncSettings,
      fieldMappings?: FieldMappingRule[]
    ) => {
      if (!companyId || !currentMember) return;
      requireManagePermission(currentMember.role);

      const existing = connectionsMap[providerId];
      const now = new Date().toISOString();
      const nextConn: IntegrationConnectionState = {
        ...existing,
        syncSettings,
        fieldMappings: fieldMappings ?? existing.fieldMappings,
        updatedAt: now,
      };
      const nextStore = upsertProviderConnectionState(companyId, nextConn);
      setStore(nextStore);
    },
    [companyId, currentMember, connectionsMap, requireManagePermission]
  );

  const updateProviderMappings = useCallback(
    (providerId: IntegrationProviderId, fieldMappings: FieldMappingRule[]) => {
      if (!companyId || !currentMember) return;
      requireManagePermission(currentMember.role);

      const existing = connectionsMap[providerId];
      const now = new Date().toISOString();
      upsertProviderConnectionState(companyId, {
        ...existing,
        fieldMappings,
        updatedAt: now,
      });
      const nextStore = appendIntegrationActivityLog(companyId, {
        id: `ilog_${Date.now()}`,
        companyId,
        providerId,
        eventType: 'mapping_updated',
        message: `Updated ${fieldMappings.filter((m) => m.targetField !== 'ignore').length} field mapping(s).`,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
        createdAt: now,
      });
      setStore(nextStore);
      onNotify?.('Field mappings saved');
    },
    [companyId, currentMember, connectionsMap, onNotify, requireManagePermission]
  );

  const inspectProviderResource = useCallback(
    async (
      providerId: IntegrationProviderId,
      syncSettingsOverride?: IntegrationSyncSettings
    ): Promise<ProviderResourceSummary> => {
      if (!companyId || !currentMember) {
        throw new Error('Workspace session is not active.');
      }
      requireManagePermission(currentMember.role);

      const adapter = getIntegrationAdapter(providerId);
      if (!adapter.inspectResource) {
        throw new Error(`${adapter.definition.name} does not support live resource inspection.`);
      }

      const accessToken =
        providerId === 'google_sheets'
          ? getInMemoryGoogleSheetsAccessToken(currentMember.uid)
          : null;

      const effectiveSettings =
        syncSettingsOverride ?? connectionsMap[providerId].syncSettings;

      const summary = await adapter.inspectResource({
        companyId,
        actorUid: currentMember.uid,
        accessToken,
        syncSettings: effectiveSettings,
      });

      const selectedTab =
        effectiveSettings.sheetTabName &&
        summary.tabs.some((t) => t.title === effectiveSettings.sheetTabName)
          ? effectiveSettings.sheetTabName
          : summary.tabs[0]?.title ?? '';

      const updatedSettings: IntegrationSyncSettings = {
        ...effectiveSettings,
        resourceId: summary.resourceId,
        resourceLabel: summary.resourceTitle,
        sheetTabName: selectedTab,
      };

      // Fetch first row headers automatically if possible for smart default mapping
      let nextMappings = connectionsMap[providerId].fieldMappings;
      try {
        const previewFetch = await adapter.fetchExternalRecords({
          companyId,
          actorUid: currentMember.uid,
          accessToken,
          syncSettings: updatedSettings,
        });
        if (previewFetch.headers.length > 0) {
          nextMappings = mapMappingsFromDetectedHeaders(
            providerId,
            previewFetch.headers,
            connectionsMap[providerId].fieldMappings
          );
        }
      } catch {
        // Metadata inspection succeeded; row fetch errors surface during preview/sync
      }

      const nextStore = upsertProviderConnectionState(companyId, {
        ...connectionsMap[providerId],
        lastError: null,
        syncSettings: updatedSettings,
        fieldMappings: nextMappings,
        updatedAt: new Date().toISOString(),
      });
      setStore(nextStore);

      return summary;
    },
    [companyId, currentMember, connectionsMap, requireManagePermission]
  );

  const executeSync = useCallback(
    async (params: {
      providerId: IntegrationProviderId;
      mode: SyncOperationSummary['mode'];
      dryRun: boolean;
      onlyExternalIds?: string[];
    }): Promise<RunSynchronizationResult> => {
      if (!companyId || !currentMember) {
        throw new Error('Workspace session is not active.');
      }
      requireManagePermission(currentMember.role);

      const { providerId, mode, dryRun, onlyExternalIds } = params;
      const connection = connectionsMap[providerId];
      const accessToken =
        providerId === 'google_sheets'
          ? getInMemoryGoogleSheetsAccessToken(currentMember.uid)
          : null;

      setSyncingProviderId(providerId);
      try {
        const result = await runProviderSynchronization({
          companyId,
          providerId,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          actorRole: currentMember.role,
          accessToken,
          connection,
          existingLeads: leads,
          existingProvenance: store.provenance,
          mode,
          dryRun,
          onlyExternalIds,
          mutations: dryRun
            ? undefined
            : {
                createImportedLead: onCreateImportedLead,
                updateImportedLead: onUpdateImportedLead,
              },
        });

        const nextMappings =
          result.detectedHeaders.length > 0
            ? mapMappingsFromDetectedHeaders(
                providerId,
                result.detectedHeaders,
                connection.fieldMappings
              )
            : connection.fieldMappings;

        const now = new Date().toISOString();
        const nextStore = appendSyncOperationAndProvenance({
          companyId,
          summary: result.summary,
          newProvenance: result.newProvenance,
          connectionPatch: {
            providerId,
            fieldMappings: nextMappings,
            status:
              result.summary.status === 'failed'
                ? 'Error'
                : accessToken
                  ? 'Connected'
                  : connection.status,
            lastSyncAt: now,
            lastSuccessfulSyncAt:
              dryRun || result.summary.status === 'failed'
                ? connection.lastSuccessfulSyncAt
                : result.summary.completedAt,
            lastCursorIso:
              dryRun || result.summary.status === 'failed'
                ? connection.lastCursorIso
                : result.summary.completedAt,
            lastError:
              result.summary.status === 'failed'
                ? result.summary.errors[0]?.message ?? 'Synchronization failed.'
                : null,
            updatedAt: now,
          },
          logEntry: {
            id: `ilog_${Date.now()}`,
            companyId,
            providerId,
            eventType: dryRun
              ? 'sync_previewed'
              : result.summary.status === 'failed'
                ? 'sync_failed'
                : 'sync_completed',
            message: dryRun
              ? `Previewed ${result.summary.totalFetched} row(s) (${result.summary.importedCount} new, ${result.summary.updatedCount} updates, ${result.summary.conflictCount} conflicts).`
              : `Synced ${result.summary.importedCount} new and ${result.summary.updatedCount} updated lead(s) from ${result.summary.resourceLabel}.`,
            actorUid: currentMember.uid,
            actorName: currentMember.fullName,
            createdAt: now,
          },
        });
        setStore(nextStore);

        if (!dryRun) {
          onNotify?.(
            `Sync finished: ${result.summary.importedCount} imported, ${result.summary.updatedCount} updated`
          );
        }

        return result;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Synchronization failed.';
        const now = new Date().toISOString();
        upsertProviderConnectionState(companyId, {
          ...connection,
          status: 'Error',
          lastSyncAt: now,
          lastError: message,
          updatedAt: now,
        });
        const nextStore = appendIntegrationActivityLog(companyId, {
          id: `ilog_${Date.now()}`,
          companyId,
          providerId,
          eventType: 'sync_failed',
          message,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          createdAt: now,
        });
        setStore(nextStore);
        throw err;
      } finally {
        setSyncingProviderId(null);
      }
    },
    [
      companyId,
      currentMember,
      connectionsMap,
      leads,
      store.provenance,
      onCreateImportedLead,
      onUpdateImportedLead,
      onNotify,
      requireManagePermission,
    ]
  );

  const hasLiveGoogleToken = Boolean(
    currentMember && getInMemoryGoogleSheetsAccessToken(currentMember.uid)
  );

  return {
    definitions,
    connectionsMap,
    syncHistory: store.syncHistory,
    activityLogs: store.activityLogs,
    provenance: store.provenance,
    provenanceMap,
    healthSummary,
    syncingProviderId,
    hasLiveGoogleToken,
    connectGoogleSheets,
    disconnectProvider,
    updateProviderSettings,
    updateProviderMappings,
    inspectProviderResource,
    executeSync,
  };
}
