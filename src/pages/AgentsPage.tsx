import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  Database,
  History,
  Lock,
  OctagonAlert,
  PauseCircle,
  Play,
  PlayCircle,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  type AgentApprovalItem,
  type AgentAuditEntry,
  type AgentEngineMode,
  type AgentId,
  type AgentMemoryEntry,
  type AgentPolicyChangeEntry,
  type AgentStoreState,
  type AgentSystemHealthReport,
  type AgentTaskRecord,
  type AgentTaskStatus,
  type AgentToolId,
  type AutonomyLevel,
} from '../types/agents';
import { type Lead, type UserRole } from '../types/crm';
import {
  AGENT_DEFINITIONS,
  AGENT_LIST,
  AUTONOMY_LEVEL_META,
} from '../services/agents/agentCatalog';
import { AGENT_TOOL_REGISTRY } from '../services/agents/toolRegistry';
import {
  canApproveAgentAction,
  canConfigureAgents,
} from '../services/permissions';
import { formatRelativeTime } from '../utils/formatters';
import {
  type AgentTaskFilterState,
  type GeminiHealthStatus,
} from '../hooks/useAgentOrchestration';

interface AgentsPageProps {
  currentUserUid: string;
  currentUserRole: UserRole;
  leads: Lead[];
  store: AgentStoreState;
  metrics: {
    totalTasks: number;
    completedCount: number;
    failedCount: number;
    waitingApprovalCount: number;
    cancelledCount: number;
    interruptedCount?: number;
    pendingApprovalsCount: number;
    avgDurationMs: number | null;
    activeAgentsCount: number;
  };
  visibleMemory: AgentMemoryEntry[];
  geminiHealth: GeminiHealthStatus;
  healthReport?: AgentSystemHealthReport;
  serverAuditLogs?: AgentAuditEntry[];
  policyHistory?: AgentPolicyChangeEntry[];
  mergedTasks?: AgentTaskRecord[];
  taskFilters?: AgentTaskFilterState;
  taskLoading?: boolean;
  taskNextCursor?: string;
  taskTotalMatched?: number;
  onApplyTaskFilters?: (filters: AgentTaskFilterState) => void;
  onLoadMoreTasks?: () => void;
  running: boolean;
  error: string | null;
  onClearError: () => void;
  onLaunchTask: (input: {
    agentId: AgentId;
    workflowType: 'single_agent' | 'multi_agent_deal_review';
    objective: string;
    targetLeadId?: string;
    priority: 'Low' | 'Normal' | 'High';
    engineMode: AgentEngineMode;
  }) => Promise<AgentTaskRecord | null>;
  onReviewApproval: (
    approvalId: string,
    decision: 'approve' | 'reject'
  ) => Promise<void>;
  onRevokeApproval?: (approvalId: string) => Promise<void>;
  onCancelTask: (taskId: string) => void;
  onUpdateConfig: (
    agentId: AgentId,
    updates: {
      status?: 'active' | 'paused';
      autonomyLevel?: AutonomyLevel;
      enabledTools?: AgentToolId[];
      autoExecuteInternalTools?: AgentToolId[];
      allowPreAuthorizedAssignment?: boolean;
    }
  ) => void | Promise<void>;
  onToggleEmergencyStop: (enabled: boolean, reason?: string) => void | Promise<void>;
  onDeleteMemory: (memoryId: string) => void;
  onPurgeMemory: () => void;
  onSelectLead?: (lead: Lead) => void;
}

type AgentsTab = 'control' | 'approvals' | 'agents' | 'memory';
type ApprovalHistoryFilter = 'all' | 'executed' | 'rejected' | 'revoked' | 'expired' | 'failed';

const TASK_STATUS_STYLE: Record<AgentTaskStatus, string> = {
  pending: 'bg-slate-100 text-slate-700 border-slate-200',
  running: 'bg-blue-50 text-blue-700 border-blue-200',
  waiting_for_approval: 'bg-amber-50 text-amber-800 border-amber-200',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
  interrupted: 'bg-orange-50 text-orange-800 border-orange-300',
};

const FACT_BASIS_LABEL: Record<
  'verified_crm_data' | 'statistical_estimate' | 'ai_synthesis',
  { label: string; style: string }
> = {
  verified_crm_data: {
    label: 'Verified CRM Data',
    style: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  statistical_estimate: {
    label: 'Statistical Estimate',
    style: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  ai_synthesis: {
    label: 'Gemini Synthesis',
    style: 'bg-violet-50 text-violet-700 border-violet-200',
  },
};

export function AgentsPage({
  currentUserUid,
  currentUserRole,
  leads,
  store,
  metrics,
  visibleMemory,
  geminiHealth,
  healthReport,
  serverAuditLogs = [],
  policyHistory = [],
  mergedTasks,
  taskFilters = {},
  taskLoading = false,
  taskNextCursor,
  taskTotalMatched,
  onApplyTaskFilters,
  onLoadMoreTasks,
  running,
  error,
  onClearError,
  onLaunchTask,
  onReviewApproval,
  onRevokeApproval,
  onCancelTask,
  onUpdateConfig,
  onToggleEmergencyStop,
  onDeleteMemory,
  onPurgeMemory,
  onSelectLead,
}: AgentsPageProps) {
  const [activeTab, setActiveTab] = useState<AgentsTab>('control');
  const [workflowType, setWorkflowType] = useState<
    'single_agent' | 'multi_agent_deal_review'
  >('multi_agent_deal_review');
  const [selectedAgentId, setSelectedAgentId] =
    useState<AgentId>('sales_manager');
  const [targetLeadId, setTargetLeadId] = useState<string>('');
  const [priority, setPriority] = useState<'Low' | 'Normal' | 'High'>('Normal');
  const [engineMode, setEngineMode] =
    useState<AgentEngineMode>('deterministic');
  const [objective, setObjective] = useState<string>(
    'Coordinate full lead review, qualification readiness, pipeline risk, and follow-up plan.'
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [reviewingApprovalId, setReviewingApprovalId] = useState<string | null>(
    null
  );
  const [approvalHistoryFilter, setApprovalHistoryFilter] =
    useState<ApprovalHistoryFilter>('all');

  const allowConfigure = canConfigureAgents(currentUserRole);
  const activeLeads = useMemo(
    () => leads.filter((l) => l.status !== 'Won' && l.status !== 'Lost'),
    [leads]
  );

  const displayedTasks = useMemo(
    () => mergedTasks ?? store.tasks,
    [mergedTasks, store.tasks]
  );

  const selectedTask = useMemo(() => {
    if (selectedTaskId) {
      const found = displayedTasks.find((t) => t.id === selectedTaskId);
      if (found) return found;
    }
    return displayedTasks[0] ?? null;
  }, [displayedTasks, selectedTaskId]);

  const pendingApprovals = useMemo(
    () => store.approvals.filter((a) => a.status === 'pending'),
    [store.approvals]
  );
  const reviewedApprovals = useMemo(
    () =>
      store.approvals.filter((a) => {
        if (a.status === 'pending') return false;
        if (approvalHistoryFilter === 'all') return true;
        if (approvalHistoryFilter === 'executed') {
          return a.status === 'executed' || a.status === 'approved';
        }
        return a.status === approvalHistoryFilter;
      }),
    [store.approvals, approvalHistoryFilter]
  );

  const handleSubmitTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await onLaunchTask({
      agentId: workflowType === 'multi_agent_deal_review' ? 'sales_manager' : selectedAgentId,
      workflowType,
      objective:
        objective.trim() ||
        AGENT_DEFINITIONS[
          workflowType === 'multi_agent_deal_review'
            ? 'sales_manager'
            : selectedAgentId
        ].objectives[0],
      targetLeadId: targetLeadId || undefined,
      priority,
      engineMode,
    });
    if (created) {
      setSelectedTaskId(created.id);
    }
  };

  const handleApprovalDecision = async (
    item: AgentApprovalItem,
    decision: 'approve' | 'reject'
  ) => {
    setReviewingApprovalId(item.id);
    try {
      await onReviewApproval(item.id, decision);
    } finally {
      setReviewingApprovalId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Emergency Control */}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
              Autonomous AI Sales Agents
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              <Cpu className="h-3.5 w-3.5 text-blue-600" />
              Deterministic Orchestrator Active
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-medium ${
                geminiHealth.geminiConfigured
                  ? 'border-violet-200 bg-violet-50 text-violet-700'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {geminiHealth.geminiConfigured
                ? `Gemini (${geminiHealth.model}) Connected`
                : 'Gemini Optional (Server Key Not Set)'}
            </span>
          </div>
          <p className="text-sm text-slate-600">
            Deploy specialized agents within strict company isolation, RBAC tool
            boundaries, prompt-injection defense, and human approval gates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {allowConfigure ? (
            <button
              type="button"
              onClick={() =>
                onToggleEmergencyStop(
                  !store.emergencyStop,
                  store.emergencyStop
                    ? undefined
                    : 'Manual Emergency Stop activated from Agent Control Center.'
                )
              }
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                store.emergencyStop
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-rose-600 text-white hover:bg-rose-700'
              }`}
            >
              <OctagonAlert className="h-4 w-4" />
              {store.emergencyStop ? 'Clear Emergency Stop' : 'Emergency Stop All Agents'}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
              <Lock className="h-3.5 w-3.5" />
              Rep Scope (Approval & Policy Managed by Admins)
            </span>
          )}
        </div>
      </div>

      {/* Honest System Readiness & Persistence Diagnostics */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 space-y-2.5">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <span className="font-semibold text-slate-900">Persistence Mode: </span>
            <span
              className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                healthReport?.durableCloudPersistenceAvailable
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : healthReport?.trustedBackendAvailable
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              {healthReport?.persistenceMode === 'firestore_durable_plus_client_cache'
                ? 'Cloud-Persisted (Firestore)'
                : healthReport?.persistenceMode ===
                    'server_memory_ephemeral_plus_client_cache'
                  ? 'Temporary In-Memory + Browser Cache'
                  : 'Browser-Local Cache Only'}
            </span>
          </div>
          <div>
            <span className="font-semibold text-slate-900">Backend Project: </span>
            <span className="font-mono text-slate-800">
              {healthReport?.firebaseProjectId || 'Not configured'}
            </span>
            {healthReport?.intendedFirebaseProjectId && (
              <span
                className={`ml-1.5 inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                  healthReport.projectAligned
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {healthReport.projectAligned
                  ? `Aligned (${healthReport.intendedFirebaseProjectId})`
                  : `Target: ${healthReport.intendedFirebaseProjectId}`}
              </span>
            )}
          </div>
          <div>
            <span className="font-semibold text-slate-900">Firestore Governance: </span>
            <span
              className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                healthReport?.backendFirestoreConnectivity === 'verified'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : healthReport?.schemaApprovalRequired
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {healthReport?.backendFirestoreConnectivity === 'verified'
                ? 'Cloud-Persisted & Verified'
                : healthReport?.schemaApprovalRequired
                  ? 'Blocked Pending Schema Approval'
                  : 'Unavailable'}
            </span>
          </div>
          <div>
            <span className="font-semibold text-slate-900">Emergency Stop Source: </span>
            <span>
              {healthReport?.emergencyStopStateSource === 'firestore_verified'
                ? 'Firestore Verified'
                : healthReport?.emergencyStopStateSource ===
                    'server_memory_unverified_schema'
                  ? 'Temporary Server Memory'
                  : 'Unavailable'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2 text-[11px] text-slate-600">
          <span>
            <strong className="text-slate-800">Permission Check:</strong>{' '}
            {healthReport?.permissionValidationMode ===
            'firebase_id_token_plus_firestore_membership'
              ? 'Firebase ID Token + Firestore Membership'
              : 'Local Safe Mode'}
          </span>
          <span>
            <strong className="text-slate-800">Grant Signing Key:</strong>{' '}
            {healthReport?.hmacSecretConfigured
              ? 'Persistent HMAC Active'
              : 'Missing (Fail-Closed)'}
          </span>
          <span>
            <strong className="text-slate-800">Autonomous Writes (L3/L4):</strong>{' '}
            {healthReport?.autonomousWritesPermitted
              ? 'Permitted (Durable Governance Active)'
              : 'Disabled (All writes require human approval)'}
          </span>
          <span>
            <strong className="text-slate-800">Last Cloud Sync:</strong>{' '}
            {healthReport?.lastPersistenceSuccessAt
              ? formatRelativeTime(healthReport.lastPersistenceSuccessAt)
              : 'Not yet persisted'}
          </span>
        </div>

        {healthReport && healthReport.projectAligned === false && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-700" />
            <span>
              <strong>Firebase Project Alignment Required:</strong>{' '}
              {healthReport.projectMismatchReason ||
                `Client (${healthReport.clientFirebaseProjectId || 'unconfigured'}) and backend (${healthReport.firebaseProjectId || 'unconfigured'}) must both target "${healthReport.intendedFirebaseProjectId || 'smart-6caa7'}" before durable governance can be enabled.`}
            </span>
          </div>
        )}

        {healthReport?.schemaApprovalRequired && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
            <span>
              <strong>Schema Approval Required:</strong> New Firestore subcollections and updated rules are awaiting explicit approval. Agent policies run in temporary L1/L2 safe mode; autonomous L3/L4 writes remain disabled until approved.
            </span>
          </div>
        )}

        {healthReport?.lastPersistenceError && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-700" />
            <span>
              <strong>Persistence Warning:</strong> {healthReport.lastPersistenceError}
            </span>
          </div>
        )}
      </div>

      {store.diagnostics?.warningMessage && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <p className="font-semibold">Browser Storage Diagnostics Notice</p>
            <p className="mt-0.5">{store.diagnostics.warningMessage}</p>
          </div>
        </div>
      )}

      {store.emergencyStop && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <div>
              <p className="font-semibold">
                Emergency Stop Active — All Agent Execution Halted
              </p>
              <p className="mt-0.5 text-rose-800">
                {store.emergencyStopReason || 'Halted by administrator.'}{' '}
                {store.emergencyStoppedByName
                  ? `(By ${store.emergencyStoppedByName})`
                  : ''}
              </p>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            {error}
          </span>
          <button
            type="button"
            onClick={onClearError}
            className="rounded px-2 py-1 text-rose-700 hover:bg-rose-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Real Execution KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Agent Tasks Run</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {metrics.totalTasks}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {metrics.completedCount} completed · {metrics.failedCount} failed
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Pending Approvals</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700">
            {metrics.pendingApprovalsCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {metrics.waitingApprovalCount} task(s) awaiting review
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Active Agents</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {metrics.activeAgentsCount} / {AGENT_LIST.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {store.emergencyStop ? 'Halted by Emergency Stop' : 'Within policy bounds'}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Avg Execution Latency</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {metrics.avgDurationMs !== null ? `${metrics.avgDurationMs}ms` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {metrics.avgDurationMs !== null
              ? 'Measured from real task runs'
              : 'Run a task to record latency'}
          </p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {(
          [
            { id: 'control', label: 'Control Center & Tasks' },
            {
              id: 'approvals',
              label: `Approval Inbox (${pendingApprovals.length})`,
            },
            { id: 'agents', label: 'Agents & Autonomy (7)' },
            {
              id: 'memory',
              label: `Memory & Audit (${visibleMemory.length})`,
            },
          ] as Array<{ id: AgentsTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              activeTab === tab.id
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Control Center & Tasks */}
      {activeTab === 'control' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Task Launcher + Recent Runs */}
          <div className="space-y-6 xl:col-span-5">
            <form
              onSubmit={handleSubmitTask}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  Launch Agent Task or Multi-Agent Workflow
                </h2>
                <span className="font-mono text-xs text-slate-500">
                  Max Depth: 6
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setWorkflowType('multi_agent_deal_review');
                    setSelectedAgentId('sales_manager');
                  }}
                  className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                    workflowType === 'multi_agent_deal_review'
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <p className="font-semibold">Multi-Agent Deal Review</p>
                  <p className="mt-0.5 text-[11px] opacity-80">
                    Research → Qual → Pipeline → Follow-up
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setWorkflowType('single_agent')}
                  className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                    workflowType === 'single_agent'
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <p className="font-semibold">Single Specialized Agent</p>
                  <p className="mt-0.5 text-[11px] opacity-80">
                    Run one targeted specialist
                  </p>
                </button>
              </div>

              {workflowType === 'single_agent' && (
                <div>
                  <label
                    htmlFor="agent-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Specialized Agent
                  </label>
                  <select
                    id="agent-select"
                    value={selectedAgentId}
                    onChange={(e) => setSelectedAgentId(e.target.value as AgentId)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  >
                    {AGENT_LIST.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.name} (L{store.configs[ag.id].autonomyLevel} ·{' '}
                        {store.configs[ag.id].status})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="agent-lead-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Target Lead (Optional)
                  </label>
                  <select
                    id="agent-lead-select"
                    value={targetLeadId}
                    onChange={(e) => setTargetLeadId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="">Workspace Top Priority / Auto</option>
                    {activeLeads.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.fullName} {l.accountName ? `(${l.accountName})` : ''} — {l.status}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="agent-priority-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Task Priority
                  </label>
                  <select
                    id="agent-priority-select"
                    value={priority}
                    onChange={(e) =>
                      setPriority(e.target.value as 'Low' | 'Normal' | 'High')
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="Normal">Normal</option>
                    <option value="High">High</option>
                    <option value="Low">Low</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="agent-engine-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Reasoning Engine
                </label>
                <select
                  id="agent-engine-select"
                  value={engineMode}
                  onChange={(e) =>
                    setEngineMode(e.target.value as AgentEngineMode)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                >
                  <option value="deterministic">
                    Deterministic CRM Engine (Always Available)
                  </option>
                  <option value="hybrid_gemini">
                    Hybrid: Deterministic + Server Gemini 4 Hydrogen{' '}
                    {geminiHealth.geminiConfigured ? '(Connected)' : '(Requires Server Key)'}
                  </option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="agent-objective"
                  className="block text-xs font-medium text-slate-700"
                >
                  Task Objective
                </label>
                <textarea
                  id="agent-objective"
                  rows={2}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  placeholder="Describe the CRM analysis or coordination goal..."
                />
              </div>

              <button
                type="submit"
                disabled={running || store.emergencyStop}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {running
                  ? 'Executing Agent Orchestration...'
                  : store.emergencyStop
                    ? 'Emergency Stop Active'
                    : workflowType === 'multi_agent_deal_review'
                      ? 'Run Multi-Agent Deal Review'
                      : 'Run Specialized Agent'}
              </button>
            </form>

            {/* Task Queue List with Filters & Pagination */}
            <div className="rounded-xl border border-slate-200 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Execution Queue & History
                </h3>
                <span className="font-mono text-xs text-slate-500">
                  {taskTotalMatched !== undefined && taskTotalMatched > displayedTasks.length
                    ? `${displayedTasks.length}/${taskTotalMatched} task(s)`
                    : `${displayedTasks.length} task(s)`}
                </span>
              </div>

              {onApplyTaskFilters && (
                <div className="grid grid-cols-1 gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-2.5 sm:grid-cols-3">
                  <select
                    aria-label="Filter tasks by status"
                    value={taskFilters.status || ''}
                    onChange={(e) =>
                      onApplyTaskFilters({
                        ...taskFilters,
                        status: (e.target.value as AgentTaskStatus) || undefined,
                      })
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-800"
                  >
                    <option value="">All Statuses</option>
                    <option value="completed">Completed</option>
                    <option value="waiting_for_approval">Waiting Approval</option>
                    <option value="interrupted">Interrupted</option>
                    <option value="failed">Failed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                  <select
                    aria-label="Filter tasks by agent"
                    value={taskFilters.agentId || ''}
                    onChange={(e) =>
                      onApplyTaskFilters({
                        ...taskFilters,
                        agentId: (e.target.value as AgentId) || undefined,
                      })
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-800"
                  >
                    <option value="">All Agents</option>
                    {AGENT_LIST.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.shortTitle}
                      </option>
                    ))}
                  </select>
                  <input
                    type="search"
                    aria-label="Filter by Task ID"
                    placeholder="Task ID..."
                    value={taskFilters.taskId || ''}
                    onChange={(e) =>
                      onApplyTaskFilters({
                        ...taskFilters,
                        taskId: e.target.value || undefined,
                      })
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-800"
                  />
                </div>
              )}

              {displayedTasks.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {taskLoading
                    ? 'Loading task history...'
                    : 'No agent tasks match the active filter in this company.'}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                  {displayedTasks.map((task) => {
                    const isSelected = selectedTask?.id === task.id;
                    return (
                      <div
                        key={task.id}
                        className={`p-3.5 transition-colors ${
                          isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedTaskId(task.id)}
                          className="w-full text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900">
                              {task.workflowType === 'multi_agent_deal_review'
                                ? 'Multi-Agent Deal Review'
                                : AGENT_DEFINITIONS[task.assignedAgentId].name}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                                TASK_STATUS_STYLE[task.status]
                              }`}
                            >
                              {task.status.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-xs text-slate-600">
                            {task.objective}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-500">
                            <span>L{task.autonomyLevelApplied}</span>
                            <span>
                              {task.engineModeExecuted === 'hybrid_gemini'
                                ? 'Gemini+Det'
                                : 'Deterministic'}
                            </span>
                            {task.durationMs !== undefined && (
                              <span>{task.durationMs}ms</span>
                            )}
                            <span>{formatRelativeTime(task.createdAt)}</span>
                          </div>
                        </button>
                        {(task.status === 'running' ||
                          task.status === 'pending' ||
                          task.status === 'waiting_for_approval') && (
                          <div className="mt-2 flex justify-end">
                            <button
                              type="button"
                              onClick={() => onCancelTask(task.id)}
                              className="text-[11px] font-medium text-rose-600 hover:text-rose-800"
                            >
                              Cancel Task
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {taskNextCursor && onLoadMoreTasks && (
                    <div className="p-3 text-center">
                      <button
                        type="button"
                        disabled={taskLoading}
                        onClick={onLoadMoreTasks}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        {taskLoading ? 'Loading...' : 'Load More History'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Pane: Task Trace Inspector */}
          <div className="xl:col-span-7">
            {!selectedTask ? (
              <div className="flex h-full min-h-[380px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
                <Bot className="h-9 w-9 text-slate-400" />
                <p className="mt-3 text-sm font-semibold text-slate-800">
                  Select or Launch an Agent Task
                </p>
                <p className="mt-1 max-w-md text-xs text-slate-500">
                  Full orchestration traces—including agent handoffs, tool calls,
                  fact-basis attribution, prompt-injection defense alerts, and
                  optional Gemini synthesis—appear here.
                </p>
              </div>
            ) : (
              <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold text-slate-900">
                        {selectedTask.workflowType === 'multi_agent_deal_review'
                          ? 'Multi-Agent Deal Review Trace'
                          : AGENT_DEFINITIONS[selectedTask.assignedAgentId].name}
                      </h3>
                      <span
                        className={`rounded border px-2 py-0.5 text-xs font-medium ${
                          TASK_STATUS_STYLE[selectedTask.status]
                        }`}
                      >
                        {selectedTask.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {selectedTask.resultSummary || selectedTask.objective}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-slate-500">
                      Initiated by {selectedTask.createdByName} · Autonomy L
                      {selectedTask.autonomyLevelApplied} · Engine:{' '}
                      {selectedTask.engineModeExecuted}
                      {selectedTask.durationMs !== undefined
                        ? ` · ${selectedTask.durationMs}ms`
                        : ''}
                      {selectedTask.committedWritesCount > 0
                        ? ` · ${selectedTask.committedWritesCount} committed write(s)`
                        : ''}
                    </p>
                  </div>

                  {selectedTask.targetLeadId && onSelectLead && (
                    <button
                      type="button"
                      onClick={() => {
                        const found = leads.find(
                          (l) => l.id === selectedTask.targetLeadId
                        );
                        if (found) onSelectLead(found);
                      }}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Open Lead Drawer
                    </button>
                  )}
                </div>

                {selectedTask.status === 'interrupted' && (
                  <div className="rounded-lg border border-orange-300 bg-orange-50 p-3 text-xs text-orange-950">
                    <p className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-orange-700" />
                      Task Interrupted During Restart / Reload
                    </p>
                    <p className="mt-1">
                      {selectedTask.interruptedReason ||
                        'This task was active when the session terminated. Partial progress is preserved and pending CRM mutations were not replayed automatically.'}
                    </p>
                  </div>
                )}

                {selectedTask.promptInjectionDetected && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                    <p className="font-semibold flex items-center gap-1.5">
                      <ShieldAlert className="h-4 w-4 text-amber-700" />
                      Prompt-Injection Pattern Neutralized
                    </p>
                    <ul className="mt-1 list-disc pl-5 space-y-0.5">
                      {selectedTask.promptInjectionDetails.map((d, idx) => (
                        <li key={idx}>{d}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {selectedTask.aiSynthesis && (
                  <div className="rounded-lg border border-violet-200 bg-violet-50/70 p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-900">
                        <Sparkles className="h-4 w-4 text-violet-600" />
                        Gemini Synthesis ({selectedTask.aiSynthesis.provider})
                      </span>
                      <span className="text-[11px] text-violet-700">
                        AI-Synthesized Reasoning
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-800">
                      {selectedTask.aiSynthesis.executiveBrief}
                    </p>
                    {selectedTask.aiSynthesis.riskInsights.length > 0 && (
                      <div className="text-xs text-slate-700">
                        <span className="font-semibold">Risks: </span>
                        {selectedTask.aiSynthesis.riskInsights.join(' · ')}
                      </div>
                    )}
                    {selectedTask.aiSynthesis.coachingSuggestions.length > 0 && (
                      <div className="text-xs text-slate-700">
                        <span className="font-semibold">Next-Step Tactics: </span>
                        {selectedTask.aiSynthesis.coachingSuggestions.join(' · ')}
                      </div>
                    )}
                    <p className="text-[11px] text-violet-800">
                      {selectedTask.aiSynthesis.confidenceNote}
                    </p>
                  </div>
                )}

                {selectedTask.aiSynthesisError && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                    <span className="font-semibold">Gemini Enhancement Note: </span>
                    {selectedTask.aiSynthesisError}
                  </div>
                )}

                {selectedTask.autoExecutedSummaries.length > 0 && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                    <p className="font-semibold">
                      Auto-Executed Low-Risk Actions (L
                      {selectedTask.autonomyLevelApplied})
                    </p>
                    <ul className="mt-1 list-disc pl-5 space-y-0.5">
                      {selectedTask.autoExecutedSummaries.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Multi-Agent Handoffs */}
                {selectedTask.handoffs.length > 0 && (
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      Orchestration Steps & Handoffs ({selectedTask.handoffs.length})
                    </h4>
                    <div className="mt-2 space-y-2">
                      {selectedTask.handoffs.map((h) => (
                        <div
                          key={h.id}
                          className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <p className="font-semibold text-slate-900">
                              Step {h.stepIndex}:{' '}
                              {h.fromAgentId === 'orchestrator'
                                ? 'Orchestrator'
                                : AGENT_DEFINITIONS[h.fromAgentId].shortTitle}{' '}
                              → {AGENT_DEFINITIONS[h.toAgentId].name}
                            </p>
                            <p className="mt-0.5 text-slate-600">{h.summary}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-slate-500">
                            <span>{h.findingsCount} findings</span>
                            <span>{h.durationMs}ms</span>
                            <span className="capitalize font-semibold text-slate-700">
                              {h.status}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Findings */}
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Grounded Findings ({selectedTask.findings.length})
                  </h4>
                  <div className="mt-2 space-y-2">
                    {selectedTask.findings.map((f) => {
                      const basis = FACT_BASIS_LABEL[f.factBasis];
                      return (
                        <div
                          key={f.id}
                          className="rounded-lg border border-slate-200 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              {f.title}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${basis.style}`}
                            >
                              {basis.label}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-600">{f.detail}</p>
                          <p className="mt-1 font-mono text-[10px] text-slate-400">
                            Sources: {f.sourceRefs.join(', ')}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Limitations & Tool Logs */}
                {selectedTask.limitations.length > 0 && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    <p className="font-semibold text-slate-800">
                      Transparency & Data Limitations
                    </p>
                    <ul className="mt-1 list-disc pl-5 space-y-0.5">
                      {selectedTask.limitations.map((lim, idx) => (
                        <li key={idx}>{lim}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Authorized Tool Calls ({selectedTask.toolCalls.length})
                  </h4>
                  <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-left text-[11px] font-semibold text-slate-600">
                        <tr>
                          <th className="px-3 py-2">Agent</th>
                          <th className="px-3 py-2">Tool</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Summary</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {selectedTask.toolCalls.map((tc) => (
                          <tr key={tc.id}>
                            <td className="px-3 py-2 font-medium text-slate-800">
                              {AGENT_DEFINITIONS[tc.agentId].shortTitle}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-700">
                              {tc.toolId}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`font-mono text-[11px] font-semibold ${
                                  tc.status === 'succeeded'
                                    ? 'text-emerald-700'
                                    : 'text-rose-700'
                                }`}
                              >
                                {tc.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-slate-600">{tc.summary}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Approval Inbox */}
      {activeTab === 'approvals' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Pending Human Approvals ({pendingApprovals.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Approved mutations write directly to Cloud Firestore via
                  role-checked services. External communication drafts are never
                  auto-sent.
                </p>
              </div>
            </div>

            {pendingApprovals.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No agent proposals are waiting for review.
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {pendingApprovals.map((item) => {
                  const targetLead =
                    leads.find((l) => l.id === item.payload.leadId) ?? null;
                  const canApprove = canApproveAgentAction({
                    role: currentUserRole,
                    uid: currentUserUid,
                    actionKind: item.payload.kind,
                    lead: targetLead,
                  });
                  const busy = reviewingApprovalId === item.id;

                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-200 p-4 space-y-2.5"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-blue-700">
                              {item.agentName}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              {item.payload.kind}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400">
                              Expires {item.expiresAt.slice(0, 10)}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">
                              {item.serverRegistered ? 'Server Signed' : 'Local Draft'}
                            </span>
                          </div>
                          <p className="mt-1 text-sm font-semibold text-slate-900">
                            {item.payload.summary}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-600">
                            {item.payload.rationale}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={!canApprove || busy || store.emergencyStop}
                            onClick={() => handleApprovalDecision(item, 'approve')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {busy ? 'Applying...' : 'Approve & Apply'}
                          </button>
                          <button
                            type="button"
                            disabled={!canApprove || busy}
                            onClick={() => handleApprovalDecision(item, 'reject')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </button>
                          {onRevokeApproval &&
                            (allowConfigure ||
                              item.requestedByUid === currentUserUid) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onRevokeApproval(item.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                              >
                                Revoke
                              </button>
                            )}
                        </div>
                      </div>

                      {item.payload.sensitiveReason && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          {item.payload.sensitiveReason}
                        </p>
                      )}

                      {item.payload.draftBody && (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
                          <p className="font-semibold">
                            Subject: {item.payload.draftSubject}
                          </p>
                          <pre className="mt-1 whitespace-pre-wrap font-sans text-xs text-slate-700">
                            {item.payload.draftBody}
                          </pre>
                        </div>
                      )}

                      {!canApprove && (
                        <p className="text-[11px] text-rose-700">
                          Your current role ({currentUserRole}) lacks permission to
                          approve this action type or target lead.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Reviewed Decisions ({reviewedApprovals.length})
              </h3>
              <select
                aria-label="Filter approval history"
                value={approvalHistoryFilter}
                onChange={(e) =>
                  setApprovalHistoryFilter(e.target.value as ApprovalHistoryFilter)
                }
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700"
              >
                <option value="all">All Reviewed Decisions</option>
                <option value="executed">Executed / Approved</option>
                <option value="rejected">Rejected</option>
                <option value="revoked">Revoked</option>
                <option value="expired">Expired</option>
                <option value="failed">Failed</option>
              </select>
            </div>
            {reviewedApprovals.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                No reviewed approval items match this status filter.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-slate-100">
                {reviewedApprovals.slice(0, 20).map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-1 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-medium text-slate-900">
                        {item.payload.summary}
                      </p>
                      <p className="text-slate-500">
                        {item.executionResult || 'Processed'}
                        {item.reviewedByName ? ` · Reviewed by ${item.reviewedByName}` : ''}
                        {item.executionAttempts
                          ? ` · Attempt #${item.executionAttempts}`
                          : ''}
                        {item.committedWriteId ? ` · Write: ${item.committedWriteId}` : ''}
                      </p>
                    </div>
                    <span
                      className={`self-start rounded border px-2 py-0.5 text-[11px] font-medium capitalize ${
                        item.status === 'executed' || item.status === 'approved'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : item.status === 'failed'
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : 'border-slate-200 bg-slate-100 text-slate-600'
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Agents & Autonomy Config */}
      {activeTab === 'agents' && (
        <div className="space-y-6">
          {!healthReport?.autonomousWritesPermitted && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <p className="font-semibold">
                  Autonomous Levels L3 & L4 Disabled Pending Durable Governance Approval
                </p>
                <p className="mt-0.5">
                  Agents operate strictly in L1 Advisory or L2 Human-Approval mode until the proposed Firestore governance subcollections and security rules are explicitly approved and verified.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {AGENT_LIST.map((def) => {
              const cfg = store.configs[def.id];
              const isPaused = cfg.status === 'paused';

              return (
                <div
                  key={def.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">
                          {def.name}
                        </h3>
                        <p className="text-xs font-medium text-blue-700">
                          {def.specialty}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                            isPaused
                              ? 'border-amber-200 bg-amber-50 text-amber-800'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {isPaused ? 'Paused' : 'Active'}
                        </span>
                        {allowConfigure && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateConfig(def.id, {
                                status: isPaused ? 'active' : 'paused',
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            {isPaused ? (
                              <>
                                <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                                Resume
                              </>
                            ) : (
                              <>
                                <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                                Pause
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-600">
                      {def.description}
                    </p>
                  </div>

                  {/* Autonomy Selector */}
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <label
                          htmlFor={`autonomy-${def.id}`}
                          className="text-xs font-semibold text-slate-800"
                        >
                          Autonomy Level (Cap: L{def.maxAutonomyLevel})
                        </label>
                        <p className="text-[10px] font-medium text-slate-500">
                          {cfg.policyAuthority === 'server_authoritative'
                            ? `Policy Authority: Server Authoritative (v${cfg.policyVersion ?? 1})`
                            : `Policy Authority: Safe Mode Max L2 (v${cfg.policyVersion ?? 1})`}
                        </p>
                      </div>
                      <select
                        id={`autonomy-${def.id}`}
                        disabled={!allowConfigure}
                        value={cfg.autonomyLevel}
                        onChange={(e) =>
                          onUpdateConfig(def.id, {
                            autonomyLevel: Number(e.target.value) as AutonomyLevel,
                          })
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-900 disabled:opacity-60"
                      >
                        {([1, 2, 3, 4] as AutonomyLevel[])
                          .filter(
                            (lvl) =>
                              lvl <= def.maxAutonomyLevel &&
                              (healthReport?.autonomousWritesPermitted ? true : lvl <= 2)
                          )
                          .map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {AUTONOMY_LEVEL_META[lvl].label}
                            </option>
                          ))}
                      </select>
                    </div>
                    <p className="text-[11px] text-slate-600">
                      {AUTONOMY_LEVEL_META[cfg.autonomyLevel].description}
                    </p>

                    {/* Pre-approved low-risk internal auto-execution toggles (L3/L4 only) */}
                    {cfg.autonomyLevel >= 3 &&
                      healthReport?.autonomousWritesPermitted &&
                      (def.allowedTools.includes('create_internal_follow_up') ||
                        def.allowedTools.includes('create_internal_note')) && (
                        <div className="border-t border-slate-200 pt-2 space-y-1">
                          <p className="text-[11px] font-semibold text-slate-700">
                            Pre-Approved Low-Risk Auto-Writes (Max{' '}
                            {def.executionLimits.maxAutoWritesPerTask}/task):
                          </p>
                          {(
                            ['create_internal_follow_up', 'create_internal_note'] as AgentToolId[]
                          )
                            .filter((t) => def.allowedTools.includes(t))
                            .map((toolId) => {
                              const checked =
                                cfg.autoExecuteInternalTools.includes(toolId);
                              return (
                                <label
                                  key={toolId}
                                  className="flex items-center gap-2 text-[11px] text-slate-700"
                                >
                                  <input
                                    type="checkbox"
                                    disabled={!allowConfigure}
                                    checked={checked}
                                    onChange={(e) => {
                                      const next = e.target.checked
                                        ? [...cfg.autoExecuteInternalTools, toolId]
                                        : cfg.autoExecuteInternalTools.filter(
                                            (x) => x !== toolId
                                          );
                                      onUpdateConfig(def.id, {
                                        autoExecuteInternalTools: next,
                                      });
                                    }}
                                  />
                                  <span>{AGENT_TOOL_REGISTRY[toolId].name}</span>
                                </label>
                              );
                            })}
                        </div>
                      )}
                  </div>

                  {/* Tool Allowlist */}
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1.5">
                      <Wrench className="h-3.5 w-3.5" />
                      Permitted Tools ({cfg.enabledTools.length}/{def.allowedTools.length})
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {def.allowedTools.map((toolId) => {
                        const enabled = cfg.enabledTools.includes(toolId);
                        const locked = def.alwaysRequiresApprovalTools.includes(toolId);
                        return (
                          <button
                            key={toolId}
                            type="button"
                            disabled={!allowConfigure}
                            onClick={() => {
                              const next = enabled
                                ? cfg.enabledTools.filter((t) => t !== toolId)
                                : [...cfg.enabledTools, toolId];
                              onUpdateConfig(def.id, { enabledTools: next });
                            }}
                            title={
                              locked
                                ? `${AGENT_TOOL_REGISTRY[toolId].name} (Always requires human approval)`
                                : AGENT_TOOL_REGISTRY[toolId].description
                            }
                            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                              enabled
                                ? 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                                : 'border-slate-200 bg-slate-100 text-slate-400 line-through'
                            } disabled:cursor-default`}
                          >
                            {locked && <Lock className="h-2.5 w-2.5 text-amber-600" />}
                            {toolId}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {policyHistory.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                Policy Version History ({policyHistory.length})
              </h3>
              <div className="divide-y divide-slate-100 max-h-[240px] overflow-y-auto">
                {policyHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-col gap-1 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-medium text-slate-900">{entry.summary}</p>
                      <p className="text-[11px] text-slate-500">
                        Changed by {entry.changedByName} · Correlation: {entry.correlationId}
                      </p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      {formatRelativeTime(entry.changedAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Memory & Audit Log */}
      {activeTab === 'memory' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Database className="h-4 w-4 text-blue-600" />
                  Browser-Local Operational Memory ({visibleMemory.length})
                </h2>
                <p className="text-xs text-slate-500">
                  7-day TTL browser cache isolated by companyId and role (never used for security policy).
                </p>
              </div>
              {allowConfigure && visibleMemory.length > 0 && (
                <button
                  type="button"
                  onClick={onPurgeMemory}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Purge All
                </button>
              )}
            </div>

            {visibleMemory.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                No active memory items stored for your workspace scope.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-[480px] overflow-y-auto">
                {visibleMemory.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-lg border border-slate-200 p-3 text-xs space-y-1"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900">{m.title}</p>
                        <p className="text-[11px] text-slate-500">
                          Scope: {m.visibilityScope} · Browser-Local · Expires{' '}
                          {m.expiresAt.slice(0, 10)}
                        </p>
                      </div>
                      {(allowConfigure || m.ownerUid === currentUserUid) && (
                        <button
                          type="button"
                          onClick={() => onDeleteMemory(m.id)}
                          aria-label={`Delete memory ${m.title}`}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <p className="text-slate-700">{m.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <div className="border-b border-slate-200 pb-3">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  Authoritative Server Security Audit ({serverAuditLogs.length})
                </h2>
                <p className="text-xs text-slate-500">
                  {healthReport?.durableCloudPersistenceAvailable
                    ? 'Cloud-persisted immutable server security audit log.'
                    : 'Server security log (temporary in-memory storage pending schema approval).'}
                </p>
              </div>
              {serverAuditLogs.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">
                  No server governance audit entries recorded in this server session yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-[240px] overflow-y-auto">
                  {serverAuditLogs.map((log) => (
                    <div key={log.id} className="py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-emerald-800">
                          {log.action}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {formatRelativeTime(log.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-slate-700">{log.details}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Actor: {log.actorName} ({log.actorRole})
                        {log.correlationId ? ` · Correlation: ${log.correlationId}` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
              <div className="border-b border-slate-200 pb-3">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <History className="h-4 w-4 text-slate-700" />
                  Browser Operational Event Log ({store.auditLogs.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Client-side operational activity cache for task lifecycle and approvals.
                </p>
              </div>

              {store.auditLogs.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">
                  No client operational events recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-[260px] overflow-y-auto">
                  {store.auditLogs.map((log) => (
                    <div key={log.id} className="py-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-slate-800">
                          <ShieldCheck className="h-3.5 w-3.5 text-blue-600" />
                          {log.action}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {formatRelativeTime(log.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-slate-700">{log.details}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Actor: {log.actorName} ({log.actorRole})
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
