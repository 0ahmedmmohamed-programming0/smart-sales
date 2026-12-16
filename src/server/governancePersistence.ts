import crypto from 'node:crypto';
import type {
  AgentAuditEntry,
  AgentConfigRecord,
  AgentId,
  AgentPolicyChangeEntry,
  AgentProposedActionPayload,
  AgentSystemHealthReport,
  AgentTaskHistoryPage,
  AgentTaskQueryFilters,
  AgentTaskRecord,
  AgentTaskStatus,
  AgentToolId,
  AutonomyLevel,
} from '../types/agents.ts';
import type { UserRole } from '../types/crm.ts';
import type { CompanyAgentPermissionPolicy } from '../services/agents/agentAuthorization.ts';
import {
  buildDefaultCompanyAgentPermissionPolicy,
  normalizeCompanyAgentPermissionPolicy,
} from '../services/agents/agentAuthorization.ts';
import { AGENT_DEFINITIONS } from '../services/agents/agentCatalog.ts';

export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SERVER_AUDIT = 250;
const MAX_POLICY_HISTORY = 100;

export const PROPOSED_FIRESTORE_SUBCOLLECTIONS = {
  agentGovernance: 'agentGovernance',
  agentPolicies: 'agentPolicies',
  agentPolicyHistory: 'agentPolicyHistory',
  agentApprovals: 'agentApprovals',
  agentSecurityAudit: 'agentSecurityAudit',
  agentTasks: 'agentTasks',
  consumedExecutionGrants: 'consumedExecutionGrants',
} as const;

export interface ServerApprovalRecord {
  id: string;
  companyId: string;
  taskId: string;
  agentId: AgentId;
  agentName: string;
  actionKind: AgentProposedActionPayload['kind'];
  leadId: string;
  targetAssigneeUid?: string;
  payloadJson: string;
  payloadHash: string;
  status: 'pending' | 'consumed' | 'rejected' | 'revoked' | 'expired';
  requestedByUid: string;
  requestedByName: string;
  createdAtMs: number;
  expiresAtMs: number;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  revokedByUid?: string;
  revokedAt?: string;
  executionAttempts: number;
  committedWriteId?: string;
  executionResult?: string;
  error?: string;
  updatedAt: string;
  inFlight: boolean;
  firestoreUpdateTime?: string;
}

export interface ServerEmergencyStopState {
  emergencyStop: boolean;
  reason?: string;
  stoppedByUid?: string;
  stoppedByName?: string;
  stoppedAt?: string;
  stateVersion: number;
}

export interface CompanyGovernanceSnapshot {
  companyId: string;
  configs: Record<AgentId, AgentConfigRecord>;
  policyHistory: AgentPolicyChangeEntry[];
  agentPermissions?: CompanyAgentPermissionPolicy;
  emergencyStopState: ServerEmergencyStopState;
  approvals: Map<string, ServerApprovalRecord>;
  taskWriteCounts: Map<string, number>;
  auditLogs: AgentAuditEntry[];
  tasks: Map<string, AgentTaskRecord>;
  consumedGrantJtis?: Set<string>;
}

export interface GovernanceCallerContext {
  companyId: string;
  uid: string;
  fullName: string;
  role: UserRole;
  bearerToken: string;
  correlationId: string;
}

export interface GovernancePersistenceDiagnostics {
  persistenceMode: AgentSystemHealthReport['persistenceMode'];
  durableCloudPersistenceAvailable: boolean;
  schemaApprovalRequired: boolean;
  backendFirestoreConnectivity: NonNullable<
    AgentSystemHealthReport['backendFirestoreConnectivity']
  >;
  emergencyStopStateSource: NonNullable<
    AgentSystemHealthReport['emergencyStopStateSource']
  >;
  lastPersistenceSuccessAt?: string;
  lastPersistenceError?: string;
}

export interface GovernancePersistenceAdapter {
  isDurableVerified(): boolean;
  getDiagnostics(): GovernancePersistenceDiagnostics;
  loadCompanyGovernance(
    ctx: GovernanceCallerContext
  ): Promise<CompanyGovernanceSnapshot>;
  getEmergencyStopState(ctx: GovernanceCallerContext): Promise<{
    verified: boolean;
    state: ServerEmergencyStopState;
    error?: string;
  }>;
  saveAgentPolicy(
    ctx: GovernanceCallerContext,
    config: AgentConfigRecord,
    changeEntry: AgentPolicyChangeEntry,
    auditEntry: AgentAuditEntry
  ): Promise<void>;
  getAgentPermissionPolicy(
    ctx: GovernanceCallerContext
  ): Promise<CompanyAgentPermissionPolicy>;
  saveAgentPermissionPolicy(
    ctx: GovernanceCallerContext,
    policy: CompanyAgentPermissionPolicy,
    auditEntry: AgentAuditEntry
  ): Promise<void>;
  saveEmergencyStopState(
    ctx: GovernanceCallerContext,
    state: ServerEmergencyStopState,
    auditEntry: AgentAuditEntry
  ): Promise<void>;
  registerApproval(
    ctx: GovernanceCallerContext,
    record: ServerApprovalRecord,
    auditEntry: AgentAuditEntry
  ): Promise<{
    created: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }>;
  getApproval(
    ctx: GovernanceCallerContext,
    approvalId: string
  ): Promise<ServerApprovalRecord | null>;
  commitApprovalDecision(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      nextRecord: ServerApprovalRecord;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{
    committed: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }>;
  updateApprovalOutcome(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      outcome: 'executed' | 'failed';
      committedWriteId?: string;
      error?: string;
      updatedAt: string;
    }
  ): Promise<{
    updated: boolean;
    errorCode?:
      | 'NOT_FOUND'
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }>;
  consumeAutonomousWriteQuota(
    ctx: GovernanceCallerContext,
    params: {
      taskId: string;
      maxWrites: number;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{ allowed: boolean; count: number; error?: string }>;
  appendAuditEntry(
    ctx: GovernanceCallerContext,
    entry: AgentAuditEntry
  ): Promise<void>;
  saveTaskRecord(
    ctx: GovernanceCallerContext,
    task: AgentTaskRecord
  ): Promise<void>;
  listTasks(
    ctx: GovernanceCallerContext,
    filters: AgentTaskQueryFilters
  ): Promise<AgentTaskHistoryPage>;
  recoverInterruptedTasks(
    ctx: GovernanceCallerContext
  ): Promise<{ recoveredCount: number; recoveredTaskIds: string[] }>;
  consumeExecutionGrant(
    ctx: GovernanceCallerContext,
    params: {
      jti: string;
      approvalId?: string;
      expiresAtMs: number;
    }
  ): Promise<{
    consumed: boolean;
    errorCode?: 'APPROVAL_REPLAY' | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }>;
}

export function buildDefaultServerConfigs(
  companyId: string,
  nowIso = new Date().toISOString()
): Record<AgentId, AgentConfigRecord> {
  const out = {} as Record<AgentId, AgentConfigRecord>;
  (Object.keys(AGENT_DEFINITIONS) as AgentId[]).forEach((agentId) => {
    const def = AGENT_DEFINITIONS[agentId];
    out[agentId] = {
      companyId,
      agentId,
      status: 'active',
      autonomyLevel: def.defaultAutonomyLevel,
      enabledTools: [...def.allowedTools],
      autoExecuteInternalTools: [],
      allowPreAuthorizedAssignment: false,
      policyAuthority: 'server_authoritative',
      policyVersion: 1,
      updatedByUid: 'system_default',
      updatedByName: 'Server Governance Policy',
      updatedAt: nowIso,
    };
  });
  return out;
}

export function filterAndPaginateTasks(params: {
  tasks: AgentTaskRecord[];
  role: UserRole;
  viewerUid: string;
  filters: AgentTaskQueryFilters;
  persistenceSource: AgentTaskHistoryPage['persistenceSource'];
}): AgentTaskHistoryPage {
  const { tasks, role, viewerUid, filters, persistenceSource } = params;
  const isManagerOrAdmin =
    role === 'super_admin' ||
    role === 'company_admin' ||
    role === 'sales_manager';

  const dateFromMs = filters.dateFrom ? Date.parse(filters.dateFrom) : NaN;
  const dateToMs = filters.dateTo ? Date.parse(filters.dateTo) : NaN;
  const taskIdNeedle = filters.taskId?.trim().toLowerCase() || '';

  const filtered = tasks
    .filter((t) => {
      if (t.companyId !== filters.companyId) return false;
      if (!isManagerOrAdmin && t.createdByUid !== viewerUid) return false;
      if (filters.agentId && t.assignedAgentId !== filters.agentId) return false;
      if (filters.status && t.status !== filters.status) return false;
      if (taskIdNeedle && !t.id.toLowerCase().includes(taskIdNeedle)) return false;
      const createdMs = Date.parse(t.createdAt);
      if (!Number.isNaN(dateFromMs) && !Number.isNaN(createdMs) && createdMs < dateFromMs) {
        return false;
      }
      if (!Number.isNaN(dateToMs) && !Number.isNaN(createdMs) && createdMs > dateToMs) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const cmp = b.createdAt.localeCompare(a.createdAt);
      return cmp !== 0 ? cmp : b.id.localeCompare(a.id);
    });

  const limit = Math.min(50, Math.max(1, Number(filters.limit) || 20));
  let startIdx = 0;
  if (filters.cursor) {
    const idx = filtered.findIndex((t) => t.id === filters.cursor);
    if (idx >= 0) {
      startIdx = idx + 1;
    }
  }

  const pageItems = filtered.slice(startIdx, startIdx + limit);
  const hasMore = startIdx + limit < filtered.length;
  const nextCursor =
    hasMore && pageItems.length > 0
      ? pageItems[pageItems.length - 1].id
      : undefined;

  return {
    items: pageItems,
    nextCursor,
    totalMatched: filtered.length,
    persistenceSource,
  };
}

export function markTasksInterruptedForRecovery(params: {
  tasks: Iterable<AgentTaskRecord>;
  nowIso: string;
}): { updated: AgentTaskRecord[]; recoveredTaskIds: string[] } {
  const updated: AgentTaskRecord[] = [];
  const recoveredTaskIds: string[] = [];

  for (const t of params.tasks) {
    if (t.status === 'running' || t.status === 'pending') {
      const reason =
        t.committedWritesCount > 0
          ? `Server restarted or session disconnected mid-task (${t.committedWritesCount} write(s) committed earlier). Review before re-running; writes were not auto-replayed.`
          : 'Server restarted or session disconnected before task completion. Review before re-running.';
      recoveredTaskIds.push(t.id);
      updated.push({
        ...t,
        status: 'interrupted' as AgentTaskStatus,
        requiresRecoveryReview: true,
        interruptedReason: reason,
        resultSummary: reason,
        updatedAt: params.nowIso,
      });
    }
  }

  return { updated, recoveredTaskIds };
}

export class InMemoryGovernancePersistenceAdapter
  implements GovernancePersistenceAdapter
{
  private buckets: Map<string, CompanyGovernanceSnapshot>;
  private readonly durableVerified: boolean;
  private readonly schemaApprovalRequired: boolean;
  private readonly nowMs: () => number;
  private lastSuccessAt?: string;
  private lastError?: string;
  private recoveredCompanies: Set<string>;

  constructor(opts?: {
    durableVerified?: boolean;
    schemaApprovalRequired?: boolean;
    nowMs?: () => number;
    seedSnapshot?: CompanyGovernanceSnapshot;
  }) {
    this.buckets = new Map();
    this.recoveredCompanies = new Set();
    this.durableVerified = opts?.durableVerified ?? false;
    this.schemaApprovalRequired =
      opts?.schemaApprovalRequired ?? !this.durableVerified;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    if (opts?.seedSnapshot) {
      this.buckets.set(opts.seedSnapshot.companyId, opts.seedSnapshot);
    }
  }

  private getOrCreate(companyId: string): CompanyGovernanceSnapshot {
    let snap = this.buckets.get(companyId);
    if (!snap) {
      const nowIso = new Date(this.nowMs()).toISOString();
      snap = {
        companyId,
        configs: buildDefaultServerConfigs(companyId, nowIso),
        policyHistory: [],
        agentPermissions: buildDefaultCompanyAgentPermissionPolicy(
          companyId,
          nowIso
        ),
        emergencyStopState: { emergencyStop: false, stateVersion: 0 },
        approvals: new Map(),
        taskWriteCounts: new Map(),
        auditLogs: [],
        tasks: new Map(),
      };
      this.buckets.set(companyId, snap);
    }
    return snap;
  }

  exportSnapshot(companyId: string): CompanyGovernanceSnapshot {
    const s = this.getOrCreate(companyId);
    return {
      companyId: s.companyId,
      configs: structuredClone(s.configs),
      policyHistory: structuredClone(s.policyHistory),
      agentPermissions: structuredClone(
        s.agentPermissions ?? buildDefaultCompanyAgentPermissionPolicy(companyId)
      ),
      emergencyStopState: structuredClone(s.emergencyStopState),
      approvals: new Map(
        Array.from(s.approvals.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
      taskWriteCounts: new Map(s.taskWriteCounts.entries()),
      auditLogs: structuredClone(s.auditLogs),
      tasks: new Map(
        Array.from(s.tasks.entries()).map(([k, v]) => [k, structuredClone(v)])
      ),
    };
  }

  isDurableVerified(): boolean {
    return this.durableVerified;
  }

  getDiagnostics(): GovernancePersistenceDiagnostics {
    return {
      persistenceMode: this.durableVerified
        ? 'firestore_durable_plus_client_cache'
        : 'server_memory_ephemeral_plus_client_cache',
      durableCloudPersistenceAvailable: this.durableVerified,
      schemaApprovalRequired: this.schemaApprovalRequired,
      backendFirestoreConnectivity: this.durableVerified
        ? 'verified'
        : 'schema_approval_required',
      emergencyStopStateSource: this.durableVerified
        ? 'firestore_verified'
        : 'server_memory_unverified_schema',
      lastPersistenceSuccessAt: this.lastSuccessAt,
      lastPersistenceError: this.lastError,
    };
  }

  async loadCompanyGovernance(
    ctx: GovernanceCallerContext
  ): Promise<CompanyGovernanceSnapshot> {
    if (!this.recoveredCompanies.has(ctx.companyId)) {
      await this.recoverInterruptedTasks(ctx);
      this.recoveredCompanies.add(ctx.companyId);
    }
    return this.getOrCreate(ctx.companyId);
  }

  async getEmergencyStopState(ctx: GovernanceCallerContext): Promise<{
    verified: boolean;
    state: ServerEmergencyStopState;
    error?: string;
  }> {
    const snap = this.getOrCreate(ctx.companyId);
    return {
      verified: this.durableVerified,
      state: snap.emergencyStopState,
    };
  }

  async saveAgentPolicy(
    ctx: GovernanceCallerContext,
    config: AgentConfigRecord,
    changeEntry: AgentPolicyChangeEntry,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    const snap = this.getOrCreate(ctx.companyId);
    snap.configs[config.agentId] = config;
    snap.policyHistory = [changeEntry, ...snap.policyHistory].slice(
      0,
      MAX_POLICY_HISTORY
    );
    snap.auditLogs = [auditEntry, ...snap.auditLogs].slice(0, MAX_SERVER_AUDIT);
    if (this.durableVerified) {
      this.lastSuccessAt = new Date(this.nowMs()).toISOString();
    }
  }

  async getAgentPermissionPolicy(
    ctx: GovernanceCallerContext
  ): Promise<CompanyAgentPermissionPolicy> {
    const snap = this.getOrCreate(ctx.companyId);
    if (!snap.agentPermissions) {
      snap.agentPermissions = buildDefaultCompanyAgentPermissionPolicy(
        ctx.companyId,
        new Date(this.nowMs()).toISOString()
      );
    }
    return structuredClone(snap.agentPermissions);
  }

  async saveAgentPermissionPolicy(
    ctx: GovernanceCallerContext,
    policy: CompanyAgentPermissionPolicy,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    const snap = this.getOrCreate(ctx.companyId);
    snap.agentPermissions = structuredClone(policy);
    snap.auditLogs = [auditEntry, ...snap.auditLogs].slice(0, MAX_SERVER_AUDIT);
    if (this.durableVerified) {
      this.lastSuccessAt = new Date(this.nowMs()).toISOString();
    }
  }

  async saveEmergencyStopState(
    ctx: GovernanceCallerContext,
    state: ServerEmergencyStopState,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    const snap = this.getOrCreate(ctx.companyId);
    snap.emergencyStopState = state;
    snap.auditLogs = [auditEntry, ...snap.auditLogs].slice(0, MAX_SERVER_AUDIT);
    if (this.durableVerified) {
      this.lastSuccessAt = new Date(this.nowMs()).toISOString();
    }
  }

  async registerApproval(
    ctx: GovernanceCallerContext,
    record: ServerApprovalRecord,
    auditEntry: AgentAuditEntry
  ): Promise<{
    created: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const snap = this.getOrCreate(ctx.companyId);
    if (snap.approvals.has(record.id)) {
      return {
        created: false,
        errorCode: 'APPROVAL_REPLAY',
        error: 'Approval ID is already registered.',
      };
    }
    snap.approvals.set(record.id, record);
    snap.auditLogs = [auditEntry, ...snap.auditLogs].slice(0, MAX_SERVER_AUDIT);
    return { created: true };
  }

  async getApproval(
    ctx: GovernanceCallerContext,
    approvalId: string
  ): Promise<ServerApprovalRecord | null> {
    const snap = this.getOrCreate(ctx.companyId);
    return snap.approvals.get(approvalId) ?? null;
  }

  async commitApprovalDecision(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      nextRecord: ServerApprovalRecord;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{
    committed: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const snap = this.getOrCreate(ctx.companyId);
    const current = snap.approvals.get(params.approvalId);
    if (!current || current.status !== 'pending') {
      return {
        committed: false,
        errorCode: 'APPROVAL_REPLAY',
        error: `Approval has already been ${current?.status ?? 'processed'}.`,
      };
    }
    snap.approvals.set(params.approvalId, params.nextRecord);
    snap.auditLogs = [params.auditEntry, ...snap.auditLogs].slice(
      0,
      MAX_SERVER_AUDIT
    );
    return { committed: true };
  }

  async updateApprovalOutcome(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      outcome: 'executed' | 'failed';
      committedWriteId?: string;
      error?: string;
      updatedAt: string;
    }
  ): Promise<{
    updated: boolean;
    errorCode?:
      | 'NOT_FOUND'
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const snap = this.getOrCreate(ctx.companyId);
    const existing = snap.approvals.get(params.approvalId);
    if (!existing) {
      return {
        updated: false,
        errorCode: 'NOT_FOUND',
        error: 'Approval record not found.',
      };
    }
    if (existing.status !== 'consumed') {
      return {
        updated: false,
        errorCode: 'APPROVAL_REPLAY',
        error: `Cannot record execution outcome for approval in status "${existing.status}".`,
      };
    }
    if (
      existing.committedWriteId ||
      existing.executionResult?.startsWith('Committed CRM write') ||
      existing.executionResult?.startsWith('CRM write failed')
    ) {
      return {
        updated: false,
        errorCode: 'APPROVAL_REPLAY',
        error: 'Approval execution outcome has already been finalized.',
      };
    }
    snap.approvals.set(params.approvalId, {
      ...existing,
      committedWriteId: params.committedWriteId ?? existing.committedWriteId,
      executionResult:
        params.outcome === 'executed'
          ? `Committed CRM write (${params.committedWriteId || 'verified'}).`
          : `CRM write failed: ${params.error || 'unknown error'}`,
      error: params.error,
      updatedAt: params.updatedAt,
    });
    return { updated: true };
  }

  async consumeAutonomousWriteQuota(
    ctx: GovernanceCallerContext,
    params: {
      taskId: string;
      maxWrites: number;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{ allowed: boolean; count: number; error?: string }> {
    const snap = this.getOrCreate(ctx.companyId);
    const current = snap.taskWriteCounts.get(params.taskId) ?? 0;
    if (current >= params.maxWrites) {
      return {
        allowed: false,
        count: current,
        error: `Task autonomous write cap (${params.maxWrites}) reached.`,
      };
    }
    const next = current + 1;
    snap.taskWriteCounts.set(params.taskId, next);
    snap.auditLogs = [params.auditEntry, ...snap.auditLogs].slice(
      0,
      MAX_SERVER_AUDIT
    );
    return { allowed: true, count: next };
  }

  async appendAuditEntry(
    ctx: GovernanceCallerContext,
    entry: AgentAuditEntry
  ): Promise<void> {
    const snap = this.getOrCreate(ctx.companyId);
    snap.auditLogs = [entry, ...snap.auditLogs].slice(0, MAX_SERVER_AUDIT);
  }

  async saveTaskRecord(
    ctx: GovernanceCallerContext,
    task: AgentTaskRecord
  ): Promise<void> {
    const snap = this.getOrCreate(ctx.companyId);
    snap.tasks.set(task.id, task);
  }

  async listTasks(
    ctx: GovernanceCallerContext,
    filters: AgentTaskQueryFilters
  ): Promise<AgentTaskHistoryPage> {
    const snap = this.getOrCreate(ctx.companyId);
    return filterAndPaginateTasks({
      tasks: Array.from(snap.tasks.values()),
      role: ctx.role,
      viewerUid: ctx.uid,
      filters,
      persistenceSource: this.durableVerified
        ? 'firestore_durable'
        : 'server_memory_ephemeral',
    });
  }

  async recoverInterruptedTasks(
    ctx: GovernanceCallerContext
  ): Promise<{ recoveredCount: number; recoveredTaskIds: string[] }> {
    const snap = this.getOrCreate(ctx.companyId);
    const nowIso = new Date(this.nowMs()).toISOString();
    const { updated, recoveredTaskIds } = markTasksInterruptedForRecovery({
      tasks: snap.tasks.values(),
      nowIso,
    });
    for (const t of updated) {
      snap.tasks.set(t.id, t);
      snap.auditLogs = [
        {
          id: `srv_aud_${this.nowMs()}_${crypto.randomBytes(3).toString('hex')}`,
          companyId: ctx.companyId,
          correlationId: ctx.correlationId,
          taskId: t.id,
          agentId: t.assignedAgentId,
          actionClassification: 'governance' as const,
          action: 'task_interrupted' as const,
          details: `Marked incomplete task "${t.id}" as interrupted during recovery; CRM writes were not auto-replayed.`,
          actorUid: 'system_recovery',
          actorName: 'Agent Recovery Monitor',
          actorRole: 'super_admin' as UserRole,
          createdAt: nowIso,
          origin: 'server_security_audit' as const,
        },
        ...snap.auditLogs,
      ].slice(0, MAX_SERVER_AUDIT);
    }
    return { recoveredCount: updated.length, recoveredTaskIds };
  }

  async consumeExecutionGrant(
    ctx: GovernanceCallerContext,
    params: {
      jti: string;
      approvalId?: string;
      expiresAtMs: number;
    }
  ): Promise<{
    consumed: boolean;
    errorCode?: 'APPROVAL_REPLAY' | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const snap = this.getOrCreate(ctx.companyId);
    if (!snap.consumedGrantJtis) {
      snap.consumedGrantJtis = new Set<string>();
    }
    if (snap.consumedGrantJtis.has(params.jti)) {
      return {
        consumed: false,
        errorCode: 'APPROVAL_REPLAY',
        error: 'Execution grant has already been consumed.',
      };
    }
    snap.consumedGrantJtis.add(params.jti);
    return { consumed: true };
  }
}

// ---------------------------------------------------------------------------
// Code-Ready Firestore REST Persistence Adapter
// Active ONLY after Firestore schema/rules are approved and explicitly enabled.
// ---------------------------------------------------------------------------

type FirestoreRestValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

interface FirestoreRestDoc {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
  createTime?: string;
  updateTime?: string;
}

export function encodeFirestoreValue(val: unknown): FirestoreRestValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => encodeFirestoreValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function encodeFirestoreFields(
  obj: Record<string, unknown>
): Record<string, FirestoreRestValue> {
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = encodeFirestoreValue(v);
    }
  }
  return fields;
}

export function decodeFirestoreValue(val?: FirestoreRestValue): unknown {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return val.doubleValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values ?? []).map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields ?? {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export function decodeFirestoreDoc(
  doc: FirestoreRestDoc | null | undefined
): Record<string, unknown> {
  if (!doc?.fields) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

export type FetchLike = (
  url: string,
  init?: RequestInit
) => Promise<Response>;

export class FirestoreRestGovernancePersistenceAdapter
  implements GovernancePersistenceAdapter
{
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly fetchFn: FetchLike;
  private readonly nowMs: () => number;
  private lastSuccessAt?: string;
  private lastError?: string;
  private connectivity: NonNullable<
    AgentSystemHealthReport['backendFirestoreConnectivity']
  > = 'verified';
  private recoveredCompanies = new Set<string>();

  constructor(opts: {
    projectId: string;
    databaseId?: string;
    fetchFn?: FetchLike;
    nowMs?: () => number;
  }) {
    this.projectId = opts.projectId;
    this.databaseId = opts.databaseId || '(default)';
    this.fetchFn = opts.fetchFn ?? fetch;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  private docBaseUrl(): string {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      this.projectId
    )}/databases/${encodeURIComponent(this.databaseId)}/documents`;
  }

  private docResourceName(docPath: string): string {
    const clean = docPath.replace(/^\/+/, '');
    return `projects/${this.projectId}/databases/${this.databaseId}/documents/${clean}`;
  }

  private recordSuccess(): void {
    this.lastSuccessAt = new Date(this.nowMs()).toISOString();
    this.lastError = undefined;
    this.connectivity = 'verified';
  }

  private recordFailure(message: string): void {
    this.lastError = message;
    this.connectivity = 'unavailable';
  }

  isDurableVerified(): boolean {
    return Boolean(this.projectId) && this.connectivity === 'verified';
  }

  getDiagnostics(): GovernancePersistenceDiagnostics {
    const ok = this.isDurableVerified();
    return {
      persistenceMode: ok
        ? 'firestore_durable_plus_client_cache'
        : 'server_memory_ephemeral_plus_client_cache',
      durableCloudPersistenceAvailable: ok,
      schemaApprovalRequired: false,
      backendFirestoreConnectivity: this.connectivity,
      emergencyStopStateSource: ok ? 'firestore_verified' : 'unavailable',
      lastPersistenceSuccessAt: this.lastSuccessAt,
      lastPersistenceError: this.lastError,
    };
  }

  private async getDoc(
    docPath: string,
    bearerToken: string
  ): Promise<{ exists: boolean; doc?: FirestoreRestDoc }> {
    const clean = docPath.replace(/^\/+/, '');
    const res = await this.fetchFn(`${this.docBaseUrl()}/${clean}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    if (res.status === 404) {
      this.recordSuccess();
      return { exists: false };
    }
    if (!res.ok) {
      const errMsg = `Firestore GET failed (${res.status}) on ${clean}.`;
      this.recordFailure(errMsg);
      const err = new Error(errMsg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const doc = (await res.json()) as FirestoreRestDoc;
    this.recordSuccess();
    return { exists: true, doc };
  }

  private async commitWrites(
    writes: Array<Record<string, unknown>>,
    bearerToken: string
  ): Promise<{ ok: boolean; status: number; error?: string }> {
    const res = await this.fetchFn(`${this.docBaseUrl()}:commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({ writes }),
    });
    if (!res.ok) {
      let msg = `Firestore commit failed (${res.status}).`;
      try {
        const j = (await res.json()) as { error?: { message?: string } };
        if (j?.error?.message) msg = j.error.message;
      } catch {
        // Keep generic message
      }
      if (res.status !== 409 && res.status !== 400) {
        this.recordFailure(msg);
      }
      return { ok: false, status: res.status, error: msg };
    }
    this.recordSuccess();
    return { ok: true, status: res.status };
  }

  private async runCollectionQuery(params: {
    parentPath: string;
    collectionId: string;
    bearerToken: string;
    whereFilters?: Array<{
      fieldPath: string;
      op:
        | 'EQUAL'
        | 'GREATER_THAN_OR_EQUAL'
        | 'LESS_THAN_OR_EQUAL'
        | 'IN';
      value: unknown;
    }>;
    orderBy?: { fieldPath: string; direction: 'ASCENDING' | 'DESCENDING' };
    limit?: number;
  }): Promise<FirestoreRestDoc[]> {
    const cleanParent = params.parentPath.replace(/^\/+/, '');
    const parentResource = cleanParent
      ? `${this.docBaseUrl()}/${cleanParent}`
      : this.docBaseUrl();

    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: params.collectionId }],
      limit: params.limit ?? 100,
    };

    if (params.whereFilters && params.whereFilters.length > 0) {
      const filters = params.whereFilters.map((f) => ({
        fieldFilter: {
          field: { fieldPath: f.fieldPath },
          op: f.op,
          value: encodeFirestoreValue(f.value),
        },
      }));
      structuredQuery.where =
        filters.length === 1
          ? filters[0]
          : {
              compositeFilter: {
                op: 'AND',
                filters,
              },
            };
    }

    if (params.orderBy) {
      structuredQuery.orderBy = [
        {
          field: { fieldPath: params.orderBy.fieldPath },
          direction: params.orderBy.direction,
        },
      ];
    }

    const res = await this.fetchFn(`${parentResource}:runQuery`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.bearerToken}`,
      },
      body: JSON.stringify({ structuredQuery }),
    });

    if (!res.ok) {
      const msg = `Firestore runQuery failed (${res.status}) on ${params.collectionId}.`;
      this.recordFailure(msg);
      const err = new Error(msg) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    const rows = (await res.json()) as Array<{ document?: FirestoreRestDoc }>;
    this.recordSuccess();
    return rows.map((r) => r.document).filter((d): d is FirestoreRestDoc => Boolean(d));
  }

  async getEmergencyStopState(ctx: GovernanceCallerContext): Promise<{
    verified: boolean;
    state: ServerEmergencyStopState;
    error?: string;
  }> {
    try {
      const res = await this.getDoc(
        `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance}/emergencyStop`,
        ctx.bearerToken
      );
      if (!res.exists || !res.doc) {
        return {
          verified: true,
          state: { emergencyStop: false, stateVersion: 0 },
        };
      }
      const data = decodeFirestoreDoc(res.doc);
      return {
        verified: true,
        state: {
          emergencyStop: Boolean(data.emergencyStop),
          reason: typeof data.reason === 'string' ? data.reason : undefined,
          stoppedByUid:
            typeof data.updatedByUid === 'string' ? data.updatedByUid : undefined,
          stoppedByName:
            typeof data.updatedByName === 'string' ? data.updatedByName : undefined,
          stoppedAt:
            typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
          stateVersion: Number(data.stateVersion ?? 1),
        },
      };
    } catch (err) {
      // FAIL CLOSED: If Firestore cannot confirm Emergency Stop is inactive, treat as halted!
      return {
        verified: false,
        state: {
          emergencyStop: true,
          reason:
            'Emergency Stop state could not be verified from Firestore; failing closed.',
          stateVersion: -1,
        },
        error:
          err instanceof Error
            ? err.message
            : 'Firestore Emergency Stop lookup failed.',
      };
    }
  }

  async loadCompanyGovernance(
    ctx: GovernanceCallerContext
  ): Promise<CompanyGovernanceSnapshot> {
    if (!this.recoveredCompanies.has(ctx.companyId)) {
      await this.recoverInterruptedTasks(ctx);
      this.recoveredCompanies.add(ctx.companyId);
    }

    const nowIso = new Date(this.nowMs()).toISOString();
    const configs = buildDefaultServerConfigs(ctx.companyId, nowIso);
    const parent = `companies/${ctx.companyId}`;

    const [
      stopRes,
      agentPermissions,
      policyDocs,
      policyHistoryDocs,
      approvalDocs,
      auditDocs,
      taskDocs,
    ] = await Promise.all([
      this.getEmergencyStopState(ctx),
      this.getAgentPermissionPolicy(ctx),
      this.runCollectionQuery({
        parentPath: parent,
        collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicies,
        bearerToken: ctx.bearerToken,
        limit: 20,
      }),
      this.runCollectionQuery({
        parentPath: parent,
        collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicyHistory,
        bearerToken: ctx.bearerToken,
        orderBy: { fieldPath: 'changedAt', direction: 'DESCENDING' },
        limit: 30,
      }),
      this.runCollectionQuery({
        parentPath: parent,
        collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals,
        bearerToken: ctx.bearerToken,
        whereFilters:
          ctx.role === 'sales_rep'
            ? [{ fieldPath: 'requestedByUid', op: 'EQUAL', value: ctx.uid }]
            : undefined,
        limit: 100,
      }),
      this.runCollectionQuery({
        parentPath: parent,
        collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit,
        bearerToken: ctx.bearerToken,
        whereFilters:
          ctx.role === 'sales_rep'
            ? [{ fieldPath: 'actorUid', op: 'EQUAL', value: ctx.uid }]
            : undefined,
        orderBy: { fieldPath: 'createdAt', direction: 'DESCENDING' },
        limit: 80,
      }),
      this.runCollectionQuery({
        parentPath: parent,
        collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks,
        bearerToken: ctx.bearerToken,
        whereFilters:
          ctx.role === 'sales_rep'
            ? [{ fieldPath: 'createdByUid', op: 'EQUAL', value: ctx.uid }]
            : undefined,
        orderBy: { fieldPath: 'createdAt', direction: 'DESCENDING' },
        limit: 60,
      }),
    ]);

    for (const d of policyDocs) {
      const obj = decodeFirestoreDoc(d);
      const agentId = String(obj.agentId ?? '') as AgentId;
      if (AGENT_DEFINITIONS[agentId]) {
        configs[agentId] = {
          companyId: ctx.companyId,
          agentId,
          status: obj.status === 'paused' ? 'paused' : 'active',
          autonomyLevel: Math.min(
            AGENT_DEFINITIONS[agentId].maxAutonomyLevel,
            Math.max(1, Number(obj.autonomyLevel ?? 2))
          ) as AutonomyLevel,
          enabledTools: Array.isArray(obj.enabledTools)
            ? (obj.enabledTools as AgentToolId[])
            : configs[agentId].enabledTools,
          autoExecuteInternalTools: Array.isArray(obj.autoExecuteInternalTools)
            ? (obj.autoExecuteInternalTools as AgentToolId[])
            : [],
          allowPreAuthorizedAssignment: Boolean(obj.allowPreAuthorizedAssignment),
          policyAuthority: 'server_authoritative',
          policyVersion: Number(obj.policyVersion ?? 1),
          updatedByUid: String(obj.updatedByUid ?? 'system'),
          updatedByName: String(obj.updatedByName ?? 'Policy'),
          updatedAt: String(obj.updatedAt ?? nowIso),
        };
      }
    }

    const policyHistory = policyHistoryDocs.map(
      (d) => decodeFirestoreDoc(d) as unknown as AgentPolicyChangeEntry
    );

    const approvals = new Map<string, ServerApprovalRecord>();
    for (const d of approvalDocs) {
      const rec = this.mapDocToApproval(d);
      if (rec) approvals.set(rec.id, rec);
    }

    const tasks = new Map<string, AgentTaskRecord>();
    const taskWriteCounts = new Map<string, number>();
    for (const d of taskDocs) {
      const obj = decodeFirestoreDoc(d);
      if (typeof obj.id === 'string') {
        const taskRec = obj as unknown as AgentTaskRecord;
        tasks.set(obj.id, taskRec);
        taskWriteCounts.set(obj.id, Number(taskRec.committedWritesCount ?? 0));
      }
    }

    const auditLogs = auditDocs.map(
      (d) => decodeFirestoreDoc(d) as unknown as AgentAuditEntry
    );

    return {
      companyId: ctx.companyId,
      configs,
      policyHistory,
      agentPermissions,
      emergencyStopState: stopRes.state,
      approvals,
      taskWriteCounts,
      auditLogs,
      tasks,
    };
  }

  private mapDocToApproval(doc: FirestoreRestDoc): ServerApprovalRecord | null {
    const obj = decodeFirestoreDoc(doc);
    if (typeof obj.id !== 'string' || typeof obj.payloadJson !== 'string') {
      return null;
    }
    return {
      id: obj.id,
      companyId: String(obj.companyId ?? ''),
      taskId: String(obj.taskId ?? ''),
      agentId: String(obj.agentId ?? 'sales_manager') as AgentId,
      agentName: String(obj.agentName ?? ''),
      actionKind: String(obj.actionKind ?? 'create_internal_note') as ServerApprovalRecord['actionKind'],
      leadId: String(obj.leadId ?? ''),
      targetAssigneeUid:
        typeof obj.targetAssigneeUid === 'string' && obj.targetAssigneeUid
          ? obj.targetAssigneeUid
          : undefined,
      payloadJson: obj.payloadJson,
      payloadHash: String(obj.payloadHash ?? ''),
      status: String(obj.status ?? 'pending') as ServerApprovalRecord['status'],
      requestedByUid: String(obj.requestedByUid ?? ''),
      requestedByName: String(obj.requestedByName ?? ''),
      createdAtMs: Number(obj.createdAtMs ?? 0),
      expiresAtMs: Number(obj.expiresAtMs ?? 0),
      reviewedByUid:
        typeof obj.reviewedByUid === 'string' && obj.reviewedByUid
          ? obj.reviewedByUid
          : undefined,
      reviewedByName:
        typeof obj.reviewedByName === 'string' && obj.reviewedByName
          ? obj.reviewedByName
          : undefined,
      reviewedAt:
        typeof obj.reviewedAt === 'string' && obj.reviewedAt
          ? obj.reviewedAt
          : undefined,
      revokedByUid:
        typeof obj.revokedByUid === 'string' && obj.revokedByUid
          ? obj.revokedByUid
          : undefined,
      revokedAt:
        typeof obj.revokedAt === 'string' && obj.revokedAt
          ? obj.revokedAt
          : undefined,
      executionAttempts: Number(obj.executionAttempts ?? 0),
      committedWriteId:
        typeof obj.committedWriteId === 'string' && obj.committedWriteId
          ? obj.committedWriteId
          : undefined,
      executionResult:
        typeof obj.executionResult === 'string' && obj.executionResult
          ? obj.executionResult
          : undefined,
      error: typeof obj.error === 'string' && obj.error ? obj.error : undefined,
      updatedAt: String(obj.updatedAt ?? ''),
      inFlight: false,
      firestoreUpdateTime: doc.updateTime,
    };
  }

  async saveAgentPolicy(
    ctx: GovernanceCallerContext,
    config: AgentConfigRecord,
    changeEntry: AgentPolicyChangeEntry,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    const policyName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicies}/${config.agentId}`
    );
    const histName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentPolicyHistory}/${changeEntry.id}`
    );
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${auditEntry.id}`
    );

    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: policyName,
            fields: encodeFirestoreFields({
              ...config,
              id: config.agentId,
              policyVersion: config.policyVersion ?? 1,
            }),
          },
        },
        {
          update: {
            name: histName,
            fields: encodeFirestoreFields({ ...changeEntry }),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...auditEntry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );

    if (!commitRes.ok) {
      throw new Error(commitRes.error || 'Failed to persist agent policy to Firestore.');
    }
  }

  async getAgentPermissionPolicy(
    ctx: GovernanceCallerContext
  ): Promise<CompanyAgentPermissionPolicy> {
    const res = await this.getDoc(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance}/agentPermissions`,
      ctx.bearerToken
    );
    if (!res.exists) {
      return buildDefaultCompanyAgentPermissionPolicy(
        ctx.companyId,
        new Date(this.nowMs()).toISOString()
      );
    }
    return normalizeCompanyAgentPermissionPolicy(
      ctx.companyId,
      decodeFirestoreDoc(res.doc)
    );
  }

  async saveAgentPermissionPolicy(
    ctx: GovernanceCallerContext,
    policy: CompanyAgentPermissionPolicy,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    const permName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance}/agentPermissions`
    );
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${auditEntry.id}`
    );

    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: permName,
            fields: encodeFirestoreFields({ ...policy }),
          },
        },
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...auditEntry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );

    if (!commitRes.ok) {
      throw new Error(
        commitRes.error || 'Failed to persist agent permission policy to Firestore.'
      );
    }
  }

  async saveEmergencyStopState(
    ctx: GovernanceCallerContext,
    state: ServerEmergencyStopState,
    auditEntry: AgentAuditEntry
  ): Promise<void> {
    const stopName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentGovernance}/emergencyStop`
    );
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${auditEntry.id}`
    );

    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: stopName,
            fields: encodeFirestoreFields({
              id: 'emergencyStop',
              companyId: ctx.companyId,
              emergencyStop: state.emergencyStop,
              reason: state.reason ?? '',
              updatedByUid: state.stoppedByUid ?? ctx.uid,
              updatedByName: state.stoppedByName ?? ctx.fullName,
              updatedAt: state.stoppedAt ?? new Date(this.nowMs()).toISOString(),
              stateVersion: state.stateVersion,
            }),
          },
        },
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...auditEntry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );

    if (!commitRes.ok) {
      throw new Error(
        commitRes.error || 'Failed to persist Emergency Stop state to Firestore.'
      );
    }
  }

  async registerApproval(
    ctx: GovernanceCallerContext,
    record: ServerApprovalRecord,
    auditEntry: AgentAuditEntry
  ): Promise<{
    created: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const apprName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals}/${record.id}`
    );
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${auditEntry.id}`
    );

    const { inFlight: _omit, firestoreUpdateTime: _omitTime, ...serializable } = record;
    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: apprName,
            fields: encodeFirestoreFields(serializable),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...auditEntry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );

    if (!commitRes.ok) {
      if (commitRes.status === 409 || commitRes.status === 400) {
        return {
          created: false,
          errorCode: 'APPROVAL_REPLAY',
          error: 'Approval ID already exists in Firestore.',
        };
      }
      if (commitRes.status === 403) {
        return {
          created: false,
          errorCode: 'PERMISSION_DENIED',
          error: commitRes.error || 'Firestore rules denied approval registration.',
        };
      }
      return {
        created: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: commitRes.error || 'Firestore approval registration failed.',
      };
    }

    return { created: true };
  }

  async getApproval(
    ctx: GovernanceCallerContext,
    approvalId: string
  ): Promise<ServerApprovalRecord | null> {
    try {
      const res = await this.getDoc(
        `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals}/${approvalId}`,
        ctx.bearerToken
      );
      if (!res.exists || !res.doc) return null;
      return this.mapDocToApproval(res.doc);
    } catch {
      return null;
    }
  }

  async commitApprovalDecision(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      nextRecord: ServerApprovalRecord;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{
    committed: boolean;
    errorCode?:
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const apprName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals}/${params.approvalId}`
    );
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${params.auditEntry.id}`
    );

    const { inFlight: _omit, firestoreUpdateTime, ...serializable } =
      params.nextRecord;

    const approvalWrite: Record<string, unknown> = {
      update: {
        name: apprName,
        fields: encodeFirestoreFields(serializable),
      },
      currentDocument: firestoreUpdateTime
        ? { updateTime: firestoreUpdateTime }
        : { exists: true },
    };

    const commitRes = await this.commitWrites(
      [
        approvalWrite,
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...params.auditEntry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );

    if (!commitRes.ok) {
      if (commitRes.status === 409 || commitRes.status === 400) {
        return {
          committed: false,
          errorCode: 'APPROVAL_REPLAY',
          error:
            'Concurrent approval modification detected (Firestore optimistic concurrency conflict).',
        };
      }
      if (commitRes.status === 403) {
        return {
          committed: false,
          errorCode: 'PERMISSION_DENIED',
          error: commitRes.error || 'Firestore rules denied approval execution.',
        };
      }
      return {
        committed: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: commitRes.error || 'Unable to persist approval decision to Firestore.',
      };
    }

    return { committed: true };
  }

  async updateApprovalOutcome(
    ctx: GovernanceCallerContext,
    params: {
      approvalId: string;
      outcome: 'executed' | 'failed';
      committedWriteId?: string;
      error?: string;
      updatedAt: string;
    }
  ): Promise<{
    updated: boolean;
    errorCode?:
      | 'NOT_FOUND'
      | 'APPROVAL_REPLAY'
      | 'PERMISSION_DENIED'
      | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    const current = await this.getApproval(ctx, params.approvalId);
    if (!current) {
      return {
        updated: false,
        errorCode: 'NOT_FOUND',
        error: 'Approval record not found.',
      };
    }
    if (current.status !== 'consumed') {
      return {
        updated: false,
        errorCode: 'APPROVAL_REPLAY',
        error: `Cannot record execution outcome for approval in status "${current.status}".`,
      };
    }
    if (
      current.committedWriteId ||
      current.executionResult?.startsWith('Committed CRM write') ||
      current.executionResult?.startsWith('CRM write failed')
    ) {
      return {
        updated: false,
        errorCode: 'APPROVAL_REPLAY',
        error: 'Approval execution outcome has already been finalized.',
      };
    }

    const apprName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentApprovals}/${params.approvalId}`
    );
    const { inFlight: _omit, firestoreUpdateTime, ...serializable } = current;
    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: apprName,
            fields: encodeFirestoreFields({
              ...serializable,
              committedWriteId: params.committedWriteId ?? current.committedWriteId,
              executionResult:
                params.outcome === 'executed'
                  ? `Committed CRM write (${params.committedWriteId || 'verified'}).`
                  : `CRM write failed: ${params.error || 'unknown error'}`,
              error: params.error ?? '',
              updatedAt: params.updatedAt,
            }),
          },
          currentDocument: firestoreUpdateTime
            ? { updateTime: firestoreUpdateTime }
            : { exists: true },
        },
      ],
      ctx.bearerToken
    );
    if (!commitRes.ok) {
      return {
        updated: false,
        errorCode:
          commitRes.status === 409
            ? 'APPROVAL_REPLAY'
            : commitRes.status === 403
              ? 'PERMISSION_DENIED'
              : 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: commitRes.error || 'Failed to update approval outcome.',
      };
    }
    return { updated: true };
  }

  async consumeAutonomousWriteQuota(
    ctx: GovernanceCallerContext,
    params: {
      taskId: string;
      maxWrites: number;
      auditEntry: AgentAuditEntry;
    }
  ): Promise<{ allowed: boolean; count: number; error?: string }> {
    const taskPath = `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks}/${params.taskId}`;
    const taskRes = await this.getDoc(taskPath, ctx.bearerToken);
    const existingData = taskRes.exists ? decodeFirestoreDoc(taskRes.doc) : {};
    const currentCount = Number(
      existingData.autonomousWriteCount ?? existingData.committedWritesCount ?? 0
    );
    if (currentCount >= params.maxWrites) {
      return {
        allowed: false,
        count: currentCount,
        error: `Task autonomous write cap (${params.maxWrites}) reached.`,
      };
    }

    const nextCount = currentCount + 1;
    const nowIso = new Date(this.nowMs()).toISOString();
    const taskName = this.docResourceName(taskPath);
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${params.auditEntry.id}`
    );

    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: taskName,
            fields: encodeFirestoreFields({
              ...existingData,
              id: params.taskId,
              companyId: ctx.companyId,
              assignedAgentId:
                existingData.assignedAgentId ?? params.auditEntry.agentId ?? 'follow_up',
              createdByUid: existingData.createdByUid ?? ctx.uid,
              createdByName: existingData.createdByName ?? ctx.fullName,
              createdByRole: existingData.createdByRole ?? ctx.role,
              createdAt: existingData.createdAt ?? nowIso,
              startedAt: existingData.startedAt ?? nowIso,
              status: existingData.status ?? 'running',
              autonomousWriteCount: nextCount,
              committedWritesCount: nextCount,
              updatedAt: nowIso,
            }),
          },
          currentDocument:
            taskRes.exists && taskRes.doc?.updateTime
              ? { updateTime: taskRes.doc.updateTime }
              : { exists: false },
        },
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...params.auditEntry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );

    if (!commitRes.ok) {
      return {
        allowed: false,
        count: currentCount,
        error: commitRes.error || 'Failed to persist durable autonomous write quota.',
      };
    }

    return { allowed: true, count: nextCount };
  }

  async appendAuditEntry(
    ctx: GovernanceCallerContext,
    entry: AgentAuditEntry
  ): Promise<void> {
    const auditName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${entry.id}`
    );
    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: auditName,
            fields: encodeFirestoreFields({ ...entry }),
          },
          currentDocument: { exists: false },
        },
      ],
      ctx.bearerToken
    );
    if (!commitRes.ok) {
      throw new Error(commitRes.error || 'Failed to persist security audit entry.');
    }
  }

  async saveTaskRecord(
    ctx: GovernanceCallerContext,
    task: AgentTaskRecord
  ): Promise<void> {
    const taskName = this.docResourceName(
      `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks}/${task.id}`
    );
    const commitRes = await this.commitWrites(
      [
        {
          update: {
            name: taskName,
            fields: encodeFirestoreFields({
              ...task,
              updatedAt: task.updatedAt || new Date(this.nowMs()).toISOString(),
            }),
          },
        },
      ],
      ctx.bearerToken
    );
    if (!commitRes.ok) {
      throw new Error(commitRes.error || 'Failed to persist task record.');
    }
  }

  async listTasks(
    ctx: GovernanceCallerContext,
    filters: AgentTaskQueryFilters
  ): Promise<AgentTaskHistoryPage> {
    const isManagerOrAdmin =
      ctx.role === 'super_admin' ||
      ctx.role === 'company_admin' ||
      ctx.role === 'sales_manager';

    const whereFilters: Array<{
      fieldPath: string;
      op: 'EQUAL' | 'GREATER_THAN_OR_EQUAL' | 'LESS_THAN_OR_EQUAL';
      value: unknown;
    }> = [];

    if (!isManagerOrAdmin) {
      whereFilters.push({ fieldPath: 'createdByUid', op: 'EQUAL', value: ctx.uid });
    }
    if (filters.agentId) {
      whereFilters.push({
        fieldPath: 'assignedAgentId',
        op: 'EQUAL',
        value: filters.agentId,
      });
    }
    if (filters.status) {
      whereFilters.push({ fieldPath: 'status', op: 'EQUAL', value: filters.status });
    }

    const docs = await this.runCollectionQuery({
      parentPath: `companies/${ctx.companyId}`,
      collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks,
      bearerToken: ctx.bearerToken,
      whereFilters,
      orderBy: { fieldPath: 'createdAt', direction: 'DESCENDING' },
      limit: 120,
    });

    const items = docs
      .map((d) => decodeFirestoreDoc(d) as unknown as AgentTaskRecord)
      .filter((t) => Boolean(t && t.id));

    return filterAndPaginateTasks({
      tasks: items,
      role: ctx.role,
      viewerUid: ctx.uid,
      filters,
      persistenceSource: 'firestore_durable',
    });
  }

  async recoverInterruptedTasks(
    ctx: GovernanceCallerContext
  ): Promise<{ recoveredCount: number; recoveredTaskIds: string[] }> {
    const isManagerOrAdmin =
      ctx.role === 'super_admin' ||
      ctx.role === 'company_admin' ||
      ctx.role === 'sales_manager';
    const whereFilters: Array<{
      fieldPath: string;
      op: 'EQUAL' | 'IN';
      value: unknown;
    }> = [{ fieldPath: 'status', op: 'IN', value: ['running', 'pending'] }];
    if (!isManagerOrAdmin) {
      whereFilters.push({ fieldPath: 'createdByUid', op: 'EQUAL', value: ctx.uid });
    }

    const docs = await this.runCollectionQuery({
      parentPath: `companies/${ctx.companyId}`,
      collectionId: PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks,
      bearerToken: ctx.bearerToken,
      whereFilters,
      limit: 50,
    });

    const openTasks = docs
      .map((d) => decodeFirestoreDoc(d) as unknown as AgentTaskRecord)
      .filter((t) => Boolean(t && t.id));

    const nowIso = new Date(this.nowMs()).toISOString();
    const { updated, recoveredTaskIds } = markTasksInterruptedForRecovery({
      tasks: openTasks,
      nowIso,
    });

    if (updated.length === 0) {
      return { recoveredCount: 0, recoveredTaskIds: [] };
    }

    const writes: Array<Record<string, unknown>> = [];
    for (const t of updated) {
      const recoveryAuditId = `srv_aud_${this.nowMs()}_${crypto.randomBytes(3).toString('hex')}`;
      writes.push({
        update: {
          name: this.docResourceName(
            `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentTasks}/${t.id}`
          ),
          fields: encodeFirestoreFields({ ...t }),
        },
      });
      writes.push({
        update: {
          name: this.docResourceName(
            `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.agentSecurityAudit}/${recoveryAuditId}`
          ),
          fields: encodeFirestoreFields({
            id: recoveryAuditId,
            companyId: ctx.companyId,
            correlationId: ctx.correlationId,
            taskId: t.id,
            agentId: t.assignedAgentId,
            actionClassification: 'governance',
            action: 'task_interrupted',
            details: `Recovered incomplete task "${t.id}" as interrupted; CRM writes were not auto-replayed.`,
            actorUid: 'system_recovery',
            actorName: 'Agent Recovery Monitor',
            actorRole: 'super_admin',
            createdAt: nowIso,
            origin: 'server_security_audit',
          }),
        },
        currentDocument: { exists: false },
      });
    }

    await this.commitWrites(writes, ctx.bearerToken);
    return { recoveredCount: updated.length, recoveredTaskIds };
  }

  async consumeExecutionGrant(
    ctx: GovernanceCallerContext,
    params: {
      jti: string;
      approvalId?: string;
      expiresAtMs: number;
    }
  ): Promise<{
    consumed: boolean;
    errorCode?: 'APPROVAL_REPLAY' | 'DURABLE_PERSISTENCE_UNAVAILABLE';
    error?: string;
  }> {
    try {
      await this.commitWrites(
        [
          {
            update: {
              name: this.docResourceName(
                `companies/${ctx.companyId}/${PROPOSED_FIRESTORE_SUBCOLLECTIONS.consumedExecutionGrants}/${params.jti}`
              ),
              fields: encodeFirestoreFields({
                jti: params.jti,
                companyId: ctx.companyId,
                uid: ctx.uid,
                approvalId: params.approvalId ?? '',
                consumedAt: new Date(this.nowMs()).toISOString(),
                expiresAt: new Date(params.expiresAtMs).toISOString(),
              }),
            },
            currentDocument: { exists: false },
          },
        ],
        ctx.bearerToken
      );
      return { consumed: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('ALREADY_EXISTS') || msg.includes('409')) {
        return {
          consumed: false,
          errorCode: 'APPROVAL_REPLAY',
          error: 'Execution grant has already been consumed.',
        };
      }
      return {
        consumed: false,
        errorCode: 'DURABLE_PERSISTENCE_UNAVAILABLE',
        error: msg || 'Failed to persist execution grant consumption.',
      };
    }
  }
}
