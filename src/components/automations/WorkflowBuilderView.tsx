import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  FlaskConical,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  type FollowUp,
  type FollowUpPriority,
  type FollowUpType,
  type Lead,
  type LeadPriority,
  type TeamMember,
  type UserRole,
} from '../../types/crm';
import {
  type NotificationRecipientScope,
  type WorkflowActionConfig,
  type WorkflowActionType,
  type WorkflowCondition,
  type WorkflowConditionField,
  type WorkflowConditionLogic,
  type WorkflowConditionOperator,
  type WorkflowDryRunResult,
  type WorkflowRule,
  type WorkflowTriggerType,
} from '../../types/automation';
import { canAssignLead, canManageWorkflows } from '../../services/permissions';
import {
  CONDITION_FIELD_MAP,
  TRIGGER_META_MAP,
  WORKFLOW_ACTIONS,
  WORKFLOW_ACTION_MAP,
  WORKFLOW_CONDITION_FIELDS,
  WORKFLOW_TRIGGERS,
} from '../../services/workflowCatalog';

interface WorkflowBuilderViewProps {
  companyId: string;
  currentUserUid: string;
  currentUserName: string;
  currentUserRole: UserRole;
  teamMembers: TeamMember[];
  leads: Lead[];
  followUps: FollowUp[];
  initialWorkflow: WorkflowRule | null;
  onSave: (rule: WorkflowRule) => void;
  onCancel: () => void;
  onDryRun: (params: {
    rule: WorkflowRule;
    lead: Lead;
    followUp?: FollowUp;
  }) => WorkflowDryRunResult;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function defaultOperatorForField(
  field: WorkflowConditionField
): WorkflowConditionOperator {
  return CONDITION_FIELD_MAP[field].operators[0].id;
}

function defaultValueForField(
  field: WorkflowConditionField,
  teamMembers: TeamMember[]
): string {
  const meta = CONDITION_FIELD_MAP[field];
  if (meta.options && meta.options.length > 0) return meta.options[0];
  if (field === 'assignedTo') return teamMembers[0]?.uid ?? '';
  if (field === 'budget') return '25000';
  if (field === 'daysSinceLastContact') return '7';
  return '';
}

export function WorkflowBuilderView({
  companyId,
  currentUserUid,
  currentUserName,
  currentUserRole,
  teamMembers,
  leads,
  followUps,
  initialWorkflow,
  onSave,
  onCancel,
  onDryRun,
}: WorkflowBuilderViewProps) {
  const allowManage = canManageWorkflows(currentUserRole);
  const allowAssignAction = canAssignLead(currentUserRole);

  const [name, setName] = useState(initialWorkflow?.name ?? '');
  const [description, setDescription] = useState(
    initialWorkflow?.description ?? ''
  );
  const [enabled, setEnabled] = useState(initialWorkflow?.enabled ?? false);
  const [trigger, setTrigger] = useState<WorkflowTriggerType>(
    initialWorkflow?.trigger ?? 'lead_created'
  );
  const [conditionLogic, setConditionLogic] = useState<WorkflowConditionLogic>(
    initialWorkflow?.conditionLogic ?? 'AND'
  );
  const [conditions, setConditions] = useState<WorkflowCondition[]>(
    initialWorkflow?.conditions ?? []
  );
  const [actions, setActions] = useState<WorkflowActionConfig[]>(
    initialWorkflow?.actions ?? [
      {
        id: makeId('act'),
        type: 'recommend_next_best_action',
        notificationScope: 'assignee',
      },
    ]
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Dry-Run Simulator State
  const [testLeadId, setTestLeadId] = useState<string>(leads[0]?.id ?? '');
  const [dryRunResult, setDryRunResult] = useState<WorkflowDryRunResult | null>(
    null
  );

  const buildDraftRule = (): WorkflowRule => {
    const now = new Date().toISOString();
    return {
      id: initialWorkflow?.id || makeId('wf'),
      companyId,
      name: name.trim() || 'Untitled Workflow',
      description: description.trim(),
      enabled,
      trigger,
      conditionLogic,
      conditions,
      actions,
      ...(initialWorkflow?.templateId
        ? { templateId: initialWorkflow.templateId }
        : {}),
      createdBy: initialWorkflow?.createdBy || currentUserUid,
      createdByName: initialWorkflow?.createdByName || currentUserName,
      createdAt: initialWorkflow?.createdAt || now,
      updatedAt: now,
    };
  };

  const handleAddCondition = () => {
    const defaultField: WorkflowConditionField = 'priority';
    setConditions((prev) => [
      ...prev,
      {
        id: makeId('cond'),
        field: defaultField,
        operator: defaultOperatorForField(defaultField),
        value: defaultValueForField(defaultField, teamMembers),
      },
    ]);
  };

  const handleUpdateCondition = (
    id: string,
    patch: Partial<WorkflowCondition>
  ) => {
    setConditions((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const nextField = patch.field ?? c.field;
        if (patch.field && patch.field !== c.field) {
          return {
            ...c,
            field: nextField,
            operator: defaultOperatorForField(nextField),
            value: defaultValueForField(nextField, teamMembers),
          };
        }
        return { ...c, ...patch };
      })
    );
  };

  const handleRemoveCondition = (id: string) => {
    setConditions((prev) => prev.filter((c) => c.id !== id));
  };

  const handleAddAction = () => {
    setActions((prev) => [
      ...prev,
      {
        id: makeId('act'),
        type: 'create_follow_up',
        followUpType: 'Call',
        followUpPriority: 'Normal',
        followUpTitle: 'Workflow scheduled outreach',
        dueInDays: 1,
        dueTime: '10:00 AM',
      },
    ]);
  };

  const handleUpdateAction = (
    id: string,
    patch: Partial<WorkflowActionConfig>
  ) => {
    setActions((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        const nextType = patch.type ?? a.type;
        if (patch.type && patch.type !== a.type) {
          return {
            id: a.id,
            type: nextType,
            ...(nextType === 'create_follow_up'
              ? {
                  followUpType: 'Call' as FollowUpType,
                  followUpPriority: 'Normal' as FollowUpPriority,
                  followUpTitle: 'Workflow follow-up task',
                  dueInDays: 1,
                  dueTime: '10:00 AM',
                }
              : {}),
            ...(nextType === 'assign_lead'
              ? { targetRepUid: teamMembers[0]?.uid ?? '' }
              : {}),
            ...(nextType === 'change_priority'
              ? { targetPriority: 'High' as LeadPriority }
              : {}),
            ...(nextType === 'create_note'
              ? { noteText: 'Automated workflow check logged.' }
              : {}),
            ...(nextType === 'create_notification' ||
            nextType === 'escalate_overdue_follow_up'
              ? {
                  notificationTitle: 'Workflow alert',
                  notificationMessage:
                    'Lead matched configured workflow conditions.',
                  notificationScope: 'managers' as NotificationRecipientScope,
                }
              : {}),
            ...(nextType === 'recommend_next_best_action'
              ? { notificationScope: 'assignee' as NotificationRecipientScope }
              : {}),
          };
        }
        return { ...a, ...patch };
      })
    );
  };

  const handleRemoveAction = (id: string) => {
    setActions((prev) => prev.filter((a) => a.id !== id));
  };

  const handleRunTest = () => {
    const selectedLead = leads.find((l) => l.id === testLeadId) ?? leads[0];
    if (!selectedLead) {
      setErrorMsg('Create at least one lead in the CRM to run a dry-run test.');
      return;
    }
    setErrorMsg(null);
    const relatedFollowUp = followUps.find(
      (f) => f.leadId === selectedLead.id && !f.completed
    );
    const res = onDryRun({
      rule: buildDraftRule(),
      lead: selectedLead,
      followUp: relatedFollowUp,
    });
    setDryRunResult(res);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!allowManage) {
      setErrorMsg('Only administrators or sales managers can save workflows.');
      return;
    }
    if (!name.trim()) {
      setErrorMsg('Please provide a workflow name.');
      return;
    }
    if (actions.length === 0) {
      setErrorMsg('Add at least one safe workflow action before saving.');
      return;
    }
    const invalidAssign = actions.find(
      (a) =>
        a.type === 'assign_lead' &&
        (!a.targetRepUid || !teamMembers.some((m) => m.uid === a.targetRepUid))
    );
    if (invalidAssign) {
      setErrorMsg('Select a valid company team member for the Assign Lead action.');
      return;
    }

    setErrorMsg(null);
    onSave(buildDraftRule());
  };

  const selectedTriggerMeta = TRIGGER_META_MAP[trigger];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Automations
        </button>
        <span className="text-xs text-slate-500">
          {allowManage
            ? 'Step-based workflow configuration · Saved per company workspace'
            : 'Read-only preview · Dry-run testing permitted'}
        </span>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Main Step-Based Editor */}
        <div className="xl:col-span-2 space-y-5">
          {/* Step 1: Details */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  01. Workflow Identity &amp; Status
                </h2>
                <p className="text-xs text-slate-500">
                  Name this automation and choose whether it is active upon saving.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!allowManage}
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>{enabled ? 'Enabled on save' : 'Disabled (draft)'}</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="wf-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Workflow Name
                </label>
                <input
                  id="wf-name"
                  type="text"
                  disabled={!allowManage}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. High-Priority Inbound Routing"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="wf-desc"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Description
                </label>
                <input
                  id="wf-desc"
                  type="text"
                  disabled={!allowManage}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe business purpose and team expectations"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          </section>

          {/* Step 2: Trigger */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                02. Trigger Event
              </h2>
              <p className="text-xs text-slate-500">
                Select an observable CRM event or session scan that initiates evaluation.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {WORKFLOW_TRIGGERS.map((item) => {
                const selected = trigger === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!allowManage}
                    onClick={() => setTrigger(item.id)}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      selected
                        ? 'border-blue-600 bg-blue-50/40'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    } disabled:opacity-75`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        {item.label}
                      </span>
                      <span className="text-[11px] font-medium text-slate-500">
                        {item.modeLabel}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">
                      {item.description}
                    </p>
                  </button>
                );
              })}
            </div>

            {selectedTriggerMeta.mode === 'session_scan' && (
              <p className="text-[11px] text-amber-700">
                Note: Session-scan triggers evaluate whenever an authenticated user loads or updates follow-ups in the app. Background execution while offline requires a server scheduler.
              </p>
            )}
          </section>

          {/* Step 3: Conditions */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  03. Conditions (Optional)
                </h2>
                <p className="text-xs text-slate-500">
                  Filter when actions should run using verified lead and follow-up attributes.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {conditions.length > 1 && (
                  <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    {(['AND', 'OR'] as const).map((logic) => (
                      <button
                        key={logic}
                        type="button"
                        disabled={!allowManage}
                        onClick={() => setConditionLogic(logic)}
                        className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                          conditionLogic === logic
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {logic}
                      </button>
                    ))}
                  </div>
                )}
                {allowManage && (
                  <button
                    type="button"
                    onClick={handleAddCondition}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Condition
                  </button>
                )}
              </div>
            </div>

            {conditions.length === 0 ? (
              <p className="py-3 text-xs text-slate-500">
                No conditions added. Workflow will evaluate every matching trigger event across your company scope.
              </p>
            ) : (
              <div className="space-y-3">
                {conditions.map((cond, idx) => {
                  const fieldMeta = CONDITION_FIELD_MAP[cond.field];
                  const needsValue =
                    cond.operator !== 'is_empty' &&
                    cond.operator !== 'is_not_empty' &&
                    cond.operator !== 'is_null';

                  return (
                    <div
                      key={cond.id}
                      className="flex flex-wrap items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50/50 p-3"
                    >
                      {idx > 0 && (
                        <span className="font-mono text-[11px] font-semibold text-blue-700 w-9 shrink-0">
                          {conditionLogic}
                        </span>
                      )}

                      <select
                        aria-label="Condition field"
                        disabled={!allowManage}
                        value={cond.field}
                        onChange={(e) =>
                          handleUpdateCondition(cond.id, {
                            field: e.target.value as WorkflowConditionField,
                          })
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                      >
                        {WORKFLOW_CONDITION_FIELDS.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label="Condition operator"
                        disabled={!allowManage}
                        value={cond.operator}
                        onChange={(e) =>
                          handleUpdateCondition(cond.id, {
                            operator: e.target.value as WorkflowConditionOperator,
                          })
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                      >
                        {fieldMeta.operators.map((op) => (
                          <option key={op.id} value={op.id}>
                            {op.label}
                          </option>
                        ))}
                      </select>

                      {needsValue && fieldMeta.valueType === 'enum' && (
                        <select
                          aria-label="Condition value"
                          disabled={!allowManage}
                          value={cond.value}
                          onChange={(e) =>
                            handleUpdateCondition(cond.id, {
                              value: e.target.value,
                            })
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                        >
                          {fieldMeta.options?.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      )}

                      {needsValue && fieldMeta.valueType === 'rep' && (
                        <select
                          aria-label="Condition representative"
                          disabled={!allowManage}
                          value={cond.value}
                          onChange={(e) =>
                            handleUpdateCondition(cond.id, {
                              value: e.target.value,
                            })
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                        >
                          {teamMembers.map((m) => (
                            <option key={m.uid} value={m.uid}>
                              {m.fullName}
                            </option>
                          ))}
                        </select>
                      )}

                      {needsValue &&
                        (fieldMeta.valueType === 'text' ||
                          fieldMeta.valueType === 'number') && (
                          <input
                            aria-label="Condition value input"
                            type={fieldMeta.valueType === 'number' ? 'number' : 'text'}
                            disabled={!allowManage}
                            value={cond.value}
                            onChange={(e) =>
                              handleUpdateCondition(cond.id, {
                                value: e.target.value,
                              })
                            }
                            placeholder={fieldMeta.placeholder}
                            className="w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                          />
                        )}

                      {allowManage && (
                        <button
                          type="button"
                          onClick={() => handleRemoveCondition(cond.id)}
                          aria-label="Remove condition"
                          className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Step 4: Actions */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  04. Automated Actions
                </h2>
                <p className="text-xs text-slate-500">
                  Safe internal CRM actions only. External Email/SMS/WhatsApp sending is disabled.
                </p>
              </div>
              {allowManage && (
                <button
                  type="button"
                  onClick={handleAddAction}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Action
                </button>
              )}
            </div>

            <div className="space-y-4">
              {actions.map((action, idx) => {
                const actionMeta = WORKFLOW_ACTION_MAP[action.type];
                return (
                  <div
                    key={action.id}
                    className="rounded-lg border border-slate-200 bg-slate-50/40 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono text-xs font-semibold text-slate-500">
                          Action {idx + 1}
                        </span>
                        <select
                          aria-label={`Action ${idx + 1} type`}
                          disabled={!allowManage}
                          value={action.type}
                          onChange={(e) =>
                            handleUpdateAction(action.id, {
                              type: e.target.value as WorkflowActionType,
                            })
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-blue-500 focus:outline-none"
                        >
                          {WORKFLOW_ACTIONS.map((opt) => (
                            <option
                              key={opt.id}
                              value={opt.id}
                              disabled={opt.requiresManagerRole && !allowAssignAction}
                            >
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      {allowManage && actions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveAction(action.id)}
                          aria-label={`Remove action ${idx + 1}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-500">{actionMeta.description}</p>

                    {action.type === 'create_follow_up' && (
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Type
                          </label>
                          <select
                            disabled={!allowManage}
                            value={action.followUpType ?? 'Call'}
                            onChange={(e) =>
                              handleUpdateAction(action.id, {
                                followUpType: e.target.value as FollowUpType,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          >
                            <option value="Call">Call</option>
                            <option value="Demo">Demo</option>
                            <option value="Proposal">Proposal</option>
                            <option value="Email">Email</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Priority
                          </label>
                          <select
                            disabled={!allowManage}
                            value={action.followUpPriority ?? 'Normal'}
                            onChange={(e) =>
                              handleUpdateAction(action.id, {
                                followUpPriority: e.target.value as FollowUpPriority,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          >
                            <option value="High">High</option>
                            <option value="Normal">Normal</option>
                            <option value="Low">Low</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Due Offset (Days)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={60}
                            disabled={!allowManage}
                            value={action.dueInDays ?? 1}
                            onChange={(e) =>
                              handleUpdateAction(action.id, {
                                dueInDays: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Due Time
                          </label>
                          <input
                            type="text"
                            disabled={!allowManage}
                            value={action.dueTime ?? '10:00 AM'}
                            onChange={(e) =>
                              handleUpdateAction(action.id, {
                                dueTime: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Task Title
                          </label>
                          <input
                            type="text"
                            disabled={!allowManage}
                            value={action.followUpTitle ?? ''}
                            onChange={(e) =>
                              handleUpdateAction(action.id, {
                                followUpTitle: e.target.value,
                              })
                            }
                            placeholder="Follow-up call with prospect"
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          />
                        </div>
                      </div>
                    )}

                    {action.type === 'assign_lead' && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Target Sales Representative
                        </label>
                        <select
                          disabled={!allowManage}
                          value={action.targetRepUid ?? ''}
                          onChange={(e) =>
                            handleUpdateAction(action.id, {
                              targetRepUid: e.target.value,
                            })
                          }
                          className="w-full sm:w-72 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                        >
                          <option value="">Select team member...</option>
                          {teamMembers.map((m) => (
                            <option key={m.uid} value={m.uid}>
                              {m.fullName} ({m.role})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {action.type === 'change_priority' && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          New Lead Priority
                        </label>
                        <select
                          disabled={!allowManage}
                          value={action.targetPriority ?? 'High'}
                          onChange={(e) =>
                            handleUpdateAction(action.id, {
                              targetPriority: e.target.value as LeadPriority,
                            })
                          }
                          className="w-full sm:w-52 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                        >
                          <option value="High">High</option>
                          <option value="Normal">Normal</option>
                          <option value="Low">Low</option>
                        </select>
                      </div>
                    )}

                    {action.type === 'create_note' && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Internal Note Content
                        </label>
                        <input
                          type="text"
                          disabled={!allowManage}
                          value={action.noteText ?? ''}
                          onChange={(e) =>
                            handleUpdateAction(action.id, {
                              noteText: e.target.value,
                            })
                          }
                          placeholder="Internal workflow audit note..."
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                        />
                      </div>
                    )}

                    {(action.type === 'create_notification' ||
                      action.type === 'escalate_overdue_follow_up' ||
                      action.type === 'recommend_next_best_action') && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Recipient Scope
                          </label>
                          <select
                            disabled={!allowManage}
                            value={action.notificationScope ?? 'managers'}
                            onChange={(e) =>
                              handleUpdateAction(action.id, {
                                notificationScope: e.target
                                  .value as NotificationRecipientScope,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          >
                            <option value="managers">Managers &amp; Admins</option>
                            <option value="assignee">Assigned Representative</option>
                            <option value="all">All Company Members</option>
                          </select>
                        </div>
                        {action.type !== 'recommend_next_best_action' && (
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Notification Title
                            </label>
                            <input
                              type="text"
                              disabled={!allowManage}
                              value={action.notificationTitle ?? ''}
                              onChange={(e) =>
                                handleUpdateAction(action.id, {
                                  notificationTitle: e.target.value,
                                })
                              }
                              placeholder="Action required on lead"
                              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                        )}
                        {action.type !== 'recommend_next_best_action' && (
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Notification Detail
                            </label>
                            <input
                              type="text"
                              disabled={!allowManage}
                              value={action.notificationMessage ?? ''}
                              onChange={(e) =>
                                handleUpdateAction(action.id, {
                                  notificationMessage: e.target.value,
                                })
                              }
                              placeholder="Context shown inside the Topbar notification center"
                              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Form Footer */}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            {allowManage && (
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 transition-colors"
              >
                <Save className="h-3.5 w-3.5" />
                Save Workflow
              </button>
            )}
          </div>
        </div>

        {/* Step 5: Dry-Run Test Simulator */}
        <aside className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 sticky top-20">
            <div className="border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-blue-600" />
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Dry-Run Test Simulator
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Evaluate conditions and permission checks against a real lead without executing writes.
              </p>
            </div>

            <div>
              <label
                htmlFor="dry-run-lead"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Select Sample Lead
              </label>
              <select
                id="dry-run-lead"
                value={testLeadId}
                onChange={(e) => setTestLeadId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                {leads.length === 0 ? (
                  <option value="">No leads available in workspace</option>
                ) : (
                  leads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.fullName} ({l.status} · {l.priority})
                    </option>
                  ))
                )}
              </select>
            </div>

            <button
              type="button"
              onClick={handleRunTest}
              disabled={leads.length === 0}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Run Dry Test
            </button>

            {dryRunResult && (
              <div className="space-y-3 border-t border-slate-100 pt-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">Test Outcome</span>
                  <span
                    className={`font-semibold ${
                      dryRunResult.overallStatus === 'would_execute'
                        ? 'text-emerald-700'
                        : dryRunResult.overallStatus === 'conditions_not_met'
                          ? 'text-amber-700'
                          : 'text-rose-700'
                    }`}
                  >
                    {dryRunResult.overallStatus === 'would_execute'
                      ? 'Would Execute'
                      : dryRunResult.overallStatus === 'conditions_not_met'
                        ? 'Conditions Not Met'
                        : dryRunResult.overallStatus === 'permission_blocked'
                          ? 'Permission Blocked'
                          : 'No Actions'}
                  </span>
                </div>

                {dryRunResult.conditionResults.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-600">
                      Condition Checks ({conditionLogic})
                    </p>
                    {dryRunResult.conditionResults.map((c) => (
                      <div
                        key={c.conditionId}
                        className="flex items-start gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2"
                      >
                        {c.passed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 mt-0.5" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600 mt-0.5" />
                        )}
                        <span className="text-[11px] text-slate-700 leading-snug">
                          {c.explanation}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold text-slate-600">
                    Action Simulation
                  </p>
                  {dryRunResult.actionPreviews.map((ap) => (
                    <div
                      key={ap.actionId}
                      className="flex items-start gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2"
                    >
                      {ap.permissionAllowed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-blue-600 mt-0.5" />
                      ) : (
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-600 mt-0.5" />
                      )}
                      <span className="text-[11px] text-slate-700 leading-snug">
                        {ap.previewSummary}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      </form>
    </div>
  );
}
