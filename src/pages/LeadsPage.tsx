import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Edit3,
  Eye,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  canAssignLead,
  canDeleteLead,
  canEditLead,
} from '../services/permissions';
import type {
  Lead,
  LeadFilterState,
  LeadSortField,
  LeadSource,
  LeadStatus,
  SortDirection,
  TeamMember,
  UserRole,
  WorkspaceSettings,
} from '../types/crm';
import type {
  LeadIntelligence,
  LeadTemperature,
  RecommendedActionType,
} from '../types/intelligence';
import type { LeadConversionPrediction, LeadRiskPrediction } from '../types/predictive';
import type { ExternalLeadProvenance } from '../types/integrations';
import {
  FOLLOW_UP_HEALTH_META,
  formatCurrency,
  formatShortDate,
  LEAD_STATUS_META,
  LEAD_TEMPERATURE_META,
  PIPELINE_STAGES,
  RECOMMENDATION_PRIORITY_META,
} from '../utils/formatters';
import { Avatar } from '../components/ui/Avatar';
import { EmptyState, TableLoadingSkeleton } from '../components/ui/DataState';
import { useI18n } from '../i18n';

const SOURCES: LeadSource[] = [
  'Inbound Web',
  'LinkedIn',
  'Partner Referral',
  'Outbound',
  'Product Trial',
];

const TEMPERATURES: LeadTemperature[] = [
  'Hot Lead',
  'Warm Lead',
  'Cold Lead',
  'At Risk',
];

interface LeadsPageProps {
  leads: Lead[];
  intelligenceMap: Map<string, LeadIntelligence>;
  conversionPredictionsMap?: Map<string, LeadConversionPrediction>;
  riskPredictionsMap?: Map<string, LeadRiskPrediction>;
  provenanceMap?: Map<string, ExternalLeadProvenance>;
  teamMembers: TeamMember[];
  currentUserUid: string;
  currentUserRole: UserRole;
  currency: WorkspaceSettings['currency'];
  globalSearch: string;
  loading: boolean;
  initialTemperatureFilter?: LeadTemperature | 'All';
  initialInterventionOnly?: boolean;
  onAddLead: () => void;
  onEditLead: (lead: Lead) => void;
  onViewLead: (lead: Lead) => void;
  onDeleteLead: (leadId: string) => void;
  onTriggerRecommendedAction: (lead: Lead, actionType: RecommendedActionType) => void;
}

export function LeadsPage({
  leads,
  intelligenceMap,
  conversionPredictionsMap,
  riskPredictionsMap,
  provenanceMap,
  teamMembers,
  currentUserUid,
  currentUserRole,
  currency,
  globalSearch,
  loading,
  initialTemperatureFilter = 'All',
  initialInterventionOnly = false,
  onAddLead,
  onEditLead,
  onViewLead,
  onDeleteLead,
  onTriggerRecommendedAction,
}: LeadsPageProps) {
  const { t } = useI18n();
  const riskLevel = (c: string) => (['Low Risk', 'Moderate Risk', 'High Risk'].indexOf(c) >= 0 ? t(('risk.' + c) as never) : c);
  const ACTION_KEYS: Record<string, string> = { 'Assign Rep': 'action.assignRep', 'Log Call': 'action.logCall', 'Schedule Follow-up': 'action.scheduleFollowUp', 'Log Meeting': 'action.logMeeting', 'Edit Lead': 'action.editLead', 'Inspect Lead': 'action.inspectLead' };
  const actionLabelOf = (l: string | null) => (l && ACTION_KEYS[l] ? t(ACTION_KEYS[l] as never) : (l || ''));
  const ACT_TEXT: Record<string, string> = { 'No active sales action required': 'act.noAction', 'Assign a sales representative': 'act.assignRep', 'Follow up immediately': 'act.followUpNow', 'Call lead for initial discovery': 'act.initialCall', 'Schedule closing meeting or proposal review': 'act.scheduleClosing', 'Log proposal check-in or stakeholder meeting': 'act.logProposal', 'Send proposal update or advance closing terms': 'act.sendProposal', 'Follow up to re-engage prospect': 'act.reengage', 'Complete budget and qualification notes': 'act.completeBudget', 'Prepare for scheduled follow-up': 'act.prepareFollowUp', 'Create a follow-up for demo or proposal': 'act.createFollowUpDemo', 'Create a follow-up task': 'act.createFollowUpTask' };
  const actionTextOf = (x: string) => (ACT_TEXT[x] ? t(ACT_TEXT[x] as never) : x);
  const shortDate = (d: string | null | undefined) => {
    if (!d) return '';
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString(document.documentElement.dir === 'rtl' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const NBA_PRIO: Record<string, string> = { Critical: 'priority.Critical', High: 'priority.High', Medium: 'priority.Medium', Low: 'priority.Low', None: 'priority.None', Closed: 'priority.Closed' };
  const nbaPriorityLabel = (x: string) => (NBA_PRIO[x] ? t(NBA_PRIO[x] as never) : x);
  const nbaReason = (n: { reason: string; i18nKey?: string; i18nParams?: Record<string, string | number> }) => {
    if (!n.i18nKey) return n.reason;
    const pr: Record<string, string | number> = { ...(n.i18nParams || {}) };
    if (typeof pr.stage === 'string') pr.stage = statusLabel(pr.stage);
    return t(n.i18nKey as never, pr);
  };
  const TEMP_KEY: Record<string, string> = { 'Hot Lead': 'Hot', 'Warm Lead': 'Warm', 'Cold Lead': 'Cold', 'At Risk': 'Risk' };
  const allStatusesLabel = t('leads.allStatuses');
  const allSourcesLabel = t('leads.allSources');
  const allRepsLabel = t('leads.allReps');
  const stageLabel = (s: string) => t(('stage.' + s) as never);
  const sourceLabel = (s: string) => t(('source.' + s) as never);
  const statusLabel = (s: string) => t(('stage.' + s) as never);
  const tempLabel = (x: string) => t(('leads.temp' + (TEMP_KEY[x] || 'Warm')) as never);
  const priorityLabel = (x: string) => t(('priority.' + x) as never);
  const healthLabelOf = (h: { status: string; label: string; overdueDays: number }, stage: string) => {
    if (h.status === 'Closed') return t('health.closed', { stage });
    if (h.status === 'Unscheduled') return t('health.noFollowUp');
    if (h.status === 'Overdue') return t('health.overdue', { days: h.overdueDays });
    if (h.label === 'Due Today') return t('health.dueToday');
    if (h.label.indexOf('Due in') === 0) return t('health.dueIn', { days: h.label.replace(/[^0-9]/g, '') });
    return t('health.onTrack');
  };
  const [filters, setFilters] = useState<LeadFilterState>({
    search: '',
    status: 'All',
    source: 'All',
    repId: 'All',
    temperature: initialTemperatureFilter,
    interventionOnly: initialInterventionOnly,
  });
  const [sortField, setSortField] = useState<LeadSortField>('salesPriority');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [expandedLeadId, setExpandedLeadId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFilters((prev) => ({
      ...prev,
      temperature: initialTemperatureFilter,
      interventionOnly: initialInterventionOnly,
    }));
  }, [initialTemperatureFilter, initialInterventionOnly]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const effectiveSearch = (filters.search || globalSearch).trim().toLowerCase();

  const temperatureCounts = useMemo(() => {
    const counts: Record<LeadTemperature | 'All' | 'intervention', number> = {
      All: leads.length,
      'Hot Lead': 0,
      'Warm Lead': 0,
      'Cold Lead': 0,
      'At Risk': 0,
      intervention: 0,
    };
    for (const lead of leads) {
      const intel = intelligenceMap.get(lead.id);
      if (!intel) continue;
      counts[intel.temperature] += 1;
      if (intel.needsManagerIntervention) counts.intervention += 1;
    }
    return counts;
  }, [leads, intelligenceMap]);

  const filteredAndSortedLeads = useMemo(() => {
    const filtered = leads.filter((lead) => {
      const intel = intelligenceMap.get(lead.id);
      if (filters.status !== 'All' && lead.status !== filters.status) return false;
      if (filters.source !== 'All' && lead.source !== filters.source) return false;
      if (filters.repId !== 'All' && lead.assignedTo !== filters.repId) return false;
      if (filters.temperature !== 'All' && intel?.temperature !== filters.temperature) {
        return false;
      }
      if (filters.interventionOnly && !intel?.needsManagerIntervention) {
        return false;
      }
      if (effectiveSearch) {
        const repName =
          teamMembers.find((m) => m.uid === lead.assignedTo)?.fullName.toLowerCase() ?? '';
        const haystack =
          `${lead.fullName} ${lead.accountName} ${lead.email} ${lead.phone} ${sourceLabel(lead.source)} ${lead.interestedProduct} ${repName} ${intel?.temperature ?? ''} ${intel?.nextBestAction.action ?? ''}`.toLowerCase();
        if (!haystack.includes(effectiveSearch)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      const intelA = intelligenceMap.get(a.id);
      const intelB = intelligenceMap.get(b.id);
      let comparison = 0;

      if (sortField === 'budget') {
        comparison = a.budget - b.budget;
      } else if (sortField === 'score') {
        comparison = (intelA?.score ?? 0) - (intelB?.score ?? 0);
      } else if (sortField === 'salesPriority') {
        comparison = (intelA?.salesPriorityRank ?? 0) - (intelB?.salesPriorityRank ?? 0);
      } else if (sortField === 'assignedTo') {
        const repA = teamMembers.find((m) => m.uid === a.assignedTo)?.fullName ?? '';
        const repB = teamMembers.find((m) => m.uid === b.assignedTo)?.fullName ?? '';
        comparison = repA.localeCompare(repB);
      } else {
        comparison = String(a[sortField]).localeCompare(String(b[sortField]));
      }

      if (comparison === 0) {
        comparison = a.createdAt.localeCompare(b.createdAt);
      }
      return sortDir === 'asc' ? comparison : -comparison;
    });
  }, [leads, intelligenceMap, filters, effectiveSearch, sortField, sortDir, teamMembers]);

  const toggleSort = (field: LeadSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(
        field === 'score' ||
          field === 'salesPriority' ||
          field === 'budget' ||
          field === 'createdAt'
          ? 'desc'
          : 'asc'
      );
    }
  };

  const renderSortIcon = (field: LeadSortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3.5 w-3.5 text-blue-600" />
    ) : (
      <ArrowDown className="h-3.5 w-3.5 text-blue-600" />
    );
  };

  const hasActiveFilters =
    filters.search !== '' ||
    filters.status !== 'All' ||
    filters.source !== 'All' ||
    filters.repId !== 'All' ||
    filters.temperature !== 'All' ||
    filters.interventionOnly;

  const resetFilters = () =>
    setFilters({
      search: '',
      status: 'All',
      source: 'All',
      repId: 'All',
      temperature: 'All',
      interventionOnly: false,
    });

  const allowDelete = canDeleteLead(currentUserRole);
  const allowAssign = canAssignLead(currentUserRole);

  const canRunAction = (lead: Lead, actionType: RecommendedActionType | null): boolean => {
    if (!actionType) return false;
    if (actionType === 'assign_rep') return allowAssign;
    if (actionType === 'open_details') return true;
    return canEditLead(currentUserRole, currentUserUid, lead);
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col gap-3.5 rounded-xl border border-slate-200 bg-white p-4">
        {/* Temperature Filter Bar + Sort Preset */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label={t('leads.filterTemp')}
            className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1"
          >
            <button
              type="button"
              onClick={() => setFilters((f) => ({ ...f, temperature: 'All' }))}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filters.temperature === 'All'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t('leads.tempAll', { count: temperatureCounts.All })}
            </button>
            {TEMPERATURES.map((temp) => {
              const active = filters.temperature === temp;
              const meta = LEAD_TEMPERATURE_META[temp];
              return (
                <button
                  key={temp}
                  type="button"
                  onClick={() => setFilters((f) => ({ ...f, temperature: temp }))}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? `bg-white shadow-xs ${meta.textClass} font-semibold`
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t(('leads.temp' + TEMP_KEY[temp]) as never, { count: temperatureCounts[temp] })}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(temperatureCounts.intervention > 0 || filters.interventionOnly) && (
              <button
                type="button"
                onClick={() =>
                  setFilters((f) => ({
                    ...f,
                    interventionOnly: !f.interventionOnly,
                  }))
                }
                aria-pressed={filters.interventionOnly}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  filters.interventionOnly
                    ? 'border-rose-300 bg-rose-50 text-rose-700'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                {t('leads.managerAttention', { count: temperatureCounts.intervention })}
              </button>
            )}

            <select
              aria-label={t('leads.sort')}
              value={`${sortField}:${sortDir}`}
              onChange={(e) => {
                const [field, dir] = e.target.value.split(':') as [
                  LeadSortField,
                  SortDirection,
                ];
                setSortField(field);
                setSortDir(dir);
              }}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="salesPriority:desc">{t('leads.sortPriority')}</option>
              <option value="score:desc">{t('leads.sortScoreHigh')}</option>
              <option value="score:asc">{t('leads.sortScoreLow')}</option>
              <option value="budget:desc">{t('leads.sortBudget')}</option>
              <option value="createdAt:desc">{t('leads.sortNewest')}</option>
              <option value="fullName:asc">{t('leads.sortCustomer')}</option>
            </select>
          </div>
        </div>

        {/* Search & Attribute Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={filters.search}
              onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
              placeholder={t('leads.search')}
              aria-label={t('leads.filterTable')}
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label={t('leads.filterStatus')}
              value={filters.status}
              onChange={(e) =>
                setFilters((f) => ({ ...f, status: e.target.value as LeadStatus | 'All' }))
              }
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="All">{allStatusesLabel}</option>
              {PIPELINE_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stageLabel(stage)}
                </option>
              ))}
            </select>

            <select
              aria-label={t('leads.filterSource')}
              value={filters.source}
              onChange={(e) =>
                setFilters((f) => ({ ...f, source: e.target.value as LeadSource | 'All' }))
              }
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="All">{allSourcesLabel}</option>
              {SOURCES.map((src) => (
                <option key={src} value={src}>
                  {sourceLabel(src)}
                </option>
              ))}
            </select>

            <select
              aria-label={t('leads.filterRep')}
              value={filters.repId}
              onChange={(e) => setFilters((f) => ({ ...f, repId: e.target.value }))}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="All">{allRepsLabel}</option>
              {teamMembers.map((member) => (
                <option key={member.uid} value={member.uid}>
                  {member.fullName}
                </option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('leads.reset')}
              </button>
            )}

            <button
              type="button"
              onClick={onAddLead}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              {t('leads.addLead')}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1 border-t border-slate-100">
          <span className="tabular-nums">
            {t('leads.showing', { shown: filteredAndSortedLeads.length, total: leads.length })}
          </span>
          <span className="text-[11px] text-slate-500">
            {t('leads.scoreNote')}
          </span>
        </div>
      </div>

      {/* Leads Content */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <TableLoadingSkeleton rows={6} />
        ) : filteredAndSortedLeads.length === 0 ? (
          <EmptyState
            title={
              leads.length === 0
                ? t('leads.emptyTitle')
                : t('leads.emptyFiltered')
            }
            description={
              leads.length === 0
                ? t('leads.emptyHintNew')
                : t('leads.emptyHint')
            }
            actionLabel={hasActiveFilters ? t('leads.clearFilters') : t('leads.addLead')}
            onAction={hasActiveFilters ? resetFilters : onAddLead}
          />
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 pl-4 pr-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('fullName')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        {t('leads.thCustomer')}
                        {renderSortIcon('fullName')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('score')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        {t('leads.thScore')}
                        {renderSortIcon('score')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2 hidden 2xl:table-cell">{t('leads.thPredictive')}</th>
                    <th className="py-2.5 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('status')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        {t('leads.thStage')}
                        {renderSortIcon('status')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2 hidden 2xl:table-cell">{t('leads.thFollowUpHealth')}</th>
                    <th className="py-2.5 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('salesPriority')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        {t('leads.thNextAction')}
                        {renderSortIcon('salesPriority')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2">
                      <button
                        type="button"
                        onClick={() => toggleSort('assignedTo')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        {t('leads.thOwner')}
                        {renderSortIcon('assignedTo')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('budget')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900 ml-auto"
                      >
                        {t('leads.thBudget')}
                        {renderSortIcon('budget')}
                      </button>
                    </th>
                    <th className="py-2.5 pl-1.5 pr-4 text-right whitespace-nowrap min-w-[76px]">{t('leads.thActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13px]">
                  {filteredAndSortedLeads.map((lead) => {
                    const rep = teamMembers.find((m) => m.uid === lead.assignedTo);
                    const statusMeta = LEAD_STATUS_META[lead.status];
                    const intel = intelligenceMap.get(lead.id);
                    const convPred = conversionPredictionsMap?.get(lead.id);
                    const riskPred = riskPredictionsMap?.get(lead.id);
                    const provenance = provenanceMap?.get(lead.id);
                    const tempMeta = intel ? LEAD_TEMPERATURE_META[intel.temperature] : null;
                    const healthMeta = intel
                      ? FOLLOW_UP_HEALTH_META[intel.followUpHealth.status]
                      : null;
                    const nbaMeta = intel
                      ? RECOMMENDATION_PRIORITY_META[intel.nextBestAction.priority]
                      : null;
                    const isExpanded = expandedLeadId === lead.id;
                    const isMenuOpen = openMenuId === lead.id;
                    const canEdit = canEditLead(currentUserRole, currentUserUid, lead);
                    const actionEnabled =
                      intel &&
                      canRunAction(lead, intel.nextBestAction.actionType);

                    return (
                      <Fragment key={lead.id}>
                        <tr
                          onClick={() => onViewLead(lead)}
                          className="cursor-pointer hover:bg-slate-50/90 transition-colors align-top"
                        >
                          <td className="py-2.5 pl-4 pr-2">
                            <div className="flex items-stretch gap-2.5">
                              <span
                                aria-hidden="true"
                                className={`mt-0.5 w-1 shrink-0 rounded-full ${tempMeta ? tempMeta.barClass : 'bg-slate-200'}`}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <p className="font-medium text-slate-900 whitespace-nowrap">
                                    {lead.fullName}
                                  </p>
                                  {tempMeta && intel ? (
                                    <span
                                      className={`shrink-0 rounded-full border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold ${tempMeta.textClass}`}
                                    >
                                      {tempLabel(intel.temperature)}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="text-xs text-slate-500 whitespace-nowrap">
                                  {lead.accountName || lead.interestedProduct || lead.email}
                                </p>
                                <p className="mt-0.5 text-[11px] text-slate-400 whitespace-nowrap">
                                  {sourceLabel(lead.source)} · {shortDate(lead.createdAt)}
                                  {provenance ? ` · ${t('leads.syncedFrom', { provider: provenance.providerName })}` : ''}
                                </p>
                              </div>
                            </div>
                          </td>

                          <td className="py-2.5 px-2 min-w-[165px]">
                            {intel && tempMeta ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                                    {intel.score}
                                    <span className="font-normal text-slate-400">/100</span>
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span
                                    className={`text-xs font-semibold whitespace-nowrap ${tempMeta.textClass}`}
                                  >
                                    {tempLabel(intel.temperature)}
                                  </span>
                                </div>
                                <div className="h-1 w-28 overflow-hidden rounded-full bg-slate-100">
                                  <div
                                    className={`h-full rounded-full ${tempMeta.barClass}`}
                                    style={{ width: `${intel.score}%` }}
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedLeadId(isExpanded ? null : lead.id);
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-blue-600"
                                >
                                  {isExpanded ? (
                                    <>
                                      {t('leads.hideFactors')} <ChevronUp className="h-3 w-3" />
                                    </>
                                  ) : (
                                    <>
                                      {t('leads.whyScore')} <ChevronDown className="h-3 w-3" />
                                    </>
                                  )}
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>

                          <td className="py-2.5 px-2 min-w-[155px] whitespace-nowrap hidden 2xl:table-cell">
                            {lead.status === 'Won' || lead.status === 'Lost' ? (
                              <span className="text-[11px] text-slate-400">
                                {t('leads.closedStatus', { stage: statusLabel(lead.status) })}
                              </span>
                            ) : (
                              <div className="space-y-1 text-xs">
                                <p className="font-mono tabular-nums text-slate-800">
                                  {convPred?.predictedProbabilityPercent !== null &&
                                  convPred?.predictedProbabilityPercent !== undefined ? (
                                    <>
                                      <span className="font-semibold">
                                        {convPred.predictedProbabilityPercent}%
                                      </span>{' '}
                                      <span className="font-sans text-[11px] text-slate-500">
                                        {t('leads.winEst')}
                                      </span>
                                    </>
                                  ) : (
                                    <span className="font-sans text-[11px] text-amber-700">
                                      {t('leads.insufficientHistory')}
                                    </span>
                                  )}
                                </p>
                                {riskPred && (
                                  <p
                                    className={`text-[11px] font-medium ${
                                      riskPred.riskScore >= 75
                                        ? 'text-rose-700'
                                        : riskPred.riskScore >= 50
                                          ? 'text-amber-700'
                                          : 'text-slate-500'
                                    }`}
                                  >
                                    {t('leads.riskLine', { score: riskPred.riskScore, level: riskLevel(riskPred.riskCategory) })}
                                  </p>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-2 whitespace-nowrap">
                            <p className={`text-xs font-semibold ${statusMeta.textClass}`}>
                              {statusLabel(lead.status)}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {t('leads.prioritySuffix', { priority: priorityLabel(lead.priority) })}
                            </p>
                          </td>

                          <td className="py-2.5 px-2 whitespace-nowrap hidden 2xl:table-cell">
                            {intel && healthMeta ? (
                              <div>
                                <p className={`text-xs font-semibold ${healthMeta.textClass}`}>
                                  {healthLabelOf(intel.followUpHealth, statusLabel(lead.status))}
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                                  {intel.followUpHealth.nextDueAt
                                    ? shortDate(intel.followUpHealth.nextDueAt)
                                    : t('leads.noDate')}
                                </p>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>

                          <td
                            className="py-2.5 px-2 max-w-[270px]"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {intel && nbaMeta ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5 text-[11px]">
                                  <span className={`font-semibold ${nbaMeta.textClass}`}>
                                    {intel.nextBestAction.priority === 'None'
                                      ? t('leadDetail.closedStage')
                                      : nbaPriorityLabel(intel.nextBestAction.priority)}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span className="font-medium text-slate-900 truncate">
                                    {actionTextOf(intel.nextBestAction.action)}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-500 leading-snug" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                  {nbaReason(intel.nextBestAction)}
                                </p>
                                {actionEnabled &&
                                  intel.nextBestAction.actionType &&
                                  intel.nextBestAction.actionLabel && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onTriggerRecommendedAction(
                                          lead,
                                          intel.nextBestAction.actionType!
                                        )
                                      }
                                      className="mt-1 inline-flex items-center rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:border-blue-300 hover:bg-blue-50/50 transition-colors whitespace-nowrap"
                                    >
                                      {actionLabelOf(intel.nextBestAction.actionLabel)}
                                    </button>
                                  )}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>

                          <td className="py-2.5 px-2">
                            <div className="flex items-center gap-2 whitespace-nowrap">
                              {rep && (
                                <Avatar
                                  src={rep.avatarUrl}
                                  name={rep.fullName}
                                  initials={rep.initials}
                                  size="xs"
                                />
                              )}
                              <span className="text-xs text-slate-700">
                                {rep?.fullName ?? 'Unassigned'}
                              </span>
                            </div>
                          </td>

                          <td className="py-2.5 px-2 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                            {formatCurrency(lead.budget, currency)}
                          </td>

                          <td
                            className="py-3.5 pl-2 pr-5 text-right relative"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div
                              className="inline-block relative"
                              ref={isMenuOpen ? menuRef : undefined}
                            >
                              <button
                                type="button"
                                aria-label={`Actions for ${lead.fullName}`}
                                onClick={() =>
                                  setOpenMenuId(isMenuOpen ? null : lead.id)
                                }
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </button>

                              {isMenuOpen && (
                                <div
                                  role="menu"
                                  className="absolute right-0 mt-1 w-40 rounded-lg border border-slate-200 bg-white py-1 shadow-lg z-20 text-left"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onViewLead(lead);
                                    }}
                                    className="flex w-full items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <Eye className="h-3.5 w-3.5 text-slate-400" />
                                    {t('leads.viewDetails')}
                                  </button>
                                  {canEdit && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        onEditLead(lead);
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      <Edit3 className="h-3.5 w-3.5 text-slate-400" />
                                      {t('leads.editLead')}
                                    </button>
                                  )}
                                  {allowDelete && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        onDeleteLead(lead.id);
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      {t('leads.delete')}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Inline Explainable Scoring Breakdown Row */}
                        {isExpanded && intel && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={9} className="px-5 py-4 border-t border-slate-100">
                              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                <p className="text-xs font-semibold text-slate-900">
                                  {t('leads.scoringBreakdown', { name: lead.fullName, score: intel.score, temp: tempLabel(intel.temperature) })}
                                </p>
                                {intel.needsManagerIntervention && (
                                  <span className="text-xs font-medium text-rose-700">
                                    {t('drawer.managerIntervention')}: {intel.interventionReasons.join(' · ')}
                                  </span>
                                )}
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                                {intel.factors.map((factor) => (
                                  <div
                                    key={factor.id}
                                    className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5"
                                  >
                                    <div className="flex items-center justify-between gap-2 text-xs">
                                      <span className="font-semibold text-slate-800 truncate">
                                        {factor.label}
                                      </span>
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
                                    <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                                      {factor.detail}
                                    </p>
                                  </div>
                                ))}
                              </div>
                              {(convPred || riskPred) && (
                                <div className="mt-3 pt-3 border-t border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] text-slate-600">
                                  {convPred && (
                                    <div>
                                      <span className="font-semibold text-slate-900">
                                        Predictive Conversion ({convPred.confidenceLabel}):
                                      </span>{' '}
                                      {convPred.predictedProbabilityPercent !== null
                                        ? `${convPred.predictedProbabilityPercent}% (${convPred.category})`
                                        : convPred.confidenceRationale}
                                    </div>
                                  )}
                                  {riskPred && (
                                    <div>
                                      <span className="font-semibold text-slate-900">
                                        Behavioral Loss Risk ({riskPred.riskScore}/100):
                                      </span>{' '}
                                      {riskPred.recommendedIntervention}
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile & Tablet Responsive Cards */}
            <div className="lg:hidden divide-y divide-slate-100">
              {filteredAndSortedLeads.map((lead) => {
                const rep = teamMembers.find((m) => m.uid === lead.assignedTo);
                const statusMeta = LEAD_STATUS_META[lead.status];
                const intel = intelligenceMap.get(lead.id);
                const tempMeta = intel ? LEAD_TEMPERATURE_META[intel.temperature] : null;
                const healthMeta = intel
                  ? FOLLOW_UP_HEALTH_META[intel.followUpHealth.status]
                  : null;
                const nbaMeta = intel
                  ? RECOMMENDATION_PRIORITY_META[intel.nextBestAction.priority]
                  : null;
                const isExpanded = expandedLeadId === lead.id;
                const canEdit = canEditLead(currentUserRole, currentUserUid, lead);
                const actionEnabled =
                  intel && canRunAction(lead, intel.nextBestAction.actionType);

                return (
                  <div
                    key={lead.id}
                    onClick={() => onViewLead(lead)}
                    className="p-4 space-y-3 cursor-pointer hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {lead.fullName}
                        </p>
                        <p className="text-xs text-slate-500 truncate">
                          {lead.accountName || lead.email} · {sourceLabel(lead.source)}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                          {formatCurrency(lead.budget, currency)}
                        </p>
                        <p className={`text-xs font-semibold ${statusMeta.textClass}`}>
                          {statusLabel(lead.status)}
                        </p>
                      </div>
                    </div>

                    {intel && tempMeta && healthMeta && nbaMeta && (
                      <>
                        <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-xs">
                          <div>
                            <p className="text-[11px] text-slate-500">{t('leads.cardScoreTemp')}</p>
                            <p className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                              {intel.score}/100{' '}
                              <span className={`font-sans ${tempMeta.textClass}`}>
                                · {tempLabel(intel.temperature)}
                              </span>
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-slate-500">{t('leads.thFollowUpHealth')}</p>
                            <p className={`mt-0.5 font-semibold ${healthMeta.textClass}`}>
                              {healthLabelOf(intel.followUpHealth, statusLabel(lead.status))}
                            </p>
                          </div>
                        </div>

                        <div
                          className="space-y-1.5 text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-900">
                              {t('leads.cardNext')} {actionTextOf(intel.nextBestAction.action)}
                            </span>
                            <span className={`font-semibold shrink-0 ${nbaMeta.textClass}`}>
                              {intel.nextBestAction.priority === 'None'
                                ? 'Closed'
                                : nbaPriorityLabel(intel.nextBestAction.priority)}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            {nbaReason(intel.nextBestAction)}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {actionEnabled &&
                              intel.nextBestAction.actionType &&
                              intel.nextBestAction.actionLabel && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onTriggerRecommendedAction(
                                      lead,
                                      intel.nextBestAction.actionType!
                                    )
                                  }
                                  className="inline-flex items-center rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
                                >
                                  {actionLabelOf(intel.nextBestAction.actionLabel)}
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLeadId(isExpanded ? null : lead.id)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                            >
                              {isExpanded ? t('leads.hideFactors') : t('leads.whyScore')}
                            </button>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => onEditLead(lead)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                              >
                                {t('leads.edit')}
                              </button>
                            )}
                          </div>
                        </div>

                        {isExpanded && (
                          <div
                            className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/60 p-3"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {intel.factors.map((f) => (
                              <div
                                key={f.id}
                                className="flex items-start justify-between gap-2 text-[11px]"
                              >
                                <span className="text-slate-700">
                                  <strong className="font-medium text-slate-900">
                                    {f.label}:
                                  </strong>{' '}
                                  {f.detail}
                                </span>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
                                  {f.points > 0 ? `+${f.points}` : f.points}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}

                    <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                      <span>Owner: {rep?.fullName ?? 'Unassigned'}</span>
                      <span>{t('leads.created', { date: shortDate(lead.createdAt) })}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
