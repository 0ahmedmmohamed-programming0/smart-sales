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
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  canAssignLead,
  canDeleteLead,
  canEditLead,
} from '../../services/permissions';
import type {
  ActivityEvent,
  ActivityType,
  FollowUpPriority,
  FollowUpType,
  Lead,
  LeadStatus,
  TeamMember,
  UserRole,
  WorkspaceSettings,
} from '../../types/crm';
import type { LeadIntelligence, RecommendedActionType } from '../../types/intelligence';
import type { LeadConversionPrediction, LeadRiskPrediction } from '../../types/predictive';
import type { ExternalLeadProvenance } from '../../types/integrations';
import type {
  ControlledExtensionModule,
  ExtensionSdkContext,
  ResolvedCatalogExtension,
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
import { useI18n } from '../../i18n';
import { formatActivitySummary } from '../../services/activitiesService';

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
  const { t } = useI18n();
  const stageOptions = PIPELINE_STAGES.map((s) => ({ value: s, label: t(('stage.' + s) as any) }));
  const followUpTypeOptions = [
    { value: 'Call', label: t('leadDetail.typeCall') },
    { value: 'Demo', label: t('leadDetail.typeDemo') },
    { value: 'Proposal', label: t('leadDetail.typeProposal') },
    { value: 'Email', label: t('leadDetail.typeEmail') },
  ];
  const followUpPriorityOptions = (['High', 'Normal', 'Low'] as FollowUpPriority[]).map((p) => ({ value: p, label: t(('priority.' + p) as any) }));
  const unassignedLabel = t('leads.unassigned');
  const sourceLabel = (src: string) => t(('source.' + src) as never);
  const ACTION_LABEL_KEY: Record<string, string> = {
    'Assign Rep': 'leadDetail.nba.assignRep',
    'Log Call': 'leadDetail.nba.logCall',
    'Schedule Follow-up': 'leadDetail.nba.scheduleFollowUp',
    'Log Meeting': 'leadDetail.nba.logMeeting',
    'Edit Lead': 'leadDetail.nba.editLead',
    'Inspect Lead': 'leadDetail.nba.inspectLead',
  };
  const actionLabelOf = (label: string | null) =>
    label ? (ACTION_LABEL_KEY[label] ? t(ACTION_LABEL_KEY[label] as never) : label) : label;
  const ACT_TEXT: Record<string, string> = {
    'No active sales action required': 'act.noAction',
    'Assign a sales representative': 'act.assignRep',
    'Follow up immediately': 'act.followUpNow',
    'Call lead for initial discovery': 'act.initialCall',
    'Schedule closing meeting or proposal review': 'act.scheduleClosing',
    'Log proposal check-in or stakeholder meeting': 'act.logProposal',
    'Send proposal update or advance closing terms': 'act.sendProposal',
    'Follow up to re-engage prospect': 'act.reengage',
    'Complete budget and qualification notes': 'act.completeBudget',
    'Prepare for scheduled follow-up': 'act.prepareFollowUp',
    'Create a follow-up for demo or proposal': 'act.createFollowUpDemo',
    'Create a follow-up task': 'act.createFollowUpTask',
  };
  const actionTextOf = (x: string) => (ACT_TEXT[x] ? t(ACT_TEXT[x] as never) : x);
  const enumParam = (k: string, v: string) =>
    k === 'status' || k === 'stage'
      ? t(('stage.' + v) as never)
      : k === 'priority'
        ? t(('priority.' + v) as never)
        : k === 'source'
          ? t(('source.' + v) as never)
          : v;
  const withEnums = (params?: Record<string, string | number>) => {
    if (!params) return params;
    const o: Record<string, string | number> = {};
    Object.keys(params).forEach((k) => {
      const val = params[k];
      o[k] = typeof val === 'string' ? enumParam(k, val) : val;
    });
    return o;
  };
  const nbaReasonOf = (n: { reason: string; i18nKey?: string; i18nParams?: Record<string, string | number> }) =>
    n.i18nKey ? t(n.i18nKey as never, withEnums(n.i18nParams)) : n.reason;
  const PRED_MAP: Record<string, string> = {
    'Insufficient Data': 'pred.insufficientData',
    'Insufficient Historical Data': 'pred.insufficientHistory',
    'Low Risk': 'pred.lowRisk',
    'Moderate Risk': 'pred.moderateRisk',
    'High Risk': 'pred.highRisk',
    'Severe Risk': 'pred.severeRisk',
    'Terminal Outcome Reached': 'pred.f.terminal',
    'Insufficient Closed Historical Outcomes': 'pred.f.insufficientClosed',
    'Unvalidated Company Base Rate': 'pred.f.unvalidatedBase',
    'Severe Contact Inactivity': 'pred.f.severeInactivity',
    'Extended Contact Gap': 'pred.f.extendedGap',
    'Repeated Overdue Follow-Ups': 'pred.f.repeatedOverdue',
    'Overdue Follow-Up Task': 'pred.f.overdueTask',
    'Prolonged Stage Dwell Time': 'pred.f.stageDwell',
    'Stalled Late-Stage Negotiation': 'pred.f.stalledNegotiation',
    'Unassigned Ownership': 'pred.f.unassigned',
    'No Scheduled Next Step': 'pred.f.noNextStep',
    'Elevated Historical Source Loss Rate': 'pred.f.sourceLossRate',
    'Consistent Outreach Cadence': 'pred.f.outreachCadence',
    'No sales representative is currently assigned to execute outreach.': 'pred.d.unassigned',
    'Active opportunity has no upcoming follow-up scheduled.': 'pred.d.noNextStep',
  };
  const predText = (value: string) => {
    if (PRED_MAP[value]) return t(PRED_MAP[value] as never);
    let m = /^(\d+) days since last customer interaction\.$/.exec(value);
    if (m) return t('pred.d.daysSinceInteraction' as never, { d: m[1] });
    m = /^Requires >= (\d+) closed outcomes with >= (\d+) Won and >= (\d+) Lost leads \(found (\d+) closed: (\d+) Won, (\d+) Lost\)\.$/.exec(value);
    if (m) return t('pred.d.requiresClosed' as never, { n: m[1], won: m[2], lost: m[3], found: m[4], fw: m[5], fl: m[6] });
    m = /^Observed (\d+) Won out of (\d+) closed leads \((\d+)% raw rate[^)]*\)\.$/.exec(value);
    if (m) return t('pred.d.observedBase' as never, { won: m[1], closed: m[2], rate: m[3] });
    return value;
  };
  const activityOptions: { value: 'call' | 'meeting' | 'note'; label: string }[] = [
    { value: 'call', label: t('leadDetail.actCall') },
    { value: 'meeting', label: t('leadDetail.actMeeting') },
    { value: 'note', label: t('leadDetail.actNote') },
  ];
  const activityLabelOf = (type: string) =>
    ({
      call: t('leadDetail.actCall'),
      meeting: t('leadDetail.actMeeting'),
      note: t('leadDetail.actNote'),
      status_change: t('leadDetail.actStatusChange'),
      follow_up: t('leadDetail.actFollowUp'),
    } as Record<string, string>)[type] ?? type;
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
              <span>{lead.accountName || t('leadDetail.directProspect')}</span>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel(lead.source)}</span>
              <span aria-hidden="true">·</span>
              <span className={lead.priority === 'High' ? 'text-amber-700 font-semibold' : ''}>
                {t('leads.prioritySuffix', { priority: t(('priority.' + lead.priority) as any) })}
              </span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 truncate">
              {lead.fullName}
            </h2>
            <p className="text-xs text-slate-500">
              {lead.roleTitle || t('leadDetail.contact')}
              {provenance
                ? ` · ${t('leadDetail.syncedFrom', { provider: provenance.providerName })} (${provenance.externalResourceLabel})`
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
                {t('leadDetail.edit')}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('leadDetail.closeAria')}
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
              <p className="text-xs text-slate-500">{t('leadDetail.budgetValue')}</p>
              <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                {formatCurrency(lead.budget, currency)}
              </p>
            </div>
            <div>
              <label htmlFor="drawer-status" className="block text-xs text-slate-500">
                {t('leadDetail.pipelineStage')}
              </label>
              <select
                id="drawer-status"
                disabled={!editable}
                value={lead.status}
                onChange={(e) => onStatusChange(lead, e.target.value as LeadStatus)}
                className={`mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold focus:border-blue-500 focus:outline-none ${statusMeta.textClass}`}
              >
                {stageOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Lead Intelligence Analysis */}
          {intelligence && tempMeta && healthMeta && nbaMeta && (
            <section aria-label="Lead intelligence analysis" className="flex flex-col space-y-4">
              <div className="order-1 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  {t('leadDetail.intelligence')}
                </h3>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {t('leadDetail.ruleBased')}
                </span>
              </div>

              {/* Score + Temperature + Follow-up Health Strip */}
              <div className="order-3 grid grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-white p-4">
                <div>
                  <p className="text-[11px] text-slate-500">{t('leadDetail.priorityScore')}</p>
                  <div className="mt-1 flex items-baseline gap-1">
                    <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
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
                  <p className="text-[11px] text-slate-500">{t('leadDetail.classification')}</p>
                  <span className={`mt-1.5 inline-flex items-center rounded-full border border-current px-2 py-0.5 text-[11px] font-bold ${tempMeta.textClass}`}>
                    {intelligence.temperatureI18nKey ? t(intelligence.temperatureI18nKey as never) : intelligence.temperature}
                  </span>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {intelligence.isClosed ? t('leadDetail.closedWith', { status: t(('stage.' + String(lead.status)) as never) }) : t('leadDetail.activePipeline')}
                  </p>
                </div>

                <div>
                  <p className="text-[11px] text-slate-500">{t('leads.thFollowUpHealth')}</p>
                  <p className={`mt-1.5 text-xs font-semibold ${healthMeta.textClass}`}>
                    {intelligence.followUpHealth.i18nKey ? t(intelligence.followUpHealth.i18nKey as never, intelligence.followUpHealth.i18nParams) : intelligence.followUpHealth.label}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                    {intelligence.followUpHealth.nextDueAt
                      ? formatShortDate(intelligence.followUpHealth.nextDueAt)
                      : t('leadDetail.notScheduled')}
                  </p>
                </div>
              </div>

              {/* Manager Intervention Alert if applicable */}
              {intelligence.needsManagerIntervention && (
                <div className="order-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-[11px] text-rose-900">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
                  <div>
                    <p className="font-semibold">{t('leadDetail.intervention')}</p>
                    <p className="mt-0.5 text-rose-800 leading-relaxed">
                      {intelligence.interventionReasonItems && intelligence.interventionReasonItems.length > 0
                        ? intelligence.interventionReasonItems
                            .map((item) => t(item.i18nKey as never, item.i18nParams))
                            .join(' · ')
                        : intelligence.interventionReasons.join(' · ')}
                    </p>
                  </div>
                </div>
              )}

              {/* Next Best Action */}
              <div className="order-2 rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-500">
                    {t('leadDetail.nba')}
                  </span>
                  <span className={`text-[11px] font-semibold ${nbaMeta.textClass}`}>
                    {intelligence.nextBestAction.priority === 'None'
                      ? t('leadDetail.closedStage')
                      : t('leads.prioritySuffix', { priority: t(('priority.' + intelligence.nextBestAction.priority) as any) })}
                  </span>
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  {actionTextOf(intelligence.nextBestAction.action)}
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {nbaReasonOf(intelligence.nextBestAction)}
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
                        {actionLabelOf(intelligence.nextBestAction.actionLabel)}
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
                            {t('leadDetail.scheduleFollowUp')}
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
                      {t('leadDetail.scheduleNext')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFollowUpFormOpen(false)}
                      className="text-xs text-slate-500 hover:text-slate-800"
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                  <input
                    ref={followUpTitleInputRef}
                    type="text"
                    value={followUpTitle}
                    onChange={(e) => setFollowUpTitle(e.target.value)}
                    placeholder={t('leadDetail.followUpTaskPlaceholder', { name: lead.fullName })}
                    required
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <select
                      aria-label={t('leadDetail.followUpTypeAria')}
                      value={followUpType}
                      onChange={(e) => setFollowUpType(e.target.value as FollowUpType)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700"
                    >
                      {followUpTypeOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={t('leadDetail.followUpPriorityAria')}
                      value={followUpPriority}
                      onChange={(e) =>
                        setFollowUpPriority(e.target.value as FollowUpPriority)
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700"
                    >
                      {followUpPriorityOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="date"
                      aria-label={t('leadDetail.dueDateAria')}
                      value={followUpDate}
                      onChange={(e) => setFollowUpDate(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs text-slate-700"
                    />
                    <input
                      type="text"
                      aria-label={t('leadDetail.dueTimeAria')}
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
                      {submittingFollowUp ? t('leadDetail.saving') : t('leadDetail.saveFollowUp')}
                    </button>
                  </div>
                </form>
              )}

              {/* Explainable Score Factors */}
              <div className="order-5 rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="border-b border-slate-100 px-4 py-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    {t('leadDetail.scoringExplanation')}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {t('leadDetail.totalPoints', { n: String(intelligence.score) })}
                  </span>
                </div>
                <div className="divide-y divide-slate-100">
                  {intelligence.factors.map((factor) => (
                    <div
                      key={factor.id}
                      className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-slate-800">
                          {factor.id === 'follow-up'
                            ? t('leadDetail.f.followUp' as never, {
                                label: intelligence.followUpHealth.i18nKey
                                  ? t(intelligence.followUpHealth.i18nKey as never, intelligence.followUpHealth.i18nParams)
                                  : intelligence.followUpHealth.label,
                              })
                            : factor.i18nKey
                              ? t(factor.i18nKey as never, withEnums(factor.i18nParams))
                              : factor.label}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500 leading-relaxed">
                          {factor.id === 'follow-up'
                            ? intelligence.followUpHealth.detailI18nKey
                              ? t(intelligence.followUpHealth.detailI18nKey as never, intelligence.followUpHealth.detailI18nParams)
                              : intelligence.followUpHealth.detail
                            : factor.detailItemsI18n && factor.detailItemsI18n.length > 0
                            ? factor.detailItemsI18n
                                .map((it) => t(it.i18nKey as never, withEnums(it.i18nParams)))
                                .join(' · ')
                            : factor.detailI18nKey
                              ? t(factor.detailI18nKey as never, factor.detailI18nParams)
                              : factor.detail}
                          {factor.detailExtraI18nKey
                            ? ` · ${t(factor.detailExtraI18nKey as never, factor.detailExtraI18nParams)}`
                            : ''}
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
                  <span>{intelligence.disclaimerI18nKey ? t(intelligence.disclaimerI18nKey as never) : intelligence.disclaimer}</span>
                </div>
              </div>
            </section>
          )}

          {/* Predictive Sales Intelligence (Separate from Phase 1 Heuristic Score) */}
          {(conversionPrediction || riskPrediction) && (
            <section
              aria-label={t('leadDetail.predictive')}
              className="space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  {t('leadDetail.predictive')}
                </h3>
                <span className="text-[11px] text-slate-500">
                  {t('leadDetail.predictiveSub')}
                </span>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                {conversionPrediction && (
                  <div className="p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        {t('leadDetail.conversionLikelihood')}
                      </span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {conversionPrediction.predictedProbabilityPercent !== null
                          ? `${conversionPrediction.predictedProbabilityPercent}% · ${predText(conversionPrediction.category)}`
                          : t('leads.insufficientHistory')}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      {t('leadDetail.dataSupport')}: <strong className="text-slate-700">{predText(conversionPrediction.confidenceLabel)}</strong> · {t('pi.period')}{' '}
                      {conversionPrediction.dataPeriodUsed}
                    </p>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      {predText(conversionPrediction.confidenceRationale)}
                    </p>
                    <ul className="space-y-1 text-[11px] text-slate-600">
                      {conversionPrediction.supportingFactors.map((factor) => (
                        <li key={factor.id}>
                          <span className="font-medium text-slate-800">{predText(factor.label)}:</span>{' '}
                          {predText(factor.detail)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {riskPrediction && (
                  <div className="p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        {t('leadDetail.observedLossRisk')}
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
                        {riskPrediction.riskScore}/100 · {predText(riskPrediction.riskCategory)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {t('leadDetail.inactivity', { d: String(riskPrediction.inactivityDays), s: String(riskPrediction.stageDwellDays), o: String(riskPrediction.overdueFollowUpCount) })}
                    </p>
                    <ul className="space-y-1 text-[11px] text-slate-600">
                      {riskPrediction.supportingFactors.map((factor) => (
                        <li key={factor.id}>
                          <span className="font-medium text-slate-800">{predText(factor.label)}:</span>{' '}
                          {predText(factor.detail)}
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11px] font-medium text-blue-700">
                      {t('leadDetail.recommendedIntervention')} {predText(riskPrediction.recommendedIntervention)}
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
            <h3 className="text-xs font-semibold text-slate-900">{t('leadDetail.contactOwnership')}</h3>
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
                      <Check className="h-3.5 w-3.5" /> {t('leadDetail.copied')}
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> {t('leadDetail.copy')}
                    </>
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="flex items-center gap-2.5 min-w-0 text-slate-700 font-mono text-xs tabular-nums">
                  <Phone className="h-4 w-4 shrink-0 text-slate-400" />
                  <span>{lead.phone || t('leadDetail.notProvided')}</span>
                </div>
                {lead.phone && (
                  <button
                    type="button"
                    onClick={() => handleCopy(lead.phone, 'phone')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 shrink-0"
                  >
                    {copiedField === 'phone' ? (
                      <>
                        <Check className="h-3.5 w-3.5" /> {t('leadDetail.copied')}
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" /> {t('leadDetail.copy')}
                      </>
                    )}
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex items-center gap-2.5 text-slate-700">
                  <Package className="h-4 w-4 shrink-0 text-slate-400" />
                  <span>{lead.interestedProduct || t('leadDetail.generalInquiry')}</span>
                </div>
                <span className="text-slate-500">
                  {t('leadDetail.createdAt', { date: formatShortDate(lead.createdAt) })}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex items-center gap-2.5 text-slate-700">
                  <Building2 className="h-4 w-4 shrink-0 text-slate-400" />
                  <span>{t('leadDetail.lastTouch', { date: formatShortDate(lead.lastContactAt) })}</span>
                </div>
                <span className="flex items-center gap-1 text-slate-500">
                  <Calendar className="h-3.5 w-3.5" />
                  {t('leadDetail.nextTouch', { date: formatShortDate(intelligence?.followUpHealth.nextDueAt ?? lead.nextFollowUpAt) })}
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
                    {rep?.fullName ?? t('leads.unassigned')}
                  </span>
                </div>
                {assignable && (
                  <select
                    ref={assignSelectRef}
                    aria-label={t('leadDetail.reassignOwnerAria')}
                    value={lead.assignedTo}
                    onChange={(e) => onAssignChange(lead, e.target.value)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="" disabled>
                      {unassignedLabel}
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
            <h3 className="text-xs font-semibold text-slate-900">{t('leadDetail.qualificationNotes')}</h3>
            <p className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 text-sm text-slate-700 leading-relaxed">
              {lead.notes || t('leadDetail.noNotes')}
            </p>
          </div>

          {/* Activity Log */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-900">
              {t('leadDetail.activitiesTitle')} ({leadActivities.length})
            </h3>

            {editable && (
              <form
                onSubmit={handleLogInteraction}
                className="space-y-2.5 rounded-xl border border-slate-200 p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">
                    {t('leadDetail.recordInteraction')}
                  </span>
                  <select
                    value={activityType}
                    onChange={(e) =>
                      setActivityType(
                        e.target.value as Extract<ActivityType, 'call' | 'meeting' | 'note'>
                      )
                    }
                    aria-label={t('leadDetail.activityTypeAria')}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
                  >
                    {activityOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  ref={summaryInputRef}
                  rows={2}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder={t('leadDetail.summarizePlaceholder')}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!summary.trim() || submittingActivity}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 transition-colors"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    {submittingActivity ? t('leadDetail.saving') : t('leadDetail.saveActivity')}
                  </button>
                </div>
              </form>
            )}

            {leadActivities.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                {t('leadDetail.noActivities')}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {leadActivities.map((item) => (
                  <div key={item.id} className="px-4 py-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        {activityLabelOf(item.type)} · {item.createdByName}
                      </span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {formatShortDate(item.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      {formatActivitySummary(item, t)}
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
                {t('leadDetail.deleteLead')}
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-xs text-rose-700 font-medium">{t('leadDetail.confirmDelete')}</span>
                <button
                  type="button"
                  onClick={() => {
                    onDelete(lead.id);
                    onClose();
                  }}
                  className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700"
                >
                  {t('leadDetail.deleteAction')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {t('common.cancel')}
                </button>
              </div>
            )
          ) : (
            <span className="text-[11px] text-slate-400">
              {t('leadDetail.deleteDenied')}
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {t('leadDetail.done')}
          </button>
        </div>
      </div>
    </div>
  );
}
