import {
  type ExternalLeadProvenance,
  type IntegrationActivityLogEntry,
  type IntegrationConnectionState,
  type IntegrationProviderId,
  type IntegrationStoreState,
  type SyncOperationSummary,
} from '../../types/integrations.ts';

const STORAGE_PREFIX = 'smartsales_integrations_v1_';
const MAX_SYNC_HISTORY = 100;
const MAX_ACTIVITY_LOGS = 150;
const MAX_PROVENANCE = 2000;

const FORBIDDEN_SECRET_KEYS = new Set([
  'token',
  'accessToken',
  'refreshToken',
  'clientSecret',
  'secret',
  'password',
  'apiKey',
  'privateKey',
]);

const memoryStoreByCompany = new Map<string, IntegrationStoreState>();

function emptyIntegrationStore(): IntegrationStoreState {
  return {
    connections: {},
    syncHistory: [],
    activityLogs: [],
    provenance: [],
  };
}

function hasBrowserLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function getStorageKey(companyId: string): string {
  return `${STORAGE_PREFIX}${companyId}`;
}

function stripForbiddenSecretKeys<T>(input: T): T {
  if (!input || typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.map((item) => stripForbiddenSecretKeys(item)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEYS.has(k)) continue;
    clean[k] = typeof v === 'object' && v !== null ? stripForbiddenSecretKeys(v) : v;
  }
  return clean as T;
}

export function loadIntegrationStore(companyId: string): IntegrationStoreState {
  if (!companyId) return emptyIntegrationStore();

  if (!hasBrowserLocalStorage()) {
    return memoryStoreByCompany.get(companyId) ?? emptyIntegrationStore();
  }

  try {
    const raw = window.localStorage.getItem(getStorageKey(companyId));
    if (!raw) return emptyIntegrationStore();
    const parsed = JSON.parse(raw) as Partial<IntegrationStoreState>;

    const connections: Record<string, IntegrationConnectionState> = {};
    if (parsed.connections && typeof parsed.connections === 'object') {
      for (const [providerId, conn] of Object.entries(parsed.connections)) {
        if (conn && conn.companyId === companyId) {
          connections[providerId] = stripForbiddenSecretKeys(conn);
        }
      }
    }

    const syncHistory = Array.isArray(parsed.syncHistory)
      ? parsed.syncHistory
          .filter((s) => s && s.companyId === companyId)
          .slice(0, MAX_SYNC_HISTORY)
      : [];

    const activityLogs = Array.isArray(parsed.activityLogs)
      ? parsed.activityLogs
          .filter((a) => a && a.companyId === companyId)
          .slice(0, MAX_ACTIVITY_LOGS)
      : [];

    const provenance = Array.isArray(parsed.provenance)
      ? parsed.provenance
          .filter((p) => p && p.companyId === companyId)
          .slice(0, MAX_PROVENANCE)
      : [];

    return {
      connections,
      syncHistory,
      activityLogs,
      provenance,
    };
  } catch {
    return emptyIntegrationStore();
  }
}

export function saveIntegrationStore(
  companyId: string,
  state: IntegrationStoreState
): IntegrationStoreState {
  if (!companyId) return emptyIntegrationStore();

  const cleanConnections: Record<string, IntegrationConnectionState> = {};
  for (const [key, conn] of Object.entries(state.connections)) {
    if (conn && conn.companyId === companyId) {
      cleanConnections[key] = stripForbiddenSecretKeys(conn);
    }
  }

  const normalized: IntegrationStoreState = {
    connections: cleanConnections,
    syncHistory: state.syncHistory
      .filter((s) => s.companyId === companyId)
      .slice(0, MAX_SYNC_HISTORY),
    activityLogs: state.activityLogs
      .filter((a) => a.companyId === companyId)
      .slice(0, MAX_ACTIVITY_LOGS),
    provenance: state.provenance
      .filter((p) => p.companyId === companyId)
      .slice(0, MAX_PROVENANCE),
  };

  if (!hasBrowserLocalStorage()) {
    memoryStoreByCompany.set(companyId, normalized);
    return normalized;
  }

  try {
    window.localStorage.setItem(
      getStorageKey(companyId),
      JSON.stringify(normalized)
    );
  } catch {
    memoryStoreByCompany.set(companyId, normalized);
  }
  return normalized;
}

export function upsertProviderConnectionState(
  companyId: string,
  connection: IntegrationConnectionState
): IntegrationStoreState {
  if (connection.companyId !== companyId) {
    throw new Error('Cross-tenant integration connection write blocked.');
  }
  const current = loadIntegrationStore(companyId);
  return saveIntegrationStore(companyId, {
    ...current,
    connections: {
      ...current.connections,
      [connection.providerId]: stripForbiddenSecretKeys(connection),
    },
  });
}

export function appendSyncOperationAndProvenance(params: {
  companyId: string;
  summary: SyncOperationSummary;
  newProvenance: ExternalLeadProvenance[];
  logEntry?: IntegrationActivityLogEntry;
  connectionPatch?: Partial<IntegrationConnectionState> & {
    providerId: IntegrationProviderId;
  };
}): IntegrationStoreState {
  const { companyId, summary, newProvenance, logEntry, connectionPatch } = params;
  if (summary.companyId !== companyId) {
    throw new Error('Cross-tenant sync summary write blocked.');
  }

  const current = loadIntegrationStore(companyId);
  const provByLeadId = new Map<string, ExternalLeadProvenance>();
  for (const existing of current.provenance) {
    if (existing.companyId === companyId) {
      provByLeadId.set(existing.smartSalesLeadId, existing);
    }
  }
  for (const item of newProvenance) {
    if (item.companyId === companyId) {
      provByLeadId.set(item.smartSalesLeadId, item);
    }
  }

  const nextConnections = { ...current.connections };
  if (connectionPatch && nextConnections[connectionPatch.providerId]) {
    nextConnections[connectionPatch.providerId] = {
      ...nextConnections[connectionPatch.providerId],
      ...connectionPatch,
      companyId,
    };
  }

  return saveIntegrationStore(companyId, {
    connections: nextConnections,
    syncHistory: [summary, ...current.syncHistory],
    activityLogs: logEntry
      ? [logEntry, ...current.activityLogs]
      : current.activityLogs,
    provenance: Array.from(provByLeadId.values()),
  });
}

export function appendIntegrationActivityLog(
  companyId: string,
  entry: IntegrationActivityLogEntry
): IntegrationStoreState {
  if (entry.companyId !== companyId) {
    throw new Error('Cross-tenant integration log write blocked.');
  }
  const current = loadIntegrationStore(companyId);
  return saveIntegrationStore(companyId, {
    ...current,
    activityLogs: [entry, ...current.activityLogs],
  });
}

export function clearMemoryIntegrationStoresForTest(): void {
  memoryStoreByCompany.clear();
}
