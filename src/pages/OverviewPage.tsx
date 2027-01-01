import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  Info,
  Plus,
} from 'lucide-react';
import { useState } from 'react';
import type {
  ActivityEvent,
  FollowUp,
  Lead,
  MonthlyPerformancePoint,
  NavRoute,
  TeamMember,
  UserRole,
  WorkspaceSettings,
} from '../types/crm';
import type { DailySalesBriefing } from '../types/enterprise';
import type {
  DashboardIntelligenceSummary,
  LeadIntelligence,
  LeadTemperature,
} from '../types/intelligence';
import type { PerformanceIntelligenceReport } from '../types/performanceIntelligence';
import type { PredictiveIntelligenceReport } from '../types/predictive';
import {
  formatCurrency,
  formatRelativeTime,
  formatShortDate,
  LEAD_STATUS_META,
  LEAD_TEMPERATURE_META,
} from '../utils/formatters';
import {
  LeadsGrowthChart,
  SalesPerformanceChart,
} from '../components/charts/DashboardCharts';
import type {
  ControlledExtensionModule,
  ExtensionSdkContext,
  ResolvedCatalogExtension,
} from '../types/marketplace';
import { DailyBriefingPanel } from '../components/dashboard/DailyBriefingPanel';
import { PredictiveIntelligenceSection } from '../components/dashboard/PredictiveIntelligenceSection';
import { SalesPerformanceDashboard } from '../components/dashboard/SalesPerformanceDashboard';
import { ExtensionSlotHost } from '../components/marketplace/ExtensionSlotHost';
import { useI18n } from '../i18n/index.tsx';
import { formatActivitySummary } from '../services/activitiesService';
import { Avatar } from '../components/ui/Avatar';
import { TableLoadingSkeleton } from '../components/ui/DataState';
import { CountUp, Stagger, StaggerItem } from '../components/ui/motion';

const intFormat = (value: number) => Math.round(value).toLocaleString('en-US');
const percentFormat = (value: number) => `${Math.round(value)}%`;

interface OverviewPageProps {
  leads: Lead[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  activities: ActivityEvent[];
  monthlyData: MonthlyPerformancePoint[];
  currency: WorkspaceSettings['currency'];
  intelligenceMap: Map<string, LeadIntelligence>;
  intelligenceSummary: DashboardIntelligenceSummary;
  performanceReport: PerformanceIntelligenceReport;
  predictiveReport: PredictiveIntelligenceReport;
  loading: boolean;
  userRole?: UserRole;
  dailyBriefing?: DailySalesBriefing | null;
  briefingLoading?: boolean;
  onRefreshBriefing?: () => void;
  onNavigate: (route: NavRoute) => void;
  onInspectLeadsFilter: (options: {
    temperature?: LeadTemperature | 'All';
    interventionOnly?: boolean;
  }) => void;
  onSelectLead: (lead: Lead) => void;
  onAddLead: () => void;
  onToggleFollowUp: (followUp: FollowUp) => void;
  dashboardExtensionItems?: Array<{
    entry: ResolvedCatalogExtension;
    module: ControlledExtensionModule | null;
  }>;
  buildExtensionSdkContext?: (
    entry: ResolvedCatalogExtension
  ) => ExtensionSdkContext | null;
  onReportExtensionError?: (extensionId: string, message: string) => void;
}

function ConversionRing({ value }: { value: number | null }) {
  const pct =
    value !== null && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  const r = 18;
  const circumference = 2 * Math.PI * r;
  return (
    <svg
      viewBox="0 0 44 44"
      className="h-11 w-11 shrink-0 -rotate-90"
      role="img"
      aria-label={`${Math.round(pct)}%`}
    >
      <defs>
        <linearGradient id="conversionRingGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f4e7c6" />
          <stop offset="55%" stopColor="#dcc083" />
          <stop offset="100%" stopColor="#b8912f" />
        </linearGradient>
      </defs>
      <circle
        cx="22"
        cy="22"
        r={r}
        fill="none"
        stroke="rgba(247,244,239,0.12)"
        strokeWidth="4"
      />
      <circle
        cx="22"
        cy="22"
        r={r}
        fill="none"
        stroke="url(#conversionRingGradient)"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - pct / 100)}
      />
    </svg>
  );
}

export function OverviewPage({
  leads,
  followUps,
  teamMembers,
  activities,
  monthlyData,
  currency,
  intelligenceMap,
  intelligenceSummary,
  performanceReport,
  predictiveReport,
  loading,
  userRole,
  dailyBriefing = null,
  briefingLoading = false,
  onRefreshBriefing,
  onNavigate,
  onInspectLeadsFilter,
  onSelectLead,
  onAddLead,
  onToggleFollowUp,
  dashboardExtensionItems = [],
  buildExtensionSdkContext,
  onReportExtensionError,
}: OverviewPageProps) {
  const { t } = useI18n();
  const [chartWindow, setChartWindow] = useState<'6M' | '8M'>('8M');

  const totalLeads = performanceReport.summary.totalLeads;
  const newLeads = leads.filter((l) => l.status === 'New').length;
  const qualifiedLeads = leads.filter((l) =>
    ['Qualified', 'Negotiation', 'Won'].includes(l.status)
  ).length;

  const visibleMonthlyData =
    chartWindow === '6M' ? monthlyData.slice(-6) : monthlyData;

  const recentLeads = [...leads]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);

  const upcomingFollowUps = followUps
    .filter((f) => !f.completed)
    .slice(0, 4);

  const currencyFormat = (value: number) => formatCurrency(value, currency);

  const kpis: Array<{
    key: string;
    label: string;
    raw: number | null;
    format: (value: number) => string;
    fallback: string;
    sub: string;
    accent: string;
  }> = [
    {
      key: 'total',
      label: t('dash.kpi.totalLeads'),
      raw: totalLeads,
      format: intFormat,
      fallback: '—',
      sub:
        totalLeads === 0
          ? t('dash.kpi.noLeads')
          : t('dash.kpi.activeOpportunities', { count: performanceReport.summary.activeLeads }),
      accent: 'bg-gradient-to-l from-brand-500/40 via-brand-400 to-brand-300/50',
    },
    {
      key: 'new',
      label: t('dash.kpi.newLeads'),
      raw: newLeads,
      format: intFormat,
      fallback: '—',
      sub: t('dash.kpi.stageNew'),
      accent: 'bg-gradient-to-l from-brand-500/40 via-brand-400 to-brand-300/50',
    },
    {
      key: 'qualified',
      label: t('dash.kpi.qualified'),
      raw: qualifiedLeads,
      format: intFormat,
      fallback: '—',
      sub: t('dash.kpi.shareOfTotal', {
        percent: Math.round((qualifiedLeads / Math.max(totalLeads, 1)) * 100),
      }),
      accent: 'bg-gradient-to-l from-brand-500/40 via-brand-400 to-brand-300/50',
    },
    {
      key: 'conversion',
      label: t('dash.kpi.conversion'),
      raw: performanceReport.summary.overallConversionRate,
      format: percentFormat,
      fallback: '—',
      sub: t('dash.kpi.wonLost', {
        won: performanceReport.summary.wonLeads,
        lost: performanceReport.summary.lostLeads,
      }),
      accent: 'bg-gradient-to-l from-brand-500/40 via-brand-400 to-brand-300/50',
    },
    {
      key: 'budget',
      label: t('dash.kpi.wonBudget'),
      raw: performanceReport.revenue.estimatedWonBudget,
      format: currencyFormat,
      fallback: '—',
      sub: t('dash.kpi.onWonLeads'),
      accent: 'bg-gradient-to-l from-brand-500/40 via-brand-400 to-brand-300/50',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top context row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-xl text-sm leading-relaxed text-fg-muted">{t('dash.subtitle')}</p>
        <div className="flex items-center gap-2.5">
          <div className="flex items-center rounded-lg border border-hairline bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setChartWindow('6M')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                chartWindow === '6M'
                  ? 'bg-ink-800 text-white'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              {t('dash.months6')}
            </button>
            <button
              type="button"
              onClick={() => setChartWindow('8M')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                chartWindow === '8M'
                  ? 'bg-ink-800 text-white'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              {t('dash.months8')}
            </button>
          </div>
          <button
            type="button"
            onClick={onAddLead}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-400 px-4 py-2 text-xs font-medium text-ink-950 hover:bg-brand-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            {t('dash.addLead')}
          </button>
        </div>
      </div>

      {/* Daily Sales Briefing (Company Admins & Sales Managers only) */}
      {(userRole === 'company_admin' || userRole === 'sales_manager') && (
        <DailyBriefingPanel
          briefing={dailyBriefing}
          loading={briefingLoading}
          onRefresh={() => onRefreshBriefing?.()}
          onNavigate={onNavigate}
        />
      )}

      {/* 5 KPI Cards */}
      <section aria-label={t('dash.kpi.totalLeads')}>
        <Stagger className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
          {kpis.map((kpi) => (
            <StaggerItem
              key={kpi.key}
              className="group card card-interactive relative overflow-hidden p-4 sm:p-5"
            >
              <span
                className={`absolute inset-x-0 top-0 h-[3px] ${kpi.accent}`}
                aria-hidden="true"
              />
              <p className="stat-label">{kpi.label}</p>
              {loading ? (
                <>
                  <span className="sr-only">{t('dash.kpi.loading')}</span>
                  <div
                    aria-hidden="true"
                    className="mt-2 h-6 w-20 animate-pulse rounded-md bg-surface-muted sm:h-7 sm:w-24"
                  />
                  <div
                    aria-hidden="true"
                    className="mt-2.5 h-3 w-28 animate-pulse rounded bg-surface-muted"
                  />
                </>
              ) : (
                <>
                  {kpi.key === 'conversion' ? (
                    <div className="mt-2 flex items-center gap-2.5">
                      <ConversionRing value={kpi.raw} />
                      <p className="stat-hero whitespace-nowrap text-[22px] leading-tight sm:text-2xl xl:text-[26px]">
                        {kpi.raw !== null && Number.isFinite(kpi.raw) ? (
                          <CountUp value={kpi.raw} format={kpi.format} fallback={kpi.fallback} />
                        ) : (
                          kpi.fallback
                        )}
                      </p>
                    </div>
                  ) : (
                    <p className="stat-hero mt-2 whitespace-nowrap text-[22px] leading-tight sm:text-2xl xl:text-[28px]">
                      {kpi.raw !== null && Number.isFinite(kpi.raw) ? (
                        <CountUp value={kpi.raw} format={kpi.format} fallback={kpi.fallback} />
                      ) : (
                        kpi.fallback
                      )}
                    </p>
                  )}
                  <p className="mt-2 text-[11px] font-medium leading-snug text-fg-subtle sm:text-xs">
                    {kpi.sub}
                  </p>
                </>
              )}
            </StaggerItem>
          ))}
        </Stagger>
      </section>

      {/* Lead Intelligence Summary (Calculated from Live Firestore Data) */}
      <section
        aria-label="Lead intelligence summary"
        className="card overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-3.5">
          <div>
            <h2 className="font-display text-base font-semibold text-fg">
              {t('dash.intel.title')}
            </h2>
            <p className="text-xs text-fg-subtle">
              {t('dash.intel.sub', {
                count: intelligenceSummary.evaluatedActiveLeadsCount,
              })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onInspectLeadsFilter({ temperature: 'All', interventionOnly: false })}
            className="inline-flex items-center gap-1 text-xs font-medium text-brand-300 hover:text-brand-300 whitespace-nowrap"
          >
            {t('dash.intel.openQueue')}
            <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
          </button>
        </div>

        <div className="grid grid-cols-2 divide-hairline sm:divide-x lg:grid-cols-4">
          <button
            type="button"
            onClick={() =>
              onInspectLeadsFilter({ temperature: 'Hot Lead', interventionOnly: false })
            }
            className="p-5 text-left hover:bg-surface-muted transition-colors"
          >
            <p className="text-xs font-medium text-fg-subtle">{t('dash.intel.hot')}</p>
            <p className="mt-1.5 font-display text-2xl font-bold text-emerald-700 tabular-nums">
              {intelligenceSummary.hotLeadsCount.toLocaleString('en-US')}
            </p>
            <p className="mt-1.5 text-xs text-fg-subtle">{t('dash.intel.hotSub')}</p>
          </button>

          <button
            type="button"
            onClick={() =>
              onInspectLeadsFilter({ temperature: 'At Risk', interventionOnly: false })
            }
            className="p-5 text-left hover:bg-surface-muted transition-colors"
          >
            <p className="text-xs font-medium text-fg-subtle">{t('dash.intel.atRisk')}</p>
            <p
              className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
                intelligenceSummary.atRiskLeadsCount > 0
                  ? 'text-rose-700'
                  : 'text-fg'
              }`}
            >
              {intelligenceSummary.atRiskLeadsCount.toLocaleString('en-US')}
            </p>
            <p className="mt-1.5 text-xs text-fg-subtle">
              {t('d2.staleRisk')}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('follow-ups')}
            className="p-5 text-left hover:bg-surface-muted transition-colors"
          >
            <p className="text-xs font-medium text-fg-subtle">{t('d2.overdueFollowUps')}</p>
            <p
              className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
                intelligenceSummary.overdueFollowUpsCount > 0
                  ? 'text-amber-700'
                  : 'text-fg'
              }`}
            >
              {intelligenceSummary.overdueFollowUpsCount.toLocaleString('en-US')}
            </p>
            <p className="mt-1.5 text-xs text-fg-subtle">
              {t('d2.acrossLeads', { count: intelligenceSummary.overdueFollowUpLeadsCount })}
            </p>
          </button>

          <button
            type="button"
            onClick={() =>
              onInspectLeadsFilter({ temperature: 'All', interventionOnly: true })
            }
            className="p-5 text-left hover:bg-surface-muted transition-colors"
          >
            <p className="text-xs font-medium text-fg-subtle">
              {t('d2.managerNeeded')}
            </p>
            <p
              className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
                intelligenceSummary.managerInterventionCount > 0
                  ? 'text-rose-700'
                  : 'text-fg'
              }`}
            >
              {intelligenceSummary.managerInterventionCount.toLocaleString('en-US')}
            </p>
            <p className="mt-1.5 text-xs text-fg-subtle">
              {t('d2.interventionHint')}
            </p>
          </button>
        </div>
      </section>

      {/* Phase 2: Revenue & Sales Performance Intelligence Engine */}
      <SalesPerformanceDashboard
        report={performanceReport}
        currency={currency}
        onNavigate={onNavigate}
      />

      {/* Phase 6: Predictive Sales Intelligence Engine */}
      <PredictiveIntelligenceSection
        report={predictiveReport}
        leads={leads}
        currency={currency}
        onSelectLead={onSelectLead}
        onNavigate={onNavigate}
      />

      {/* Phase 7: Installed Marketplace Dashboard Widgets */}
      {buildExtensionSdkContext && dashboardExtensionItems.length > 0 && (
        <ExtensionSlotHost
          slot="dashboard_widget"
          items={dashboardExtensionItems}
          buildSdkContext={buildExtensionSdkContext}
          onSelectLeadId={(leadId) => {
            const match = leads.find((l) => l.id === leadId);
            if (match) onSelectLead(match);
          }}
          onNavigate={onNavigate}
          onReportError={onReportExtensionError}
        />
      )}

      {/* Historical Trends Row */}
      <section aria-label="Historical trends" className="space-y-4">
        {!performanceReport.revenue.hasHistoricalTrends && leads.length > 0 && (
          <div className="flex items-start gap-2.5 card px-5 py-3 text-xs text-fg-muted">
            <Info className="h-4 w-4 shrink-0 text-brand-300 mt-0.5" />
            <p>
              <strong className="font-semibold text-fg">
                {t('d2.historyAvail')}
              </strong>{' '}
              العملاء المسجّلون يغطّون{' '}
              {performanceReport.revenue.historicalMonthsCount === 1
                ? 'شهر ميلادي واحد فقط'
                : `${performanceReport.revenue.historicalMonthsCount} أشهر ميلادية`}
              ، فلا يمكن استنتاج موسمية أو اتجاهات طويلة المدى بعد.
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <div className="card p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-fg">
                  {t('dash.leadsGrowth')}
                </h2>
                <p className="text-xs text-fg-subtle">
                  {t('dash.leadsGrowthSub')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('analytics')}
                className="inline-flex items-center gap-1 text-xs font-medium text-brand-300 hover:text-brand-300 whitespace-nowrap"
              >
                {t('d2.fullAnalytics')}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            {leads.length === 0 ? (
              <p className="py-12 text-center text-xs text-fg-subtle">
                {loading
                  ? 'Loading monthly lead trends...'
                  : 'No dated lead records available yet for historical trend visualization.'}
              </p>
            ) : (
              <LeadsGrowthChart data={visibleMonthlyData} />
            )}
          </div>

          <div className="card p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-fg">
                  {t('d2.wonPacing')}
                </h2>
                <p className="text-xs text-fg-subtle">
                  {t('d2.wonPacingHint')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('pipeline')}
                className="inline-flex items-center gap-1 text-xs font-medium text-brand-300 hover:text-brand-300 whitespace-nowrap"
              >
                {t('d2.openPipeline')}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            {leads.length === 0 ? (
              <p className="py-12 text-center text-xs text-fg-subtle">
                {loading
                  ? 'Loading budget pacing...'
                  : 'No lead budget records available yet for historical comparison.'}
              </p>
            ) : (
              <SalesPerformanceChart data={visibleMonthlyData} currency={currency} />
            )}
          </div>
        </div>
      </section>

      {/* Recent Leads + Upcoming Follow-ups */}
      <section className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 card overflow-hidden">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-fg">
                {t('d2.recentLeads')}
              </h2>
              <p className="text-xs text-fg-subtle">{t('d2.latestOpps')}</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('leads')}
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-300 hover:text-brand-300 whitespace-nowrap"
            >
              {t('d2.viewAllLeads')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {loading && leads.length === 0 ? (
            <TableLoadingSkeleton rows={4} />
          ) : recentLeads.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-fg">{t('d2.noLeadsYet')}</p>
              <p className="mt-1 text-xs text-fg-subtle">
                {t('d2.firstLeadHint')}
              </p>
              <button
                type="button"
                onClick={onAddLead}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-brand-400 px-4 py-2 text-xs font-medium text-ink-950 hover:bg-brand-300"
              >
                <Plus className="h-4 w-4" />
                {t('d2.addFirstLead')}
              </button>
            </div>
          ) : (
              <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-hairline bg-surface-muted text-[11px] font-semibold text-fg-subtle">
                    <th className="py-2.5 pl-5 pr-3">{t('d2.customer')}</th>
                    <th className="py-2.5 px-3 hidden sm:table-cell">{t('d2.intelligence')}</th>
                    <th className="py-2.5 px-3 hidden md:table-cell">{t('d2.owner')}</th>
                    <th className="py-2.5 px-3">{t('d2.stage')}</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">{t('d2.budget')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline text-sm">
                  {recentLeads.map((lead) => {
                    const rep = teamMembers.find((m) => m.uid === lead.assignedTo);
                    const statusMeta = LEAD_STATUS_META[lead.status];
                    const intel = intelligenceMap.get(lead.id);
                    const tempMeta = intel ? LEAD_TEMPERATURE_META[intel.temperature] : null;
                    return (
                      <tr
                        key={lead.id}
                        onClick={() => onSelectLead(lead)}
                        className="cursor-pointer hover:bg-surface-muted transition-colors"
                      >
                        <td className="py-3 pl-5 pr-3">
                          <p className="font-medium text-fg">{lead.fullName}</p>
                          <p className="text-xs text-fg-subtle">
                            {lead.accountName || lead.email}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-xs hidden sm:table-cell">
                          {intel && tempMeta ? (
                            <span className="font-mono font-semibold text-fg tabular-nums">
                              {intel.score}{' '}
                              <span className={`font-sans ${tempMeta.textClass}`}>
                                · {intel.temperatureI18nKey ? t(intel.temperatureI18nKey as never) : intel.temperature}
                              </span>
                            </span>
                          ) : (
                            <span className="text-fg-subtle">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 hidden md:table-cell">
                          <div className="flex items-center gap-2">
                            {rep && (
                              <Avatar
                                src={rep.avatarUrl}
                                name={rep.fullName}
                                initials={rep.initials}
                                size="xs"
                              />
                            )}
                            <span className="text-xs text-fg-muted">
                              {rep?.fullName ?? 'Unassigned'}
                            </span>
                          </div>
                        </td>
                        <td className={`py-3 px-3 text-xs font-semibold ${statusMeta.textClass}`}>
                          {t(('stage.' + String(lead.status)) as never)}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-xs font-semibold text-fg tabular-nums">
                          {formatCurrency(lead.budget, currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
              <div className="md:hidden divide-y divide-hairline">
                {recentLeads.map((lead) => {
                  const intel = intelligenceMap.get(lead.id);
                  const statusMeta = LEAD_STATUS_META[lead.status];
                  return (
                    <div key={lead.id} onClick={() => onSelectLead(lead)} className="p-3 space-y-1.5 cursor-pointer active:bg-canvas">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-fg truncate">{lead.fullName}</p>
                        <p className="font-mono text-xs font-semibold text-fg shrink-0">{formatCurrency(lead.budget, currency)}</p>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-fg-subtle truncate">{lead.accountName || lead.email}</span>
                        <span className={`font-semibold shrink-0 ${statusMeta.textClass}`}>{t(('stage.' + String(lead.status)) as never)}</span>
                      </div>
                      {intel ? (
                        <p className="text-[11px] text-fg-subtle">{t('leads.cardScoreTemp')}: <span className="font-mono font-semibold text-fg-muted">{intel.score}</span></p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              </>
          )}
        </div>

        {/* Upcoming Follow-ups */}
        <div className="card overflow-hidden flex flex-col">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-fg">
                {t('d2.upcomingFollowUps')}
              </h2>
              <p className="text-xs text-fg-subtle">{t('d2.upcomingFollowUpsSub')}</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('follow-ups')}
              className="text-xs font-medium text-brand-300 hover:text-brand-300 whitespace-nowrap"
            >
              {t('d2.seeQueue')}
            </button>
          </div>

          <div className="divide-y divide-hairline flex-1">
            {upcomingFollowUps.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-fg-subtle">
                {t('d2.noFollowUps')}
              </div>
            ) : (
              upcomingFollowUps.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start gap-3 px-5 py-3.5 hover:bg-surface-muted transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onToggleFollowUp(item)}
                    aria-label={`Mark "${item.title}" as completed`}
                    className="mt-0.5 text-fg-subtle hover:text-brand-300 transition-colors shrink-0"
                  >
                    {item.completed ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <Circle className="h-4 w-4" />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-fg leading-snug">
                      {item.title}
                    </p>
                    <p className="mt-1 text-xs text-fg-subtle">
                      {item.leadName}
                      {item.leadAccount ? ` · ${item.leadAccount}` : ''}
                    </p>
                    <div className="mt-1.5 flex items-center gap-2 font-mono text-[11px] text-fg-subtle tabular-nums">
                      <CalendarClock className="h-3 w-3 text-fg-subtle" />
                      <span>
                        {formatShortDate(item.dueDate)} · {item.dueTime}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          item.priority === 'High' ? 'text-amber-700 font-semibold' : ''
                        }
                      >
                        {item.priority}
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Recent Activity Timeline */}
      <section aria-label="Recent activity timeline">
        <div className="card overflow-hidden">
          <div className="border-b border-hairline px-5 py-4">
            <h2 className="font-display text-base font-semibold text-fg">
              {t('d2.activityTimeline')}
            </h2>
            <p className="text-xs text-fg-subtle">
              {t('d2.activityHint')}
            </p>
          </div>
          {activities.length === 0 ? (
            <p className="px-5 py-10 text-center text-xs text-fg-subtle">
              {t('d2.noActivities')}
            </p>
          ) : (
            <div className="divide-y divide-hairline">
              {activities.slice(0, 6).map((activity) => {
                const actor = teamMembers.find((m) => m.uid === activity.createdBy);
                return (
                  <div key={activity.id} className="flex items-start gap-3 px-5 py-3.5">
                    <Avatar
                      src={actor?.avatarUrl}
                      name={activity.createdByName}
                      initials={
                        actor?.initials ?? activity.createdByName.slice(0, 2).toUpperCase()
                      }
                      size="xs"
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-fg-muted leading-relaxed">
                        <span className="font-semibold text-fg">
                          {activity.createdByName}
                        </span>{' '}
                        · <span className="font-medium text-fg">{activity.leadName}</span>:{' '}
                        {formatActivitySummary(activity, t)}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-fg-subtle">
                        {formatRelativeTime(activity.createdAt)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
