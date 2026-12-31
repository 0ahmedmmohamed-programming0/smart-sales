import {
  AlertTriangle,
  ArrowRight,
  BarChart2,
  Clock,
  Info,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { NavRoute, WorkspaceSettings } from '../../types/crm';
import type {
  InsightSeverity,
  PerformanceIntelligenceReport,
  TrendDirection,
} from '../../types/performanceIntelligence';
import { formatCurrency, LEAD_STATUS_META } from '../../utils/formatters';
import { Avatar } from '../ui/Avatar';
import { useI18n } from '../../i18n';

interface SalesPerformanceDashboardProps {
  report: PerformanceIntelligenceReport;
  currency: WorkspaceSettings['currency'];
  onNavigate: (route: NavRoute) => void;
}

const SEVERITY_META: Record<
  InsightSeverity,
  { label: string; textClass: string; borderClass: string }
> = {
  critical: {
    label: 'Critical',
    textClass: 'text-rose-700',
    borderClass: 'border-rose-200',
  },
  warning: {
    label: 'Attention',
    textClass: 'text-amber-700',
    borderClass: 'border-amber-200',
  },
  positive: {
    label: 'Positive',
    textClass: 'text-emerald-700',
    borderClass: 'border-emerald-200',
  },
  info: {
    label: 'Advisory',
    textClass: 'text-blue-700',
    borderClass: 'border-blue-200',
  },
};

function formatResponseHours(hours: number | null): string {
  if (hours === null) return '—';
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function renderTrendLabel(direction: TrendDirection, t: ReturnType<typeof useI18n>['t']) {
  if (direction === 'improving') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
        <TrendingUp className="h-3.5 w-3.5" />
        {t('perf.trend.improving')}
      </span>
    );
  }
  if (direction === 'declining') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700">
        <TrendingDown className="h-3.5 w-3.5" />
        {t('perf.trend.declining')}
      </span>
    );
  }
  if (direction === 'stable') {
    return <span className="text-xs font-medium text-slate-700">{t('perf.trend.steady')}</span>;
  }
  return <span className="text-xs text-slate-400">{t('perf.trend.insufficient')}</span>;
}

export function SalesPerformanceDashboard({
  report,
  currency,
  onNavigate,
}: SalesPerformanceDashboardProps) {
  const { t } = useI18n();
  const { summary, pipeline, leadSources, revenue, teamPerformance, insights, scope } =
    report;

  return (
    <div className="space-y-6">
      {/* Revenue & Execution Intelligence Overview */}
      <section
        aria-label={t('perf.revenueAria')}
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('perf.revenueTitle')}
            </h2>
            <p className="text-xs text-slate-500">
              {scope === 'company'
                ? t('perf.subtitle')
                : 'Personal pipeline execution and conversion analytics (scoped to your leads)'}
            </p>
          </div>
          <span className="text-[11px] font-medium text-slate-500">
            {scope === 'company' ? t('d2.companyScope') : t('d2.personalScope')} · {t('d2.liveData')}
          </span>
        </div>

        {/* Honest Financial Data Scope Notice */}
        <div className="flex items-start gap-2.5 border-b border-slate-100 bg-slate-50/70 px-5 py-3 text-xs text-slate-600">
          <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
          <p className="leading-relaxed">
            <strong className="font-semibold text-slate-800">
              {t('perf.noticeLabel')}
            </strong>{' '}
            {t('perf.limitationSummary')}
          </p>
        </div>

        {/* 4 Executive Revenue & Execution Indicators */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">
              {t('perf.activePipelineBudget')}
            </p>
            <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
              {formatCurrency(revenue.estimatedActivePipelineBudget, currency)}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
              {t('pi.activeLeadsBudget', { count: summary.activeLeads, percent: revenue.budgetCoveragePercent })}
            </p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">
              {t('pi.wonLeadBudgets')}
            </p>
            <p className="mt-1.5 font-display text-2xl font-bold text-emerald-700 tabular-nums">
              {formatCurrency(revenue.estimatedWonBudget, currency)}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
              {t('pi.wonVsLostShort', { won: revenue.wonCount, lost: revenue.lostCount })}
              {revenue.decidedWinRate !== null
                ? ' ' + t('pi.winRate', { rate: revenue.decidedWinRate })
                : ''}
            </p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">
              {t('pi.followUpCompletion')}
            </p>
            <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
              {summary.followUpCompletionRate !== null
                ? `${summary.followUpCompletionRate}%`
                : '—'}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
              {summary.totalFollowUps > 0
                ? t('pi.completedOfOverdue2', { done: summary.completedFollowUps, total: summary.totalFollowUps, overdue: summary.overdueFollowUps })
                : t('pi.noFollowUps')}
            </p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">
              {t('pi.avgFirstContact')}
            </p>
            <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
              {formatResponseHours(summary.avgHoursToFirstContact)}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
              {summary.firstContactSampleSize > 0
                ? t('pi.measuredAcross', { count: summary.firstContactSampleSize })
                : t('pi.noContactTs')}
            </p>
          </div>
        </div>
      </section>

      {/* Management Insights */}
      <section
        aria-label={t('perf.insightsAria')}
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('perf.insightsTitle')}
            </h2>
            <p className="text-xs text-slate-500">
              {t('perf.insightsSub')}
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {t('perf.insightsCount', { count: insights.length })}
          </span>
        </div>

        {summary.totalLeads === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            {t('perf.insightsEmpty')}
          </div>
        ) : insights.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            {t('perf.insightsNone')}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:gap-px bg-slate-100">
            {insights.map((insight) => {
              const sev = SEVERITY_META[insight.severity];
              const ins = insight.i18nKey
                ? {
                    title: t((insight.i18nKey + '.title') as never, insight.i18nParams),
                    what: t((insight.i18nKey + '.what') as never, insight.i18nParams),
                    why: t((insight.i18nKey + '.why') as never, insight.i18nParams),
                    action: t((insight.i18nKey + '.action') as never, insight.i18nParams),
                    metrics: insight.supportingMetrics.map((m, i) => t((insight.i18nKey + '.m' + (i + 1)) as never, insight.i18nParams)),
                  }
                : {
                    title: insight.title,
                    what: insight.whatDataShows,
                    why: insight.whyItMatters,
                    action: insight.recommendedAction,
                    metrics: insight.supportingMetrics,
                  };
              return (
                <article
                  key={insight.id}
                  className="bg-white p-5 space-y-2.5 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                        {ins.title}
                      </h3>
                      <span className={`text-xs font-semibold shrink-0 ${sev.textClass}`}>
                        {t(('perf.sev.' + insight.severity) as never)}
                      </span>
                    </div>

                    <div className="space-y-1.5 text-xs text-slate-600 leading-relaxed">
                      <p>
                        <span className="font-semibold text-slate-800">{t('perf.whatDataShows')}</span>
                        {ins.what}
                      </p>
                      <p>
                        <span className="font-semibold text-slate-800">{t('perf.whyItMatters')}</span>
                        {ins.why}
                      </p>
                      <p>
                        <span className="font-semibold text-slate-800">{t('perf.recommendedAction')}</span>
                        {ins.action}
                      </p>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-slate-500 tabular-nums">
                    {ins.metrics.map((metric, idx) => (
                      <span key={metric} className="inline-flex items-center gap-2">
                        {idx > 0 && <span aria-hidden="true">·</span>}
                        <span>{metric}</span>
                      </span>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Pipeline Intelligence + Lead Source Intelligence */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Pipeline Stage Intelligence */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {t('perf.pipelineTitle')}
              </h2>
              <p className="text-xs text-slate-500">
                {t('perf.pipelineSub')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('pipeline')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              {t('perf.pipelineBoard')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="p-5 space-y-4 flex-1">
            {/* Key Stage Snapshot */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 text-xs">
              <div>
                <span className="text-slate-500">{t('perf.activeLeads')}</span>
                <p className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums">
                  {pipeline.totalActiveLeads}
                </p>
              </div>
              <div>
                <span className="text-slate-500">{t('perf.qualified')}</span>
                <p className="mt-0.5 font-mono text-base font-bold text-indigo-700 tabular-nums">
                  {pipeline.qualifiedLeads}
                </p>
              </div>
              <div>
                <span className="text-slate-500">{t('perf.negotiation')}</span>
                <p className="mt-0.5 font-mono text-base font-bold text-amber-700 tabular-nums">
                  {pipeline.negotiationLeads}
                </p>
              </div>
              <div>
                <span className="text-slate-500">{t('perf.wonLost')}</span>
                <p className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums">
                  {pipeline.wonLeads} / {pipeline.lostLeads}
                </p>
              </div>
            </div>

            {pipeline.totalLeads === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {t('perf.pipelineEmpty')}
              </p>
            ) : (
              <div className="space-y-3">
                {pipeline.stages.map((row) => {
                  const meta = LEAD_STATUS_META[row.stage];
                  return (
                    <div key={t(('stage.' + row.stage) as never)}>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1">
                        <div className="flex items-center gap-2">
                          <span className={`font-semibold ${meta.textClass}`}>
                            {t(('stage.' + row.stage) as never)}
                          </span>
                          {row.stuckCount > 0 && (
                            <span className="text-[11px] font-medium text-rose-700">
                              · {t('perf.stuck', { count: row.stuckCount })}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3 font-mono text-slate-600 tabular-nums">
                          <span>
                            {row.count} ({row.sharePercent}%)
                          </span>
                          <span className="font-semibold text-slate-900 w-24 text-right">
                            {formatCurrency(row.estimatedBudget, currency, true)}
                          </span>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-blue-600"
                          style={{
                            width: `${row.count > 0 ? Math.max(row.sharePercent, 4) : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Bottleneck & Stage History Explanation */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                <span>{t('perf.bottleneckTitle')}</span>
              </div>
              {pipeline.bottlenecks.length > 0 ? (
                <ul className="space-y-1 text-slate-600 list-disc pl-4">
                  {pipeline.bottlenecks.map((b) => (
                    <li key={b.stage}>
                      {b.i18nKey
                        ? t(b.i18nKey as never, { ...((b.i18nParams || {}) as Record<string, string | number>), stage: t(('stage.' + b.stage) as never) })
                        : b.reason}
                    </li>
                  ))}
                </ul>
              ) : pipeline.highestConcentrationStage ? (
                <p className="text-slate-600">
                  {t('perf.highestConcentration', { stage: t(('stage.' + pipeline.highestConcentrationStage) as never) })}
                </p>
              ) : (
                <p className="text-slate-500">{t('perf.bottleneckNone')}</p>
              )}
              {!pipeline.hasSufficientStageHistory && pipeline.totalActiveLeads > 0 && (
                <p className="text-[11px] text-slate-500">
                  {t('perf.stageHistoryNote')}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Lead Source Intelligence */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {t('perf.sourceTitle')}
              </h2>
              <p className="text-xs text-slate-500">
                {t('perf.sourceSub')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              {t('perf.fullAnalytics')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="hidden md:block overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pl-5 pr-3">{t('perf.th.source')}</th>
                  <th className="py-2.5 px-2.5 text-right">{t('perf.th.leads')}</th>
                  <th className="py-2.5 px-2.5 text-right">{t('perf.th.qual')}</th>
                  <th className="py-2.5 px-2.5 text-right">{t('perf.wonLost')}</th>
                  <th className="py-2.5 px-2.5 text-right">{t('perf.th.conv')}</th>
                  <th className="py-2.5 pl-2.5 pr-5">{t('perf.th.qualitySignal')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {leadSources.sources.map((src) => {
                  const verdictColor =
                    src.qualityVerdict === 'Strong Performer'
                      ? 'text-emerald-700'
                      : src.qualityVerdict === 'High Volume / Low Conversion'
                        ? 'text-rose-700'
                        : src.qualityVerdict === 'Developing'
                          ? 'text-amber-700'
                          : 'text-slate-400';

                  return (
                    <tr key={t(('source.' + src.source) as never)} className="hover:bg-slate-50/70">
                      <td className="py-3 pl-5 pr-3">
                        <p className="font-semibold text-slate-900 whitespace-nowrap">
                          {t(('source.' + src.source) as never)}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {t('perf.wonEst', { amount: formatCurrency(src.estimatedWonBudget, currency, true) })}
                        </p>
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-slate-700 tabular-nums">
                        {src.totalLeads}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-slate-700 tabular-nums">
                        {src.qualifiedLeads}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {src.wonLeads} / {src.lostLeads}
                      </td>
                      <td className="py-3 px-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {src.conversionRate !== null ? `${src.conversionRate}%` : '—'}
                      </td>
                      <td className={`py-3 pl-2.5 pr-5 font-medium whitespace-nowrap ${verdictColor}`}>
                        {t(('verdict.' + src.qualityVerdict) as never)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="divide-y divide-slate-100 md:hidden">
            {leadSources.sources.map((src) => {
              const verdictColor =
                src.qualityVerdict === 'Strong Performer'
                  ? 'text-emerald-700'
                  : src.qualityVerdict === 'High Volume / Low Conversion'
                    ? 'text-rose-700'
                    : src.qualityVerdict === 'Developing'
                      ? 'text-amber-700'
                      : 'text-slate-400';
              return (
                <div key={t(('source.' + src.source) as never)} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">
                        {t(('source.' + src.source) as never)}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {t('perf.wonEst', { amount: formatCurrency(src.estimatedWonBudget, currency, true) })}
                      </p>
                    </div>
                    <span className={`shrink-0 text-[11px] font-medium ${verdictColor}`}>
                      {t(('verdict.' + src.qualityVerdict) as never)}
                    </span>
                  </div>
                  <dl className="mt-2 grid grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <dt className="text-slate-500">{t('perf.th.leads')}</dt>
                      <dd className="font-mono font-semibold text-slate-900 tabular-nums">{src.totalLeads}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">{t('perf.th.qual')}</dt>
                      <dd className="font-mono font-semibold text-slate-900 tabular-nums">{src.qualifiedLeads}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">{t('perf.wonLost')}</dt>
                      <dd className="whitespace-nowrap font-mono font-semibold text-slate-900 tabular-nums">
                        {src.wonLeads} / {src.lostLeads}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">{t('perf.th.conv')}</dt>
                      <dd className="font-mono font-semibold text-slate-900 tabular-nums">{src.conversionRate !== null ? `${src.conversionRate}%` : '—'}</dd>
                    </div>
                  </dl>
                </div>
              );
            })}
          </div>

          <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-3 text-[11px] text-slate-500 flex items-center gap-2">
            <BarChart2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span>
              {leadSources.topConvertingSource
                ? `Top converting channel: ${leadSources.topConvertingSource}.`
                : t('perf.channelNoteShort')}{' '}
              {t('perf.channelNote')}
            </span>
          </div>
        </div>
      </section>

      {/* Team Performance Comparison (RBAC-Scoped) */}
      <section
        aria-label={t('perf.teamAria')}
        className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              {scope === 'company' ? t('perf.teamTitle') : t('perf.myMetrics')}
            </h2>
            <p className="text-xs text-slate-500">
              {t('perf.teamSub')}
            </p>
          </div>
          {scope === 'company' && (
            <button
              type="button"
              onClick={() => onNavigate('team')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              {t('perf.teamDirectory')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {teamPerformance.length === 0 ? (
          <p className="px-5 py-10 text-center text-xs text-slate-500">
            {t('perf.teamEmpty')}
          </p>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                    <th className="py-2.5 pl-5 pr-3">{t('perf.th.rep')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.th.assigned')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.wonLost')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.th.activities')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.th.followUpRate')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.th.overdue')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.th.firstTouch')}</th>
                    <th className="py-2.5 px-3 text-right">{t('perf.th.convRate')}</th>
                    <th className="py-2.5 px-3">{t('perf.th.trend30')}</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">{t('perf.th.wonBudget')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {teamPerformance.map((rep) => (
                    <tr key={rep.uid} className="hover:bg-slate-50/70">
                      <td className="py-3.5 pl-5 pr-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar
                            src={rep.avatarUrl}
                            name={rep.fullName}
                            initials={rep.initials}
                            size="xs"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 truncate">
                              {rep.fullName}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {rep.region === 'Global' ? t('dash.allBranches') : rep.region}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono text-slate-800 tabular-nums">
                        {rep.totalAssignedLeads}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {rep.wonLeads} / {rep.lostLeads}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono text-slate-700 tabular-nums">
                        {rep.completedActivities}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono text-slate-700 tabular-nums">
                        {rep.followUpCompletionRate !== null
                          ? `${rep.followUpCompletionRate}%`
                          : '—'}
                      </td>
                      <td
                        className={`py-3.5 px-3 text-right font-mono font-semibold tabular-nums ${
                          rep.overdueFollowUps > 0 ? 'text-rose-700' : 'text-slate-600'
                        }`}
                      >
                        {rep.overdueFollowUps}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono text-slate-700 tabular-nums">
                        {formatResponseHours(rep.avgHoursToFirstContact)}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {rep.conversionRate !== null ? `${rep.conversionRate}%` : '—'}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap" title={rep.trendDetail}>
                        {renderTrendLabel(rep.trendDirection, t)}
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatCurrency(rep.estimatedWonBudget, currency, true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {teamPerformance.map((rep) => (
                <div key={rep.uid} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar
                        src={rep.avatarUrl}
                        name={rep.fullName}
                        initials={rep.initials}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 truncate">
                          {rep.fullName}
                        </p>
                        <p className="text-[11px] text-slate-500">{rep.region === 'Global' ? t('dash.allBranches') : rep.region}</p>
                      </div>
                    </div>
                    {renderTrendLabel(rep.trendDirection, t)}
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 font-mono tabular-nums">
                    <div>
                      <span className="block font-sans text-[10px] text-slate-500">
                        Leads / Won
                      </span>
                      <span className="font-semibold text-slate-900">
                        {rep.totalAssignedLeads} / {rep.wonLeads}
                      </span>
                    </div>
                    <div>
                      <span className="block font-sans text-[10px] text-slate-500">
                        Overdue
                      </span>
                      <span
                        className={`font-semibold ${
                          rep.overdueFollowUps > 0 ? 'text-rose-700' : 'text-slate-900'
                        }`}
                      >
                        {rep.overdueFollowUps}
                      </span>
                    </div>
                    <div>
                      <span className="block font-sans text-[10px] text-slate-500">
                        First Touch
                      </span>
                      <span className="font-semibold text-slate-900 inline-flex items-center gap-1">
                        <Clock className="h-3 w-3 text-slate-400" />
                        {formatResponseHours(rep.avgHoursToFirstContact)}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
