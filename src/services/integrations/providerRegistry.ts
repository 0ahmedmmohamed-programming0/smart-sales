import {
  type IntegrationConnectionState,
  type IntegrationProviderDefinition,
  type IntegrationProviderId,
} from '../../types/integrations.ts';
import { type IntegrationProviderAdapter } from './adapterInterface.ts';
import { PREPARED_ENTERPRISE_ADAPTERS } from './adapters/enterpriseAdapters.ts';
import { GoogleSheetsAdapter } from './adapters/googleSheetsAdapter.ts';

const googleSheetsAdapter = new GoogleSheetsAdapter();

const REGISTERED_ADAPTERS: IntegrationProviderAdapter[] = [
  googleSheetsAdapter,
  ...PREPARED_ENTERPRISE_ADAPTERS,
];

const ADAPTER_BY_ID = new Map<IntegrationProviderId, IntegrationProviderAdapter>(
  REGISTERED_ADAPTERS.map((adapter) => [adapter.definition.id, adapter])
);

export function listIntegrationAdapters(): IntegrationProviderAdapter[] {
  return [...REGISTERED_ADAPTERS];
}

export function listIntegrationDefinitions(): IntegrationProviderDefinition[] {
  return REGISTERED_ADAPTERS.map((a) => a.definition);
}

export function getIntegrationAdapter(
  providerId: IntegrationProviderId
): IntegrationProviderAdapter {
  const adapter = ADAPTER_BY_ID.get(providerId);
  if (!adapter) {
    throw new Error(`Unknown integration provider: ${providerId}`);
  }
  return adapter;
}

export function createDefaultConnectionState(params: {
  companyId: string;
  providerId: IntegrationProviderId;
  defaultAssigneeUid?: string;
}): IntegrationConnectionState {
  const adapter = getIntegrationAdapter(params.providerId);
  const def = adapter.definition;
  const now = new Date().toISOString();

  return {
    companyId: params.companyId,
    providerId: params.providerId,
    status: def.isLiveInCurrentRuntime ? 'Available' : 'Requires Configuration',
    connectedAccountLabel: null,
    connectedAt: null,
    lastSyncAt: null,
    lastSuccessfulSyncAt: null,
    lastError: null,
    lastCursorIso: null,
    syncSettings: {
      direction: def.capabilities.supportedSyncDirections[0] ?? 'one_way_import',
      bidirectionalApprovedByUid: null,
      bidirectionalApprovedAt: null,
      conflictPolicy: 'skip_if_newer_internal',
      duplicateMatchBy: 'external_id_then_email',
      defaultAssigneeUid: params.defaultAssigneeUid ?? '',
      defaultStatus: 'New',
      defaultSource: 'Inbound Web',
      resourceId: '',
      resourceLabel: '',
      sheetTabName: '',
      syncIntervalMinutes: 0,
    },
    fieldMappings: adapter.buildDefaultMappings(),
    updatedAt: now,
  };
}
