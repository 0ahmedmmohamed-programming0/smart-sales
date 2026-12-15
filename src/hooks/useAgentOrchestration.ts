import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AgentApprovalItem,
  type AgentAuditEntry,
  type AgentConfigRecord,
  type AgentEngineMode,
  type AgentId,
  type AgentPolicyChangeEntry,
  type AgentRuntimeDataBundle,
  AgentSecurityError,
  type AgentServerGovernanceClient,
  type AgentSystemHealthReport,
  type AgentTaskHistoryPage,
  type AgentTaskRecord,
  type AgentTaskStatus,
  type AgentToolId,
  type AgentWriteActionHandlers,
  type AutonomyLevel,
} from '../types/agents';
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
import { type PerformanceIntelligenceReport } from '../types/performanceIntelligence';
import { type PredictiveIntelligenceReport } from '../types/predictive';
import {
  auth,
  getFirebaseIntegrationStatus,
  INTENDED_FIREBASE_PROJECT_ID,
} from '../services/firebaseConfig';
import {
  cancelAgentTask,
  computeAgentMetrics,
  type GeminiSynthesizerFn,
  reviewAgentApproval,
  revokeAgentApproval,
  runAgentOrchestrationTask,
  setWorkspaceEmergencyStop,
  updateAgentConfiguration,
} from '../services/agents/agentOrchestrator';
import {
  deleteAgentMemoryEntry,
  emptyAgentStore,
  getVisibleMemoryEntries,
  loadAgentStore,
  purgeCompanyAgentMemory,
  saveAgentStore,
} from '../services/agents/agentStorage';

export interface UseAgentOrchestrationParams {
  companyId: string | null;
  currentMember: TeamMember | null;
  currency: WorkspaceSettings['currency'];
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligenceMap: Map<string, LeadIntelligence>;
  performanceReport: PerformanceIntelligenceReport;
  predictiveReport: PredictiveIntelligenceReport;
  integrationConnections?: Partial<
    Record<IntegrationProviderId, IntegrationConnectionState>
  >;
  provenanceMap?: Map<string, ExternalLeadProvenance>;
  writeHandlers: AgentWriteActionHandlers;
  onNotify?: (message: string) => void;
}

export interface GeminiHealthStatus {
  checked: boolean;
  geminiConfigured: boolean;
  model: string;
}

export interface AgentTaskFilterState {
  agentId?: AgentId;
  status?: AgentTaskStatus;
  taskId?: string;
}

function buildDefaultHealthReport(): AgentSystemHealthReport {
  const fbStatus = getFirebaseIntegrationStatus();
  return {
    checked: false,
    trustedBackendAvailable: false,
    agentExecutionAvailable: true,
    geminiConfigured: false,
    model: 'gemini-4-hydrogen',
    permissionValidationMode: 'unavailable',
    persistenceMode: 'client_cache_only',
    durableCloudPersistenceAvailable: false,
    schemaApprovalRequired: true,
    firebaseProjectId: null,
    intendedFirebaseProjectId: fbStatus.intendedProjectId,
    clientFirebaseProjectId: fbStatus.projectId,
    projectAligned: false,
    projectMismatchReason: fbStatus.projectMismatchWarning,
    adminSdkAvailable: false,
    hmacSecretConfigured: false,
    firebaseConfigured: fbStatus.firebaseAuthConfigured,
    backendFirestoreConnectivity: 'unavailable',
    emergencyStopStateSource: 'unavailable',
    autonomousWritesPermitted: false,
    emergencyStopActive: false,
  };
}

const DEFAULT_HEALTH_REPORT: AgentSystemHealthReport = buildDefaultHealthReport();

async function getCallerBearerToken(): Promise<string | null> {
  try {
    if (!auth?.currentUser) return null;
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
}

export function useAgentOrchestration(params: UseAgentOrchestrationParams) {
  const {
    companyId,
    currentMember,
    currency,
    leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    performanceReport,
    predictiveReport,
    integrationConnections,
    provenanceMap,
    writeHandlers,
    onNotify,
  } = params;

  const [store, setStore] = useState(() =>
    companyId ? loadAgentStore(companyId) : emptyAgentStore('')
  );
  const [serverConfigs, setServerConfigs] = useState<
    Record<AgentId, AgentConfigRecord> | undefined
  >(undefined);
  const [serverEmergencyStop, setServerEmergencyStop] = useState(false);
  const [serverAuditLogs, setServerAuditLogs] = useState<AgentAuditEntry[]>([]);
  const [policyHistory, setPolicyHistory] = useState<AgentPolicyChangeEntry[]>([]);
  const [serverTasks, setServerTasks] = useState<AgentTaskRecord[]>([]);
  const [taskNextCursor, setTaskNextCursor] = useState<string | undefined>(
    undefined
  );
  const [taskTotalMatched, setTaskTotalMatched] = useState<number>(0);
  const [taskLoading, setTaskLoading] = useState(false);
  const [taskFilters, setTaskFilters] = useState<AgentTaskFilterState>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [healthReport, setHealthReport] = useState<AgentSystemHealthReport>(
    DEFAULT_HEALTH_REPORT
  );

  const activeAbortRef = useRef<AbortController | null>(null);

  const geminiHealth: GeminiHealthStatus = useMemo(
    () => ({
      checked: healthReport.checked,
      geminiConfigured: healthReport.geminiConfigured,
      model: healthReport.model,
    }),
    [healthReport]
  );

  const fetchTaskHistory = useCallback(
    async (
      activeCompanyId: string,
      filters: AgentTaskFilterState = {},
      options: { cursor?: string; append?: boolean } = {}
    ) => {
      const token = await getCallerBearerToken();
      if (!token) return;

      setTaskLoading(true);
      try {
        const qs = new URLSearchParams({
          companyId: activeCompanyId,
          limit: '15',
        });
        if (filters.agentId) qs.set('agentId', filters.agentId);
        if (filters.status) qs.set('status', filters.status);
        if (filters.taskId?.trim()) qs.set('taskId', filters.taskId.trim());
        if (options.cursor) qs.set('cursor', options.cursor);

        const res = await fetch(`/api/agents/tasks?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const json = (await res.json()) as Partial<AgentTaskHistoryPage> & {
          ok?: boolean;
        };
        if (json.ok && Array.isArray(json.items)) {
          setServerTasks((prev) => {
            if (!options.append) return json.items!;
            const existingIds = new Set(prev.map((t) => t.id));
            return [...prev, ...json.items!.filter((t) => !existingIds.has(t.id))];
          });
          setTaskNextCursor(json.nextCursor);
          setTaskTotalMatched(json.totalMatched ?? json.items.length);
        }
      } catch {
        // Non-fatal; browser cache tasks remain visible
      } finally {
        setTaskLoading(false);
      }
    },
    []
  );

  const triggerTaskRecovery = useCallback(
    async (activeCompanyId: string) => {
      const token = await getCallerBearerToken();
      if (!token) return;
      try {
        const res = await fetch('/api/agents/tasks/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ companyId: activeCompanyId }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          ok?: boolean;
          recoveredCount?: number;
          recoveredTaskIds?: string[];
        };
        if (data.ok && (data.recoveredCount ?? 0) > 0) {
          onNotify?.(
            `Recovered ${data.recoveredCount} interrupted task(s) from prior backend session (writes not replayed).`
          );
        }
      } catch {
        // Non-fatal
      }
    },
    [onNotify]
  );

  const fetchServerGovernance = useCallback(
    async (activeCompanyId: string) => {
      const token = await getCallerBearerToken();
      const headers: Record<string, string> = token
        ? { Authorization: `Bearer ${token}` }
        : {};

      try {
        const healthRes = await fetch(
          `/api/agents/health?companyId=${encodeURIComponent(activeCompanyId)}`,
          { headers }
        );
        if (!healthRes.ok) {
          throw new Error('Health endpoint unavailable');
        }
        const healthJson = (await healthRes.json()) as Partial<AgentSystemHealthReport>;

        let govLoaded = false;
        let govJsonData: {
          ok?: boolean;
          firebaseProjectId?: string | null;
          persistenceMode?: AgentSystemHealthReport['persistenceMode'];
          durableCloudPersistenceAvailable?: boolean;
          schemaApprovalRequired?: boolean;
          backendFirestoreConnectivity?: AgentSystemHealthReport['backendFirestoreConnectivity'];
          emergencyStopStateSource?: AgentSystemHealthReport['emergencyStopStateSource'];
          lastPersistenceSuccessAt?: string;
          lastPersistenceError?: string;
          autonomousWritesPermitted?: boolean;
          emergencyStop?: boolean;
          emergencyStopReason?: string;
          emergencyStoppedByName?: string;
          emergencyStoppedAt?: string;
          configs?: Record<AgentId, AgentConfigRecord>;
          policyHistory?: AgentPolicyChangeEntry[];
          approvalStatuses?: Array<{
            id: string;
            status: string;
            expiresAt: string;
            executionAttempts?: number;
            committedWriteId?: string;
            reviewedByUid?: string;
            reviewedAt?: string;
            revokedByUid?: string;
            revokedAt?: string;
          }>;
          serverAuditLogs?: AgentAuditEntry[];
        } | null = null;

        if (token) {
          const govRes = await fetch(
            `/api/agents/governance?companyId=${encodeURIComponent(activeCompanyId)}`,
            { headers }
          );
          if (govRes.ok) {
            govJsonData = await govRes.json();
            if (govJsonData?.ok && govJsonData.configs) {
              govLoaded = true;
              setServerConfigs(govJsonData.configs);
              setServerEmergencyStop(Boolean(govJsonData.emergencyStop));
              setServerAuditLogs(govJsonData.serverAuditLogs ?? []);
              setPolicyHistory(govJsonData.policyHistory ?? []);

              const serverApprovalMap = new Map(
                (govJsonData.approvalStatuses ?? []).map((a) => [a.id, a])
              );

              setStore((prev) => ({
                ...prev,
                emergencyStop: Boolean(govJsonData!.emergencyStop),
                emergencyStopReason: govJsonData!.emergencyStopReason,
                emergencyStoppedByName: govJsonData!.emergencyStoppedByName,
                emergencyStoppedAt: govJsonData!.emergencyStoppedAt,
                configs: govJsonData!.configs!,
                approvals: prev.approvals.map((appr) => {
                  const srv = serverApprovalMap.get(appr.id);
                  if (!srv) return appr;
                  const mappedStatus =
                    srv.status === 'consumed'
                      ? appr.status === 'executed' || appr.status === 'approved'
                        ? appr.status
                        : ('executed' as const)
                      : (srv.status as AgentApprovalItem['status']);
                  return {
                    ...appr,
                    status: mappedStatus,
                    executionAttempts:
                      srv.executionAttempts ?? appr.executionAttempts,
                    committedWriteId:
                      srv.committedWriteId ?? appr.committedWriteId,
                    reviewedByUid: srv.reviewedByUid ?? appr.reviewedByUid,
                    reviewedAt: srv.reviewedAt ?? appr.reviewedAt,
                    revokedByUid: srv.revokedByUid ?? appr.revokedByUid,
                    revokedAt: srv.revokedAt ?? appr.revokedAt,
                  };
                }),
              }));
            }
          }
        }

        const fbStatus = getFirebaseIntegrationStatus();
        const backendProjectId =
          govJsonData?.firebaseProjectId ?? healthJson.firebaseProjectId ?? null;
        const clientProjectId =
          healthJson.clientFirebaseProjectId ?? fbStatus.projectId ?? null;
        const intendedFirebaseProjectId =
          healthJson.intendedFirebaseProjectId ??
          fbStatus.intendedProjectId ??
          INTENDED_FIREBASE_PROJECT_ID;
        const projectAligned =
          Boolean(healthJson.projectAligned) &&
          backendProjectId === intendedFirebaseProjectId &&
          clientProjectId === intendedFirebaseProjectId;
        const projectMismatchReason =
          healthJson.projectMismatchReason ||
          (!projectAligned
            ? fbStatus.projectMismatchWarning ||
              `Intended project is "${intendedFirebaseProjectId}", client targets "${clientProjectId || 'unconfigured'}", backend targets "${backendProjectId || 'unconfigured'}".`
            : undefined);

        setHealthReport({
          checked: true,
          trustedBackendAvailable: Boolean(healthJson.trustedBackendAvailable),
          agentExecutionAvailable: healthJson.agentExecutionAvailable ?? true,
          geminiConfigured: Boolean(healthJson.geminiConfigured),
          model:
            typeof healthJson.model === 'string'
              ? healthJson.model
              : 'gemini-4-hydrogen',
          permissionValidationMode: govLoaded
            ? 'firebase_id_token_plus_firestore_membership'
            : healthJson.permissionValidationMode || 'unavailable',
          persistenceMode: govLoaded
            ? govJsonData?.persistenceMode ||
              healthJson.persistenceMode ||
              'server_memory_ephemeral_plus_client_cache'
            : healthJson.persistenceMode || 'client_cache_only',
          durableCloudPersistenceAvailable: Boolean(
            projectAligned &&
              (govJsonData?.durableCloudPersistenceAvailable ??
                healthJson.durableCloudPersistenceAvailable)
          ),
          schemaApprovalRequired:
            govJsonData?.schemaApprovalRequired ??
            healthJson.schemaApprovalRequired ??
            true,
          firebaseProjectId: backendProjectId,
          intendedFirebaseProjectId,
          clientFirebaseProjectId: clientProjectId,
          projectAligned,
          projectMismatchReason,
          adminSdkAvailable: Boolean(healthJson.adminSdkAvailable),
          hmacSecretConfigured: Boolean(healthJson.hmacSecretConfigured),
          firebaseConfigured: Boolean(healthJson.firebaseConfigured) && projectAligned,
          backendFirestoreConnectivity:
            govJsonData?.backendFirestoreConnectivity ??
            healthJson.backendFirestoreConnectivity ??
            'unavailable',
          lastPersistenceSuccessAt:
            govJsonData?.lastPersistenceSuccessAt ??
            healthJson.lastPersistenceSuccessAt,
          lastPersistenceError:
            govJsonData?.lastPersistenceError ??
            healthJson.lastPersistenceError,
          emergencyStopStateSource:
            govJsonData?.emergencyStopStateSource ??
            healthJson.emergencyStopStateSource ??
            'unavailable',
          autonomousWritesPermitted: Boolean(
            projectAligned &&
              (govJsonData?.autonomousWritesPermitted ??
                healthJson.autonomousWritesPermitted)
          ),
          emergencyStopActive: Boolean(
            govJsonData?.emergencyStop ?? healthJson.emergencyStopActive
          ),
          serverTimestamp: healthJson.serverTimestamp,
        });
      } catch {
        setServerConfigs(undefined);
        setServerEmergencyStop(false);
        setPolicyHistory([]);
        setHealthReport({
          ...buildDefaultHealthReport(),
          checked: true,
          trustedBackendAvailable: false,
          permissionValidationMode: 'unavailable',
          persistenceMode: 'client_cache_only',
          durableCloudPersistenceAvailable: false,
          backendFirestoreConnectivity: 'unavailable',
          emergencyStopStateSource: 'unavailable',
          autonomousWritesPermitted: false,
        });
      }
    },
    []
  );

  useEffect(() => {
    if (!companyId) {
      setStore(emptyAgentStore(''));
      setServerConfigs(undefined);
      setServerEmergencyStop(false);
      setServerAuditLogs([]);
      setPolicyHistory([]);
      setServerTasks([]);
      setTaskNextCursor(undefined);
      setTaskTotalMatched(0);
      return;
    }
    setStore(loadAgentStore(companyId));
    setError(null);
    void (async () => {
      await fetchServerGovernance(companyId);
      await triggerTaskRecovery(companyId);
      await fetchTaskHistory(companyId, {});
    })();
  }, [companyId, fetchServerGovernance, triggerTaskRecovery, fetchTaskHistory]);

  const governanceClient: AgentServerGovernanceClient = useMemo(
    () => ({
      async checkEmergencyStop(cid) {
        try {
          const token = await getCallerBearerToken();
          if (!token) {
            return { verified: false, emergencyStop: serverEmergencyStop };
          }
          const res = await fetch(
            `/api/agents/health?companyId=${encodeURIComponent(cid)}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          if (!res.ok) {
            return { verified: false, emergencyStop: serverEmergencyStop };
          }
          const data = (await res.json()) as {
            emergencyStopActive?: boolean;
            emergencyStopStateSource?: AgentSystemHealthReport['emergencyStopStateSource'];
          };
          return {
            verified: data.emergencyStopStateSource !== 'unavailable',
            emergencyStop: Boolean(data.emergencyStopActive),
          };
        } catch {
          return { verified: false, emergencyStop: serverEmergencyStop };
        }
      },

      async authorizeAutonomousWrite(input) {
        const token = await getCallerBearerToken();
        if (!token) {
          return {
            authorized: false,
            errorCode: 'PERMISSION_DENIED',
            reason: 'Authenticated Firebase ID token required.',
          };
        }
        try {
          const res = await fetch('/api/agents/authorize-execution', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(input),
          });
          const data = (await res.json()) as {
            authorized?: boolean;
            executionGrant?: string;
            effectiveAutonomyLevel?: AutonomyLevel;
            code?: AgentSecurityError['code'];
            error?: string;
          };
          return {
            authorized: Boolean(res.ok && data.authorized),
            executionGrant: data.executionGrant,
            effectiveAutonomyLevel: data.effectiveAutonomyLevel,
            errorCode: data.code,
            reason: data.error,
          };
        } catch {
          return {
            authorized: false,
            errorCode: 'BACKEND_UNAVAILABLE',
            reason: 'Governance backend unreachable.',
          };
        }
      },

      async registerApproval(approval) {
        const token = await getCallerBearerToken();
        if (!token) {
          return { registered: false, reason: 'No authentication token.' };
        }
        try {
          const res = await fetch('/api/agents/approvals/register', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              companyId: approval.companyId,
              approval,
            }),
          });
          const data = (await res.json()) as {
            registered?: boolean;
            error?: string;
          };
          return {
            registered: Boolean(res.ok && data.registered),
            reason: data.error,
          };
        } catch {
          return { registered: false, reason: 'Backend unreachable.' };
        }
      },

      async authorizeApprovalExecution(input) {
        const token = await getCallerBearerToken();
        if (!token) {
          return {
            authorized: false,
            errorCode: 'BACKEND_UNAVAILABLE',
            reason: 'Authenticated Firebase ID token required.',
          };
        }
        try {
          const res = await fetch(
            `/api/agents/approvals/${encodeURIComponent(input.approvalId)}/authorize`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify(input),
            }
          );
          const data = (await res.json()) as {
            authorized?: boolean;
            executionGrant?: string;
            code?: AgentSecurityError['code'];
            error?: string;
          };
          return {
            authorized: Boolean(res.ok && data.authorized),
            executionGrant: data.executionGrant,
            errorCode: data.code,
            reason: data.error,
          };
        } catch {
          return {
            authorized: false,
            errorCode: 'BACKEND_UNAVAILABLE',
            reason: 'Trusted governance server is unreachable.',
          };
        }
      },

      async markApprovalExecutionOutcome(input) {
        const token = await getCallerBearerToken();
        if (!token) return;
        await fetch(
          `/api/agents/approvals/${encodeURIComponent(input.approvalId)}/outcome`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              companyId: input.companyId,
              outcome: input.outcome,
              committedWriteId: input.committedWriteId,
              error: input.error,
            }),
          }
        );
      },

      async revokeApproval(input) {
        const token = await getCallerBearerToken();
        if (!token) {
          return { revoked: false, reason: 'No authentication token.' };
        }
        try {
          const res = await fetch(
            `/api/agents/approvals/${encodeURIComponent(input.approvalId)}/revoke`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ companyId: input.companyId }),
            }
          );
          const data = (await res.json()) as {
            revoked?: boolean;
            error?: string;
          };
          return {
            revoked: Boolean(res.ok && data.revoked),
            reason: data.error,
          };
        } catch {
          return { revoked: false, reason: 'Governance server unreachable.' };
        }
      },

      async recordTaskSnapshot(task) {
        const token = await getCallerBearerToken();
        if (!token) return;
        await fetch('/api/agents/tasks/record', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            companyId: task.companyId,
            task,
          }),
        });
      },
    }),
    [serverEmergencyStop]
  );

  const buildRuntime = useCallback((): AgentRuntimeDataBundle | null => {
    if (!companyId || !currentMember) return null;
    return {
      companyId,
      viewerUid: currentMember.uid,
      viewerName: currentMember.fullName,
      viewerRole: currentMember.role,
      currency,
      leads,
      activities,
      followUps,
      teamMembers,
      intelligenceMap,
      performanceReport,
      predictiveReport,
      integrationConnections,
      provenanceMap,
    };
  }, [
    companyId,
    currentMember,
    currency,
    leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    performanceReport,
    predictiveReport,
    integrationConnections,
    provenanceMap,
  ]);

  const synthesizeWithGemini: GeminiSynthesizerFn = useCallback(
    async (payload, signal) => {
      try {
        const token = await getCallerBearerToken();
        if (!token) {
          return {
            ok: false,
            error:
              'Authenticated Firebase ID token is required for Gemini reasoning.',
          };
        }

        const res = await fetch('/api/agents/synthesize', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          signal,
        });
        const data = (await res.json()) as {
          ok?: boolean;
          synthesis?: NonNullable<AgentTaskRecord['aiSynthesis']>;
          error?: string;
        };

        if (!res.ok || !data.ok || !data.synthesis) {
          return {
            ok: false,
            error: data.error || `Server returned ${res.status}`,
          };
        }

        return { ok: true, synthesis: data.synthesis };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { ok: false, error: 'Cancelled before Gemini response completed.' };
        }
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Network error calling Gemini reasoning endpoint.',
        };
      }
    },
    []
  );

  const launchTask = useCallback(
    async (input: {
      agentId: AgentId;
      workflowType: 'single_agent' | 'multi_agent_deal_review';
      objective: string;
      targetLeadId?: string;
      priority: 'Low' | 'Normal' | 'High';
      engineMode: AgentEngineMode;
    }) => {
      const runtime = buildRuntime();
      if (!runtime) {
        setError('Workspace session is not active.');
        return null;
      }

      setError(null);
      setRunning(true);
      const controller = new AbortController();
      activeAbortRef.current = controller;

      try {
        const result = await runAgentOrchestrationTask({
          runtime,
          agentId: input.agentId,
          workflowType: input.workflowType,
          objective: input.objective,
          targetLeadId: input.targetLeadId || undefined,
          priority: input.priority,
          engineMode: input.engineMode,
          writeHandlers,
          synthesizeWithGemini,
          governanceClient,
          serverConfigs,
          serverEmergencyStop,
          serverAutonomousWritesPermitted: healthReport.autonomousWritesPermitted,
          signal: controller.signal,
        });

        setStore(
          serverConfigs
            ? { ...result.store, configs: serverConfigs }
            : result.store
        );
        if (companyId) {
          void fetchServerGovernance(companyId);
          void fetchTaskHistory(companyId, taskFilters);
        }
        onNotify?.(
          result.task.status === 'waiting_for_approval'
            ? `Task completed with ${result.task.approvalIds.length} item(s) awaiting approval`
            : result.task.status === 'cancelled'
              ? 'Agent task cancelled'
              : 'Agent task completed'
        );
        return result.task;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Agent execution blocked.';
        setError(msg);
        if (companyId) setStore(loadAgentStore(companyId));
        return null;
      } finally {
        activeAbortRef.current = null;
        setRunning(false);
      }
    },
    [
      buildRuntime,
      writeHandlers,
      synthesizeWithGemini,
      governanceClient,
      serverConfigs,
      serverEmergencyStop,
      healthReport.autonomousWritesPermitted,
      onNotify,
      companyId,
      fetchServerGovernance,
      fetchTaskHistory,
      taskFilters,
    ]
  );

  const reviewApproval = useCallback(
    async (approvalId: string, decision: 'approve' | 'reject') => {
      const runtime = buildRuntime();
      if (!runtime) return;
      setError(null);
      try {
        const res = await reviewAgentApproval({
          runtime,
          approvalId,
          decision,
          writeHandlers,
          governanceClient,
          serverEmergencyStop,
        });
        setStore(
          serverConfigs ? { ...res.store, configs: serverConfigs } : res.store
        );
        if (companyId) {
          void fetchServerGovernance(companyId);
          void fetchTaskHistory(companyId, taskFilters);
        }
        onNotify?.(
          decision === 'approve'
            ? res.approval.executionResult || 'Agent action approved'
            : 'Agent recommendation rejected'
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to process approval.');
        if (companyId) {
          const refreshed = loadAgentStore(companyId);
          setStore(
            serverConfigs ? { ...refreshed, configs: serverConfigs } : refreshed
          );
        }
      }
    },
    [
      buildRuntime,
      writeHandlers,
      governanceClient,
      serverEmergencyStop,
      serverConfigs,
      companyId,
      fetchServerGovernance,
      fetchTaskHistory,
      taskFilters,
      onNotify,
    ]
  );

  const revokeApproval = useCallback(
    async (approvalId: string) => {
      if (!companyId || !currentMember) return;
      setError(null);
      try {
        const next = await revokeAgentApproval({
          companyId,
          approvalId,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          actorRole: currentMember.role,
          governanceClient,
        });
        setStore(serverConfigs ? { ...next, configs: serverConfigs } : next);
        void fetchServerGovernance(companyId);
        onNotify?.('Pending approval revoked');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to revoke approval.');
      }
    },
    [companyId, currentMember, governanceClient, serverConfigs, fetchServerGovernance, onNotify]
  );

  const cancelTask = useCallback(
    (taskId: string) => {
      if (!companyId || !currentMember) return;
      if (activeAbortRef.current) {
        activeAbortRef.current.abort();
      }
      setError(null);
      try {
        const next = cancelAgentTask({
          companyId,
          taskId,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          actorRole: currentMember.role,
        });
        setStore(serverConfigs ? { ...next, configs: serverConfigs } : next);
        const cancelled = next.tasks.find((t) => t.id === taskId);
        if (cancelled && governanceClient.recordTaskSnapshot) {
          void governanceClient.recordTaskSnapshot(cancelled).then(() => {
            void fetchTaskHistory(companyId, taskFilters);
          });
        }
        onNotify?.('Agent task cancelled');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to cancel task.');
      }
    },
    [
      companyId,
      currentMember,
      serverConfigs,
      governanceClient,
      fetchTaskHistory,
      taskFilters,
      onNotify,
    ]
  );

  const updateConfig = useCallback(
    async (
      agentId: AgentId,
      updates: {
        status?: 'active' | 'paused';
        autonomyLevel?: AutonomyLevel;
        enabledTools?: AgentToolId[];
        autoExecuteInternalTools?: AgentToolId[];
        allowPreAuthorizedAssignment?: boolean;
      }
    ) => {
      if (!companyId || !currentMember) return;
      setError(null);
      try {
        const token = await getCallerBearerToken();
        if (token) {
          const res = await fetch('/api/agents/policy', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ companyId, agentId, updates }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            config?: AgentConfigRecord;
            changeEntry?: AgentPolicyChangeEntry;
            auditEntry?: AgentAuditEntry;
            error?: string;
          };
          if (!res.ok || !data.ok || !data.config) {
            throw new Error(data.error || 'Server rejected agent policy update.');
          }
          setServerConfigs((prev) => ({
            ...(prev ?? store.configs),
            [agentId]: data.config!,
          }));
          if (data.changeEntry) {
            setPolicyHistory((prev) => [data.changeEntry!, ...prev].slice(0, 30));
          }
          if (data.auditEntry) {
            setServerAuditLogs((prev) => [data.auditEntry!, ...prev]);
          }
          setStore((prev) => {
            const nextState = {
              ...prev,
              configs: {
                ...prev.configs,
                [agentId]: data.config!,
              },
            };
            saveAgentStore(companyId, nextState);
            return nextState;
          });
          onNotify?.(
            `Agent policy updated (v${data.config.policyVersion ?? 1})`
          );
          return;
        }

        // Local-only clamped safe mode fallback when unauthenticated
        const next = updateAgentConfiguration({
          companyId,
          agentId,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          actorRole: currentMember.role,
          updates,
        });
        setStore(next);
        onNotify?.('Agent policy updated (Safe Mode)');
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to update agent settings.'
        );
      }
    },
    [companyId, currentMember, store.configs, onNotify]
  );

  const toggleEmergencyStop = useCallback(
    async (enabled: boolean, reason?: string) => {
      if (!companyId || !currentMember) return;
      if (enabled && activeAbortRef.current) {
        activeAbortRef.current.abort();
      }
      setError(null);
      try {
        const token = await getCallerBearerToken();
        if (token) {
          const res = await fetch('/api/agents/emergency-stop', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ companyId, enabled, reason }),
          });
          const data = (await res.json()) as {
            ok?: boolean;
            emergencyStop?: boolean;
            auditEntry?: AgentAuditEntry;
            error?: string;
          };
          if (!res.ok || !data.ok) {
            throw new Error(data.error || 'Failed to update server Emergency Stop.');
          }
          setServerEmergencyStop(Boolean(data.emergencyStop));
          if (data.auditEntry) {
            setServerAuditLogs((prev) => [data.auditEntry!, ...prev]);
          }
        }

        const next = setWorkspaceEmergencyStop({
          companyId,
          enabled,
          reason,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          actorRole: currentMember.role,
        });
        setStore(serverConfigs ? { ...next, configs: serverConfigs } : next);
        setHealthReport((prev) => ({
          ...prev,
          emergencyStopActive: enabled,
          autonomousWritesPermitted:
            Boolean(prev.durableCloudPersistenceAvailable) && !enabled,
        }));
        onNotify?.(
          enabled
            ? 'Emergency Stop enabled — all agents halted'
            : 'Emergency Stop cleared'
        );
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to toggle Emergency Stop.'
        );
      }
    },
    [companyId, currentMember, serverConfigs, onNotify]
  );

  const deleteMemory = useCallback(
    (memoryId: string) => {
      if (!companyId || !currentMember) return;
      setError(null);
      try {
        const next = deleteAgentMemoryEntry({
          companyId,
          memoryId,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          actorRole: currentMember.role,
        });
        setStore(serverConfigs ? { ...next, configs: serverConfigs } : next);
        onNotify?.('Memory entry deleted');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to delete memory item.');
      }
    },
    [companyId, currentMember, serverConfigs, onNotify]
  );

  const purgeMemory = useCallback(() => {
    if (!companyId || !currentMember) return;
    setError(null);
    try {
      const next = purgeCompanyAgentMemory({
        companyId,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
        actorRole: currentMember.role,
      });
      setStore(serverConfigs ? { ...next, configs: serverConfigs } : next);
      onNotify?.('All workspace agent memory purged');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to purge memory.');
    }
  }, [companyId, currentMember, serverConfigs, onNotify]);

  const applyTaskFilters = useCallback(
    (nextFilters: AgentTaskFilterState) => {
      setTaskFilters(nextFilters);
      if (companyId) {
        void fetchTaskHistory(companyId, nextFilters);
      }
    },
    [companyId, fetchTaskHistory]
  );

  const loadMoreTasks = useCallback(() => {
    if (!companyId || !taskNextCursor) return;
    void fetchTaskHistory(companyId, taskFilters, {
      cursor: taskNextCursor,
      append: true,
    });
  }, [companyId, taskNextCursor, taskFilters, fetchTaskHistory]);

  const mergedTasks = useMemo(() => {
    const byId = new Map<string, AgentTaskRecord>();
    serverTasks.forEach((t) => byId.set(t.id, t));
    store.tasks.forEach((t) => {
      if (!byId.has(t.id)) {
        byId.set(t.id, t);
      }
    });
    return Array.from(byId.values())
      .filter((t) => {
        if (taskFilters.agentId && t.assignedAgentId !== taskFilters.agentId) {
          return false;
        }
        if (taskFilters.status && t.status !== taskFilters.status) {
          return false;
        }
        if (
          taskFilters.taskId?.trim() &&
          !t.id.toLowerCase().includes(taskFilters.taskId.trim().toLowerCase())
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [serverTasks, store.tasks, taskFilters]);

  const metrics = useMemo(() => computeAgentMetrics(store), [store]);

  const visibleMemory = useMemo(() => {
    if (!currentMember) return [];
    return getVisibleMemoryEntries({
      store,
      viewerUid: currentMember.uid,
      viewerRole: currentMember.role,
    });
  }, [store, currentMember]);

  return {
    store,
    metrics,
    visibleMemory,
    geminiHealth,
    healthReport,
    serverAuditLogs,
    policyHistory,
    mergedTasks,
    taskFilters,
    taskLoading,
    taskNextCursor,
    taskTotalMatched,
    applyTaskFilters,
    loadMoreTasks,
    running,
    error,
    clearError: () => setError(null),
    launchTask,
    reviewApproval,
    revokeApproval,
    cancelTask,
    updateConfig,
    toggleEmergencyStop,
    deleteMemory,
    purgeMemory,
  };
}

