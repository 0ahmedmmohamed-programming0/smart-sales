import {
  type ActivityEvent,
  type FollowUp,
  type FollowUpPriority,
  type FollowUpType,
  type Lead,
  type LeadPriority,
  type TeamMember,
  type UserRole,
} from '../types/crm.ts';
import {
  type AutomationDashboardMetrics,
  type AutomationNotification,
  type ConditionEvaluationDetail,
  type WorkflowActionConfig,
  type WorkflowActionExecutionResult,
  type WorkflowCondition,
  type WorkflowDryRunActionPreview,
  type WorkflowDryRunResult,
  type WorkflowEventContext,
  type WorkflowExecutionRecord,
  type WorkflowExecutionStatus,
  type WorkflowRule,
  type WorkflowTriggerType,
} from '../types/automation.ts';
import {
  computeFollowUpHealth,
  evaluateLeadIntelligence,
} from './leadIntelligence.ts';
import {
  canAssignLead,
  canEditLead,
  canManageWorkflows,
  canViewAllCompanyLeads,
} from './permissions.ts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToDateKey(baseDate: Date, days: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + days);
  return toLocalDateKey(d);
}

function parseDateMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const normalized = value.length === 10 ? `${value}T00:00:00` : value;
  const ms = new Date(normalized).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function computeDaysSinceLastContact(
  lead: Lead,
  activities: ActivityEvent[],
  referenceDate: Date
): number | null {
  const nowMs = referenceDate.getTime();
  let latestMs = parseDateMs(lead.lastContactAt);

  for (const act of activities) {
    if (act.leadId !== lead.id) continue;
    const isTouch =
      act.type === 'call' ||
      act.type === 'meeting' ||
      act.type === 'follow_up' ||
      (act.type === 'note' &&
        !act.summary.trim().startsWith('Lead created in stage ') &&
        !act.summary.trim().startsWith('Assigned lead to ') &&
        !act.summary.trim().startsWith('[Workflow'));
    if (!isTouch) continue;
    const ms = parseDateMs(act.createdAt);
    if (ms !== null) {
      latestMs = latestMs === null ? ms : Math.max(latestMs, ms);
    }
  }

  if (latestMs === null) return null;
  return Math.max(0, Math.floor((nowMs - latestMs) / MS_PER_DAY));
}

export function doesTriggerMatchContext(
  trigger: WorkflowTriggerType,
  context: WorkflowEventContext
): boolean {
  if (context.trigger === trigger) {
    if (trigger === 'activity_created' && context.activity) {
      // Never trigger on automated internal workflow notes
      if (context.activity.summary.trim().startsWith('[Workflow')) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function buildWorkflowDedupeKey(
  workflowId: string,
  context: WorkflowEventContext
): string {
  const { trigger, lead, followUp, activity, dedupeSuffix } = context;

  if (trigger === 'follow_up_due' || trigger === 'follow_up_overdue') {
    const fuId = followUp?.id ?? lead.id;
    const dueKey = followUp?.dueDate ?? toLocalDateKey(context.referenceDate ?? new Date());
    return `${workflowId}:${trigger}:${fuId}:${dueKey}`;
  }

  if (trigger === 'follow_up_created') {
    return `${workflowId}:${trigger}:${followUp?.id ?? lead.id}:${dedupeSuffix ?? ''}`;
  }

  if (trigger === 'activity_created') {
    return `${workflowId}:${trigger}:${activity?.id ?? lead.id}:${dedupeSuffix ?? ''}`;
  }

  if (trigger === 'lead_status_changed' || trigger === 'lead_won' || trigger === 'lead_lost') {
    const from = context.previousStatus ?? 'unknown';
    const to = lead.status;
    return `${workflowId}:${trigger}:${lead.id}:${from}->${to}:${dedupeSuffix ?? lead.updatedAt}`;
  }

  if (trigger === 'lead_assigned') {
    const from = context.previousAssignedTo ?? '';
    return `${workflowId}:${trigger}:${lead.id}:${from}->${lead.assignedTo}:${dedupeSuffix ?? lead.updatedAt}`;
  }

  if (trigger === 'lead_priority_changed') {
    const from = context.previousPriority ?? '';
    return `${workflowId}:${trigger}:${lead.id}:${from}->${lead.priority}:${dedupeSuffix ?? lead.updatedAt}`;
  }

  return `${workflowId}:${trigger}:${lead.id}:${dedupeSuffix ?? lead.createdAt}`;
}

export function evaluateSingleCondition(
  condition: WorkflowCondition,
  context: WorkflowEventContext
): ConditionEvaluationDetail {
  const refDate = context.referenceDate ?? new Date();
  const { lead, allActivities, allFollowUps } = context;
  const leadFollowUps = allFollowUps.filter((f) => f.leadId === lead.id);
  const followUpHealth = computeFollowUpHealth(lead, leadFollowUps, refDate);
  const daysSinceLastContact = computeDaysSinceLastContact(lead, allActivities, refDate);

  let rawActual: string | number | null = '';
  let actualLabel = '';

  switch (condition.field) {
    case 'status':
      rawActual = lead.status;
      actualLabel = lead.status;
      break;
    case 'priority':
      rawActual = lead.priority;
      actualLabel = lead.priority;
      break;
    case 'source':
      rawActual = lead.source;
      actualLabel = lead.source;
      break;
    case 'assignedTo':
      rawActual = lead.assignedTo;
      actualLabel =
        lead.assignedTo === ''
          ? 'Unassigned'
          : context.teamMembers.find((m) => m.uid === lead.assignedTo)?.fullName ??
            lead.assignedTo;
      break;
    case 'interestedProduct':
      rawActual = lead.interestedProduct.trim();
      actualLabel = rawActual || '(none)';
      break;
    case 'budget':
      rawActual = Math.max(0, Number(lead.budget) || 0);
      actualLabel = String(rawActual);
      break;
    case 'followUpStatus':
      rawActual = followUpHealth.status;
      actualLabel = followUpHealth.status;
      break;
    case 'daysSinceLastContact':
      rawActual = daysSinceLastContact;
      actualLabel =
        daysSinceLastContact === null
          ? 'Never contacted'
          : `${daysSinceLastContact} day(s)`;
      break;
  }

  const expected = condition.value.trim();
  let passed = false;

  switch (condition.operator) {
    case 'equals':
      if (typeof rawActual === 'number') {
        const expectedNum = Number(expected);
        passed = !Number.isNaN(expectedNum) && rawActual === expectedNum;
      } else if (rawActual === null) {
        passed = false;
      } else {
        passed = rawActual.toLowerCase() === expected.toLowerCase();
      }
      break;

    case 'not_equals':
      if (typeof rawActual === 'number') {
        const expectedNum = Number(expected);
        passed = !Number.isNaN(expectedNum) && rawActual !== expectedNum;
      } else if (rawActual === null) {
        passed = false;
      } else {
        passed = rawActual.toLowerCase() !== expected.toLowerCase();
      }
      break;

    case 'contains':
      passed =
        typeof rawActual === 'string' &&
        expected.length > 0 &&
        rawActual.toLowerCase().includes(expected.toLowerCase());
      break;

    case 'greater_than': {
      const expectedNum = Number(expected);
      passed =
        typeof rawActual === 'number' &&
        !Number.isNaN(expectedNum) &&
        rawActual > expectedNum;
      break;
    }

    case 'greater_or_equal': {
      const expectedNum = Number(expected);
      passed =
        typeof rawActual === 'number' &&
        !Number.isNaN(expectedNum) &&
        rawActual >= expectedNum;
      break;
    }

    case 'less_than': {
      const expectedNum = Number(expected);
      passed =
        typeof rawActual === 'number' &&
        !Number.isNaN(expectedNum) &&
        rawActual < expectedNum;
      break;
    }

    case 'is_empty':
      passed = rawActual === null || String(rawActual).trim().length === 0;
      break;

    case 'is_not_empty':
      passed = rawActual !== null && String(rawActual).trim().length > 0;
      break;

    case 'is_null':
      passed = rawActual === null;
      break;
  }

  return {
    conditionId: condition.id,
    field: condition.field,
    operator: condition.operator,
    expectedValue: expected,
    actualValue: actualLabel,
    passed,
    explanation: `${condition.field} (${actualLabel}) ${condition.operator} ${expected || '(none)'} → ${passed ? 'Matched' : 'Did not match'}`,
  };
}

export function evaluateWorkflowConditions(
  rule: Pick<WorkflowRule, 'conditions' | 'conditionLogic'>,
  context: WorkflowEventContext
): { passed: boolean; details: ConditionEvaluationDetail[] } {
  if (rule.conditions.length === 0) {
    return { passed: true, details: [] };
  }

  const details = rule.conditions.map((cond) =>
    evaluateSingleCondition(cond, context)
  );

  const passed =
    rule.conditionLogic === 'OR'
      ? details.some((d) => d.passed)
      : details.every((d) => d.passed);

  return { passed, details };
}

export function validateWorkflowActionPermission(params: {
  action: WorkflowActionConfig;
  workflowCompanyId: string;
  context: WorkflowEventContext;
}): { allowed: boolean; reason?: string; resolvedAssigneeUid?: string; resolvedAssigneeName?: string } {
  const { action, workflowCompanyId, context } = params;
  const { lead, companyId, actorUid, actorRole, teamMembers } = context;

  // Strict multi-tenant isolation guard
  if (
    !companyId ||
    workflowCompanyId !== companyId ||
    lead.companyId !== companyId
  ) {
    return {
      allowed: false,
      reason: 'Cross-company automation execution is blocked.',
    };
  }

  if (action.type === 'assign_lead') {
    if (!canAssignLead(actorRole)) {
      return {
        allowed: false,
        reason: 'Current role is not authorized to assign leads.',
      };
    }
    const targetRep = teamMembers.find(
      (m) => m.uid === action.targetRepUid && m.companyId === companyId
    );
    if (!targetRep) {
      return {
        allowed: false,
        reason: 'Target sales representative does not exist in this company.',
      };
    }
    return {
      allowed: true,
      resolvedAssigneeUid: targetRep.uid,
      resolvedAssigneeName: targetRep.fullName,
    };
  }

  if (action.type === 'change_priority') {
    if (!canEditLead(actorRole, actorUid, lead)) {
      return {
        allowed: false,
        reason: 'Current user does not have permission to edit this lead.',
      };
    }
    return { allowed: true };
  }

  if (action.type === 'create_follow_up') {
    const targetAssignee = lead.assignedTo || actorUid;
    if (!canViewAllCompanyLeads(actorRole) && targetAssignee !== actorUid) {
      return {
        allowed: false,
        reason: 'Sales representatives can only schedule follow-ups assigned to themselves.',
      };
    }
    const assigneeValid =
      targetAssignee === actorUid ||
      teamMembers.some((m) => m.uid === targetAssignee && m.companyId === companyId);
    if (!assigneeValid) {
      return {
        allowed: false,
        reason: 'Follow-up target assignee is not a verified company member.',
      };
    }
    return {
      allowed: true,
      resolvedAssigneeUid: targetAssignee,
    };
  }

  if (action.type === 'create_note') {
    if (!canEditLead(actorRole, actorUid, lead)) {
      return {
        allowed: false,
        reason: 'Current user cannot record notes on this lead.',
      };
    }
    return { allowed: true };
  }

  return { allowed: true };
}

export interface WorkflowExecutionDependencies {
  assignLead: (params: {
    companyId: string;
    lead: Lead;
    newAssigneeUid: string;
    newAssigneeName: string;
    actorUid: string;
    actorName: string;
  }) => Promise<void>;
  updateLeadPriority: (params: {
    companyId: string;
    leadId: string;
    priority: LeadPriority;
  }) => Promise<void>;
  scheduleFollowUp: (params: {
    companyId: string;
    lead: Lead;
    assignedTo: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    title: string;
    dueDate: string;
    dueTime: string;
    actorUid: string;
    actorName: string;
  }) => Promise<string>;
  recordInternalNote: (params: {
    companyId: string;
    lead: Lead;
    summary: string;
    actorUid: string;
    actorName: string;
  }) => Promise<string>;
}

export function dryRunWorkflow(
  rule: WorkflowRule,
  context: WorkflowEventContext
): WorkflowDryRunResult {
  const triggerMatchesContext = doesTriggerMatchContext(rule.trigger, context);
  const { passed: conditionsPassed, details: conditionResults } =
    evaluateWorkflowConditions(rule, context);

  const actionPreviews: WorkflowDryRunActionPreview[] = rule.actions.map((action) => {
    const perm = validateWorkflowActionPermission({
      action,
      workflowCompanyId: rule.companyId,
      context,
    });

    let previewSummary = '';
    if (!perm.allowed) {
      previewSummary = `Blocked: ${perm.reason}`;
    } else {
      switch (action.type) {
        case 'create_follow_up':
          previewSummary = `Would schedule ${action.followUpType ?? 'Call'} "${action.followUpTitle || 'Automated follow-up'}" (${action.followUpPriority ?? 'Normal'}) due in ${action.dueInDays ?? 1} day(s)`;
          break;
        case 'assign_lead':
          previewSummary = `Would assign lead to ${perm.resolvedAssigneeName ?? action.targetRepUid}`;
          break;
        case 'change_priority':
          previewSummary =
            context.lead.priority === action.targetPriority
              ? `Lead priority is already ${action.targetPriority} (no-op)`
              : `Would change priority from ${context.lead.priority} to ${action.targetPriority ?? 'High'}`;
          break;
        case 'create_note':
          previewSummary = `Would append internal note: "[Workflow: ${rule.name}] ${action.noteText || 'Automated workflow note'}"`;
          break;
        case 'create_notification':
          previewSummary = `Would create in-app notification (${action.notificationScope ?? 'managers'}): "${action.notificationTitle || rule.name}"`;
          break;
        case 'escalate_overdue_follow_up': {
          const managers = context.teamMembers.filter(
            (m) =>
              m.companyId === context.companyId &&
              (m.role === 'sales_manager' || m.role === 'company_admin')
          );
          previewSummary =
            managers.length > 0
              ? `Would escalate to ${managers.map((m) => m.fullName).join(', ')} via in-app alert and internal note`
              : 'Would emit escalation alert for company leadership';
          break;
        }
        case 'recommend_next_best_action': {
          const intel =
            context.intelligence ??
            evaluateLeadIntelligence({
              lead: context.lead,
              activities: context.allActivities,
              followUps: context.allFollowUps,
              referenceDate: context.referenceDate,
            });
          previewSummary = `Would surface Next Best Action: "${intel.nextBestAction.action}" (${intel.nextBestAction.priority})`;
          break;
        }
      }
    }

    return {
      actionId: action.id,
      actionType: action.type,
      wouldExecute: conditionsPassed && perm.allowed,
      permissionAllowed: perm.allowed,
      previewSummary,
      ...(perm.reason ? { blockedReason: perm.reason } : {}),
    };
  });

  let overallStatus: WorkflowDryRunResult['overallStatus'];
  if (rule.actions.length === 0) {
    overallStatus = 'no_actions';
  } else if (!conditionsPassed) {
    overallStatus = 'conditions_not_met';
  } else if (actionPreviews.every((a) => !a.permissionAllowed)) {
    overallStatus = 'permission_blocked';
  } else {
    overallStatus = 'would_execute';
  }

  return {
    workflowName: rule.name,
    trigger: rule.trigger,
    triggerMatchesContext,
    conditionsPassed,
    conditionResults,
    actionPreviews,
    overallStatus,
  };
}

export async function executeWorkflowsForEvent(params: {
  workflows: WorkflowRule[];
  processedDedupeKeys: Set<string>;
  context: WorkflowEventContext;
  deps: WorkflowExecutionDependencies;
}): Promise<{
  executions: WorkflowExecutionRecord[];
  newDedupeKeys: string[];
  newNotifications: AutomationNotification[];
}> {
  const { workflows, processedDedupeKeys, context, deps } = params;
  const refDate = context.referenceDate ?? new Date();

  // Infinite loop prevention: never execute workflows triggered by automated workflow writes
  if (context.isAutomatedOrigin) {
    return { executions: [], newDedupeKeys: [], newNotifications: [] };
  }

  const matchingRules = workflows.filter(
    (w) =>
      w.companyId === context.companyId &&
      w.enabled &&
      doesTriggerMatchContext(w.trigger, context)
  );

  const executions: WorkflowExecutionRecord[] = [];
  const newDedupeKeys: string[] = [];
  const newNotifications: AutomationNotification[] = [];

  for (const rule of matchingRules) {
    const dedupeKey = buildWorkflowDedupeKey(rule.id, context);
    if (processedDedupeKeys.has(dedupeKey)) {
      continue;
    }

    const { passed: conditionsPassed } = evaluateWorkflowConditions(rule, context);
    if (!conditionsPassed) {
      continue;
    }

    // Reserve dedupe key immediately before running actions to prevent concurrent duplicates
    processedDedupeKeys.add(dedupeKey);
    newDedupeKeys.push(dedupeKey);

    const actionResults: WorkflowActionExecutionResult[] = [];

    for (const action of rule.actions) {
      const perm = validateWorkflowActionPermission({
        action,
        workflowCompanyId: rule.companyId,
        context,
      });

      if (!perm.allowed) {
        actionResults.push({
          actionId: action.id,
          actionType: action.type,
          status: 'blocked',
          message: perm.reason ?? 'Action blocked by security policy.',
        });
        continue;
      }

      try {
        switch (action.type) {
          case 'create_follow_up': {
            if (context.lead.status === 'Won' || context.lead.status === 'Lost') {
              actionResults.push({
                actionId: action.id,
                actionType: action.type,
                status: 'skipped',
                message: `Skipped follow-up creation because lead is closed (${context.lead.status}).`,
              });
              break;
            }
            const dueDate = addDaysToDateKey(refDate, Math.max(0, action.dueInDays ?? 1));
            await deps.scheduleFollowUp({
              companyId: context.companyId,
              lead: context.lead,
              assignedTo: perm.resolvedAssigneeUid ?? context.actorUid,
              type: action.followUpType ?? 'Call',
              priority: action.followUpPriority ?? 'Normal',
              title: (action.followUpTitle || `Automated: ${rule.name}`).trim(),
              dueDate,
              dueTime: (action.dueTime || '10:00 AM').trim(),
              actorUid: context.actorUid,
              actorName: context.actorName,
            });
            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: `Created ${action.followUpType ?? 'Call'} follow-up due ${dueDate}.`,
            });
            break;
          }

          case 'assign_lead': {
            if (!perm.resolvedAssigneeUid || !perm.resolvedAssigneeName) {
              actionResults.push({
                actionId: action.id,
                actionType: action.type,
                status: 'failed',
                message: 'Missing target assignee.',
              });
              break;
            }
            if (context.lead.assignedTo === perm.resolvedAssigneeUid) {
              actionResults.push({
                actionId: action.id,
                actionType: action.type,
                status: 'skipped',
                message: `Lead already assigned to ${perm.resolvedAssigneeName}.`,
              });
              break;
            }
            await deps.assignLead({
              companyId: context.companyId,
              lead: context.lead,
              newAssigneeUid: perm.resolvedAssigneeUid,
              newAssigneeName: perm.resolvedAssigneeName,
              actorUid: context.actorUid,
              actorName: context.actorName,
            });
            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: `Assigned lead to ${perm.resolvedAssigneeName}.`,
            });
            break;
          }

          case 'change_priority': {
            const targetPriority = action.targetPriority ?? 'High';
            if (context.lead.priority === targetPriority) {
              actionResults.push({
                actionId: action.id,
                actionType: action.type,
                status: 'skipped',
                message: `Lead priority is already ${targetPriority}.`,
              });
              break;
            }
            await deps.updateLeadPriority({
              companyId: context.companyId,
              leadId: context.lead.id,
              priority: targetPriority,
            });
            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: `Updated lead priority to ${targetPriority}.`,
            });
            break;
          }

          case 'create_note': {
            const noteBody =
              action.noteText?.trim() ||
              `Workflow "${rule.name}" executed on ${context.trigger}.`;
            await deps.recordInternalNote({
              companyId: context.companyId,
              lead: context.lead,
              summary: `[Workflow: ${rule.name}] ${noteBody}`,
              actorUid: context.actorUid,
              actorName: context.actorName,
            });
            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: 'Recorded internal [Workflow] note on lead timeline.',
            });
            break;
          }

          case 'create_notification': {
            const notif: AutomationNotification = {
              id: `auto-notif-${rule.id}-${context.lead.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              companyId: context.companyId,
              workflowId: rule.id,
              workflowName: rule.name,
              leadId: context.lead.id,
              title: action.notificationTitle?.trim() || `${rule.name}: ${context.lead.fullName}`,
              detail:
                action.notificationMessage?.trim() ||
                `Triggered on ${context.lead.fullName} (${context.lead.status}).`,
              recipientScope: action.notificationScope ?? 'managers',
              targetUid: context.lead.assignedTo || undefined,
              targetRoute: 'leads',
              createdAt: refDate.toISOString(),
            };
            newNotifications.push(notif);
            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: `Generated in-app notification (${notif.recipientScope}).`,
            });
            break;
          }

          case 'escalate_overdue_follow_up': {
            const owner = context.teamMembers.find(
              (m) => m.uid === (context.followUp?.assignedTo || context.lead.assignedTo)
            );
            const managers = context.teamMembers.filter(
              (m) =>
                m.companyId === context.companyId &&
                (m.role === 'sales_manager' || m.role === 'company_admin')
            );
            const managerNames =
              managers.length > 0
                ? managers.map((m) => m.fullName).join(', ')
                : 'Sales Management';

            const notif: AutomationNotification = {
              id: `auto-esc-${rule.id}-${context.lead.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              companyId: context.companyId,
              workflowId: rule.id,
              workflowName: rule.name,
              leadId: context.lead.id,
              title:
                action.notificationTitle?.trim() ||
                `Escalation: Overdue follow-up for ${context.lead.fullName}`,
              detail:
                action.notificationMessage?.trim() ||
                `Rep: ${owner?.fullName ?? 'Unassigned'} · Follow-up "${context.followUp?.title ?? 'Scheduled task'}" overdue since ${context.followUp?.dueDate ?? 'N/A'}. Escalated to ${managerNames}.`,
              recipientScope: 'managers',
              targetUid: owner?.uid,
              targetRoute: 'follow-ups',
              createdAt: refDate.toISOString(),
            };
            newNotifications.push(notif);

            if (canEditLead(context.actorRole, context.actorUid, context.lead)) {
              await deps.recordInternalNote({
                companyId: context.companyId,
                lead: context.lead,
                summary: `[Workflow Escalation: ${rule.name}] Overdue follow-up escalated to ${managerNames}.`,
                actorUid: context.actorUid,
                actorName: context.actorName,
              });
            }

            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: `Escalated overdue follow-up to ${managerNames}.`,
            });
            break;
          }

          case 'recommend_next_best_action': {
            const intel =
              context.intelligence ??
              evaluateLeadIntelligence({
                lead: context.lead,
                activities: context.allActivities,
                followUps: context.allFollowUps,
                referenceDate: refDate,
              });

            const notif: AutomationNotification = {
              id: `auto-nba-${rule.id}-${context.lead.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              companyId: context.companyId,
              workflowId: rule.id,
              workflowName: rule.name,
              leadId: context.lead.id,
              title: `Next Best Action: ${context.lead.fullName}`,
              detail: `${intel.nextBestAction.action} (${intel.nextBestAction.priority}) — ${intel.nextBestAction.reason}`,
              recipientScope: action.notificationScope ?? 'assignee',
              targetUid: context.lead.assignedTo || context.actorUid,
              targetRoute: 'leads',
              createdAt: refDate.toISOString(),
            };
            newNotifications.push(notif);

            actionResults.push({
              actionId: action.id,
              actionType: action.type,
              status: 'executed',
              message: `Recommended Next Best Action: "${intel.nextBestAction.action}".`,
            });
            break;
          }
        }
      } catch (err) {
        actionResults.push({
          actionId: action.id,
          actionType: action.type,
          status: 'failed',
          message: err instanceof Error ? err.message : 'Action execution failed.',
        });
      }
    }

    const executedCount = actionResults.filter((r) => r.status === 'executed').length;
    const failedCount = actionResults.filter((r) => r.status === 'failed').length;
    const blockedCount = actionResults.filter((r) => r.status === 'blocked').length;

    let status: WorkflowExecutionStatus = 'success';
    if (actionResults.length > 0 && executedCount === 0 && blockedCount > 0 && failedCount === 0) {
      status = 'blocked';
    } else if (failedCount > 0 && executedCount === 0) {
      status = 'failed';
    } else if (failedCount > 0 || blockedCount > 0) {
      status = 'partial';
    }

    const firstError = actionResults.find(
      (r) => r.status === 'failed' || r.status === 'blocked'
    )?.message;

    executions.push({
      id: `exec-${rule.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      companyId: context.companyId,
      workflowId: rule.id,
      workflowName: rule.name,
      trigger: rule.trigger,
      dedupeKey,
      leadId: context.lead.id,
      leadName: context.lead.fullName,
      leadAssignedTo: context.lead.assignedTo,
      leadCreatedBy: context.lead.createdBy,
      ...(context.followUp ? { followUpId: context.followUp.id } : {}),
      actorUid: context.actorUid,
      actorName: context.actorName,
      status,
      summary: actionResults.map((r) => r.message).join(' | '),
      ...(firstError ? { errorMessage: firstError } : {}),
      actionResults,
      executedAt: refDate.toISOString(),
    });
  }

  return { executions, newDedupeKeys, newNotifications };
}

export function computeAutomationDashboardMetrics(params: {
  workflows: WorkflowRule[];
  executions: WorkflowExecutionRecord[];
  teamMembers: TeamMember[];
  viewerUid: string;
  viewerRole: UserRole;
  companyId: string;
}): AutomationDashboardMetrics {
  const { workflows, executions, teamMembers, viewerUid, viewerRole, companyId } =
    params;

  const companyWorkflows = workflows.filter((w) => w.companyId === companyId);
  const canSeeAll = canViewAllCompanyLeads(viewerRole);

  const scopedExecutions = executions.filter((e) => {
    if (e.companyId !== companyId) return false;
    if (canSeeAll) return true;
    return e.leadAssignedTo === viewerUid || e.leadCreatedBy === viewerUid || e.actorUid === viewerUid;
  });

  const activeWorkflows = companyWorkflows.filter((w) => w.enabled).length;
  const disabledWorkflows = companyWorkflows.length - activeWorkflows;

  const successfulExecutions = scopedExecutions.filter(
    (e) => e.status === 'success'
  ).length;
  const partialExecutions = scopedExecutions.filter(
    (e) => e.status === 'partial'
  ).length;
  const failedExecutions = scopedExecutions.filter(
    (e) => e.status === 'failed'
  ).length;
  const blockedExecutions = scopedExecutions.filter(
    (e) => e.status === 'blocked'
  ).length;

  const workflowsRequiringAttention: AutomationDashboardMetrics['workflowsRequiringAttention'] =
    [];

  if (canManageWorkflows(viewerRole)) {
    for (const wf of companyWorkflows) {
      if (wf.actions.length === 0) {
        workflowsRequiringAttention.push({
          workflow: wf,
          reason: 'No actions configured in workflow.',
        });
        continue;
      }

      const assignAction = wf.actions.find((a) => a.type === 'assign_lead');
      if (
        assignAction &&
        (!assignAction.targetRepUid ||
          !teamMembers.some(
            (m) => m.uid === assignAction.targetRepUid && m.companyId === companyId
          ))
      ) {
        workflowsRequiringAttention.push({
          workflow: wf,
          reason: 'Lead assignment action references an invalid or missing team member.',
        });
        continue;
      }

      const latestExec = scopedExecutions.find((e) => e.workflowId === wf.id);
      if (latestExec && (latestExec.status === 'failed' || latestExec.status === 'blocked')) {
        workflowsRequiringAttention.push({
          workflow: wf,
          reason: latestExec.errorMessage || `Latest run status: ${latestExec.status}`,
        });
      }
    }
  }

  return {
    totalWorkflows: companyWorkflows.length,
    activeWorkflows,
    disabledWorkflows,
    totalExecutions: scopedExecutions.length,
    successfulExecutions,
    partialExecutions,
    failedExecutions,
    blockedExecutions,
    workflowsRequiringAttention,
    recentExecutions: scopedExecutions.slice(0, 20),
  };
}
