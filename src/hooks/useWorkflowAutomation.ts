import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type LeadPriority,
  type LeadStatus,
  type TeamMember,
  type UserRole,
} from '../types/crm';
import { type LeadIntelligence } from '../types/intelligence';
import {
  type AutomationDashboardMetrics,
  type AutomationNotification,
  type WorkflowEventContext,
  type WorkflowRule,
  type WorkflowStoreState,
  type WorkflowTriggerType,
} from '../types/automation';
import {
  recordInternalNote,
  scheduleFollowUp,
} from '../services/activitiesService';
import { assignLead, updateLead } from '../services/leadsService';
import { canManageWorkflows, canViewAllCompanyLeads } from '../services/permissions';
import {
  computeAutomationDashboardMetrics,
  dryRunWorkflow,
  executeWorkflowsForEvent,
} from '../services/workflowEngine';
import {
  deleteWorkflowRule,
  loadWorkflowStore,
  recordWorkflowExecutions,
  upsertWorkflowRule,
} from '../services/workflowStorage';

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface UseWorkflowAutomationParams {
  companyId: string | null;
  currentMember: TeamMember | null;
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  intelligenceMap: Map<string, LeadIntelligence>;
  onExecutionToast?: (message: string) => void;
}

export function useWorkflowAutomation({
  companyId,
  currentMember,
  leads,
  activities,
  followUps,
  teamMembers,
  intelligenceMap,
  onExecutionToast,
}: UseWorkflowAutomationParams) {
  const [store, setStore] = useState<WorkflowStoreState>(() =>
    companyId
      ? loadWorkflowStore(companyId)
      : { workflows: [], executions: [], processedDedupeKeys: [], notifications: [] }
  );

  const processedKeysRef = useRef<Set<string>>(new Set());
  const scanningDueRef = useRef(false);

  useEffect(() => {
    if (!companyId) {
      processedKeysRef.current = new Set();
      setStore({
        workflows: [],
        executions: [],
        processedDedupeKeys: [],
        notifications: [],
      });
      return;
    }
    const loaded = loadWorkflowStore(companyId);
    processedKeysRef.current = new Set(loaded.processedDedupeKeys);
    setStore(loaded);
  }, [companyId]);

  const deps = useMemo(
    () => ({
      assignLead,
      updateLeadPriority: async ({
        companyId: targetCompanyId,
        leadId,
        priority,
      }: {
        companyId: string;
        leadId: string;
        priority: LeadPriority;
      }) => {
        await updateLead({
          companyId: targetCompanyId,
          leadId,
          updates: { priority },
        });
      },
      scheduleFollowUp,
      recordInternalNote,
    }),
    []
  );

  const dispatchTrigger = useCallback(
    async (params: {
      trigger: WorkflowTriggerType;
      lead: Lead;
      followUp?: FollowUp;
      activity?: ActivityEvent;
      previousStatus?: LeadStatus;
      previousPriority?: LeadPriority;
      previousAssignedTo?: string;
      dedupeSuffix?: string;
    }) => {
      if (!companyId || !currentMember) return;
      if (params.lead.companyId !== companyId) return;

      const latestStore = loadWorkflowStore(companyId);
      const activeMatching = latestStore.workflows.filter(
        (w) => w.enabled && w.trigger === params.trigger && w.companyId === companyId
      );
      if (activeMatching.length === 0) return;

      const context: WorkflowEventContext = {
        trigger: params.trigger,
        companyId,
        lead: params.lead,
        followUp: params.followUp,
        activity: params.activity,
        previousStatus: params.previousStatus,
        previousPriority: params.previousPriority,
        previousAssignedTo: params.previousAssignedTo,
        dedupeSuffix: params.dedupeSuffix,
        isAutomatedOrigin: false,
        allActivities: activities,
        allFollowUps: followUps,
        teamMembers,
        intelligence: intelligenceMap.get(params.lead.id),
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
        actorRole: currentMember.role,
      };

      const result = await executeWorkflowsForEvent({
        workflows: latestStore.workflows,
        processedDedupeKeys: processedKeysRef.current,
        context,
        deps,
      });

      if (result.executions.length > 0 || result.newNotifications.length > 0) {
        const nextStore = recordWorkflowExecutions({
          companyId,
          executions: result.executions,
          newDedupeKeys: result.newDedupeKeys,
          newNotifications: result.newNotifications,
        });
        setStore(nextStore);

        const successCount = result.executions.filter(
          (e) => e.status === 'success'
        ).length;
        if (successCount > 0 && onExecutionToast) {
          onExecutionToast(
            `${successCount} workflow${successCount === 1 ? '' : 's'} executed for ${params.lead.fullName}`
          );
        }
      }
    },
    [
      companyId,
      currentMember,
      activities,
      followUps,
      teamMembers,
      intelligenceMap,
      deps,
      onExecutionToast,
    ]
  );

  // Session scan for follow_up_due and follow_up_overdue triggers
  useEffect(() => {
    if (!companyId || !currentMember || followUps.length === 0 || leads.length === 0) {
      return;
    }

    const hasTimeTriggers = store.workflows.some(
      (w) =>
        w.companyId === companyId &&
        w.enabled &&
        (w.trigger === 'follow_up_due' || w.trigger === 'follow_up_overdue')
    );
    if (!hasTimeTriggers || scanningDueRef.current) return;

    let cancelled = false;
    scanningDueRef.current = true;

    const runScan = async () => {
      try {
        const now = new Date();
        const todayKey = toLocalDateKey(now);
        const leadMap = new Map(leads.map((l) => [l.id, l]));

        for (const fu of followUps) {
          if (cancelled) break;
          if (fu.completed || !fu.dueDate) continue;
          const lead = leadMap.get(fu.leadId);
          if (!lead || lead.status === 'Won' || lead.status === 'Lost') continue;

          const trigger: WorkflowTriggerType | null =
            fu.dueDate < todayKey
              ? 'follow_up_overdue'
              : fu.dueDate === todayKey
                ? 'follow_up_due'
                : null;

          if (!trigger) continue;

          await dispatchTrigger({
            trigger,
            lead,
            followUp: fu,
          });
        }
      } finally {
        scanningDueRef.current = false;
      }
    };

    void runScan();

    return () => {
      cancelled = true;
    };
  }, [companyId, currentMember, followUps, leads, store.workflows, dispatchTrigger]);

  const saveWorkflow = useCallback(
    (rule: WorkflowRule) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      if (!canManageWorkflows(currentMember.role)) {
        throw new Error('Only administrators or sales managers can configure workflows.');
      }
      const next = upsertWorkflowRule(companyId, {
        ...rule,
        companyId,
      });
      setStore(next);
    },
    [companyId, currentMember]
  );

  const toggleWorkflow = useCallback(
    (workflowId: string, enabled: boolean) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      if (!canManageWorkflows(currentMember.role)) {
        throw new Error('Only administrators or sales managers can enable or disable workflows.');
      }
      const target = store.workflows.find(
        (w) => w.id === workflowId && w.companyId === companyId
      );
      if (!target) return;

      const updated: WorkflowRule = {
        ...target,
        enabled,
        updatedAt: new Date().toISOString(),
      };
      const next = upsertWorkflowRule(companyId, updated);
      setStore(next);
    },
    [companyId, currentMember, store.workflows]
  );

  const removeWorkflow = useCallback(
    (workflowId: string) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      if (!canManageWorkflows(currentMember.role)) {
        throw new Error('Only administrators or sales managers can delete workflows.');
      }
      const next = deleteWorkflowRule(companyId, workflowId);
      setStore(next);
    },
    [companyId, currentMember]
  );

  const runDryTest = useCallback(
    (params: {
      rule: WorkflowRule;
      lead: Lead;
      followUp?: FollowUp;
      triggerOverride?: WorkflowTriggerType;
    }) => {
      if (!companyId || !currentMember) {
        throw new Error('Active workspace session required.');
      }
      const trigger = params.triggerOverride ?? params.rule.trigger;
      const context: WorkflowEventContext = {
        trigger,
        companyId,
        lead: params.lead,
        followUp: params.followUp,
        allActivities: activities,
        allFollowUps: followUps,
        teamMembers,
        intelligence: intelligenceMap.get(params.lead.id),
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
        actorRole: currentMember.role,
      };
      return dryRunWorkflow(params.rule, context);
    },
    [companyId, currentMember, activities, followUps, teamMembers, intelligenceMap]
  );

  const dashboardMetrics: AutomationDashboardMetrics = useMemo(
    () =>
      computeAutomationDashboardMetrics({
        workflows: store.workflows,
        executions: store.executions,
        teamMembers,
        viewerUid: currentMember?.uid ?? '',
        viewerRole: (currentMember?.role ?? 'sales_rep') as UserRole,
        companyId: companyId ?? '',
      }),
    [store.workflows, store.executions, teamMembers, currentMember, companyId]
  );

  const scopedNotifications: AutomationNotification[] = useMemo(() => {
    if (!companyId || !currentMember) return [];
    const isManager = canViewAllCompanyLeads(currentMember.role);

    return store.notifications.filter((n) => {
      if (n.companyId !== companyId) return false;
      if (n.recipientScope === 'all') return true;
      if (n.recipientScope === 'managers') return isManager;
      if (n.recipientScope === 'assignee') {
        return isManager || n.targetUid === currentMember.uid;
      }
      return false;
    });
  }, [store.notifications, companyId, currentMember]);

  return {
    workflows: store.workflows,
    executions: dashboardMetrics.recentExecutions,
    allScopedExecutionsCount: dashboardMetrics.totalExecutions,
    dashboardMetrics,
    automationNotifications: scopedNotifications,
    dispatchTrigger,
    saveWorkflow,
    toggleWorkflow,
    removeWorkflow,
    runDryTest,
  };
}
