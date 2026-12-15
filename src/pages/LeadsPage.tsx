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
import {
  type Lead,
  type LeadFilterState,
  type LeadSortField,
  type LeadSource,
  type LeadStatus,
  type SortDirection,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from '../types/crm';
import {
  type LeadIntelligence,
  type LeadTemperature,
  type RecommendedActionType,
} from '../types/intelligence';
import {
  type LeadConversionPrediction,
  type LeadRiskPrediction,
} from '../types/predictive';
import { type ExternalLeadProvenance } from '../types/integrations';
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
          `${lead.fullName} ${lead.accountName} ${lead.email} ${lead.phone} ${lead.source} ${lead.interestedProduct} ${repName} ${intel?.temperature ?? ''} ${intel?.nextBestAction.action ?? ''}`.toLowerCase();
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
            aria-label="Filter leads by temperature"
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
              All ({temperatureCounts.All})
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
                  {temp} ({temperatureCounts[temp]})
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
                Manager Attention ({temperatureCounts.intervention})
              </button>
            )}

            <select
              aria-label="Sort leads"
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
              <option value="salesPriority:desc">Sort: Sales Priority (Highest)</option>
              <option value="score:desc">Sort: Score (High to Low)</option>
              <option value="score:asc">Sort: Score (Low to High)</option>
              <option value="budget:desc">Sort: Budget (High to Low)</option>
              <option value="createdAt:desc">Sort: Newest First</option>
              <option value="fullName:asc">Sort: Customer A–Z</option>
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
              placeholder="Filter leads by name, account, email, or action..."
              aria-label="Filter leads table"
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by lead status"
              value={filters.status}
              onChange={(e) =>
                setFilters((f) => ({ ...f, status: e.target.value as LeadStatus | 'All' }))
              }
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="All">All Statuses</option>
              {PIPELINE_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by lead source"
              value={filters.source}
              onChange={(e) =>
                setFilters((f) => ({ ...f, source: e.target.value as LeadSource | 'All' }))
              }
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="All">All Sources</option>
              {SOURCES.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by sales representative"
              value={filters.repId}
              onChange={(e) => setFilters((f) => ({ ...f, repId: e.target.value }))}
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
            >
              <option value="All">All Sales Reps</option>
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
                Reset
              </button>
            )}

            <button
              type="button"
              onClick={onAddLead}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              Add Lead
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1 border-t border-slate-100">
          <span className="tabular-nums">
            Showing{' '}
            <span className="font-semibold text-slate-800">
              {filteredAndSortedLeads.length}
            </span>{' '}
            of <span className="font-semibold text-slate-800">{leads.length}</span>{' '}
            company leads
          </span>
          <span className="text-[11px] text-slate-500">
            Rule-based prioritization score (0–100) computed from live Firestore fields &amp; activities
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
                ? 'No leads in your workspace yet'
                : 'No matching leads found'
            }
            description={
              leads.length === 0
                ? 'Add your first lead to begin tracking outreach, prioritization scores, and follow-ups in Cloud Firestore.'
                : 'Adjust your search query or temperature/stage filters, or create a new lead.'
            }
            actionLabel={hasActiveFilters ? 'Clear All Filters' : 'Add Lead'}
            onAction={hasActiveFilters ? resetFilters : onAddLead}
          />
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                    <th className="py-3 pl-5 pr-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('fullName')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        Customer
                        {renderSortIcon('fullName')}
                      </button>
                    </th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('score')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        Heuristic Score
                        {renderSortIcon('score')}
                      </button>
                    </th>
                    <th className="py-3 px-3">Predictive (Est.)</th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('status')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        Stage
                        {renderSortIcon('status')}
                      </button>
                    </th>
                    <th className="py-3 px-3">Follow-up Health</th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('salesPriority')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        Next Best Action
                        {renderSortIcon('salesPriority')}
                      </button>
                    </th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('assignedTo')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900"
                      >
                        Owner
                        {renderSortIcon('assignedTo')}
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('budget')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900 ml-auto"
                      >
                        Budget
                        {renderSortIcon('budget')}
                      </button>
                    </th>
                    <th className="py-3 pl-2 pr-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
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
                          <td className="py-3.5 pl-5 pr-3">
                            <p className="font-medium text-slate-900 whitespace-nowrap">
                              {lead.fullName}
                            </p>
                            <p className="text-xs text-slate-500 whitespace-nowrap">
                              {lead.accountName || lead.interestedProduct || lead.email}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400 whitespace-nowrap">
                              {lead.source} · {formatShortDate(lead.createdAt)}
                              {provenance ? ` · Synced (${provenance.providerName})` : ''}
                            </p>
                          </td>

                          <td className="py-3.5 px-3 min-w-[165px]">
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
                                    {intel.temperature}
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
                                      Hide factors <ChevronUp className="h-3 w-3" />
                                    </>
                                  ) : (
                                    <>
                                      Why this score <ChevronDown className="h-3 w-3" />
                                    </>
                                  )}
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>

                          <td className="py-3.5 px-3 min-w-[155px] whitespace-nowrap">
                            {lead.status === 'Won' || lead.status === 'Lost' ? (
                              <span className="text-[11px] text-slate-400">
                                Closed ({lead.status})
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
                                        win est.
                                      </span>
                                    </>
                                  ) : (
                                    <span className="font-sans text-[11px] text-amber-700">
                                      Insufficient history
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
                                    Risk: {riskPred.riskScore}/100 · {riskPred.riskCategory}
                                  </p>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <p className={`text-xs font-semibold ${statusMeta.textClass}`}>
                              {lead.status}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {lead.priority} priority
                            </p>
                          </td>

                          <td className="py-3.5 px-3 whitespace-nowrap">
                            {intel && healthMeta ? (
                              <div>
                                <p className={`text-xs font-semibold ${healthMeta.textClass}`}>
                                  {intel.followUpHealth.label}
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                                  {intel.followUpHealth.nextDueAt
                                    ? formatShortDate(intel.followUpHealth.nextDueAt)
                                    : 'No date set'}
                                </p>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>

                          <td
                            className="py-3.5 px-3 max-w-[270px]"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {intel && nbaMeta ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5 text-[11px]">
                                  <span className={`font-semibold ${nbaMeta.textClass}`}>
                                    {intel.nextBestAction.priority === 'None'
                                      ? 'Closed'
                                      : intel.nextBestAction.priority}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span className="font-medium text-slate-900 truncate">
                                    {intel.nextBestAction.action}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-500 leading-snug line-clamp-2">
                                  {intel.nextBestAction.reason}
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
                                      {intel.nextBestAction.actionLabel}
                                    </button>
                                  )}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>

                          <td className="py-3.5 px-3">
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

                          <td className="py-3.5 px-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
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
                                    View Details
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
                                      Edit Lead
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
                                      Delete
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
                                  Scoring Breakdown for {lead.fullName} — {intel.score}/100 ({intel.temperature})
                                </p>
                                {intel.needsManagerIntervention && (
                                  <span className="text-xs font-medium text-rose-700">
                                    Manager Intervention: {intel.interventionReasons.join(' · ')}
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
                          {lead.accountName || lead.email} · {lead.source}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                          {formatCurrency(lead.budget, currency)}
                        </p>
                        <p className={`text-xs font-semibold ${statusMeta.textClass}`}>
                          {lead.status}
                        </p>
                      </div>
                    </div>

                    {intel && tempMeta && healthMeta && nbaMeta && (
                      <>
                        <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-xs">
                          <div>
                            <p className="text-[11px] text-slate-500">Score &amp; Temp</p>
                            <p className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                              {intel.score}/100{' '}
                              <span className={`font-sans ${tempMeta.textClass}`}>
                                · {intel.temperature}
                              </span>
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-slate-500">Follow-up Health</p>
                            <p className={`mt-0.5 font-semibold ${healthMeta.textClass}`}>
                              {intel.followUpHealth.label}
                            </p>
                          </div>
                        </div>

                        <div
                          className="space-y-1.5 text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-900">
                              Next: {intel.nextBestAction.action}
                            </span>
                            <span className={`font-semibold shrink-0 ${nbaMeta.textClass}`}>
                              {intel.nextBestAction.priority === 'None'
                                ? 'Closed'
                                : intel.nextBestAction.priority}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            {intel.nextBestAction.reason}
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
                                  {intel.nextBestAction.actionLabel}
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLeadId(isExpanded ? null : lead.id)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                            >
                              {isExpanded ? 'Hide Factors' : 'Why this score'}
                            </button>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => onEditLead(lead)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                              >
                                Edit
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
                      <span>Created {formatShortDate(lead.createdAt)}</span>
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
