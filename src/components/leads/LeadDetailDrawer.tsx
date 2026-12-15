import {
  AlertTriangle,
  Building2,
  Calendar,
  CalendarPlus,
  Check,
  Copy,
  Edit3,
  Mail,
  MessageSquarePlus,
  Package,
  Phone,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  canAssignLead,
  canDeleteLead,
  canEditLead,
} from '../../services/permissions';
import {
  type ActivityEvent,
  type ActivityType,
  type FollowUpPriority,
  type FollowUpType,
  type Lead,
  type LeadStatus,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from '../../types/crm';
import { type LeadIntelligence, type RecommendedActionType } from '../../types/intelligence';
import {
  type LeadConversionPrediction,
  type LeadRiskPrediction,
} from '../../types/predictive';
import { type ExternalLeadProvenance } from '../../types/integrations';
import {
  type ControlledExtensionModule,
  type ExtensionSdkContext,
  type ResolvedCatalogExtension,
} from '../../types/marketplace';
import {
  FOLLOW_UP_HEALTH_META,
  formatCurrency,
  formatShortDate,
  LEAD_STATUS_META,
  LEAD_TEMPERATURE_META,
  PIPELINE_STAGES,
  RECOMMENDATION_PRIORITY_META,
} from '../../utils/formatters';
import { ExtensionSlotHost } from '../marketplace/ExtensionSlotHost';
import { Avatar } from '../ui/Avatar';

export type DrawerActionIntent = Exclude<
  RecommendedActionType,
  'edit_lead' | 'open_details'
> | null;

interface LeadDetailDrawerProps {
  lead: Lead | null;
  intelligence: LeadIntelligence | null;
  conversionPrediction?: LeadConversionPrediction | null;
  riskPrediction?: LeadRiskPrediction | null;
  provenance?: ExternalLeadProvenance | null;
  activities: ActivityEvent[];
  teamMembers: TeamMember[];
  currentUserUid: string;
  currentUserRole: UserRole;
  currency: WorkspaceSettings['currency'];
  initialActionIntent?: DrawerActionIntent;
  onClose: () => void;
  onEdit: (lead: Lead) => void;
  onDelete: (leadId: string) => void;
  onStatusChange: (lead: Lead, status: LeadStatus) => void;
  onAssignChange: (lead: Lead, assigneeUid: string) => void;
  onRecordActivity: (
    lead: Lead,
    type: Extract<ActivityType, 'call' | 'meeting' | 'note'>,
    summary: string
  ) => Promise<void>;
  onCreateFollowUp: (params: {
    lead: Lead;
    assignedTo: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    title: string;
    dueDate: string;
    dueTime: string;
  }) => Promise<void>;
  leadExtensionItems?: Array<{
    entry: ResolvedCatalogExtension;
    module: ControlledExtensionModule | null;
  }>;
  buildExtensionSdkContext?: (
    entry: ResolvedCatalogExtension
  ) => ExtensionSdkContext | null;
  onReportExtensionError?: (extensionId: string, message: string) => void;
}

const ACTIVITY_LABELS: Record<ActivityType, string> = {
  call: 'Call',
  meeting: 'Meeting',
  note: 'Note',
  status_change: 'Stage Change',
  follow_up: 'Follow-up',
};

export function LeadDetailDrawer({
  lead,
  intelligence,
  conversionPrediction = null,
  riskPrediction = null,
  provenance = null,
  activities,
  teamMembers,
  currentUserUid,
  currentUserRole,
  currency,
  initialActionIntent = null,
  onClose,
  onEdit,
  onDelete,
  onStatusChange,
  onAssignChange,
  onRecordActivity,
  onCreateFollowUp,
  leadExtensionItems = [],
  buildExtensionSdkContext,
  onReportExtensionError,
}: LeadDetailDrawerProps) {
  const [copiedField, setCopiedField] = useState<'email' | 'phone' | null>(null);
  const [activityType, setActivityType] =
    useState<Extract<ActivityType, 'call' | 'meeting' | 'note'>>('call');
  const [summary, setSummary] = useState('');
  const [submittingActivity, setSubmittingActivity] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [followUpFormOpen, setFollowUpFormOpen] = useState(false);
  const [followUpTitle, setFollowUpTitle] = useState('');
  const [followUpType, setFollowUpType] = useState<FollowUpType>('Call');
  const [followUpPriority, setFollowUpPriority] = useState<FollowUpPriority>('High');
  const [followUpDate, setFollowUpDate] = useState(
    () => new Date(Date.now() + 86400000).toISOString().split('T')[0]
  );
  const [followUpTime, setFollowUpTime] = useState('10:30 AM');
  const [submittingFollowUp, setSubmittingFollowUp] = useState(false);

  const summaryInputRef = useRef<HTMLTextAreaElement>(null);
  const followUpTitleInputRef = useRef<HTMLInputElement>(null);
  const assignSelectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    setConfirmDelete(false);
    setSummary('');
    setFollowUpTitle('');
    setFollowUpFormOpen(false);
  }, [lead?.id]);

  useEffect(() => {
    if (!lead || !initialActionIntent) return;
    if (initialActionIntent === 'log_call') {
      setActivityType('call');
      setFollowUpFormOpen(false);
      requestAnimationFrame(() => summaryInputRef.current?.focus());
    } else if (initialActionIntent === 'log_meeting') {
      setActivityType('meeting');
      setFollowUpFormOpen(false);
      requestAnimationFrame(() => summaryInputRef.current?.focus());
    } else if (initialActionIntent === 'schedule_follow_up') {
      setFollowUpFormOpen(true);
      requestAnimationFrame(() => followUpTitleInputRef.current?.focus());
    } else if (initialActionIntent === 'assign_rep') {
      requestAnimationFrame(() => assignSelectRef.current?.focus());
    }
  }, [lead, initialActionIntent]);

  useEffect(() => {
    if (!lead) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [lead, onClose]);

  const leadActivities = useMemo(() => {
    if (!lead) return [];
    return activities.filter((a) => a.leadId === lead.id);
  }, [activities, lead]);

  if (!lead) return null;

  const rep = teamMembers.find((m) => m.uid === lead.assignedTo);
  const statusMeta = LEAD_STATUS_META[lead.status];
  const editable = canEditLead(currentUserRole, currentUserUid, lead);
  const assignable = canAssignLead(currentUserRole);
  const deletable = canDeleteLead(currentUserRole);

  const tempMeta = intelligence
    ? LEAD_TEMPERATURE_META[intelligence.temperature]
    : null;
  const healthMeta = intelligence
    ? FOLLOW_UP_HEALTH_META[intelligence.followUpHealth.status]
    : null;
  const nbaMeta = intelligence
    ? RECOMMENDATION_PRIORITY_META[intelligence.nextBestAction.priority]
    : null;

  const canExecuteRecommendedAction = (
    actionType: RecommendedActionType | null
  ): boolean => {
    if (!actionType) return false;
    if (actionType === 'assign_rep') return assignable;
    if (actionType === 'open_details') return false;
    return editable;
  };

  const handleExecuteRecommendedAction = (actionType: RecommendedActionType) => {
    if (actionType === 'log_call') {
      setActivityType('call');
      setFollowUpFormOpen(false);
      summaryInputRef.current?.focus();
    } else if (actionType === 'log_meeting') {
      setActivityType('meeting');
      setFollowUpFormOpen(false);
      summaryInputRef.current?.focus();
    } else if (actionType === 'schedule_follow_up') {
      setFollowUpFormOpen(true);
      requestAnimationFrame(() => followUpTitleInputRef.current?.focus());
    } else if (actionType === 'assign_rep') {
      assignSelectRef.current?.focus();
    } else if (actionType === 'edit_lead') {
      onEdit(lead);
    }
  };

  const handleCopy = async (text: string, field: 'email' | 'phone') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleLogInteraction = async (e: FormEvent) => {
    e.preventDefault();
    if (!summary.trim()) return;
    setSubmittingActivity(true);
    try {
      await onRecordActivity(lead, activityType, summary.trim());
      setSummary('');
    } finally {
      setSubmittingActivity(false);
    }
  };

  const handleScheduleFollowUp = async (e: FormEvent) => {
    e.preventDefault();
    if (!followUpTitle.trim()) return;
    setSubmittingFollowUp(true);
    try {
      await onCreateFollowUp({
        lead,
        assignedTo: lead.assignedTo || currentUserUid,
        type: followUpType,
        priority: followUpPriority,
        title: followUpTitle.trim(),
        dueDate: followUpDate,
        dueTime: followUpTime,
      });
      setFollowUpTitle('');
      setFollowUpFormOpen(false);
    } finally {
      setSubmittingFollowUp(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Lead details for ${lead.fullName}`}
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{lead.accountName || 'Direct Prospect'}</span>
              <span aria-hidden="true">·</span>
              <span>{lead.source}</span>
              <span aria-hidden="true">·</span>
              <span className={lead.priority === 'High' ? 'text-amber-700 font-semibold' : ''}>
                {lead.priority} Priority
              </span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 truncate">
              {lead.fullName}
            </h2>
            <p className="text-xs text-slate-500">
              {lead.roleTitle || 'Contact'}
              {provenance
                ? ` · Synced from ${provenance.providerName} (${provenance.externalResourceLabel})`
                : ''}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {editable && (
              <button
                type="button"
                onClick={() => onEdit(lead)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close lead details"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Summary metrics row */}
          <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div>
              <p className="text-xs text-slate-500">Budget / Value</p>
              <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                {formatCurrency(lead.budget, currency)}
              </p>
            </div>
            <div>
              <label htmlFor="drawer-status" className="block text-xs text-slate-500">
                Pipeline Stage
              </label>
              <select
                id="drawer-status"
                disabled={!editable}
                value={lead.status}
                onChange={(e) => onStatusChange(lead, e.target.value as LeadStatus)}
                className={`mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold focus:border-blue-500 focus:outline-none ${statusMeta.textClass}`}
              >
                {PIPELINE_STAGES.map((stage) => (
                  <option key={stage} value={stage}>
                    {stage}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Lead Intelligence Analysis */}
          {intelligence && tempMeta && healthMeta && nbaMeta && (
            <section aria-label="Lead intelligence analysis" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Lead Intelligence
                </h3>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Rule-based prioritization
                </span>
              </div>

              {/* Score + Temperature + Follow-up Health Strip */}
              <div className="grid grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-white p-4">
                <div>
                  <p className="text-[11px] text-slate-500">Priority Score</p>
                  <div className="mt-1 flex items-baseline gap-1">
                    <span className="font-mono text-xl font-bold text-slate-900 tabular-nums">
                      {intelligence.score}
                    </span>
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      / 100
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full ${tempMeta.barClass}`}
                      style={{ width: `${intelligence.score}%` }}
                    />
                  </div>
                </div>

                <div>
                  <p className="text-[11px] text-slate-500">Classification</p>
                  <p className={`mt-1.5 text-xs font-semibold ${tempMeta.textClass}`}>
                    {intelligence.temperature}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {intelligence.isClosed ? `Closed (${lead.status})` : 'Active pipeline'}
                  </p>
                </div>

                <div>
                  <p className="text-[11px] text-slate-500">Follow-up Health</p>
                  <p className={`mt-1.5 text-xs font-semibold ${healthMeta.textClass}`}>
                    {intelligence.followUpHealth.label}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                    {intelligence.followUpHealth.nextDueAt
                      ? formatShortDate(intelligence.followUpHealth.nextDueAt)
                      : 'Not scheduled'}
                  </p>
                </div>
              </div>

              {/* Manager Intervention Alert if applicable */}
              {intelligence.needsManagerIntervention && (
                <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-xs text-rose-900">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
                  <div>
                    <p className="font-semibold">Manager Intervention Recommended</p>
                    <p className="mt-0.5 text-rose-800 leading-relaxed">
                      {intelligence.interventionReasons.join(' · ')}
                    </p>
                  </div>
                </div>
              )}

              {/* Next Best Action */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-500">
                    Next Best Action
                  </span>
                  <span className={`text-[11px] font-semibold ${nbaMeta.textClass}`}>
                    {intelligence.nextBestAction.priority === 'None'
                      ? 'Closed Stage'
                      : `${intelligence.nextBestAction.priority} Priority`}
                  </span>
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  {intelligence.nextBestAction.action}
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {intelligence.nextBestAction.reason}
                </p>

                {canExecuteRecommendedAction(intelligence.nextBestAction.actionType) &&
                  intelligence.nextBestAction.actionLabel && (
                    <div className="pt-1 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          handleExecuteRecommendedAction(
                            intelligence.nextBestAction.actionType!
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 transition-colors"
                      >
                        {intelligence.nextBestAction.actionLabel}
                      </button>
                      {editable &&
                        !intelligence.isClosed &&
                        intelligence.nextBestAction.actionType !== 'schedule_follow_up' && (
                          <button
                            type="button"
                            onClick={() => {
                              setFollowUpFormOpen((prev) => !prev);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
                          >
                            <CalendarPlus className="h-3.5 w-3.5 text-slate-400" />
                            Schedule Follow-up
                          </button>
                        )}
                    </div>
                  )}
              </div>

              {/* Inline Schedule Follow-up Form (uses existing scheduleFollowUp service) */}
              {followUpFormOpen && editable && !intelligence.isClosed && (
                <form
                  onSubmit={handleScheduleFollowUp}
                  className="rounded-xl border border-blue-200 bg-blue-50/30 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Schedule Next Follow-up
                    </span>
                    <button
                      type="button"
                      onClick={() => setFollowUpFormOpen(false)}
                      className="text-xs text-slate-500 hover:text-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                  <input
                    ref={followUpTitleInputRef}
                    type="text"
                    value={followUpTitle}
                    onChange={(e) => setFollowUpTitle(e.target.value)}
                    placeholder={`Follow-up task for ${lead.fullName}...`}
                    required
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <select
                      aria-label="Follow-up type"
                      value={followUpType}
                      onChange={(e) => setFollowUpType(e.target.value as FollowUpType)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700"
                    >
                      <option value="Call">Call</option>
                      <option value="Demo">Demo</option>
                      <option value="Proposal">Proposal</option>
                      <option value="Email">Email</option>
                    </select>
                    <select
                      aria-label="Follow-up priority"
                      value={followUpPriority}
                      onChange={(e) =>
                        setFollowUpPriority(e.target.value as FollowUpPriority)
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700"
                    >
                      <option value="High">High</option>
                      <option value="Normal">Normal</option>
                      <option value="Low">Low</option>
                    </select>
                    <input
                      type="date"
                      aria-label="Follow-up due date"
                      value={followUpDate}
                      onChange={(e) => setFollowUpDate(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs text-slate-700"
                    />
                    <input
                      type="text"
                      aria-label="Follow-up due time"
                      value={followUpTime}
                      onChange={(e) => setFollowUpTime(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs text-slate-700"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={!followUpTitle.trim() || submittingFollowUp}
                      className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {submittingFollowUp ? 'Saving...' : 'Save Follow-up'}
                    </button>
                  </div>
                </form>
              )}

              {/* Explainable Score Factors */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 px-4 py-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    Scoring Explanation
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Total: {intelligence.score} pts
                  </span>
                </div>
                <div className="divide-y divide-slate-100">
                  {intelligence.factors.map((factor) => (
                    <div
                      key={factor.id}
                      className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-slate-800">{factor.label}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500 leading-relaxed">
                          {factor.detail}
                        </p>
                      </div>
                      <span
                        className={`font-mono font-semibold tabular-nums shrink-0 ${
                          factor.points > 0
                            ? 'text-emerald-700'
                            : factor.points < 0
                              ? 'text-rose-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {factor.points > 0 ? `+${factor.points}` : factor.points}
                        {factor.maxPoints > 0 ? `/${factor.maxPoints}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-[11px] text-slate-500 flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-slate-400 mt-0.5" />
                  <span>{intelligence.disclaimer}</span>
                </div>
              </div>
            </section>
          )}

          {/* Predictive Sales Intelligence (Separate from Phase 1 Heuristic Score) */}
          {(conversionPrediction || riskPrediction) && (
            <section
              aria-label="Predictive conversion and risk intelligence"
              className="space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Predictive Conversion &amp; Loss Risk
                </h3>
                <span className="text-[11px] text-slate-500">
                  Separate from heuristic score
                </span>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                {conversionPrediction && (
                  <div className="p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        Conversion Likelihood
                      </span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {conversionPrediction.predictedProbabilityPercent !== null
                          ? `${conversionPrediction.predictedProbabilityPercent}% · ${conversionPrediction.category}`
                          : 'Insufficient Historical Data'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      Data Support: <strong className="text-slate-700">{conversionPrediction.confidenceLabel}</strong> · Period:{' '}
                      {conversionPrediction.dataPeriodUsed}
                    </p>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      {conversionPrediction.confidenceRationale}
                    </p>
                    <ul className="space-y-1 text-[11px] text-slate-600">
                      {conversionPrediction.supportingFactors.map((factor) => (
                        <li key={factor.id}>
                          <span className="font-medium text-slate-800">{factor.label}:</span>{' '}
                          {factor.detail}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {riskPrediction && (
                  <div className="p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        Observed Loss Risk
                      </span>
                      <span
                        className={`font-mono font-bold tabular-nums ${
                          riskPrediction.riskScore >= 75
                            ? 'text-rose-700'
                            : riskPrediction.riskScore >= 50
                              ? 'text-amber-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {riskPrediction.riskScore}/100 · {riskPrediction.riskCategory}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Inactivity: {riskPrediction.inactivityDays}d · Stage Dwell:{' '}
                      {riskPrediction.stageDwellDays}d · Overdue Follow-ups:{' '}
                      {riskPrediction.overdueFollowUpCount}
                    </p>
                    <ul className="space-y-1 text-[11px] text-slate-600">
                      {riskPrediction.supportingFactors.map((factor) => (
                        <li key={factor.id}>
                          <span className="font-medium text-slate-800">{factor.label}:</span>{' '}
                          {factor.detail}
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11px] font-medium text-blue-700">
                      Recommended Intervention: {riskPrediction.recommendedIntervention}
                    </p>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Phase 7: Installed Lead Panel Extensions */}
          {buildExtensionSdkContext && leadExtensionItems.length > 0 && (
            <ExtensionSlotHost
              slot="lead_panel"
              items={leadExtensionItems}
              buildSdkContext={buildExtensionSdkContext}
              lead={lead}
              onReportError={onReportExtensionError}
            />
          )}

          {/* Contact & Ownership */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-900">Contact &amp; Ownership</h3>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="flex items-center gap-2.5 min-w-0 text-slate-700">
                  <Mail className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="truncate">{lead.email}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(lead.email, 'email')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 shrink-0"
                >
                  {copiedField === 'email' ? (
                    <>
                      <Check className="h-3.5 w-3.5" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> Copy
                    </>
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="flex items-center gap-2.5 min-w-0 text-slate-700 font-mono text-xs tabular-nums">
                  <Phone className="h-4 w-4 shrink-0 text-slate-400" />
                  <span>{lead.phone || 'Not provided'}</span>
                </div>
                {lead.phone && (
                  <button
                    type="button"
                    onClick={() => handleCopy(lead.phone, 'phone')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 shrink-0"
                  >
                    {copiedField === 'phone' ? (
                      <>
                        <Check className="h-3.5 w-3.5" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" /> Copy
                      </>
                    )}
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex items-center gap-2.5 text-slate-700">
                  <Package className="h-4 w-4 shrink-0 text-slate-400" />
                  <span>{lead.interestedProduct || 'General Inquiry'}</span>
                </div>
                <span className="text-slate-500">
                  Created {formatShortDate(lead.createdAt)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex items-center gap-2.5 text-slate-700">
                  <Building2 className="h-4 w-4 shrink-0 text-slate-400" />
                  <span>Last touch: {formatShortDate(lead.lastContactAt)}</span>
                </div>
                <span className="flex items-center gap-1 text-slate-500">
                  <Calendar className="h-3.5 w-3.5" />
                  Next: {formatShortDate(intelligence?.followUpHealth.nextDueAt ?? lead.nextFollowUpAt)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="flex items-center gap-2.5">
                  {rep && (
                    <Avatar
                      src={rep.avatarUrl}
                      name={rep.fullName}
                      initials={rep.initials}
                      size="xs"
                    />
                  )}
                  <span className="text-xs font-medium text-slate-800">
                    {rep?.fullName ?? 'Unassigned'}
                  </span>
                </div>
                {assignable && (
                  <select
                    ref={assignSelectRef}
                    aria-label="Reassign lead owner"
                    value={lead.assignedTo}
                    onChange={(e) => onAssignChange(lead, e.target.value)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="" disabled>
                      Unassigned
                    </option>
                    {teamMembers.map((m) => (
                      <option key={m.uid} value={m.uid}>
                        {m.fullName}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
          </div>

          {/* Qualification notes */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-900">Qualification Notes</h3>
            <p className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 text-sm text-slate-700 leading-relaxed">
              {lead.notes || 'No qualification notes recorded yet.'}
            </p>
          </div>

          {/* Activity Log */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-900">
              Activity &amp; Interactions ({leadActivities.length})
            </h3>

            {editable && (
              <form
                onSubmit={handleLogInteraction}
                className="space-y-2.5 rounded-xl border border-slate-200 p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">
                    Record customer interaction
                  </span>
                  <select
                    value={activityType}
                    onChange={(e) =>
                      setActivityType(
                        e.target.value as Extract<ActivityType, 'call' | 'meeting' | 'note'>
                      )
                    }
                    aria-label="Activity type"
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="call">Call</option>
                    <option value="meeting">Meeting</option>
                    <option value="note">Note</option>
                  </select>
                </div>
                <textarea
                  ref={summaryInputRef}
                  rows={2}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="Summarize call outcome, meeting notes, or next step..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!summary.trim() || submittingActivity}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 transition-colors"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    {submittingActivity ? 'Saving...' : 'Save Activity'}
                  </button>
                </div>
              </form>
            )}

            {leadActivities.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                No activities logged for this lead in Firestore yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {leadActivities.map((item) => (
                  <div key={item.id} className="px-4 py-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        {ACTIVITY_LABELS[item.type]} · {item.createdByName}
                      </span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {formatShortDate(item.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      {item.summary}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer danger zone */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          {deletable ? (
            !confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 hover:text-rose-700"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Lead
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-xs text-rose-700 font-medium">Confirm delete?</span>
                <button
                  type="button"
                  onClick={() => {
                    onDelete(lead.id);
                    onClose();
                  }}
                  className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            )
          ) : (
            <span className="text-[11px] text-slate-400">
              Manager permission required to delete leads
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
