import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Edit3,
  FlaskConical,
  Info,
  Play,
  Plus,
  Power,
  Search,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  type FollowUp,
  type Lead,
  type TeamMember,
  type UserRole,
} from '../types/crm';
import {
  type AutomationDashboardMetrics,
  type WorkflowDryRunResult,
  type WorkflowExecutionRecord,
  type WorkflowRule,
  type WorkflowTemplate,
} from '../types/automation';
import { canManageWorkflows } from '../services/permissions';
import {
  TRIGGER_META_MAP,
  WORKFLOW_ACTION_MAP,
  WORKFLOW_TEMPLATES,
} from '../services/workflowCatalog';
import { formatRelativeTime } from '../utils/formatters';
import { WorkflowBuilderView } from '../components/automations/WorkflowBuilderView';

interface AutomationsPageProps {
  companyId: string;
  currentUserUid: string;
  currentUserName: string;
  currentUserRole: UserRole;
  teamMembers: TeamMember[];
  leads: Lead[];
  followUps: FollowUp[];
  workflows: WorkflowRule[];
  executions: WorkflowExecutionRecord[];
  dashboardMetrics: AutomationDashboardMetrics;
  onSaveWorkflow: (rule: WorkflowRule) => void;
  onToggleWorkflow: (workflowId: string, enabled: boolean) => void;
  onDeleteWorkflow: (workflowId: string) => void;
  onDryRunWorkflow: (params: {
    rule: WorkflowRule;
    lead: Lead;
    followUp?: FollowUp;
  }) => WorkflowDryRunResult;
}

type AutomationsTab = 'workflows' | 'templates' | 'history';

export function AutomationsPage({
  companyId,
  currentUserUid,
  currentUserName,
  currentUserRole,
  teamMembers,
  leads,
  followUps,
  workflows,
  executions,
  dashboardMetrics,
  onSaveWorkflow,
  onToggleWorkflow,
  onDeleteWorkflow,
  onDryRunWorkflow,
}: AutomationsPageProps) {
  const [activeTab, setActiveTab] = useState<AutomationsTab>('workflows');
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<WorkflowRule | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [actionError, setActionError] = useState<string | null>(null);

  const allowManage = canManageWorkflows(currentUserRole);

  const filteredWorkflows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workflows.filter((wf) => {
      if (wf.companyId !== companyId) return false;
      if (statusFilter === 'enabled' && !wf.enabled) return false;
      if (statusFilter === 'disabled' && wf.enabled) return false;
      if (!q) return true;
      return (
        wf.name.toLowerCase().includes(q) ||
        wf.description.toLowerCase().includes(q) ||
        TRIGGER_META_MAP[wf.trigger].label.toLowerCase().includes(q)
      );
    });
  }, [workflows, companyId, statusFilter, searchQuery]);

  const handleOpenNew = () => {
    setActionError(null);
    setEditingRule(null);
    setBuilderOpen(true);
  };

  const handleOpenEdit = (rule: WorkflowRule) => {
    setActionError(null);
    setEditingRule(rule);
    setBuilderOpen(true);
  };

  const handleCustomizeTemplate = (tpl: WorkflowTemplate) => {
    if (!allowManage) {
      setActionError('Only administrators or sales managers can configure workflows.');
      return;
    }
    setActionError(null);
    const now = new Date().toISOString();
    const draft: WorkflowRule = {
      id: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      companyId,
      name: tpl.name,
      description: tpl.summary,
      enabled: false, // Never auto-activate templates without explicit user approval
      trigger: tpl.trigger,
      conditionLogic: tpl.conditionLogic,
      conditions: tpl.conditions.map((c, idx) => ({
        ...c,
        id: `tpl_cond_${idx}_${Date.now()}`,
      })),
      actions: tpl.actions.map((a, idx) => ({
        ...a,
        id: `tpl_act_${idx}_${Date.now()}`,
      })),
      templateId: tpl.id,
      createdBy: currentUserUid,
      createdByName: currentUserName,
      createdAt: now,
      updatedAt: now,
    };
    setEditingRule(draft);
    setBuilderOpen(true);
  };

  if (builderOpen) {
    return (
      <WorkflowBuilderView
        companyId={companyId}
        currentUserUid={currentUserUid}
        currentUserName={currentUserName}
        currentUserRole={currentUserRole}
        teamMembers={teamMembers}
        leads={leads}
        followUps={followUps}
        initialWorkflow={editingRule}
        onSave={(rule) => {
          try {
            onSaveWorkflow(rule);
            setBuilderOpen(false);
            setEditingRule(null);
            setActiveTab('workflows');
          } catch (err) {
            setActionError(
              err instanceof Error ? err.message : 'Unable to save workflow.'
            );
          }
        }}
        onCancel={() => {
          setBuilderOpen(false);
          setEditingRule(null);
        }}
        onDryRun={onDryRunWorkflow}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-slate-600">
          Rule-based CRM workflow orchestration scoped to your company workspace.
        </p>
        {allowManage ? (
          <button
            type="button"
            onClick={handleOpenNew}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Create Workflow
          </button>
        ) : (
          <span className="text-xs font-medium text-slate-500">
            View-only access · Manager or Admin role required to configure workflows
          </span>
        )}
      </div>

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
        >
          {actionError}
        </div>
      )}

      {/* Architectural Scope & Persistence Disclosure */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-5 py-3.5 text-xs text-slate-600">
        <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-slate-800">
            Execution &amp; Persistence Scope:
          </strong>{' '}
          Triggered CRM mutations (follow-up tasks, lead assignments, priority updates, and internal notes) persist directly to Cloud Firestore. Workflow rule definitions and execution logs are stored locally per company in this browser session because adding dedicated Firestore automation collections or backend Cloud Functions is outside the current rules/schema boundary. External emails, SMS, and WhatsApp messages are not sent automatically.
        </p>
      </div>

      {/* Automation Dashboard KPIs */}
      <section
        aria-label="Automation dashboard metrics"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4"
      >
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Configured Workflows</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {dashboardMetrics.totalWorkflows}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Active Workflows</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-emerald-700 tabular-nums">
            {dashboardMetrics.activeWorkflows}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Disabled Workflows</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-slate-700 tabular-nums">
            {dashboardMetrics.disabledWorkflows}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Successful Runs</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {dashboardMetrics.successfulExecutions}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Failed / Blocked</p>
          <p
            className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
              dashboardMetrics.failedExecutions + dashboardMetrics.blockedExecutions > 0
                ? 'text-rose-700'
                : 'text-slate-900'
            }`}
          >
            {dashboardMetrics.failedExecutions + dashboardMetrics.blockedExecutions}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Needs Attention</p>
          <p
            className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
              dashboardMetrics.workflowsRequiringAttention.length > 0
                ? 'text-amber-700'
                : 'text-slate-900'
            }`}
          >
            {dashboardMetrics.workflowsRequiringAttention.length}
          </p>
        </div>
      </section>

      {/* Workflows Requiring Attention */}
      {dashboardMetrics.workflowsRequiringAttention.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-800">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>Workflows Requiring Attention</span>
          </div>
          <div className="divide-y divide-amber-200/70">
            {dashboardMetrics.workflowsRequiringAttention.map(({ workflow, reason }) => (
              <div
                key={workflow.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-900">{workflow.name}</span>
                  <span className="text-slate-600"> — {reason}</span>
                </div>
                {allowManage && (
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(workflow)}
                    className="font-medium text-blue-700 hover:underline whitespace-nowrap"
                  >
                    Inspect &amp; Fix
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
          {(
            [
              { id: 'workflows', label: `Workflows (${workflows.length})` },
              { id: 'templates', label: `Templates (${WORKFLOW_TEMPLATES.length})` },
              { id: 'history', label: `Execution History (${executions.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'workflows' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter workflows..."
                aria-label="Filter workflows"
                className="h-8 rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <select
              aria-label="Filter by workflow status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | 'enabled' | 'disabled')
              }
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="all">All Statuses</option>
              <option value="enabled">Active Only</option>
              <option value="disabled">Disabled Only</option>
            </select>
          </div>
        )}
      </div>

      {/* Tab 1: Workflows List */}
      {activeTab === 'workflows' && (
        <section className="space-y-4">
          {filteredWorkflows.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
              <p className="text-sm font-semibold text-slate-900">
                {workflows.length === 0
                  ? 'No workflows configured yet'
                  : 'No workflows match your current filter'}
              </p>
              <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
                {workflows.length === 0
                  ? 'Start from an editable workflow template or build a custom automation rule with triggers, conditions, and dry-run testing.'
                  : 'Clear your search query or switch the status filter.'}
              </p>
              {workflows.length === 0 && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveTab('templates')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Browse Templates
                  </button>
                  {allowManage && (
                    <button
                      type="button"
                      onClick={handleOpenNew}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      <Plus className="h-4 w-4" />
                      Create Workflow
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden divide-y divide-slate-100">
              {filteredWorkflows.map((wf) => {
                const triggerMeta = TRIGGER_META_MAP[wf.trigger];
                const wfRuns = executions.filter((e) => e.workflowId === wf.id);
                return (
                  <div
                    key={wf.id}
                    className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/60 transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">
                          {wf.name}
                        </h3>
                        <span
                          className={`text-xs font-semibold ${
                            wf.enabled ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                        >
                          · {wf.enabled ? 'Active' : 'Disabled'}
                        </span>
                      </div>

                      {wf.description && (
                        <p className="text-xs text-slate-600">{wf.description}</p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                        <span>
                          Trigger:{' '}
                          <strong className="font-medium text-slate-700">
                            {triggerMeta.label}
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {wf.conditions.length} condition
                          {wf.conditions.length === 1 ? '' : 's'}
                          {wf.conditions.length > 1 ? ` (${wf.conditionLogic})` : ''}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Actions:{' '}
                          {wf.actions
                            .map((a) => WORKFLOW_ACTION_MAP[a.type].label)
                            .join(', ')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {wfRuns.length} run{wfRuns.length === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(wf)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        {allowManage ? (
                          <>
                            <Edit3 className="h-3.5 w-3.5" />
                            Edit &amp; Test
                          </>
                        ) : (
                          <>
                            <FlaskConical className="h-3.5 w-3.5" />
                            Inspect &amp; Test
                          </>
                        )}
                      </button>

                      {allowManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              try {
                                onToggleWorkflow(wf.id, !wf.enabled);
                              } catch (err) {
                                setActionError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to update workflow.'
                                );
                              }
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                              wf.enabled
                                ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            }`}
                          >
                            <Power className="h-3.5 w-3.5" />
                            {wf.enabled ? 'Disable' : 'Enable'}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              try {
                                onDeleteWorkflow(wf.id);
                              } catch (err) {
                                setActionError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to delete workflow.'
                                );
                              }
                            }}
                            aria-label={`Delete workflow ${wf.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Tab 2: Reusable Workflow Templates */}
      {activeTab === 'templates' && (
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {WORKFLOW_TEMPLATES.map((tpl) => {
            const triggerMeta = TRIGGER_META_MAP[tpl.trigger];
            return (
              <article
                key={tpl.id}
                className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span>{tpl.category}</span>
                    <span className="font-medium text-slate-700">
                      {triggerMeta.label}
                    </span>
                  </div>
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    {tpl.name}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {tpl.summary}
                  </p>
                  <div className="pt-1 text-[11px] text-slate-500 space-y-1">
                    <p>
                      <span className="font-semibold text-slate-700">Conditions:</span>{' '}
                      {tpl.conditions.map((c) => `${c.field} ${c.operator} ${c.value}`).join(', ')}
                    </p>
                    <p>
                      <span className="font-semibold text-slate-700">Actions:</span>{' '}
                      {tpl.actions.map((a) => WORKFLOW_ACTION_MAP[a.type].label).join(' → ')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                  <span className="text-[11px] text-slate-400">
                    Opens in builder as disabled draft
                  </span>
                  {allowManage ? (
                    <button
                      type="button"
                      onClick={() => handleCustomizeTemplate(tpl)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Customize Template
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-400">Manager only</span>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Tab 3: Execution History */}
      {activeTab === 'history' && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Recent Automation Activity
            </h2>
            <p className="text-xs text-slate-500">
              Actual workflow runs recorded in your company workspace
            </p>
          </div>

          {executions.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500">
              No workflow executions recorded yet. Enable a workflow and trigger a matching lead or follow-up event to view execution logs here.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {executions.map((exec) => {
                const statusColor =
                  exec.status === 'success'
                    ? 'text-emerald-700'
                    : exec.status === 'partial'
                      ? 'text-amber-700'
                      : 'text-rose-700';

                return (
                  <div
                    key={exec.id}
                    className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {exec.status === 'success' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : exec.status === 'partial' ? (
                          <Play className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                        )}
                        <span className="font-semibold text-slate-900">
                          {exec.workflowName}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-600">
                          Lead: {exec.leadName}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-semibold uppercase text-[11px] ${statusColor}`}>
                          {exec.status}
                        </span>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">
                        {exec.summary}
                      </p>

                      {exec.errorMessage && (
                        <p className="text-[11px] text-rose-700">
                          Error: {exec.errorMessage}
                        </p>
                      )}
                    </div>

                    <div className="text-left sm:text-right shrink-0">
                      <p className="font-mono text-[11px] text-slate-500">
                        {formatRelativeTime(exec.executedAt)}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {TRIGGER_META_MAP[exec.trigger]?.label ?? exec.trigger}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
