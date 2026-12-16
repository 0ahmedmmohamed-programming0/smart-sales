import type { Lead } from '../../types/crm.ts';
import { AgentSecurityError } from '../../types/agents.ts';
import type {
  AgentApprovalItem,
  AgentAuditEntry,
  AgentConfigRecord,
  AgentEngineMode,
  AgentExecutionOutput,
  AgentFinding,
  AgentHandoffRecord,
  AgentId,
  AgentMemoryEntry,
  AgentProposedActionPayload,
  AgentRuntimeDataBundle,
  AgentServerGovernanceClient,
  AgentStoreState,
  AgentTaskRecord,
  AgentToolCallLog,
  AgentToolId,
  AgentWriteActionHandlers,
  AutonomyLevel,
} from '../../types/agents.ts';
import {
  canApproveAgentAction,
  canAssignLead,
  canConfigureAgents,
  canEditLead,
  canRunAgents,
} from '../permissions.ts';
import { authorizeAgentAccess } from './agentAuthorization.ts';
import type {
  CompanyAgentPermissionPolicy,
  EffectiveAgentPermissions,
} from './agentAuthorization.ts';
import { AGENT_DEFINITIONS } from './agentCatalog.ts';
import { inspectAndSanitizeUntrustedText } from './promptGuard.ts';
import { loadAgentStore, saveAgentStore } from './agentStorage.ts';
import { runSpecializedAgent } from './specializedAgents.ts';
import {
  buildScopedAgentContext,
  computeApprovalPayloadHash,
  validateProposedActionPayload,
} from './toolRegistry.ts';

const MAX_ORCHESTRATION_DEPTH = 6;
const DUPLICATE_COOLDOWN_MS = 4000;
const MEMORY_TTL_DAYS = 7;
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

const inFlightTaskKeys = new Set<string>();
const inFlightApprovalIds = new Set<string>();

export interface GeminiSynthesisRequest {
  companyId: string;
  agentId: AgentId;
  objective: string;
  workflowType: AgentTaskRecord['workflowType'];
  sanitizedBriefContext: string;
  findings: Array<{
    title: string;
    detail: string;
    severity: string;
    factBasis: string;
  }>;
  limitations: string[];
  leadSummary?: {
    leadId: string;
    displayName: string;
    status: string;
    priority: string;
    budget: number;
    interestedProduct: string;
  };
}

export interface GeminiSynthesisResult {
  ok: boolean;
  synthesis?: NonNullable<AgentTaskRecord['aiSynthesis']>;
  error?: string;
}

export type GeminiSynthesizerFn = (
  payload: GeminiSynthesisRequest,
  signal?: AbortSignal
) => Promise<GeminiSynthesisResult>;

export interface RunAgentTaskParams {
  runtime: AgentRuntimeDataBundle;
  agentId: AgentId;
  workflowType?: AgentTaskRecord['workflowType'];
  objective: string;
  targetLeadId?: string;
  priority?: 'Low' | 'Normal' | 'High';
  engineMode?: AgentEngineMode;
  writeHandlers?: AgentWriteActionHandlers;
  synthesizeWithGemini?: GeminiSynthesizerFn;
  governanceClient?: AgentServerGovernanceClient;
  serverConfigs?: Record<AgentId, AgentConfigRecord>;
  serverEmergencyStop?: boolean;
  serverAutonomousWritesPermitted?: boolean;
  signal?: AbortSignal;
  allowDuplicate?: boolean;
  stepRunner?: typeof runSpecializedAgent;
  customHandoffSequence?: AgentId[];
  permissionPolicy?: CompanyAgentPermissionPolicy | null;
  effectivePermissions?: EffectiveAgentPermissions | null;
  delegated?: boolean;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function appendAudit(
  store: AgentStoreState,
  entry: Omit<AgentAuditEntry, 'id' | 'createdAt' | 'origin'> & {
    origin?: AgentAuditEntry['origin'];
  }
): AgentStoreState {
  const full: AgentAuditEntry = {
    ...entry,
    origin: entry.origin ?? 'client_operational_log',
    id: makeId('ag_audit'),
    createdAt: new Date().toISOString(),
  };
  return {
    ...store,
    auditLogs: [full, ...store.auditLogs],
  };
}

function computeIdempotencyKey(params: {
  companyId: string;
  agentId: AgentId;
  workflowType: AgentTaskRecord['workflowType'];
  targetLeadId?: string;
  objective: string;
}): string {
  const normObj = params.objective.trim().toLowerCase().slice(0, 80);
  return `${params.companyId}:${params.workflowType}:${params.agentId}:${params.targetLeadId || 'workspace'}:${normObj}`;
}

function resolveEffectiveConfig(params: {
  agentId: AgentId;
  localConfig: AgentConfigRecord;
  serverConfig?: AgentConfigRecord;
  hasServerGovernance: boolean;
}): { effective: AgentConfigRecord; clampedToSafeMode: boolean } {
  const { localConfig, serverConfig, hasServerGovernance } = params;
  if (
    hasServerGovernance &&
    serverConfig &&
    serverConfig.policyAuthority === 'server_authoritative'
  ) {
    return { effective: serverConfig, clampedToSafeMode: false };
  }

  // Without verified server authority, strictly clamp autonomy to L1/L2 safe mode
  const clampedAutonomy = Math.min(2, localConfig.autonomyLevel) as AutonomyLevel;
  return {
    effective: {
      ...localConfig,
      autonomyLevel: clampedAutonomy,
      autoExecuteInternalTools: [],
      allowPreAuthorizedAssignment: false,
      policyAuthority: 'client_clamped_safe_mode',
    },
    clampedToSafeMode: localConfig.autonomyLevel > 2 || localConfig.autoExecuteInternalTools.length > 0,
  };
}

async function verifyWorkspaceNotEmergencyStopped(params: {
  companyId: string;
  serverEmergencyStop?: boolean;
  governanceClient?: AgentServerGovernanceClient;
}): Promise<{ stopped: boolean; reason?: string }> {
  const localStore = loadAgentStore(params.companyId);
  if (localStore.emergencyStop) {
    return {
      stopped: true,
      reason: localStore.emergencyStopReason || 'Emergency Stop is active in local store.',
    };
  }
  if (params.serverEmergencyStop) {
    return {
      stopped: true,
      reason: 'Emergency Stop is active on governance server.',
    };
  }
  if (params.governanceClient) {
    try {
      const serverState = await params.governanceClient.checkEmergencyStop(params.companyId);
      if (serverState.emergencyStop) {
        return {
          stopped: true,
          reason: serverState.reason || 'Emergency Stop is active on governance server.',
        };
      }
    } catch {
      // Fall back to safe fail-closed behavior for autonomous writes below
    }
  }
  return { stopped: false };
}

export async function runAgentOrchestrationTask(
  params: RunAgentTaskParams
): Promise<{ store: AgentStoreState; task: AgentTaskRecord }> {
  const {
    runtime,
    agentId,
    workflowType = 'single_agent',
    objective,
    targetLeadId,
    priority = 'Normal',
    engineMode = 'deterministic',
    writeHandlers,
    synthesizeWithGemini,
    governanceClient,
    serverConfigs,
    serverEmergencyStop,
    serverAutonomousWritesPermitted = true,
    signal,
    allowDuplicate = false,
    stepRunner = runSpecializedAgent,
    customHandoffSequence,
    permissionPolicy,
    effectivePermissions,
    delegated,
  } = params;

  if (!runtime.companyId || !runtime.viewerUid) {
    throw new AgentSecurityError({
      code: 'TENANT_ISOLATION_VIOLATION',
      agentId,
      message: 'Active companyId and authenticated user UID are required.',
    });
  }

  const effectivePrimaryId: AgentId =
    workflowType === 'multi_agent_deal_review' ? 'sales_manager' : agentId;

  const authCheck = authorizeAgentAccess({
    uid: runtime.viewerUid,
    role: runtime.viewerRole,
    companyId: runtime.companyId,
    isSuperAdmin: runtime.viewerRole === 'super_admin',
    delegated,
    agentId: effectivePrimaryId,
    policy: permissionPolicy,
  });
  const allowedByEffective =
    effectivePermissions && effectivePermissions.companyId === runtime.companyId
      ? Boolean(effectivePermissions.allowedAgents[effectivePrimaryId])
      : authCheck.allowed;

  if (
    !canRunAgents(runtime.viewerRole, {
      uid: runtime.viewerUid,
      companyId: runtime.companyId,
      agentId: effectivePrimaryId,
      policy: permissionPolicy,
      effectivePermissions,
      delegated,
    }) ||
    !authCheck.allowed ||
    !allowedByEffective
  ) {
    throw new AgentSecurityError({
      code:
        authCheck.code === 'TENANT_ISOLATION_VIOLATION'
          ? 'TENANT_ISOLATION_VIOLATION'
          : 'PERMISSION_DENIED',
      agentId: effectivePrimaryId,
      message: authCheck.reason || 'Your role or permissions do not allow running this AI agent.',
    });
  }

  let store = loadAgentStore(runtime.companyId);
  const stopCheck = await verifyWorkspaceNotEmergencyStopped({
    companyId: runtime.companyId,
    serverEmergencyStop,
    governanceClient,
  });

  if (stopCheck.stopped) {
    store = appendAudit(store, {
      companyId: runtime.companyId,
      agentId,
      actionClassification: 'security',
      action: 'security_blocked',
      failureReason: stopCheck.reason,
      details: `Blocked task launch for "${AGENT_DEFINITIONS[agentId].name}": Emergency Stop is active.`,
      actorUid: runtime.viewerUid,
      actorName: runtime.viewerName,
      actorRole: runtime.viewerRole,
    });
    saveAgentStore(runtime.companyId, store);
    throw new AgentSecurityError({
      code: 'EMERGENCY_STOPPED',
      agentId,
      message:
        'Autonomous agents are halted because Emergency Stop is active in this workspace.',
    });
  }

  const { effective: primaryConfig, clampedToSafeMode } = resolveEffectiveConfig({
    agentId: effectivePrimaryId,
    localConfig: store.configs[effectivePrimaryId],
    serverConfig: serverConfigs?.[effectivePrimaryId],
    hasServerGovernance: Boolean(governanceClient),
  });

  if (primaryConfig.status === 'paused') {
    store = appendAudit(store, {
      companyId: runtime.companyId,
      agentId: effectivePrimaryId,
      actionClassification: 'security',
      action: 'security_blocked',
      details: `Blocked execution because "${AGENT_DEFINITIONS[effectivePrimaryId].name}" is paused.`,
      actorUid: runtime.viewerUid,
      actorName: runtime.viewerName,
      actorRole: runtime.viewerRole,
    });
    saveAgentStore(runtime.companyId, store);
    throw new AgentSecurityError({
      code: 'AGENT_PAUSED',
      agentId: effectivePrimaryId,
      message: `Agent "${AGENT_DEFINITIONS[effectivePrimaryId].name}" is currently paused by workspace policy.`,
    });
  }

  const idempotencyKey = computeIdempotencyKey({
    companyId: runtime.companyId,
    agentId: effectivePrimaryId,
    workflowType,
    targetLeadId,
    objective,
  });

  if (!allowDuplicate) {
    if (inFlightTaskKeys.has(idempotencyKey)) {
      throw new AgentSecurityError({
        code: 'DUPLICATE_TASK',
        agentId: effectivePrimaryId,
        message: 'A matching agent task is currently executing.',
      });
    }
    const nowMs = Date.now();
    const duplicate = store.tasks.find((t) => {
      if (t.idempotencyKey !== idempotencyKey) return false;
      if (t.status === 'running' || t.status === 'pending') return true;
      const startedMs = Date.parse(t.startedAt);
      return !Number.isNaN(startedMs) && nowMs - startedMs < DUPLICATE_COOLDOWN_MS;
    });
    if (duplicate) {
      throw new AgentSecurityError({
        code: 'DUPLICATE_TASK',
        agentId: effectivePrimaryId,
        message: 'A matching agent task is already active or was just triggered.',
      });
    }
  }

  inFlightTaskKeys.add(idempotencyKey);
  try {
    const scoped = buildScopedAgentContext(runtime);
    if (targetLeadId && !scoped.leads.some((l) => l.id === targetLeadId)) {
      throw new AgentSecurityError({
        code: 'TENANT_ISOLATION_VIOLATION',
        agentId: effectivePrimaryId,
        message: 'Requested lead is outside your company or RBAC ownership scope.',
      });
    }

    const targetLead = targetLeadId
      ? scoped.leads.find((l) => l.id === targetLeadId)
      : undefined;

    const taskId = makeId('ag_task');
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const autonomyLevelApplied = primaryConfig.autonomyLevel;
    let committedWritesCount = 0;

    let task: AgentTaskRecord = {
      id: taskId,
      companyId: runtime.companyId,
      workflowType,
      assignedAgentId: effectivePrimaryId,
      objective:
        inspectAndSanitizeUntrustedText(objective, 240).sanitizedText ||
        AGENT_DEFINITIONS[effectivePrimaryId].objectives[0],
      targetLeadId,
      targetLeadName: targetLead
        ? inspectAndSanitizeUntrustedText(targetLead.fullName, 80).sanitizedText
        : undefined,
      priority,
      status: 'running',
      engineModeRequested: engineMode,
      engineModeExecuted: 'deterministic',
      autonomyLevelApplied,
      idempotencyKey,
      createdByUid: runtime.viewerUid,
      createdByName: runtime.viewerName,
      createdByRole: runtime.viewerRole,
      createdAt: startedAtIso,
      startedAt: startedAtIso,
      progressPercent: 10,
      retryCount: 0,
      maxDepthReached: 1,
      handoffs: [],
      toolCalls: [],
      findings: [],
      resultSummary: '',
      limitations: [],
      promptInjectionDetected: false,
      promptInjectionDetails: [],
      approvalIds: [],
      autoExecutedSummaries: [],
      committedWritesCount: 0,
    };

    store = appendAudit(
      { ...store, tasks: [task, ...store.tasks] },
      {
        companyId: runtime.companyId,
        taskId,
        agentId: effectivePrimaryId,
        actionClassification: 'governance',
        action: 'task_started',
        details: `Started ${
          workflowType === 'multi_agent_deal_review'
            ? 'Multi-Agent Deal Review'
            : AGENT_DEFINITIONS[effectivePrimaryId].name
        } (L${autonomyLevelApplied}, mode=${engineMode}).`,
        actorUid: runtime.viewerUid,
        actorName: runtime.viewerName,
        actorRole: runtime.viewerRole,
      }
    );
    saveAgentStore(runtime.companyId, store);
    if (governanceClient?.recordTaskSnapshot) {
      try {
        await governanceClient.recordTaskSnapshot(task);
      } catch {
        // Non-fatal snapshot sync error
      }
    }

    const finalizeCancelled = async (reason: string) => {
      const endMs = Date.now();
      const accurateSummary =
        committedWritesCount > 0
          ? `${reason} (${committedWritesCount} Firestore write(s) committed before stop; remaining actions halted.)`
          : reason;
      task = {
        ...task,
        status: 'cancelled',
        completedAt: new Date(endMs).toISOString(),
        durationMs: Math.max(1, endMs - startedAtMs),
        progressPercent: task.progressPercent,
        committedWritesCount,
        resultSummary: accurateSummary,
        failureReason: accurateSummary,
      };
      const latest = loadAgentStore(runtime.companyId);
      let updated = appendAudit(
        {
          ...latest,
          tasks: latest.tasks.map((t) => (t.id === taskId ? task : t)),
        },
        {
          companyId: runtime.companyId,
          taskId,
          agentId: effectivePrimaryId,
          actionClassification: 'governance',
          action: 'task_cancelled',
          details: accurateSummary,
          actorUid: runtime.viewerUid,
          actorName: runtime.viewerName,
          actorRole: runtime.viewerRole,
        }
      );
      updated = saveAgentStore(runtime.companyId, updated);
      if (governanceClient?.recordTaskSnapshot) {
        try {
          await governanceClient.recordTaskSnapshot(task);
        } catch {
          // Non-fatal
        }
      }
      return { store: updated, task };
    };

    if (signal?.aborted) {
      return await finalizeCancelled('Task cancelled before agent execution.');
    }

    const sequence: AgentId[] =
      workflowType === 'multi_agent_deal_review'
        ? customHandoffSequence ?? [
            'lead_research',
            'lead_qualification',
            'pipeline_management',
            'follow_up',
            'sales_manager',
          ]
        : [effectivePrimaryId];

    if (sequence.length > MAX_ORCHESTRATION_DEPTH) {
      throw new AgentSecurityError({
        code: 'LOOP_GUARD_TRIGGERED',
        agentId: effectivePrimaryId,
        message: `Orchestration sequence length (${sequence.length}) exceeded safety limit (${MAX_ORCHESTRATION_DEPTH}).`,
      });
    }

    const visited = new Set<AgentId>();
    const collectedOutputs: AgentExecutionOutput[] = [];
    const allFindings: AgentFinding[] = [];
    const allToolCalls: AgentToolCallLog[] = [];
    const allLimitations: string[] = [];
    const allInjectionDetails: string[] = [];
    const handoffs: AgentHandoffRecord[] = [];
    const proposedActions: Array<{
      agentId: AgentId;
      payload: AgentProposedActionPayload;
    }> = [];

    if (clampedToSafeMode || !governanceClient) {
      allLimitations.push(
        'Server governance verification unavailable or running in browser-local safe mode; autonomous execution capped at L2 (all writes require explicit approval).'
      );
    } else if (serverAutonomousWritesPermitted === false) {
      allLimitations.push(
        'Durable Firestore governance is inactive or pending schema approval; L3/L4 autonomous writes are disabled and all actions require explicit human approval.'
      );
    }

    for (let i = 0; i < sequence.length; i += 1) {
      if (signal?.aborted) {
        return await finalizeCancelled('Task cancelled during multi-agent orchestration.');
      }

      const midStop = await verifyWorkspaceNotEmergencyStopped({
        companyId: runtime.companyId,
        governanceClient,
      });
      if (midStop.stopped) {
        return await finalizeCancelled('Task halted by Emergency Stop during orchestration.');
      }

      const stepAgentId = sequence[i];
      if (visited.has(stepAgentId)) {
        throw new AgentSecurityError({
          code: 'LOOP_GUARD_TRIGGERED',
          agentId: stepAgentId,
          message: `Loop guard stopped repeated handoff to "${AGENT_DEFINITIONS[stepAgentId].name}".`,
        });
      }
      visited.add(stepAgentId);

      const stepConfig = resolveEffectiveConfig({
        agentId: stepAgentId,
        localConfig: store.configs[stepAgentId],
        serverConfig: serverConfigs?.[stepAgentId],
        hasServerGovernance: Boolean(governanceClient),
      }).effective;
      const stepDef = AGENT_DEFINITIONS[stepAgentId];
      const stepStartedMs = Date.now();

      if (stepConfig.status === 'paused' && workflowType === 'multi_agent_deal_review') {
        handoffs.push({
          id: makeId('handoff'),
          stepIndex: i + 1,
          fromAgentId: i === 0 ? 'orchestrator' : sequence[i - 1],
          toAgentId: stepAgentId,
          objective: stepDef.specialty,
          status: 'skipped',
          durationMs: 0,
          findingsCount: 0,
          summary: `Skipped "${stepDef.name}" because it is paused in workspace policy.`,
        });
        allLimitations.push(`Skipped paused sub-agent "${stepDef.name}".`);
        continue;
      }

      const stepAuth = authorizeAgentAccess({
        uid: runtime.viewerUid,
        role: runtime.viewerRole,
        companyId: runtime.companyId,
        isSuperAdmin: runtime.viewerRole === 'super_admin',
        delegated,
        agentId: stepAgentId,
        policy: permissionPolicy,
      });
      if (!stepAuth.allowed) {
        if (workflowType === 'multi_agent_deal_review') {
          handoffs.push({
            id: makeId('handoff'),
            stepIndex: i + 1,
            fromAgentId: i === 0 ? 'orchestrator' : sequence[i - 1],
            toAgentId: stepAgentId,
            objective: stepDef.specialty,
            status: 'skipped',
            durationMs: 0,
            findingsCount: 0,
            summary: `Skipped "${stepDef.name}": ${stepAuth.reason}`,
          });
          allLimitations.push(`Skipped unauthorized sub-agent "${stepDef.name}".`);
          continue;
        }
        throw new AgentSecurityError({
          code: 'PERMISSION_DENIED',
          agentId: stepAgentId,
          message: stepAuth.reason,
        });
      }

      try {
        const output = stepRunner({
          agentId: stepAgentId,
          config: stepConfig,
          runtime,
          scoped,
          objective: task.objective,
          targetLeadId,
          permissionPolicy,
          delegated,
        });

        collectedOutputs.push(output);
        allFindings.push(...output.findings);
        allToolCalls.push(...output.toolCalls);
        allLimitations.push(...output.limitations);
        allInjectionDetails.push(...output.promptInjectionSignals);
        output.proposedActions.forEach((payload) =>
          proposedActions.push({ agentId: stepAgentId, payload })
        );

        handoffs.push({
          id: makeId('handoff'),
          stepIndex: i + 1,
          fromAgentId: i === 0 ? 'orchestrator' : sequence[i - 1],
          toAgentId: stepAgentId,
          objective: stepDef.specialty,
          status: 'completed',
          durationMs: Math.max(1, Date.now() - stepStartedMs),
          findingsCount: output.findings.length,
          summary: output.summary,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Agent execution error';
        if (workflowType === 'multi_agent_deal_review') {
          handoffs.push({
            id: makeId('handoff'),
            stepIndex: i + 1,
            fromAgentId: i === 0 ? 'orchestrator' : sequence[i - 1],
            toAgentId: stepAgentId,
            objective: stepDef.specialty,
            status: 'failed',
            durationMs: Math.max(1, Date.now() - stepStartedMs),
            findingsCount: 0,
            summary: `Isolated agent failure: ${errMsg}`,
          });
          allLimitations.push(
            `"${stepDef.name}" failed safely (${errMsg}); remaining agents continued.`
          );
        } else {
          const endMs = Date.now();
          task = {
            ...task,
            status: 'failed',
            completedAt: new Date(endMs).toISOString(),
            durationMs: Math.max(1, endMs - startedAtMs),
            handoffs,
            toolCalls: allToolCalls,
            findings: allFindings,
            limitations: Array.from(new Set([...allLimitations, errMsg])),
            resultSummary: `Execution failed: ${errMsg}`,
            failureReason: errMsg,
          };
          const latest = loadAgentStore(runtime.companyId);
          let updated = appendAudit(
            {
              ...latest,
              tasks: latest.tasks.map((t) => (t.id === taskId ? task : t)),
            },
            {
              companyId: runtime.companyId,
              taskId,
              agentId: stepAgentId,
              actionClassification: 'governance',
              action: 'task_failed',
              failureReason: errMsg,
              details: errMsg,
              actorUid: runtime.viewerUid,
              actorName: runtime.viewerName,
              actorRole: runtime.viewerRole,
            }
          );
          updated = saveAgentStore(runtime.companyId, updated);
          if (err instanceof AgentSecurityError) {
            throw err;
          }
          return { store: updated, task };
        }
      }
    }

    if (collectedOutputs.length === 0) {
      const endMs = Date.now();
      task = {
        ...task,
        status: 'failed',
        completedAt: new Date(endMs).toISOString(),
        durationMs: Math.max(1, endMs - startedAtMs),
        handoffs,
        toolCalls: allToolCalls,
        limitations: Array.from(new Set(allLimitations)),
        resultSummary: 'All workflow agents failed or were unavailable.',
        failureReason: 'No agent produced output.',
      };
      const latest = loadAgentStore(runtime.companyId);
      const updated = saveAgentStore(
        runtime.companyId,
        appendAudit(
          { ...latest, tasks: latest.tasks.map((t) => (t.id === taskId ? task : t)) },
          {
            companyId: runtime.companyId,
            taskId,
            agentId: effectivePrimaryId,
            actionClassification: 'governance',
            action: 'task_failed',
            details: 'Multi-agent workflow produced zero completed steps.',
            actorUid: runtime.viewerUid,
            actorName: runtime.viewerName,
            actorRole: runtime.viewerRole,
          }
        )
      );
      return { store: updated, task };
    }

    let aiSynthesis: AgentTaskRecord['aiSynthesis'];
    let aiSynthesisError: string | undefined;
    let engineModeExecuted: AgentEngineMode = 'deterministic';

    if (engineMode === 'hybrid_gemini') {
      if (!synthesizeWithGemini) {
        aiSynthesisError =
          'Gemini reasoning endpoint handler is not attached in this runtime; deterministic analysis returned.';
      } else {
        if (signal?.aborted) {
          return await finalizeCancelled('Task cancelled before Gemini reasoning.');
        }
        const focusLeadForPrompt = targetLead ?? scoped.leads[0];
        const geminiRes = await synthesizeWithGemini(
          {
            companyId: runtime.companyId,
            agentId: effectivePrimaryId,
            objective: task.objective,
            workflowType,
            sanitizedBriefContext: collectedOutputs.map((o) => o.summary).join(' | '),
            findings: allFindings.slice(0, 10).map((f) => ({
              title: f.title,
              detail: f.detail,
              severity: f.severity,
              factBasis: f.factBasis,
            })),
            limitations: Array.from(new Set(allLimitations)).slice(0, 6),
            leadSummary: focusLeadForPrompt
              ? {
                  leadId: focusLeadForPrompt.id,
                  displayName:
                    inspectAndSanitizeUntrustedText(focusLeadForPrompt.fullName, 60)
                      .sanitizedText || focusLeadForPrompt.id,
                  status: focusLeadForPrompt.status,
                  priority: focusLeadForPrompt.priority,
                  budget: focusLeadForPrompt.budget,
                  interestedProduct: inspectAndSanitizeUntrustedText(
                    focusLeadForPrompt.interestedProduct,
                    80
                  ).sanitizedText,
                }
              : undefined,
          },
          signal
        );

        if (geminiRes.ok && geminiRes.synthesis) {
          aiSynthesis = geminiRes.synthesis;
          engineModeExecuted = 'hybrid_gemini';
        } else {
          aiSynthesisError =
            geminiRes.error || 'Gemini synthesis unavailable; deterministic output preserved.';
        }
      }
    }

    if (signal?.aborted) {
      return await finalizeCancelled('Task cancelled before action routing.');
    }

    const newApprovals: AgentApprovalItem[] = [];
    const autoExecutedSummaries: string[] = [];
    let autoWriteCount = 0;
    const maxAutoWrites =
      AGENT_DEFINITIONS[effectivePrimaryId].executionLimits.maxAutoWritesPerTask;

    let latestStore = loadAgentStore(runtime.companyId);

    for (const item of proposedActions) {
      if (signal?.aborted) {
        return await finalizeCancelled('Task cancelled during action routing.');
      }

      const preActionStop = await verifyWorkspaceNotEmergencyStopped({
        companyId: runtime.companyId,
        governanceClient,
      });
      if (preActionStop.stopped) {
        return await finalizeCancelled('Halted by Emergency Stop during action execution.');
      }

      const actionDef = AGENT_DEFINITIONS[item.agentId];
      const actionConfig = resolveEffectiveConfig({
        agentId: item.agentId,
        localConfig: latestStore.configs[item.agentId],
        serverConfig: serverConfigs?.[item.agentId],
        hasServerGovernance: Boolean(governanceClient),
      }).effective;
      const payload = item.payload;

      const payloadCheck = validateProposedActionPayload({
        payload,
        scoped,
        viewerRole: runtime.viewerRole,
        viewerUid: runtime.viewerUid,
      });
      if (!payloadCheck.valid || !payloadCheck.lead) {
        allLimitations.push(
          `Skipped invalid proposed action (${payload.kind}): ${payloadCheck.reason}`
        );
        continue;
      }
      const leadRecord = payloadCheck.lead;

      if (autonomyLevelApplied === 1) {
        allFindings.push({
          id: makeId('f_adv'),
          title: `[Advisory Recommendation] ${payload.summary}`,
          detail: `${payload.rationale} (Level 1 Advisory mode: no action queued or executed.)`,
          severity: 'info',
          factBasis: 'verified_crm_data',
          sourceRefs: [`leads/${payload.leadId}`],
          leadId: payload.leadId,
        });
        continue;
      }

      const isLowRiskInternal =
        payload.kind === 'create_internal_follow_up' ||
        payload.kind === 'create_internal_note';
      const isPreAuthorizedAssignment =
        payload.kind === 'recommend_lead_assignment' &&
        actionConfig.allowPreAuthorizedAssignment &&
        canAssignLead(runtime.viewerRole);

      const eligibleForAutoExec =
        Boolean(governanceClient) &&
        serverAutonomousWritesPermitted !== false &&
        actionConfig.policyAuthority === 'server_authoritative' &&
        autonomyLevelApplied >= 3 &&
        actionConfig.autonomyLevel >= 3 &&
        autoWriteCount < maxAutoWrites &&
        actionConfig.enabledTools.includes(payload.kind as AgentToolId) &&
        !actionDef.alwaysRequiresApprovalTools.includes(payload.kind as AgentToolId) &&
        ((isLowRiskInternal &&
          actionConfig.autoExecuteInternalTools.includes(payload.kind as AgentToolId)) ||
          isPreAuthorizedAssignment);

      const payloadHash = computeApprovalPayloadHash(payload);

      if (eligibleForAutoExec && governanceClient && writeHandlers) {
        try {
          const authWrite = await governanceClient.authorizeAutonomousWrite({
            companyId: runtime.companyId,
            taskId,
            agentId: item.agentId,
            toolId: payload.kind as AgentToolId,
            leadId: payload.leadId,
            payloadHash,
          });

          if (!authWrite.authorized || !authWrite.executionGrant) {
            latestStore = appendAudit(latestStore, {
              companyId: runtime.companyId,
              taskId,
              agentId: item.agentId,
              toolName: payload.kind,
              actionClassification: 'security',
              action: 'security_blocked',
              failureReason: authWrite.reason || 'Server denied autonomous write.',
              details: `Server rejected L${autonomyLevelApplied} autonomous write for "${payload.kind}": ${authWrite.reason || 'policy denied'}. Routed to Approval Inbox.`,
              actorUid: runtime.viewerUid,
              actorName: runtime.viewerName,
              actorRole: runtime.viewerRole,
            });
            allLimitations.push(
              `Autonomous write (${payload.kind}) declined by server governance (${authWrite.reason || 'unauthorized'}); queued for human approval.`
            );
          } else {
            // Final pre-write Emergency Stop recheck right before mutating Firestore
            const finalStop = await verifyWorkspaceNotEmergencyStopped({
              companyId: runtime.companyId,
              governanceClient,
            });
            if (finalStop.stopped) {
              return await finalizeCancelled(
                'Halted by Emergency Stop immediately before Firestore write.'
              );
            }

            if (
              payload.kind === 'create_internal_follow_up' &&
              writeHandlers.onCreateFollowUp &&
              canEditLead(runtime.viewerRole, runtime.viewerUid, leadRecord)
            ) {
              const fuId = await writeHandlers.onCreateFollowUp({
                lead: leadRecord,
                assignedTo:
                  payload.assignedToUid || leadRecord.assignedTo || runtime.viewerUid,
                type: payload.followUpType ?? 'Call',
                priority: payload.followUpPriority ?? 'Normal',
                title: payload.followUpTitle || payload.summary,
                dueDate:
                  payload.dueDate ||
                  new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
                dueTime: payload.dueTime || '10:00 AM',
              });
              autoWriteCount += 1;
              committedWritesCount += 1;
              const summaryMsg = `Auto-executed (L${autonomyLevelApplied}): Scheduled follow-up "${
                payload.followUpTitle || payload.summary
              }" (${fuId}).`;
              autoExecutedSummaries.push(summaryMsg);
              latestStore = appendAudit(latestStore, {
                companyId: runtime.companyId,
                taskId,
                agentId: item.agentId,
                toolName: payload.kind,
                actionClassification: 'internal_write',
                executionResult: `created:${fuId}`,
                action: 'action_auto_executed',
                details: summaryMsg,
                actorUid: runtime.viewerUid,
                actorName: runtime.viewerName,
                actorRole: runtime.viewerRole,
              });
              continue;
            }

            if (
              payload.kind === 'create_internal_note' &&
              writeHandlers.onCreateInternalNote &&
              canEditLead(runtime.viewerRole, runtime.viewerUid, leadRecord)
            ) {
              const actId = await writeHandlers.onCreateInternalNote({
                lead: leadRecord,
                summary: payload.noteText || payload.summary,
              });
              autoWriteCount += 1;
              committedWritesCount += 1;
              const summaryMsg = `Auto-executed (L${autonomyLevelApplied}): Added internal CRM note on ${payload.leadName} (${actId}).`;
              autoExecutedSummaries.push(summaryMsg);
              latestStore = appendAudit(latestStore, {
                companyId: runtime.companyId,
                taskId,
                agentId: item.agentId,
                toolName: payload.kind,
                actionClassification: 'internal_write',
                executionResult: `created:${actId}`,
                action: 'action_auto_executed',
                details: summaryMsg,
                actorUid: runtime.viewerUid,
                actorName: runtime.viewerName,
                actorRole: runtime.viewerRole,
              });
              continue;
            }
          }
        } catch (writeErr) {
          allLimitations.push(
            `Auto-execution failed (${
              writeErr instanceof Error ? writeErr.message : 'write error'
            }); routed to Approval Inbox instead.`
          );
        }
      }

      const reqTimeMs = Date.now();
      const approval: AgentApprovalItem = {
        id: makeId('ag_appr'),
        companyId: runtime.companyId,
        taskId,
        agentId: item.agentId,
        agentName: actionDef.name,
        payload,
        payloadHash,
        status: 'pending',
        requestedByUid: runtime.viewerUid,
        requestedByName: runtime.viewerName,
        requestedAt: new Date(reqTimeMs).toISOString(),
        expiresAt: new Date(reqTimeMs + APPROVAL_TTL_MS).toISOString(),
        serverRegistered: false,
      };

      if (governanceClient) {
        try {
          const reg = await governanceClient.registerApproval(approval);
          approval.serverRegistered = reg.registered;
        } catch {
          approval.serverRegistered = false;
        }
      }

      newApprovals.push(approval);
      latestStore = appendAudit(latestStore, {
        companyId: runtime.companyId,
        taskId,
        agentId: item.agentId,
        toolName: payload.kind,
        actionClassification:
          payload.kind === 'generate_communication_draft'
            ? 'external_draft'
            : payload.kind === 'create_internal_follow_up' ||
                payload.kind === 'create_internal_note'
              ? 'internal_write'
              : 'sensitive_write',
        approvalId: approval.id,
        action: 'approval_requested',
        details: `Queued "${payload.summary}" for human approval (hash ${payloadHash.slice(0, 12)}).`,
        actorUid: runtime.viewerUid,
        actorName: runtime.viewerName,
        actorRole: runtime.viewerRole,
      });
    }

    const endMs = Date.now();
    const finalStatus: AgentTaskRecord['status'] =
      newApprovals.length > 0 ? 'waiting_for_approval' : 'completed';

    const dedupedSummary =
      collectedOutputs.length === 1
        ? collectedOutputs[0].summary
        : `Multi-Agent Deal Review completed ${
            handoffs.filter((h) => h.status === 'completed').length
          }/${sequence.length} agent stages, produced ${allFindings.length} findings, auto-executed ${autoExecutedSummaries.length} internal action(s), and queued ${newApprovals.length} approval item(s).`;

    task = {
      ...task,
      status: finalStatus,
      engineModeExecuted,
      completedAt: new Date(endMs).toISOString(),
      durationMs: Math.max(1, endMs - startedAtMs),
      progressPercent: newApprovals.length > 0 ? 85 : 100,
      maxDepthReached: sequence.length,
      handoffs,
      toolCalls: allToolCalls,
      findings: allFindings,
      resultSummary: dedupedSummary,
      aiSynthesis,
      aiSynthesisError,
      limitations: Array.from(new Set(allLimitations)),
      promptInjectionDetected: allInjectionDetails.length > 0,
      promptInjectionDetails: allInjectionDetails,
      approvalIds: newApprovals.map((a) => a.id),
      autoExecutedSummaries,
      committedWritesCount,
    };

    const expiresIso = new Date(endMs + MEMORY_TTL_DAYS * 86_400_000).toISOString();
    const memoryEntry: AgentMemoryEntry = {
      id: makeId('ag_mem'),
      companyId: runtime.companyId,
      agentId: effectivePrimaryId,
      visibilityScope: scoped.isCompanyWide ? 'company' : 'personal',
      ownerUid: runtime.viewerUid,
      leadId: targetLeadId,
      title: `${AGENT_DEFINITIONS[effectivePrimaryId].shortTitle}: ${
        task.targetLeadName || 'Workspace'
      }`,
      content: dedupedSummary,
      factBasis: engineModeExecuted === 'hybrid_gemini' ? 'ai_synthesis' : 'verified_crm_data',
      sourceRefs: [
        targetLeadId ? `leads/${targetLeadId}` : 'workspace_crm',
        `task/${taskId}`,
      ],
      storageLabel: 'browser_local_memory',
      createdAt: new Date(endMs).toISOString(),
      expiresAt: expiresIso,
    };

    latestStore = {
      ...latestStore,
      tasks: latestStore.tasks.map((t) => (t.id === taskId ? task : t)),
      approvals: [...newApprovals, ...latestStore.approvals],
      memory: [memoryEntry, ...latestStore.memory],
    };

    latestStore = appendAudit(latestStore, {
      companyId: runtime.companyId,
      taskId,
      agentId: effectivePrimaryId,
      actionClassification: 'governance',
      executionResult: finalStatus,
      action: 'task_completed',
      details: `${dedupedSummary} (Duration ${task.durationMs}ms, engine=${engineModeExecuted}, committedWrites=${committedWritesCount})`,
      actorUid: runtime.viewerUid,
      actorName: runtime.viewerName,
      actorRole: runtime.viewerRole,
    });

    const savedStore = saveAgentStore(runtime.companyId, latestStore);
    if (governanceClient?.recordTaskSnapshot) {
      try {
        await governanceClient.recordTaskSnapshot(task);
      } catch {
        // Non-fatal snapshot sync error
      }
    }
    return { store: savedStore, task };
  } finally {
    inFlightTaskKeys.delete(idempotencyKey);
  }
}

export async function reviewAgentApproval(params: {
  runtime: AgentRuntimeDataBundle;
  approvalId: string;
  decision: 'approve' | 'reject';
  writeHandlers?: AgentWriteActionHandlers;
  governanceClient?: AgentServerGovernanceClient;
  serverEmergencyStop?: boolean;
  nowMs?: number;
}): Promise<{ store: AgentStoreState; approval: AgentApprovalItem }> {
  const {
    runtime,
    approvalId,
    decision,
    writeHandlers,
    governanceClient,
    serverEmergencyStop,
    nowMs = Date.now(),
  } = params;

  if (inFlightApprovalIds.has(approvalId)) {
    throw new AgentSecurityError({
      code: 'APPROVAL_REPLAY',
      message: 'Approval decision is already being processed.',
    });
  }

  inFlightApprovalIds.add(approvalId);
  try {
    let store = loadAgentStore(runtime.companyId);
    const existing = store.approvals.find((a) => a.id === approvalId);

    if (!existing || existing.companyId !== runtime.companyId) {
      throw new AgentSecurityError({
        code: 'TENANT_ISOLATION_VIOLATION',
        message: 'Approval item was not found in your active workspace.',
      });
    }

    if (existing.status === 'revoked') {
      throw new AgentSecurityError({
        code: 'APPROVAL_REVOKED',
        agentId: existing.agentId,
        message: 'This approval was revoked and cannot be executed.',
      });
    }

    if (existing.status === 'expired') {
      throw new AgentSecurityError({
        code: 'APPROVAL_EXPIRED',
        agentId: existing.agentId,
        message: 'This approval has expired.',
      });
    }

    if (existing.status !== 'pending') {
      throw new AgentSecurityError({
        code: 'APPROVAL_REPLAY',
        agentId: existing.agentId,
        message: `Approval item has already been ${existing.status}.`,
      });
    }

    if (existing.expiresAt) {
      const expMs = Date.parse(existing.expiresAt);
      if (Number.isNaN(expMs) || expMs <= nowMs) {
        const expiredItem: AgentApprovalItem = {
          ...existing,
          status: 'expired',
          executionResult: 'Expired after 24-hour validity window.',
        };
        store = saveAgentStore(runtime.companyId, {
          ...store,
          approvals: store.approvals.map((a) => (a.id === approvalId ? expiredItem : a)),
        });
        throw new AgentSecurityError({
          code: 'APPROVAL_EXPIRED',
          agentId: existing.agentId,
          message: 'Approval expired after 24 hours; re-run the agent to generate a fresh proposal.',
        });
      }
    }

    const expectedHash = computeApprovalPayloadHash(existing.payload);
    if (existing.payloadHash && existing.payloadHash !== expectedHash) {
      const tampered: AgentApprovalItem = {
        ...existing,
        status: 'failed',
        error: 'Payload integrity hash mismatch detected.',
        executionResult: 'Blocked due to payload modification.',
      };
      store = appendAudit(
        {
          ...store,
          approvals: store.approvals.map((a) => (a.id === approvalId ? tampered : a)),
        },
        {
          companyId: runtime.companyId,
          taskId: existing.taskId,
          agentId: existing.agentId,
          toolName: existing.payload.kind,
          actionClassification: 'security',
          approvalId,
          action: 'security_blocked',
          failureReason: 'APPROVAL_TAMPERED',
          details: `Blocked tampered approval "${approvalId}": payload hash mismatch.`,
          actorUid: runtime.viewerUid,
          actorName: runtime.viewerName,
          actorRole: runtime.viewerRole,
        }
      );
      saveAgentStore(runtime.companyId, store);
      throw new AgentSecurityError({
        code: 'APPROVAL_TAMPERED',
        agentId: existing.agentId,
        message: 'Approval integrity verification failed: action parameters were altered.',
      });
    }

    const scoped = buildScopedAgentContext(runtime);
    const targetLead: Lead | undefined = scoped.leads.find(
      (l) => l.id === existing.payload.leadId
    );

    if (
      !canApproveAgentAction({
        role: runtime.viewerRole,
        uid: runtime.viewerUid,
        actionKind: existing.payload.kind,
        lead: targetLead ?? null,
      })
    ) {
      throw new AgentSecurityError({
        code: 'PERMISSION_DENIED',
        agentId: existing.agentId,
        message: `Your role (${runtime.viewerRole}) cannot approve or execute "${existing.payload.kind}".`,
      });
    }

    const nowIso = new Date(nowMs).toISOString();

    if (decision === 'reject') {
      if (governanceClient) {
        try {
          await governanceClient.authorizeApprovalExecution({
            companyId: runtime.companyId,
            approvalId,
            decision: 'reject',
            payload: existing.payload,
            payloadHash: expectedHash,
          });
        } catch {
          // Local rejection remains valid even if server was restarted
        }
      }

      const rejected: AgentApprovalItem = {
        ...existing,
        status: 'rejected',
        reviewedByUid: runtime.viewerUid,
        reviewedByName: runtime.viewerName,
        reviewedAt: nowIso,
        executionResult: 'Rejected by human reviewer.',
      };
      store = {
        ...store,
        approvals: store.approvals.map((a) => (a.id === approvalId ? rejected : a)),
      };
      store = syncParentTaskAfterApproval(store, existing.taskId);
      store = appendAudit(store, {
        companyId: runtime.companyId,
        taskId: existing.taskId,
        agentId: existing.agentId,
        toolName: existing.payload.kind,
        actionClassification: 'governance',
        approvalId,
        executionResult: 'rejected',
        action: 'approval_rejected',
        details: `Rejected "${existing.payload.summary}".`,
        actorUid: runtime.viewerUid,
        actorName: runtime.viewerName,
        actorRole: runtime.viewerRole,
      });
      return {
        store: saveAgentStore(runtime.companyId, store),
        approval: rejected,
      };
    }

    // Approve path: fail closed if Emergency Stop is active or server authorization unavailable
    const stopCheck = await verifyWorkspaceNotEmergencyStopped({
      companyId: runtime.companyId,
      serverEmergencyStop,
      governanceClient,
    });
    if (stopCheck.stopped) {
      throw new AgentSecurityError({
        code: 'EMERGENCY_STOPPED',
        agentId: existing.agentId,
        message: 'Cannot execute approved actions while Emergency Stop is active.',
      });
    }

    const payloadValidation = validateProposedActionPayload({
      payload: existing.payload,
      scoped,
      viewerRole: runtime.viewerRole,
      viewerUid: runtime.viewerUid,
    });
    if (!payloadValidation.valid || !payloadValidation.lead) {
      throw new AgentSecurityError({
        code: 'VALIDATION_ERROR',
        agentId: existing.agentId,
        message: payloadValidation.reason || 'Approved payload failed validation.',
      });
    }

    if (!governanceClient) {
      store = appendAudit(store, {
        companyId: runtime.companyId,
        taskId: existing.taskId,
        agentId: existing.agentId,
        toolName: existing.payload.kind,
        actionClassification: 'security',
        approvalId,
        action: 'security_blocked',
        failureReason: 'BACKEND_UNAVAILABLE',
        details: `Blocked approval execution "${approvalId}": trusted governance server connection is required.`,
        actorUid: runtime.viewerUid,
        actorName: runtime.viewerName,
        actorRole: runtime.viewerRole,
      });
      saveAgentStore(runtime.companyId, store);
      throw new AgentSecurityError({
        code: 'BACKEND_UNAVAILABLE',
        agentId: existing.agentId,
        message:
          'Trusted server governance verification is unavailable; approval execution failed closed for safety.',
      });
    }

    const serverAuth = await governanceClient.authorizeApprovalExecution({
      companyId: runtime.companyId,
      approvalId,
      decision: 'approve',
      payload: existing.payload,
      payloadHash: expectedHash,
    });

    if (!serverAuth.authorized || !serverAuth.executionGrant) {
      const code = serverAuth.errorCode || 'PERMISSION_DENIED';
      if (code === 'APPROVAL_EXPIRED' || code === 'APPROVAL_REVOKED') {
        const nextStatus = code === 'APPROVAL_EXPIRED' ? 'expired' : 'revoked';
        store = saveAgentStore(runtime.companyId, {
          ...store,
          approvals: store.approvals.map((a) =>
            a.id === approvalId
              ? { ...a, status: nextStatus, error: serverAuth.reason }
              : a
          ),
        });
      } else {
        store = appendAudit(store, {
          companyId: runtime.companyId,
          taskId: existing.taskId,
          agentId: existing.agentId,
          toolName: existing.payload.kind,
          actionClassification: 'security',
          approvalId,
          action: 'security_blocked',
          failureReason: serverAuth.reason || code,
          details: `Server rejected approval execution "${approvalId}": ${serverAuth.reason || code}.`,
          actorUid: runtime.viewerUid,
          actorName: runtime.viewerName,
          actorRole: runtime.viewerRole,
        });
        saveAgentStore(runtime.companyId, store);
      }

      throw new AgentSecurityError({
        code,
        agentId: existing.agentId,
        message: serverAuth.reason || 'Server refused approval execution.',
      });
    }

    // Immediate pre-write Emergency Stop recheck before Firestore write
    const preWriteStop = await verifyWorkspaceNotEmergencyStopped({
      companyId: runtime.companyId,
      governanceClient,
    });
    if (preWriteStop.stopped) {
      throw new AgentSecurityError({
        code: 'EMERGENCY_STOPPED',
        agentId: existing.agentId,
        message: 'Halted immediately before Firestore write: Emergency Stop is active.',
      });
    }

    let updatedStatus: AgentApprovalItem['status'] = 'approved';
    let executionResult = 'Approved by human reviewer.';
    let committedWriteId: string | undefined;
    let errorMsg: string | undefined;

    try {
      const p = existing.payload;
      const verifiedLead = payloadValidation.lead;
      if (p.kind === 'create_internal_follow_up') {
        if (!writeHandlers?.onCreateFollowUp) {
          throw new Error('Follow-up creation handler is unavailable.');
        }
        const fuId = await writeHandlers.onCreateFollowUp({
          lead: verifiedLead,
          assignedTo: p.assignedToUid || verifiedLead.assignedTo || runtime.viewerUid,
          type: p.followUpType ?? 'Call',
          priority: p.followUpPriority ?? 'Normal',
          title: p.followUpTitle || p.summary,
          dueDate:
            p.dueDate || new Date(nowMs + 86_400_000).toISOString().slice(0, 10),
          dueTime: p.dueTime || '10:00 AM',
        });
        committedWriteId = fuId;
        updatedStatus = 'executed';
        executionResult = `Created follow-up (${fuId}) in Firestore.`;
      } else if (p.kind === 'create_internal_note') {
        if (!writeHandlers?.onCreateInternalNote) {
          throw new Error('Internal note handler is unavailable.');
        }
        const actId = await writeHandlers.onCreateInternalNote({
          lead: verifiedLead,
          summary: p.noteText || p.summary,
        });
        committedWriteId = actId;
        updatedStatus = 'executed';
        executionResult = `Saved CRM note (${actId}) in Firestore.`;
      } else if (p.kind === 'recommend_lead_assignment') {
        if (!writeHandlers?.onAssignLead || !p.targetAssigneeUid) {
          throw new Error('Lead assignment handler or assignee UID is missing.');
        }
        const memberExists = scoped.teamMembers.some(
          (m) => m.uid === p.targetAssigneeUid && m.companyId === runtime.companyId
        );
        if (!memberExists) {
          throw new Error('Target assignee does not belong to this workspace.');
        }
        await writeHandlers.onAssignLead({
          lead: verifiedLead,
          newAssigneeUid: p.targetAssigneeUid,
          newAssigneeName: p.targetAssigneeName || 'Team Member',
        });
        committedWriteId = `lead_assign:${verifiedLead.id}`;
        updatedStatus = 'executed';
        executionResult = `Assigned lead to ${p.targetAssigneeName || p.targetAssigneeUid}.`;
      } else if (p.kind === 'recommend_priority_change') {
        if (!writeHandlers?.onUpdateLeadPriority || !p.targetPriority) {
          throw new Error('Lead priority handler or target priority is missing.');
        }
        await writeHandlers.onUpdateLeadPriority({
          lead: verifiedLead,
          priority: p.targetPriority,
        });
        committedWriteId = `lead_priority:${verifiedLead.id}`;
        updatedStatus = 'executed';
        executionResult = `Updated lead priority to ${p.targetPriority}.`;
      } else if (p.kind === 'recommend_qualification_status') {
        if (!writeHandlers?.onChangeLeadStatus || !p.targetStatus) {
          throw new Error('Lead status handler or target status is missing.');
        }
        await writeHandlers.onChangeLeadStatus({
          lead: verifiedLead,
          newStatus: p.targetStatus,
        });
        committedWriteId = `lead_status:${verifiedLead.id}`;
        updatedStatus = 'executed';
        executionResult = `Moved lead status to ${p.targetStatus} after human approval.`;
      } else if (p.kind === 'generate_communication_draft') {
        committedWriteId = `draft:${approvalId}`;
        updatedStatus = 'approved';
        executionResult =
          'Draft approved for manual review & sending (external delivery remains manual).';
      }
    } catch (err) {
      updatedStatus = 'failed';
      errorMsg = err instanceof Error ? err.message : 'Execution failed.';
      executionResult = `Approval execution failed: ${errorMsg}`;
    }

    if (governanceClient.markApprovalExecutionOutcome) {
      try {
        await governanceClient.markApprovalExecutionOutcome({
          companyId: runtime.companyId,
          approvalId,
          outcome: updatedStatus === 'failed' ? 'failed' : 'executed',
          committedWriteId,
          error: errorMsg,
        });
      } catch {
        // Non-fatal outcome sync; single-use server lock already prevents replay
      }
    }

    const finalApproval: AgentApprovalItem = {
      ...existing,
      status: updatedStatus,
      reviewedByUid: runtime.viewerUid,
      reviewedByName: runtime.viewerName,
      reviewedAt: nowIso,
      executionAttempts: (existing.executionAttempts ?? 0) + 1,
      committedWriteId,
      executionResult,
      updatedAt: nowIso,
      ...(errorMsg ? { error: errorMsg } : {}),
    };

    store = {
      ...store,
      approvals: store.approvals.map((a) => (a.id === approvalId ? finalApproval : a)),
    };
    store = syncParentTaskAfterApproval(store, existing.taskId);
    store = appendAudit(store, {
      companyId: runtime.companyId,
      taskId: existing.taskId,
      agentId: existing.agentId,
      toolName: existing.payload.kind,
      actionClassification:
        existing.payload.kind === 'generate_communication_draft'
          ? 'external_draft'
          : existing.payload.kind === 'create_internal_follow_up' ||
              existing.payload.kind === 'create_internal_note'
            ? 'internal_write'
            : 'sensitive_write',
      approvalId,
      executionResult,
      action: 'approval_approved',
      details: `${executionResult} (${existing.payload.summary})`,
      actorUid: runtime.viewerUid,
      actorName: runtime.viewerName,
      actorRole: runtime.viewerRole,
    });

    return {
      store: saveAgentStore(runtime.companyId, store),
      approval: finalApproval,
    };
  } finally {
    inFlightApprovalIds.delete(approvalId);
  }
}

export async function revokeAgentApproval(params: {
  companyId: string;
  approvalId: string;
  actorUid: string;
  actorName: string;
  actorRole: AgentRuntimeDataBundle['viewerRole'];
  governanceClient?: AgentServerGovernanceClient;
}): Promise<AgentStoreState> {
  let store = loadAgentStore(params.companyId);
  const existing = store.approvals.find((a) => a.id === params.approvalId);
  if (!existing || existing.companyId !== params.companyId) {
    throw new AgentSecurityError({
      code: 'TENANT_ISOLATION_VIOLATION',
      message: 'Approval item was not found in your active workspace.',
    });
  }

  if (
    !canConfigureAgents(params.actorRole) &&
    existing.requestedByUid !== params.actorUid
  ) {
    throw new AgentSecurityError({
      code: 'PERMISSION_DENIED',
      agentId: existing.agentId,
      message:
        'Only managers/admins or the original requester can revoke a pending approval.',
    });
  }

  if (existing.status !== 'pending') {
    throw new AgentSecurityError({
      code: 'VALIDATION_ERROR',
      agentId: existing.agentId,
      message: `Cannot revoke approval with status "${existing.status}".`,
    });
  }

  if (params.governanceClient) {
    await params.governanceClient.revokeApproval({
      companyId: params.companyId,
      approvalId: params.approvalId,
    });
  }

  const nowIso = new Date().toISOString();
  const revoked: AgentApprovalItem = {
    ...existing,
    status: 'revoked',
    revokedByUid: params.actorUid,
    revokedAt: nowIso,
    executionResult: `Revoked by ${params.actorName}.`,
  };

  store = {
    ...store,
    approvals: store.approvals.map((a) =>
      a.id === params.approvalId ? revoked : a
    ),
  };
  store = syncParentTaskAfterApproval(store, existing.taskId);
  store = appendAudit(store, {
    companyId: params.companyId,
    taskId: existing.taskId,
    agentId: existing.agentId,
    toolName: existing.payload.kind,
    actionClassification: 'governance',
    approvalId: params.approvalId,
    action: 'approval_revoked',
    details: `Revoked pending approval "${existing.payload.summary}".`,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
  });

  return saveAgentStore(params.companyId, store);
}

function syncParentTaskAfterApproval(
  store: AgentStoreState,
  taskId: string
): AgentStoreState {
  const stillPending = store.approvals.some(
    (a) => a.taskId === taskId && a.status === 'pending'
  );
  if (stillPending) return store;

  return {
    ...store,
    tasks: store.tasks.map((t) =>
      t.id === taskId && t.status === 'waiting_for_approval'
        ? { ...t, status: 'completed', progressPercent: 100 }
        : t
    ),
  };
}

export function cancelAgentTask(params: {
  companyId: string;
  taskId: string;
  actorUid: string;
  actorName: string;
  actorRole: AgentRuntimeDataBundle['viewerRole'];
}): AgentStoreState {
  let store = loadAgentStore(params.companyId);
  const task = store.tasks.find((t) => t.id === params.taskId);
  if (!task) return store;

  if (
    !canConfigureAgents(params.actorRole) &&
    task.createdByUid !== params.actorUid
  ) {
    throw new AgentSecurityError({
      code: 'PERMISSION_DENIED',
      agentId: task.assignedAgentId,
      message:
        'You can only cancel tasks you started unless you are a manager or admin.',
    });
  }

  if (
    task.status !== 'running' &&
    task.status !== 'pending' &&
    task.status !== 'waiting_for_approval'
  ) {
    return store;
  }

  const nowIso = new Date().toISOString();
  const committedNote =
    task.committedWritesCount > 0
      ? `Cancelled by user after ${task.committedWritesCount} committed write(s).`
      : 'Cancelled by user.';

  store = {
    ...store,
    tasks: store.tasks.map((t) =>
      t.id === params.taskId
        ? {
            ...t,
            status: 'cancelled',
            completedAt: nowIso,
            failureReason: committedNote,
            resultSummary: committedNote,
          }
        : t
    ),
    approvals: store.approvals.map((a) =>
      a.taskId === params.taskId && a.status === 'pending'
        ? {
            ...a,
            status: 'revoked',
            revokedByUid: params.actorUid,
            revokedAt: nowIso,
            executionResult: 'Revoked when parent task was cancelled.',
          }
        : a
    ),
  };

  store = appendAudit(store, {
    companyId: params.companyId,
    taskId: params.taskId,
    agentId: task.assignedAgentId,
    actionClassification: 'governance',
    action: 'task_cancelled',
    details: `Task "${task.objective}" cancelled by ${params.actorName} (${committedNote}).`,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
  });

  return saveAgentStore(params.companyId, store);
}

export function updateAgentConfiguration(params: {
  companyId: string;
  agentId: AgentId;
  actorUid: string;
  actorName: string;
  actorRole: AgentRuntimeDataBundle['viewerRole'];
  isAgentActor?: boolean;
  updates: {
    status?: 'active' | 'paused';
    autonomyLevel?: AutonomyLevel;
    enabledTools?: AgentToolId[];
    autoExecuteInternalTools?: AgentToolId[];
    allowPreAuthorizedAssignment?: boolean;
  };
}): AgentStoreState {
  if (params.isAgentActor) {
    throw new AgentSecurityError({
      code: 'SELF_MODIFICATION_BLOCKED',
      agentId: params.agentId,
      message:
        'AI agents cannot modify their own permissions, autonomy levels, or tool allowlists.',
    });
  }

  if (!canConfigureAgents(params.actorRole)) {
    throw new AgentSecurityError({
      code: 'PERMISSION_DENIED',
      agentId: params.agentId,
      message: 'Only managers or company administrators can configure AI agents.',
    });
  }

  let store = loadAgentStore(params.companyId);
  const current = store.configs[params.agentId];
  const def = AGENT_DEFINITIONS[params.agentId];
  const allowedSet = new Set(def.allowedTools);

  // Local client store caps unverified autonomy at L2; server policy endpoint governs L3/L4
  const requestedAutonomy = params.updates.autonomyLevel ?? current.autonomyLevel;
  const safeLocalAutonomy = Math.min(
    2,
    Math.min(def.maxAutonomyLevel, Math.max(1, requestedAutonomy))
  ) as AutonomyLevel;

  const filteredEnabledTools = params.updates.enabledTools
    ? params.updates.enabledTools.filter((t) => allowedSet.has(t))
    : current.enabledTools;

  const nextConfig: AgentConfigRecord = {
    ...current,
    status: params.updates.status ?? current.status,
    autonomyLevel: safeLocalAutonomy,
    enabledTools: filteredEnabledTools,
    autoExecuteInternalTools: [],
    allowPreAuthorizedAssignment: false,
    policyAuthority: 'client_clamped_safe_mode',
    updatedByUid: params.actorUid,
    updatedByName: params.actorName,
    updatedAt: new Date().toISOString(),
  };

  store = {
    ...store,
    configs: {
      ...store.configs,
      [params.agentId]: nextConfig,
    },
  };

  store = appendAudit(store, {
    companyId: params.companyId,
    agentId: params.agentId,
    actionClassification: 'governance',
    action: 'config_updated',
    details: `Updated local cache config for ${def.name}: status=${nextConfig.status}, localAutonomy=L${nextConfig.autonomyLevel} (server authority required for L3/L4).`,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
  });

  return saveAgentStore(params.companyId, store);
}

export function setWorkspaceEmergencyStop(params: {
  companyId: string;
  enabled: boolean;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole: AgentRuntimeDataBundle['viewerRole'];
}): AgentStoreState {
  if (!canConfigureAgents(params.actorRole)) {
    throw new AgentSecurityError({
      code: 'PERMISSION_DENIED',
      message: 'Only managers or administrators can toggle Emergency Stop.',
    });
  }

  let store = loadAgentStore(params.companyId);
  const nowIso = new Date().toISOString();

  store = {
    ...store,
    emergencyStop: params.enabled,
    emergencyStopReason: params.enabled
      ? params.reason || 'Triggered by workspace administrator.'
      : undefined,
    emergencyStoppedByName: params.enabled ? params.actorName : undefined,
    emergencyStoppedAt: params.enabled ? nowIso : undefined,
    tasks: params.enabled
      ? store.tasks.map((t) =>
          t.status === 'running' || t.status === 'pending'
            ? {
                ...t,
                status: 'cancelled',
                completedAt: nowIso,
                failureReason:
                  t.committedWritesCount > 0
                    ? `Cancelled by Emergency Stop after ${t.committedWritesCount} committed write(s).`
                    : 'Cancelled by Emergency Stop.',
              }
            : t
        )
      : store.tasks,
  };

  store = appendAudit(store, {
    companyId: params.companyId,
    actionClassification: 'governance',
    action: params.enabled ? 'emergency_stop_enabled' : 'emergency_stop_cleared',
    details: params.enabled
      ? `Emergency Stop enabled: ${store.emergencyStopReason}`
      : 'Emergency Stop cleared; agents can resume according to configured autonomy levels.',
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
  });

  return saveAgentStore(params.companyId, store);
}

export function computeAgentMetrics(store: AgentStoreState): {
  totalTasks: number;
  completedCount: number;
  failedCount: number;
  waitingApprovalCount: number;
  cancelledCount: number;
  interruptedCount: number;
  pendingApprovalsCount: number;
  avgDurationMs: number | null;
  activeAgentsCount: number;
} {
  const totalTasks = store.tasks.length;
  const completedCount = store.tasks.filter((t) => t.status === 'completed').length;
  const failedCount = store.tasks.filter((t) => t.status === 'failed').length;
  const waitingApprovalCount = store.tasks.filter(
    (t) => t.status === 'waiting_for_approval'
  ).length;
  const cancelledCount = store.tasks.filter((t) => t.status === 'cancelled').length;
  const interruptedCount = store.tasks.filter((t) => t.status === 'interrupted').length;
  const pendingApprovalsCount = store.approvals.filter(
    (a) => a.status === 'pending'
  ).length;

  const durations = store.tasks
    .map((t) => t.durationMs)
    .filter((d): d is number => typeof d === 'number' && d >= 0);
  const avgDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length)
      : null;

  const activeAgentsCount = store.emergencyStop
    ? 0
    : Object.values(store.configs).filter((c) => c.status === 'active').length;

  return {
    totalTasks,
    completedCount,
    failedCount,
    waitingApprovalCount,
    cancelledCount,
    interruptedCount,
    pendingApprovalsCount,
    avgDurationMs,
    activeAgentsCount,
  };
}
