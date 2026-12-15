import { AgentSecurityError } from '../../types/agents.ts';
import type {
  AgentApprovalItem,
  AgentAuditEntry,
  AgentConfigRecord,
  AgentId,
  AgentMemoryEntry,
  AgentStorageDiagnostics,
  AgentStoreState,
  AutonomyLevel,
} from '../../types/agents.ts';
import type { UserRole } from '../../types/crm.ts';
import { canConfigureAgents, canViewAllCompanyLeads } from '../permissions.ts';
import { AGENT_DEFINITIONS } from './agentCatalog.ts';
import { computeApprovalPayloadHash } from './toolRegistry.ts';

export const CURRENT_AGENT_STORAGE_SCHEMA_VERSION = 2;
const STORAGE_PREFIX = 'smartsales_agents_v1_';
const MAX_TASKS = 60;
const MAX_APPROVALS = 80;
const MAX_MEMORY = 100;
const MAX_AUDIT = 120;
const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

const memoryStoreFallback = new Map<string, AgentStoreState>();

function hasBrowserLocalStorage(): boolean {
  try {
    return (
      typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
    );
  } catch {
    return false;
  }
}

function defaultDiagnostics(
  overrides?: Partial<AgentStorageDiagnostics>
): AgentStorageDiagnostics {
  return {
    schemaVersion: CURRENT_AGENT_STORAGE_SCHEMA_VERSION,
    persistenceMode: 'browser_local_cache_only',
    browserStorageAvailable: hasBrowserLocalStorage(),
    quotaExceeded: false,
    corruptionDetected: false,
    tamperingDetected: false,
    ...overrides,
  };
}

export function buildDefaultAgentConfigs(
  companyId: string
): Record<AgentId, AgentConfigRecord> {
  const now = new Date().toISOString();
  const out = {} as Record<AgentId, AgentConfigRecord>;

  (Object.keys(AGENT_DEFINITIONS) as AgentId[]).forEach((agentId) => {
    const def = AGENT_DEFINITIONS[agentId];
    // Browser defaults are strictly safe L1 or L2
    const safeDefault = Math.min(2, def.defaultAutonomyLevel) as AutonomyLevel;
    out[agentId] = {
      companyId,
      agentId,
      status: 'active',
      autonomyLevel: safeDefault,
      enabledTools: [...def.allowedTools],
      autoExecuteInternalTools: [],
      allowPreAuthorizedAssignment: false,
      policyAuthority: 'client_clamped_safe_mode',
      updatedByUid: 'system_default',
      updatedByName: 'Platform Policy',
      updatedAt: now,
    };
  });

  return out;
}

export function emptyAgentStore(
  companyId: string,
  diagnostics?: AgentStorageDiagnostics
): AgentStoreState {
  return {
    schemaVersion: CURRENT_AGENT_STORAGE_SCHEMA_VERSION,
    companyId,
    emergencyStop: false,
    configs: buildDefaultAgentConfigs(companyId),
    tasks: [],
    approvals: [],
    memory: [],
    auditLogs: [],
    diagnostics: diagnostics ?? defaultDiagnostics(),
  };
}

function clampConfigForLocalCache(
  config: AgentConfigRecord
): AgentConfigRecord {
  const def = AGENT_DEFINITIONS[config.agentId];
  const allowedSet = new Set(def.allowedTools);
  return {
    ...config,
    autonomyLevel: Math.min(2, Math.max(1, config.autonomyLevel)) as AutonomyLevel,
    enabledTools: config.enabledTools.filter((t) => allowedSet.has(t)),
    autoExecuteInternalTools: [],
    allowPreAuthorizedAssignment: false,
    policyAuthority: 'client_clamped_safe_mode',
  };
}

function clampAllConfigsForLocalCache(
  configs: Record<AgentId, AgentConfigRecord>
): Record<AgentId, AgentConfigRecord> {
  const out = {} as Record<AgentId, AgentConfigRecord>;
  (Object.keys(AGENT_DEFINITIONS) as AgentId[]).forEach((id) => {
    out[id] = clampConfigForLocalCache(configs[id]);
  });
  return out;
}

function sanitizeApprovalFromStorage(
  raw: unknown,
  companyId: string,
  nowMs: number
): { item: AgentApprovalItem | null; tampered: boolean } {
  if (!raw || typeof raw !== 'object') {
    return { item: null, tampered: true };
  }
  const candidate = raw as Partial<AgentApprovalItem>;
  if (
    candidate.companyId !== companyId ||
    !candidate.id ||
    !candidate.taskId ||
    !candidate.agentId ||
    !candidate.payload ||
    !candidate.payload.kind ||
    !candidate.payload.leadId
  ) {
    return { item: null, tampered: true };
  }

  const computedHash = computeApprovalPayloadHash(candidate.payload);
  let tampered = false;
  if (candidate.payloadHash && candidate.payloadHash !== computedHash) {
    tampered = true;
  }

  const requestedMs = Date.parse(candidate.requestedAt || '');
  const expiresAt =
    candidate.expiresAt && !Number.isNaN(Date.parse(candidate.expiresAt))
      ? candidate.expiresAt
      : new Date(
          (Number.isNaN(requestedMs) ? nowMs : requestedMs) + DEFAULT_APPROVAL_TTL_MS
        ).toISOString();

  let status = candidate.status ?? 'pending';
  if (status === 'pending' && Date.parse(expiresAt) <= nowMs) {
    status = 'expired';
  }

  return {
    item: {
      id: candidate.id,
      companyId,
      taskId: candidate.taskId,
      agentId: candidate.agentId,
      agentName: candidate.agentName || AGENT_DEFINITIONS[candidate.agentId]?.name || 'Agent',
      payload: candidate.payload,
      payloadHash: candidate.payloadHash || computedHash,
      status: tampered ? 'failed' : status,
      requestedByUid: candidate.requestedByUid || 'unknown',
      requestedByName: candidate.requestedByName || 'Unknown User',
      requestedAt: candidate.requestedAt || new Date(nowMs).toISOString(),
      expiresAt,
      serverRegistered: Boolean(candidate.serverRegistered),
      reviewedByUid: candidate.reviewedByUid,
      reviewedByName: candidate.reviewedByName,
      reviewedAt: candidate.reviewedAt,
      revokedByUid: candidate.revokedByUid,
      revokedAt: candidate.revokedAt,
      executionResult: tampered
        ? 'Blocked: stored approval payload hash mismatch detected.'
        : candidate.executionResult,
      error: tampered
        ? 'Integrity check failed for locally cached approval payload.'
        : candidate.error,
    },
    tampered,
  };
}

export function loadAgentStore(companyId: string): AgentStoreState {
  if (!companyId) return emptyAgentStore('');

  if (!hasBrowserLocalStorage()) {
    return memoryStoreFallback.get(companyId) ?? emptyAgentStore(companyId);
  }

  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${companyId}`);
    if (!raw) return emptyAgentStore(companyId);

    const parsed = JSON.parse(raw) as Partial<AgentStoreState>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const fallback = emptyAgentStore(
        companyId,
        defaultDiagnostics({
          corruptionDetected: true,
          warningMessage:
            'Corrupted browser agent cache was detected and reset to safe defaults.',
        })
      );
      return fallback;
    }

    const parsedVersion = Number(parsed.schemaVersion ?? 1);
    const migratedFromVersion =
      parsedVersion < CURRENT_AGENT_STORAGE_SCHEMA_VERSION
        ? parsedVersion
        : undefined;

    let tamperingDetected = false;
    let corruptionDetected = false;
    const defaults = buildDefaultAgentConfigs(companyId);
    const mergedConfigs = { ...defaults };

    if (parsed.configs && typeof parsed.configs === 'object') {
      (Object.keys(AGENT_DEFINITIONS) as AgentId[]).forEach((id) => {
        const stored = parsed.configs?.[id];
        if (!stored || typeof stored !== 'object') return;
        if (stored.companyId !== companyId) {
          tamperingDetected = true;
          return;
        }
        const def = AGENT_DEFINITIONS[id];
        const allowedSet = new Set(def.allowedTools);
        const rawAutonomy = Number(stored.autonomyLevel);
        if (
          !Number.isFinite(rawAutonomy) ||
          rawAutonomy > 2 ||
          (Array.isArray(stored.autoExecuteInternalTools) &&
            stored.autoExecuteInternalTools.length > 0) ||
          stored.allowPreAuthorizedAssignment === true
        ) {
          // Local cache is never allowed to grant L3/L4 or autonomous write flags
          tamperingDetected = true;
        }

        mergedConfigs[id] = {
          ...defaults[id],
          ...stored,
          status: stored.status === 'paused' ? 'paused' : 'active',
          autonomyLevel: Math.min(
            2,
            Math.max(1, Number.isFinite(rawAutonomy) ? rawAutonomy : defaults[id].autonomyLevel)
          ) as AutonomyLevel,
          enabledTools: Array.isArray(stored.enabledTools)
            ? stored.enabledTools.filter((t) => allowedSet.has(t))
            : defaults[id].enabledTools,
          autoExecuteInternalTools: [],
          allowPreAuthorizedAssignment: false,
          policyAuthority: 'client_clamped_safe_mode',
        };
      });
    }

    const nowMs = Date.now();
    const memory: AgentMemoryEntry[] = Array.isArray(parsed.memory)
      ? parsed.memory
          .filter(
            (m): m is AgentMemoryEntry =>
              Boolean(
                m &&
                  typeof m === 'object' &&
                  m.companyId === companyId &&
                  (!m.expiresAt || Date.parse(m.expiresAt) > nowMs)
              )
          )
          .map((m) => ({
            ...m,
            storageLabel: 'browser_local_memory' as const,
          }))
      : [];

    const approvals: AgentApprovalItem[] = [];
    if (Array.isArray(parsed.approvals)) {
      for (const item of parsed.approvals.slice(0, MAX_APPROVALS)) {
        const res = sanitizeApprovalFromStorage(item, companyId, nowMs);
        if (res.tampered) {
          tamperingDetected = true;
        }
        if (res.item) {
          approvals.push(res.item);
        } else {
          corruptionDetected = true;
        }
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    let recoveredInterruptedCount = 0;
    const tasks = Array.isArray(parsed.tasks)
      ? parsed.tasks
          .filter((t) => Boolean(t && typeof t === 'object' && t.companyId === companyId))
          .slice(0, MAX_TASKS)
          .map((t) => {
            const committedWritesCount =
              typeof t.committedWritesCount === 'number' ? t.committedWritesCount : 0;
            if (t.status === 'running' || t.status === 'pending') {
              recoveredInterruptedCount += 1;
              return {
                ...t,
                status: 'interrupted' as const,
                committedWritesCount,
                requiresRecoveryReview: true,
                interruptedReason:
                  t.interruptedReason ||
                  'Task was interrupted by page reload or session restart before completion. Remaining writes will NOT replay automatically.',
                resultSummary:
                  t.resultSummary ||
                  'Interrupted prior to completion; review committed writes before starting a new task.',
                updatedAt: nowIso,
              };
            }
            return {
              ...t,
              committedWritesCount,
            };
          })
      : [];

    const auditLogs: AgentAuditEntry[] = Array.isArray(parsed.auditLogs)
      ? parsed.auditLogs
          .filter((l) => Boolean(l && typeof l === 'object' && l.companyId === companyId))
          .slice(0, MAX_AUDIT)
          .map((l) => ({
            ...l,
            origin: l.origin || 'client_operational_log',
          }))
      : [];

    const warnings: string[] = [];
    if (tamperingDetected) {
      warnings.push(
        'Browser storage integrity anomaly detected; autonomous policies clamped to safe L1/L2 mode pending server validation.'
      );
    }
    if (corruptionDetected) {
      warnings.push('Malformed cached approval items were skipped.');
    }
    if (recoveredInterruptedCount > 0) {
      warnings.push(
        `Recovered ${recoveredInterruptedCount} interrupted task(s) from prior browser session without replaying pending CRM writes.`
      );
    }

    const loaded: AgentStoreState = {
      schemaVersion: CURRENT_AGENT_STORAGE_SCHEMA_VERSION,
      companyId,
      emergencyStop: Boolean(parsed.emergencyStop),
      emergencyStopReason: parsed.emergencyStopReason,
      emergencyStoppedByName: parsed.emergencyStoppedByName,
      emergencyStoppedAt: parsed.emergencyStoppedAt,
      configs: mergedConfigs,
      tasks,
      approvals,
      memory: memory.slice(0, MAX_MEMORY),
      auditLogs,
      diagnostics: defaultDiagnostics({
        corruptionDetected,
        tamperingDetected,
        migratedFromVersion,
        warningMessage: warnings.length > 0 ? warnings.join(' ') : undefined,
      }),
    };

    if (migratedFromVersion !== undefined) {
      return saveAgentStore(companyId, loaded);
    }

    return loaded;
  } catch {
    return emptyAgentStore(
      companyId,
      defaultDiagnostics({
        corruptionDetected: true,
        warningMessage:
          'Failed to parse browser agent cache; restored safe empty state.',
      })
    );
  }
}

export function saveAgentStore(
  companyId: string,
  state: AgentStoreState
): AgentStoreState {
  if (!companyId) return emptyAgentStore('');

  // In-memory store retains full state passed by caller (including server-synced L3/L4 if active in session)
  const normalizedInMemory: AgentStoreState = {
    ...state,
    schemaVersion: CURRENT_AGENT_STORAGE_SCHEMA_VERSION,
    companyId,
    tasks: state.tasks
      .filter((t) => t.companyId === companyId)
      .slice(0, MAX_TASKS),
    approvals: state.approvals
      .filter((a) => a.companyId === companyId)
      .slice(0, MAX_APPROVALS),
    memory: state.memory
      .filter((m) => m.companyId === companyId)
      .slice(0, MAX_MEMORY),
    auditLogs: state.auditLogs
      .filter((l) => l.companyId === companyId)
      .slice(0, MAX_AUDIT),
    diagnostics: state.diagnostics ?? defaultDiagnostics(),
  };

  if (!hasBrowserLocalStorage()) {
    memoryStoreFallback.set(companyId, normalizedInMemory);
    return normalizedInMemory;
  }

  // Browser localStorage ONLY stores clamped safe-mode L1/L2 config cache so tampering/stale cache cannot elevate autonomy
  const safeCachePayload: AgentStoreState = {
    ...normalizedInMemory,
    configs: clampAllConfigsForLocalCache(normalizedInMemory.configs),
  };

  try {
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${companyId}`,
      JSON.stringify(safeCachePayload)
    );
    return normalizedInMemory;
  } catch {
    // Handle QuotaExceededError cleanly: compact history & retry once
    try {
      const compacted: AgentStoreState = {
        ...safeCachePayload,
        tasks: safeCachePayload.tasks.slice(0, 15),
        approvals: safeCachePayload.approvals.slice(0, 25),
        memory: safeCachePayload.memory.slice(0, 25),
        auditLogs: safeCachePayload.auditLogs.slice(0, 40),
      };
      window.localStorage.setItem(
        `${STORAGE_PREFIX}${companyId}`,
        JSON.stringify(compacted)
      );
      return {
        ...normalizedInMemory,
        diagnostics: defaultDiagnostics({
          ...(normalizedInMemory.diagnostics || {}),
          quotaExceeded: true,
          warningMessage:
            'Browser storage quota limit reached; older cached agent history was compacted.',
        }),
      };
    } catch {
      memoryStoreFallback.set(companyId, normalizedInMemory);
      return {
        ...normalizedInMemory,
        diagnostics: defaultDiagnostics({
          ...(normalizedInMemory.diagnostics || {}),
          quotaExceeded: true,
          warningMessage:
            'Browser localStorage write failed (quota exceeded); running with in-memory session cache only.',
        }),
      };
    }
  }
}

export function getVisibleMemoryEntries(params: {
  store: AgentStoreState;
  viewerUid: string;
  viewerRole: UserRole;
  nowMs?: number;
}): AgentMemoryEntry[] {
  const isCompanyWide = canViewAllCompanyLeads(params.viewerRole);
  const nowMs = params.nowMs ?? Date.now();
  return params.store.memory.filter((m) => {
    if (m.companyId !== params.store.companyId) return false;
    if (m.expiresAt) {
      const expMs = Date.parse(m.expiresAt);
      if (Number.isNaN(expMs) || expMs <= nowMs) {
        return false;
      }
    }
    if (isCompanyWide) return true;
    return m.visibilityScope === 'company' || m.ownerUid === params.viewerUid;
  });
}

export function deleteAgentMemoryEntry(params: {
  companyId: string;
  memoryId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): AgentStoreState {
  const store = loadAgentStore(params.companyId);
  const target = store.memory.find((m) => m.id === params.memoryId);
  if (!target) return store;

  if (!canConfigureAgents(params.actorRole) && target.ownerUid !== params.actorUid) {
    throw new AgentSecurityError({
      code: 'PERMISSION_DENIED',
      message: 'You can only delete your own agent memory items.',
    });
  }

  const audit: AgentAuditEntry = {
    id: `ag_audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    companyId: params.companyId,
    agentId: target.agentId,
    actionClassification: 'governance',
    origin: 'client_operational_log',
    action: 'memory_purged',
    details: `Deleted browser-local agent memory item "${target.title}".`,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    createdAt: new Date().toISOString(),
  };

  return saveAgentStore(params.companyId, {
    ...store,
    memory: store.memory.filter((m) => m.id !== params.memoryId),
    auditLogs: [audit, ...store.auditLogs],
  });
}

export function purgeCompanyAgentMemory(params: {
  companyId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): AgentStoreState {
  if (!canConfigureAgents(params.actorRole)) {
    throw new AgentSecurityError({
      code: 'PERMISSION_DENIED',
      message: 'Only managers or administrators can purge company agent memory.',
    });
  }
  const store = loadAgentStore(params.companyId);
  const audit: AgentAuditEntry = {
    id: `ag_audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    companyId: params.companyId,
    actionClassification: 'governance',
    origin: 'client_operational_log',
    action: 'memory_purged',
    details: `Purged ${store.memory.length} browser-local agent memory entries.`,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    createdAt: new Date().toISOString(),
  };
  return saveAgentStore(params.companyId, {
    ...store,
    memory: [],
    auditLogs: [audit, ...store.auditLogs],
  });
}

export function clearMemoryAgentStoresForTest(): void {
  memoryStoreFallback.clear();
}
