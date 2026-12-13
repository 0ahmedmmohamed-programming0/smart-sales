import { Info } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Lead,
  LeadSource,
  MonthlyPerformancePoint,
  NavRoute,
  WorkspaceSettings,
} from '../types/crm';
import {
  ControlledExtensionModule,
  ExtensionSdkContext,
  ResolvedCatalogExtension,
} from '../types/marketplace';
import {
  formatCurrency,
  LEAD_STATUS_META,
  PIPELINE_STAGES,
} from '../utils/formatters';
import {
  LeadsGrowthChart,
  SalesPerformanceChart,
} from '../components/charts/DashboardCharts';
import { ExtensionSlotHost } from '../components/marketplace/ExtensionSlotHost';

interface AnalyticsPageProps {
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

export function AnalyticsPage({
  leads,
  monthlyData,
  currency,
  analyticsExtensionItems = [],
  buildExtensionSdkContext,
  onReportExtensionError,
  onNavigate,
}: AnalyticsPageProps) {
  const [timeframe, setTimeframe] = useState<'8M' | '6M' | '4M'>('8M');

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
          Conversion funnel, channel attribution, and estimated budget pacing computed from Cloud Firestore leads.
        </p>
        <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
          {(
            [
              { id: '4M', label: 'Last 4 Months' },
              { id: '6M', label: 'Last 6 Months' },
              { id: '8M', label: '8 Months' },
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

      {/* Honest Financial Scope Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-5 py-3 text-xs text-slate-600">
        <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
        <p>
          <strong className="font-semibold text-slate-800">
            Budget-Based Valuation Notice:
          </strong>{' '}
          Lead records store estimated lead budgets only; no verified closed deal values or closing dates exist in Firestore. Figures below represent estimated budgets rather than confirmed closed revenue.
        </p>
      </div>

      {/* Top Analytic Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Total Tracked Lead Budgets</p>
          <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {formatCurrency(totalDealValue, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500">Across {leads.length} opportunities (estimated)</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Won Lead Budgets (Est.)</p>
          <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {formatCurrency(wonValue, currency)}
          </p>
          <p className="mt-1 text-xs text-emerald-700 font-medium">
            {Math.round((wonValue / Math.max(totalDealValue, 1)) * 100)}% of total tracked budget
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Average Lead Budget</p>
          <p className="mt-2 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {formatCurrency(avgDealSize, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500">Mean estimated budget per lead</p>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Won Budget (Est.) vs. Pacing Baseline
          </h2>
          <p className="mb-4 text-xs text-slate-500">
            Estimated budgets on Won leads aggregated by lead creation month
          </p>
          <SalesPerformanceChart data={chartSlice} currency={currency} />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Acquisition &amp; Qualification Velocity
          </h2>
          <p className="mb-4 text-xs text-slate-500">
            Monthly progression from lead capture to qualification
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
              Pipeline Stage Distribution
            </h2>
            <p className="text-xs text-slate-500">Live calculation from company leads</p>
          </div>
          <div className="divide-y divide-slate-100 p-5 space-y-3">
            {stageBreakdown.map((row) => {
              const meta = LEAD_STATUS_META[row.stage];
              return (
                <div key={row.stage} className="pt-3 first:pt-0">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className={`font-semibold ${meta.textClass}`}>
                      {row.stage}
                    </span>
                    <div className="flex items-center gap-4 font-mono tabular-nums">
                      <span className="text-slate-500">{row.count} deals ({row.share}%)</span>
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
              Lead Source Attribution
            </h2>
            <p className="text-xs text-slate-500">Pipeline volume and win rate by origin channel</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pl-5 pr-3">Channel</th>
                  <th className="py-2.5 px-3 text-right">Leads</th>
                  <th className="py-2.5 px-3 text-right">Win Rate</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">Total Budget</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {sourceBreakdown.map((item) => (
                  <tr key={item.source} className="hover:bg-slate-50/70">
                    <td className="py-3 pl-5 pr-3 text-xs font-semibold text-slate-900">
                      {item.source}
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
