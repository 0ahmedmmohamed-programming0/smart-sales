import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Info,
  Search,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  Lead,
  LeadSource,
  MonthlyPerformancePoint,
  NavRoute,
  UserRole,
  WorkspaceSettings,
} from '../types/crm';
import type {
  EnterpriseIntelligenceReport,
  NlCrmQueryResponse,
  ReportingPeriodPreset,
} from '../types/enterprise';
import type {
  ControlledExtensionModule,
  ExtensionSdkContext,
  ResolvedCatalogExtension,
} from '../types/marketplace';
import {
  fetchIntelligenceReport,
  runNaturalLanguageCrmQuery,
} from '../services/enterpriseApi';
import {
  exportEnterpriseReportToPdf,
  exportEnterpriseReportToXlsx,
} from '../utils/exportReports';
import {
  formatCurrency,
  LEAD_STATUS_META,
  PIPELINE_STAGES,
} from '../utils/formatters';
import {
  LeadsGrowthChart,
  SalesPerformanceChart,
} from '../components/charts/DashboardCharts';
import { useI18n } from '../i18n';
import { ExtensionSlotHost } from '../components/marketplace/ExtensionSlotHost';
import { ErrorBanner } from '../components/ui/DataState';

import type { EffectiveAgentPermissions } from '../services/agents/agentAuthorization';

interface AnalyticsPageProps {
  companyName?: string;
  currentUserRole?: UserRole;
  effectivePermissions?: EffectiveAgentPermissions | null;
  leads: Lead[];
  monthlyData: MonthlyPerformancePoint[];
  currency: WorkspaceSettings['currency'];
  analyticsExtensionItems?: Array<{
    entry: ResolvedCatalogExtension;
    module: ControlledExtensionModule | null;
  }>;
  buildExtensionSdkContext?: (
    entry: ResolvedCatalogExtension
  ) => ExtensionSdkContext | null;
  onReportExtensionError?: (extensionId: string, message: string) => void;
  onNavigate?: (route: NavRoute) => void;
}

const LEAD_SOURCES: LeadSource[] = [
  'Inbound Web',
  'LinkedIn',
  'Partner Referral',
  'Outbound',
  'Product Trial',
];

function insightParams(
  ins: { keyPrefix?: string; params?: Record<string, string | number> },
  t: (key: never, params?: Record<string, string | number>) => string
): Record<string, string | number> {
  const params: Record<string, string | number> = { ...(ins.params || {}) };
  if (ins.keyPrefix === 'ins.bottleneck' && params.stage) {
    params.stage = t(('stage.' + String(params.stage)) as never);
  }
  return params;
}


export function AnalyticsPage({
  companyName = 'SmartSales AI',
  currentUserRole = 'sales_rep',
  effectivePermissions,
  leads,
  monthlyData,
  currency,
  analyticsExtensionItems = [],
  buildExtensionSdkContext,
  onReportExtensionError,
  onNavigate,
}: AnalyticsPageProps) {
  const { t } = useI18n();
  const statusLabel = (s: string) => t(('stage.' + s) as never);
  const canAccessIntelligenceAgent = effectivePermissions
    ? Boolean(effectivePermissions.allowedAgents.sales_intelligence)
    : currentUserRole === 'company_admin' || currentUserRole === 'sales_manager';

  const [timeframe, setTimeframe] = useState<'8M' | '6M' | '4M'>('8M');
  const [period, setPeriod] = useState<ReportingPeriodPreset>('30d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [intelReport, setIntelReport] = useState<EnterpriseIntelligenceReport | null>(null);
  const [loadingIntel, setLoadingIntel] = useState(false);
  const [intelError, setIntelError] = useState<string | null>(null);

  const [nlQueryText, setNlQueryText] = useState('');
  const [nlResult, setNlResult] = useState<NlCrmQueryResponse | null>(null);
  const [nlLoading, setNlLoading] = useState(false);
  const [nlError, setNlError] = useState<string | null>(null);

  const loadIntelligenceReport = useCallback(async () => {
    if (!canAccessIntelligenceAgent) return;
    if (period === 'custom' && (!customStart || !customEnd)) return;
    setLoadingIntel(true);
    setIntelError(null);
    try {
      const report = await fetchIntelligenceReport({
        period,
        startDate: period === 'custom' ? customStart : undefined,
        endDate: period === 'custom' ? customEnd : undefined,
      });
      setIntelReport(report);
    } catch (err) {
      setIntelError(
        err instanceof Error ? err.message : 'Unable to load intelligence report.'
      );
    } finally {
      setLoadingIntel(false);
    }
  }, [canAccessIntelligenceAgent, period, customStart, customEnd]);

  useEffect(() => {
    void loadIntelligenceReport();
  }, [loadIntelligenceReport]);

  const handleRunNlQuery = async (e?: FormEvent, nextOffset = 0) => {
    e?.preventDefault();
    if (!nlQueryText.trim() || nlLoading) return;
    setNlLoading(true);
    setNlError(null);
    try {
      const res = await runNaturalLanguageCrmQuery({
        queryText: nlQueryText.trim(),
        offset: nextOffset,
        limit: 20,
      });
      if (nextOffset > 0 && nlResult) {
        setNlResult({
          ...res,
          records: [...nlResult.records, ...res.records],
        });
      } else {
        setNlResult(res);
      }
    } catch (err) {
      setNlError(
        err instanceof Error ? err.message : 'Natural language CRM query failed.'
      );
    } finally {
      setNlLoading(false);
    }
  };

  const chartSlice = useMemo(() => {
    if (timeframe === '4M') return monthlyData.slice(-4);
    if (timeframe === '6M') return monthlyData.slice(-6);
    return monthlyData;
  }, [monthlyData, timeframe]);

  const totalDealValue = leads.reduce((sum, l) => sum + l.budget, 0);
  const wonValue = leads
    .filter((l) => l.status === 'Won')
    .reduce((sum, l) => sum + l.budget, 0);
  const avgDealSize = leads.length > 0 ? Math.round(totalDealValue / leads.length) : 0;

  const stageBreakdown = PIPELINE_STAGES.map((stage) => {
    const items = leads.filter((l) => l.status === stage);
    const value = items.reduce((s, l) => s + l.budget, 0);
    const share = leads.length > 0 ? Math.round((items.length / leads.length) * 100) : 0;
    return { stage, count: items.length, value, share };
  });

  const sourceBreakdown = LEAD_SOURCES.map((source) => {
    const items = leads.filter((l) => l.source === source);
    const won = items.filter((l) => l.status === 'Won');
    const revenue = won.reduce((s, l) => s + l.budget, 0);
    const pipeline = items.reduce((s, l) => s + l.budget, 0);
    const winRate = items.length > 0 ? Math.round((won.length / items.length) * 100) : 0;
    return { source, count: items.length, winRate, revenue, pipeline };
  }).sort((a, b) => b.pipeline - a.pipeline);

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-slate-600">
          {t('an.subtitle')}
        </p>
        <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
          {(
            [
              { id: '4M', label: t('an.last4') },
              { id: '6M', label: t('an.last6') },
              { id: '8M', label: t('an.last8') },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTimeframe(opt.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                timeframe === opt.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Agent 3: Enterprise Intelligence, Exports & Natural Language CRM Explorer */}
      {canAccessIntelligenceAgent && (
        <section aria-label={t('an.reportAria')} className="space-y-5">
          {intelError && (
            <ErrorBanner message={intelError} onRetry={() => void loadIntelligenceReport()} />
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  {t('an.reportTitle')}
                </h2>
                <p className="text-xs text-slate-500">
                  {t('an.reportSubtitle')}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  {(
                    [
                      { id: 'today', label: t('an.today') },
                      { id: '7d', label: t('an.d7') },
                      { id: '30d', label: t('an.d30') },
                      { id: '90d', label: t('an.d90') },
                      { id: 'custom', label: t('an.custom') },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPeriod(p.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        period === p.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {intelReport && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        exportEnterpriseReportToPdf(intelReport, companyName, currency)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t('an.downloadPdf')}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        exportEnterpriseReportToXlsx(intelReport, companyName)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      {t('an.exportExcel')}
                    </button>
                  </>
                )}
              </div>
            </div>

            {period === 'custom' && (
              <div className="flex flex-wrap items-end gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">{t('an.startDate')}</label>
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="rounded-lg border border-slate-200 px-3 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">{t('an.endDate')}</label>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="rounded-lg border border-slate-200 px-3 py-1.5"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void loadIntelligenceReport()}
                  className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-medium text-white hover:bg-blue-700"
                >
                  {t('an.runReport')}
                </button>
              </div>
            )}

            {loadingIntel && !intelReport ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {t('an.computing')}
              </p>
            ) : intelReport ? (
              <div className="space-y-5">
                {/* 5-Part Explainable Intelligence Insights */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {intelReport.insights.map((ins) => {
                    const p = insightParams(ins, t);
                    const tx = (suffix: string, fallback: string) =>
                      ins.keyPrefix ? t(((ins.keyPrefix + '.' + suffix) as never), p) : fallback;
                    return (
                      <div
                        key={ins.id}
                        className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5 text-xs"
                      >
                        <div className="flex items-start gap-2">
                          {ins.severity === 'critical' || ins.severity === 'warning' ? (
                            <AlertTriangle
                              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                ins.severity === 'critical' ? 'text-rose-600' : 'text-amber-600'
                              }`}
                            />
                          ) : (
                            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          )}
                          <p className="font-semibold leading-relaxed text-slate-900">{tx('title', ins.title)}</p>
                        </div>
                        <div className="space-y-2">
                          <div>
                            <span className="block text-[11px] font-semibold text-slate-500">{t('an.whatHappened')}</span>
                            <p className="mt-0.5 leading-relaxed text-slate-700">{tx('what', ins.whatHappened)}</p>
                          </div>
                          <div>
                            <span className="block text-[11px] font-semibold text-slate-500">{t('an.why')}</span>
                            <p className="mt-0.5 leading-relaxed text-slate-600">{tx('why', ins.whyItHappened)}</p>
                          </div>
                          <div>
                            <span className="block text-[11px] font-semibold text-slate-500">{t('an.attention')}</span>
                            <p className="mt-0.5 leading-relaxed text-slate-700">{tx('attention', ins.managementAttention)}</p>
                          </div>
                          <div>
                            <span className="block text-[11px] font-semibold text-slate-500">{t('an.nextActionLabel')}</span>
                            <p className="mt-0.5 leading-relaxed font-medium text-blue-700">{tx('action', ins.recommendedNextAction)}</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Employee Comparison Table */}
                {intelReport.employees.length > 0 && (
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-800">
                      {currentUserRole === 'sales_rep'
                        ? `My Performance Summary (${intelReport.period.toUpperCase()})`
                        : t('an.empCompare', { days: intelReport.period.replace(/[^0-9]/g, '') })}
                    </div>
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-500">
                            <th className="py-2.5 pl-4 pr-3">{t('an.employee')}</th>
                            <th className="py-2.5 px-3 text-right">{t('an.totalLeads')}</th>
                            <th className="py-2.5 px-3 text-right">{t('an.wonShort')}</th>
                            <th className="py-2.5 px-3 text-right">{t('an.winRate')}</th>
                            <th className="py-2.5 px-3 text-right">{t('an.meetings')}</th>
                            <th className="py-2.5 px-3 text-right">{t('an.overdue')}</th>
                            <th className="py-2.5 pl-3 pr-4 text-right">{t('an.wonBudgetShort')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {intelReport.employees.map((emp) => (
                            <tr key={emp.uid}>
                              <td className="py-2.5 pl-4 pr-3 font-medium text-slate-900">
                                {emp.fullName}{' '}
                                <span className="text-[11px] text-slate-400">
                                  · {t(('role.' + String(emp.role)) as never)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                                {emp.totalLeads}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                                {emp.wonLeads}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                                {emp.winRate !== null ? `${emp.winRate}%` : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                                {emp.meetingsHeld}
                              </td>
                              <td
                                className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                                  emp.overdueFollowUps > 0
                                    ? 'font-semibold text-rose-700'
                                    : 'text-slate-600'
                                }`}
                              >
                                {emp.overdueFollowUps}
                              </td>
                              <td className="py-2.5 pl-3 pr-4 text-right font-mono font-semibold tabular-nums">
                                {formatCurrency(emp.estimatedWonBudget, currency)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

          {/* Mobile cards (< md) */}
          <div className="md:hidden divide-y divide-slate-100">
            {intelReport.employees.map((emp) => (
              <div key={emp.uid} className="p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900">{emp.fullName}</p>
                  <span className="text-[11px] text-slate-400">{t(('role.' + String(emp.role)) as never)}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div><p className="text-slate-500">{t('an.totalLeads')}</p><p className="font-mono font-semibold">{emp.totalLeads}</p></div>
                  <div><p className="text-slate-500">Won</p><p className="font-mono font-semibold">{emp.wonLeads}</p></div>
                  <div><p className="text-slate-500">{t('an.winRate')}</p><p className="font-mono font-semibold">{emp.winRate !== null ? emp.winRate + '%' : '—'}</p></div>
                  <div><p className="text-slate-500">{t('an.meetings')}</p><p className="font-mono font-semibold">{emp.meetingsHeld}</p></div>
                  <div><p className="text-slate-500">{t('an.overdue')}</p><p className={emp.overdueFollowUps > 0 ? 'font-mono font-semibold text-rose-700' : 'font-mono font-semibold'}>{emp.overdueFollowUps}</p></div>
                  <div><p className="text-slate-500">{t('an.wonBudgetShort')}</p><p className="font-mono font-semibold">{formatCurrency(emp.estimatedWonBudget, currency)}</p></div>
                </div>
              </div>
            ))}
          </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* Natural Language CRM Query Explorer */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {t('an.nlTitle')}
              </h2>
              <p className="text-xs text-slate-500">
                {t('an.nlSubtitle')}
              </p>
            </div>
            <form
              onSubmit={(e) => void handleRunNlQuery(e, 0)}
              className="flex flex-wrap items-center gap-2.5"
            >
              <div className="relative flex-1 min-w-[240px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={nlQueryText}
                  onChange={(e) => setNlQueryText(e.target.value)}
                  placeholder={t('an.nlPlaceholder')}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={nlLoading || !nlQueryText.trim()}
                className="h-9 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {nlLoading ? t('an.querying') : t('an.runQuery')}
              </button>
            </form>

            {nlError && <ErrorBanner message={nlError} onRetry={() => setNlError(null)} />}

            {nlResult && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>
                    Collection: <strong className="text-slate-900">{nlResult.filterSpec.collection}</strong> ·{' '}
                    {nlResult.filterSpec.explanation}
                  </span>
                  <span className="font-mono tabular-nums">
                    Showing {nlResult.records.length} of {nlResult.totalMatched} matches
                  </span>
                </div>

                {nlResult.records.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-500">
                    {t('an.noRecords')}
                  </p>
                ) : (
                <>
                  <div className="hidden md:block overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold text-slate-500">
                          {Object.keys(nlResult.records[0])
                            .filter((k) => k !== 'id')
                            .map((key) => (
                              <th key={key} className="px-3 py-2">
                                {key}
                              </th>
                            ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {nlResult.records.map((row, idx) => (
                          <tr key={String(row.id ?? idx)}>
                            {Object.keys(nlResult.records[0])
                              .filter((k) => k !== 'id')
                              .map((key) => (
                                <td key={key} className="px-3 py-2 font-mono text-[11px]">
                                  {String(row[key] ?? '—')}
                                </td>
                              ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                <div className="md:hidden divide-y divide-slate-100">
                  {nlResult.records.map((row, idx) => (
                    <div key={idx} className="p-3 space-y-1.5">
                      {Object.keys(row).filter((k) => k !== 'id').map((key) => (
                        <div key={key} className="flex items-start justify-between gap-3 text-[11px]">
                          <span className="text-slate-500">{key}</span>
                          <span className="font-medium text-slate-900 text-right break-all">{String(row[key])}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
                </>
                )}

                {nlResult.hasMore && (
                  <button
                    type="button"
                    disabled={nlLoading}
                    onClick={() => void handleRunNlQuery(undefined, nlResult.records.length)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {t('an.loadMore')}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Honest Financial Scope Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-5 py-3 text-xs text-slate-600">
        <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
        <p>
          <strong className="font-semibold text-slate-800">
            {t('an.valuationNotice')}
          </strong>{' '}
          {t('an.valuationBody')}
        </p>
      </div>

      {/* Top Analytic Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">{t('an.totalTracked')}</p>
          <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {formatCurrency(totalDealValue, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500">{t('an.acrossOpps', { count: leads.length })}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          {t('an.wonBudgets')}
          <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {formatCurrency(wonValue, currency)}
          </p>
          <p className="mt-1 text-xs text-emerald-700 font-medium">
            {Math.round((wonValue / Math.max(totalDealValue, 1)) * 100)}{t('an.pctOfTotal')}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          {t('an.avgBudget')}
          <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {formatCurrency(avgDealSize, currency)}
          </p>
          {t('an.avgBudgetHint')}
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            {t('an.wonVsPacing')}
          </h2>
          <p className="mb-4 text-xs text-slate-500">
            {t('an.wonVsPacingHint')}
          </p>
          <SalesPerformanceChart data={chartSlice} currency={currency} />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            {t('an.velocity')}
          </h2>
          <p className="mb-4 text-xs text-slate-500">
            {t('an.velocityHint')}
          </p>
          <LeadsGrowthChart data={chartSlice} />
        </div>
      </div>

      {/* Breakdown Tables */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Stage Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('an.stageDist')}
            </h2>
            {t('an.stageDistHint')}
          </div>
          <div className="divide-y divide-slate-100 p-5 space-y-3">
            {stageBreakdown.map((row) => {
              const meta = LEAD_STATUS_META[row.stage];
              return (
                <div key={row.stage} className="pt-3 first:pt-0">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className={`font-semibold ${meta.textClass}`}>
                      {statusLabel(row.stage)}
                    </span>
                    <div className="flex items-center gap-4 font-mono tabular-nums">
                      <span className="text-slate-500">{t('an.dealsCount', { count: row.count, share: row.share })}</span>
                      <span className="font-semibold text-slate-900 w-24 text-right">
                        {formatCurrency(row.value, currency)}
                      </span>
                    </div>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-[width] duration-300"
                      style={{ width: `${Math.max(row.share, row.count > 0 ? 4 : 0)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Channel Attribution */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('an.sourceAttr')}
            </h2>
            <p className="text-xs text-slate-500">{t('an.sourceAttrHint')}</p>
          </div>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pl-5 pr-3">{t('an.channel')}</th>
                  <th className="py-2.5 px-3 text-right">{t('an.leads')}</th>
                  <th className="py-2.5 px-3 text-right">{t('an.winRate')}</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">{t('an.totalBudget')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {sourceBreakdown.map((item) => (
                  <tr key={item.source} className="hover:bg-slate-50/70">
                    <td className="py-3 pl-5 pr-3 text-xs font-semibold text-slate-900">
                      {t(('source.' + item.source) as never)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {item.count}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                      {item.winRate}%
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {formatCurrency(item.pipeline, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
                {/* Mobile cards (< md) */}
                <div className="md:hidden divide-y divide-slate-100">
                  {sourceBreakdown.map((item) => (
                    <div key={item.source} className="p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900">{t(('source.' + item.source) as never)}</p>
                        <p className="font-mono text-xs font-semibold text-slate-900">{formatCurrency(item.pipeline, currency)}</p>
                      </div>
                      <div className="flex items-center gap-3 text-[11px] text-slate-500">
                        <span>{t('an.leads')}: <span className="font-mono font-semibold text-slate-700">{item.count}</span></span>
                        <span>{t('an.winRate')}: <span className="font-mono font-semibold text-slate-700">{item.winRate}%</span></span>
                      </div>
                    </div>
                  ))}
                </div>
        </div>
      </div>

      {/* Phase 7: Installed Analytics Module Extensions */}
      {buildExtensionSdkContext && analyticsExtensionItems.length > 0 && (
        <ExtensionSlotHost
          slot="analytics_module"
          items={analyticsExtensionItems}
          buildSdkContext={buildExtensionSdkContext}
          onNavigate={onNavigate}
          onReportError={onReportExtensionError}
        />
      )}
    </div>
  );
}
