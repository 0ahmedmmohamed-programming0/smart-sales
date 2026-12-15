import {
  type AutomationNotification,
  type WorkflowExecutionRecord,
  type WorkflowRule,
  type WorkflowStoreState,
} from '../types/automation.ts';

const STORAGE_PREFIX = 'smartsales_automation_v1_';
const MAX_EXECUTIONS = 200;
const MAX_DEDUPE_KEYS = 500;
const MAX_NOTIFICATIONS = 50;

const memoryFallbackStore = new Map<string, WorkflowStoreState>();

function emptyStore(): WorkflowStoreState {
  return {
    workflows: [],
    executions: [],
    processedDedupeKeys: [],
    notifications: [],
  };
}

function getStorageKey(companyId: string): string {
  return `${STORAGE_PREFIX}${companyId}`;
}

function hasBrowserLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadWorkflowStore(companyId: string): WorkflowStoreState {
  if (!companyId) return emptyStore();

  if (!hasBrowserLocalStorage()) {
    return memoryFallbackStore.get(companyId) ?? emptyStore();
  }

  try {
    const raw = window.localStorage.getItem(getStorageKey(companyId));
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as Partial<WorkflowStoreState>;

    // Enforce strict tenant isolation when hydrating from browser storage
    const workflows = Array.isArray(parsed.workflows)
      ? parsed.workflows.filter((w) => w && w.companyId === companyId)
      : [];
    const executions = Array.isArray(parsed.executions)
      ? parsed.executions.filter((e) => e && e.companyId === companyId)
      : [];
    const processedDedupeKeys = Array.isArray(parsed.processedDedupeKeys)
      ? parsed.processedDedupeKeys.filter((k) => typeof k === 'string')
      : [];
    const notifications = Array.isArray(parsed.notifications)
      ? parsed.notifications.filter((n) => n && n.companyId === companyId)
      : [];

    return {
      workflows,
      executions,
      processedDedupeKeys,
      notifications,
    };
  } catch {
    return emptyStore();
  }
}

export function saveWorkflowStore(
  companyId: string,
  state: WorkflowStoreState
): WorkflowStoreState {
  if (!companyId) return emptyStore();

  const normalized: WorkflowStoreState = {
    workflows: state.workflows.filter((w) => w.companyId === companyId),
    executions: state.executions
      .filter((e) => e.companyId === companyId)
      .slice(0, MAX_EXECUTIONS),
    processedDedupeKeys: state.processedDedupeKeys.slice(-MAX_DEDUPE_KEYS),
    notifications: state.notifications
      .filter((n) => n.companyId === companyId)
      .slice(0, MAX_NOTIFICATIONS),
  };

  if (!hasBrowserLocalStorage()) {
    memoryFallbackStore.set(companyId, normalized);
    return normalized;
  }

  try {
    window.localStorage.setItem(
      getStorageKey(companyId),
      JSON.stringify(normalized)
    );
  } catch {
    memoryFallbackStore.set(companyId, normalized);
  }
  return normalized;
}

export function upsertWorkflowRule(
  companyId: string,
  rule: WorkflowRule
): WorkflowStoreState {
  if (rule.companyId !== companyId) {
    throw new Error('Cross-tenant workflow mutation blocked.');
  }
  const current = loadWorkflowStore(companyId);
  const idx = current.workflows.findIndex((w) => w.id === rule.id);
  const nextWorkflows =
    idx >= 0
      ? current.workflows.map((w) => (w.id === rule.id ? rule : w))
      : [rule, ...current.workflows];

  return saveWorkflowStore(companyId, {
    ...current,
    workflows: nextWorkflows,
  });
}

export function deleteWorkflowRule(
  companyId: string,
  workflowId: string
): WorkflowStoreState {
  const current = loadWorkflowStore(companyId);
  return saveWorkflowStore(companyId, {
    ...current,
    workflows: current.workflows.filter((w) => w.id !== workflowId),
  });
}

export function recordWorkflowExecutions(params: {
  companyId: string;
  executions: WorkflowExecutionRecord[];
  newDedupeKeys: string[];
  newNotifications: AutomationNotification[];
}): WorkflowStoreState {
  const { companyId, executions, newDedupeKeys, newNotifications } = params;
  const current = loadWorkflowStore(companyId);

  const mergedKeys = Array.from(
    new Set([...current.processedDedupeKeys, ...newDedupeKeys])
  );

  return saveWorkflowStore(companyId, {
    ...current,
    executions: [...executions, ...current.executions],
    processedDedupeKeys: mergedKeys,
    notifications: [...newNotifications, ...current.notifications],
  });
}

export function clearMemoryWorkflowStoresForTest(): void {
  memoryFallbackStore.clear();
}
