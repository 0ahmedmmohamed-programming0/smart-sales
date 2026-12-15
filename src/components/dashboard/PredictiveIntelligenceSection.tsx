import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Info,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { Fragment, useState } from 'react';
import { type Lead, type NavRoute, type WorkspaceSettings } from '../../types/crm';
import {
  type DataSufficiencyLevel,
  type LeadConversionPrediction,
  type LeadRiskPrediction,
  type PredictiveIntelligenceReport,
  type SalesRiskCategory,
} from '../../types/predictive';
import { formatCurrency } from '../../utils/formatters';

interface PredictiveIntelligenceSectionProps {
  report: PredictiveIntelligenceReport;
  leads: Lead[];
  currency: WorkspaceSettings['currency'];
  onSelectLead: (lead: Lead) => void;
  onNavigate: (route: NavRoute) => void;
}

type PredictiveTab = 'opportunities_risk' | 'revenue_demand' | 'model_validation';

const SUFFICIENCY_TEXT_CLASS: Record<DataSufficiencyLevel, string> = {
  'High Data Support': 'text-emerald-700',
  'Moderate Data Support': 'text-blue-700',
  'Low Data Support': 'text-amber-700',
  'Insufficient Data': 'text-rose-700',
};

const RISK_TEXT_CLASS: Record<SalesRiskCategory, string> = {
  'Low Risk': 'text-emerald-700',
  'Moderate Risk': 'text-slate-700',
  'Elevated Risk': 'text-amber-700',
  'Critical Loss Risk': 'text-rose-700',
};

function formatMetric(value: number | null): string {
  if (value === null) return 'N/A';
  return value.toFixed(3);
}

export function PredictiveIntelligenceSection({
  report,
  leads,
  currency,
  onSelectLead,
  onNavigate,
}: PredictiveIntelligenceSectionProps) {
  const [activeTab, setActiveTab] = useState<PredictiveTab>('opportunities_risk');
  const [expandedLeadId, setExpandedLeadId] = useState<string | null>(null);

  const leadsById = new Map(leads.map((l) => [l.id, l]));
  const { modelMetadata, revenueForecast, demandTrends } = report;
  const { diagnostics, validation } = modelMetadata;
  const expPipeline = revenueForecast.experimentalPipelineBudgetForecast;

  const activeConversionList = Array.from(report.conversionPredictionsMap.values())
    .filter((p) => {
      const lead = leadsById.get(p.leadId);
      return lead && lead.status !== 'Won' && lead.status !== 'Lost';
    })
    .sort((a, b) => {
      const probDiff = (b.predictedProbability ?? -1) - (a.predictedProbability ?? -1);
      if (probDiff !== 0) return probDiff;
      const riskA = report.riskPredictionsMap.get(a.leadId)?.riskScore ?? 0;
      const riskB = report.riskPredictionsMap.get(b.leadId)?.riskScore ?? 0;
      return riskB - riskA;
    })
    .slice(0, 8);

  const renderEvidenceRow = (
    lead: Lead,
    conv: LeadConversionPrediction | undefined,
    risk: LeadRiskPrediction | undefined
  ) => (
    <tr className="bg-slate-50/70">
      <td colSpan={6} className="px-5 py-4 border-t border-slate-100">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                Conversion Estimate Evidence · {lead.fullName}
              </span>
              {conv && (
                <span className={`font-semibold ${SUFFICIENCY_TEXT_CLASS[conv.confidenceLabel]}`}>
                  {conv.confidenceLabel}
                </span>
              )}
            </div>
            {conv ? (
              <>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Method: {conv.modelMethod} · Period: {conv.dataPeriodUsed}
                </p>
                <ul className="space-y-1 text-[11px] text-slate-700">
                  {conv.supportingFactors.map((f) => (
                    <li key={f.id}>
                      <span className="font-semibold text-slate-900">{f.label}:</span>{' '}
                      {f.detail}
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] font-medium text-blue-700">
                  Recommended Next Action: {conv.recommendedNextAction}
                </p>
              </>
            ) : (
              <p className="text-slate-500">No conversion prediction record.</p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                Sales Loss Risk Evidence · Observed Signals
              </span>
              {risk && (
                <span className={`font-semibold ${RISK_TEXT_CLASS[risk.riskCategory]}`}>
                  {risk.riskCategory} ({risk.riskScore}/100)
                </span>
              )}
            </div>
            {risk ? (
              <>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Inactivity: {risk.inactivityDays}d · Stage Dwell: {risk.stageDwellDays}d · Overdue
                  Tasks: {risk.overdueFollowUpCount} · Lead remains active (never auto-closed)
                </p>
                <ul className="space-y-1 text-[11px] text-slate-700">
                  {risk.supportingFactors.map((f) => (
                    <li key={f.id}>
                      <span className="font-semibold text-slate-900">{f.label}:</span>{' '}
                      {f.detail}
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] font-medium text-amber-800">
                  Intervention: {risk.recommendedIntervention}
                </p>
              </>
            ) : (
              <p className="text-slate-500">No risk record.</p>
            )}
          </div>
        </div>
      </td>
    </tr>
  );

  return (
    <section
      aria-label="Predictive sales intelligence engine"
      className="rounded-xl border border-slate-200 bg-white overflow-hidden"
    >
      {/* Header & Interactive View Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Predictive Sales Intelligence
          </h2>
          <p className="text-xs text-slate-500">
            Statistical conversion modeling, behavioral loss risk, and demand trends ·{' '}
            <span className={`font-semibold ${SUFFICIENCY_TEXT_CLASS[modelMetadata.sufficiency]}`}>
              {modelMetadata.sufficiency}
            </span>
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Predictive analytics views"
          className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1"
        >
          {(
            [
              { id: 'opportunities_risk', label: 'Opportunities & Risk' },
              { id: 'revenue_demand', label: 'Forecast & Demand' },
              { id: 'model_validation', label: 'Validation & Diagnostics' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit Separation Notice: Facts vs Estimates & Heuristic Score Independence */}
      <div className="flex items-start gap-2.5 border-b border-slate-100 bg-slate-50/70 px-5 py-3 text-xs text-slate-600">
        <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-slate-800">
            Statistical &amp; Experimental Scope:
          </strong>{' '}
          {modelMetadata.sufficiencyReason} Predictive conversion probabilities and risk indices are
          computed independently from Phase 1 rule-based priority scores.
        </p>
      </div>

      {/* Top 4 Grounded Summary Indicators */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 border-b border-slate-200">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Historical Closed Outcomes</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {diagnostics.closedLeadCount}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {diagnostics.wonLeadCount} Won · {diagnostics.lostLeadCount} Lost ·{' '}
            {diagnostics.historicalSpanDays}d span
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Out-of-Time Validation</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {validation.validationAvailable && validation.rocAuc !== null
              ? `AUC ${validation.rocAuc.toFixed(2)}`
              : validation.validationAvailable && validation.brierScore !== null
                ? `Brier ${validation.brierScore.toFixed(2)}`
                : 'Unavailable'}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {validation.validationAvailable
              ? `${validation.trainSampleCount} train / ${validation.validationSampleCount} holdout`
              : 'Insufficient chronological closed outcomes'}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Elevated / Critical Loss Risk</p>
          <p
            className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
              report.highestRiskLeads.filter((r) => r.riskScore >= 50).length > 0
                ? 'text-rose-700'
                : 'text-slate-900'
            }`}
          >
            {report.highestRiskLeads.filter((r) => r.riskScore >= 50).length}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            Active leads flagged for retention risk
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">
            Confirmed Revenue Forecast
          </p>
          <p className="mt-1.5 font-display text-lg font-bold text-amber-700">
            Schema Limited
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {expPipeline.available && expPipeline.expectedBudgetWeightedByConversion !== null
              ? `Exp. pipeline budget (est.): ${formatCurrency(
                  expPipeline.expectedBudgetWeightedByConversion,
                  currency
                )}`
              : 'No verified closed deal values or close dates'}
          </p>
        </div>
      </div>

      {/* TAB 1: Opportunities & Risk */}
      {activeTab === 'opportunities_risk' && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">
                Active Lead Predictive Watchlist (Conversion Likelihood vs. Observed Loss Risk)
              </h3>
              <p className="text-[11px] text-slate-500">
                Expand any row to inspect statistical evidence, data period, and recommended actions
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('leads')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              Open Full Leads Table
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeConversionList.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-slate-500">
              No active leads available in your authorized scope for predictive evaluation.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
                    <th className="py-2.5 pl-5 pr-3">Lead</th>
                    <th className="py-2.5 px-3">Conversion Estimate</th>
                    <th className="py-2.5 px-3">Data Support</th>
                    <th className="py-2.5 px-3">Loss Risk (Observed)</th>
                    <th className="py-2.5 px-3 hidden md:table-cell">Recommended Action</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {activeConversionList.map((conv) => {
                    const lead = leadsById.get(conv.leadId);
                    if (!lead) return null;
                    const risk = report.riskPredictionsMap.get(lead.id);
                    const isExpanded = expandedLeadId === lead.id;

                    return (
                      <Fragment key={lead.id}>
                        <tr
                          onClick={() => onSelectLead(lead)}
                          className="cursor-pointer hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="py-3 pl-5 pr-3">
                            <p className="font-semibold text-slate-900">{lead.fullName}</p>
                            <p className="text-[11px] text-slate-500">
                              {lead.status} · {lead.source} ·{' '}
                              <span className="font-mono tabular-nums">
                                {formatCurrency(lead.budget, currency)}
                              </span>
                            </p>
                          </td>

                          <td className="py-3 px-3">
                            {conv.predictedProbabilityPercent !== null ? (
                              <div>
                                <span className="font-mono font-bold text-slate-900 tabular-nums">
                                  {conv.predictedProbabilityPercent}%
                                </span>{' '}
                                <span className="text-slate-600">· {conv.category}</span>
                              </div>
                            ) : (
                              <div>
                                <span className="font-medium text-amber-700">
                                  Insufficient History
                                </span>
                                {conv.historicalBaseWinRatePercent !== null && (
                                  <p className="text-[11px] text-slate-500 tabular-nums">
                                    Raw base rate: {conv.historicalBaseWinRatePercent}%
                                  </p>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap">
                            <span
                              className={`font-semibold ${
                                SUFFICIENCY_TEXT_CLASS[conv.confidenceLabel]
                              }`}
                            >
                              {conv.confidenceLabel}
                            </span>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap">
                            {risk ? (
                              <div>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {risk.riskScore}/100
                                </span>{' '}
                                <span className={`font-semibold ${RISK_TEXT_CLASS[risk.riskCategory]}`}>
                                  · {risk.riskCategory}
                                </span>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>

                          <td className="py-3 px-3 text-slate-600 max-w-[260px] hidden md:table-cell">
                            <p className="line-clamp-2">
                              {risk && risk.riskScore >= 50
                                ? risk.recommendedIntervention
                                : conv.recommendedNextAction}
                            </p>
                          </td>

                          <td
                            className="py-3 pl-3 pr-5 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLeadId(isExpanded ? null : lead.id)
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              {isExpanded ? (
                                <>
                                  Hide <ChevronUp className="h-3 w-3" />
                                </>
                              ) : (
                                <>
                                  Inspect <ChevronDown className="h-3 w-3" />
                                </>
                              )}
                            </button>
                          </td>
                        </tr>
                        {isExpanded && renderEvidenceRow(lead, conv, risk)}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Revenue Schema Honesty & Demand Trends */}
      {activeTab === 'revenue_demand' && (
        <div className="divide-y divide-slate-200">
          {/* Revenue Forecast Honesty Block */}
          <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-800">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>Confirmed Revenue Forecast: {revenueForecast.confirmedRevenueStatus}</span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {revenueForecast.limitationExplanation}
              </p>
              <div className="text-[11px] text-slate-600">
                <p className="font-semibold text-slate-800 mb-1">Missing Schema Fields Required:</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {revenueForecast.missingSchemaFields.map((field) => (
                    <li key={field}>{field}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="space-y-3 lg:border-l lg:border-slate-100 lg:pl-6">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Experimental Estimated-Budget Pipeline Projection
                </span>
                <span
                  className={`text-[11px] font-semibold ${
                    SUFFICIENCY_TEXT_CLASS[expPipeline.confidenceLabel]
                  }`}
                >
                  {expPipeline.confidenceLabel}
                </span>
              </div>

              {expPipeline.available && expPipeline.expectedBudgetWeightedByConversion !== null ? (
                <div className="space-y-2">
                  <div className="flex items-baseline gap-3">
                    <span className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                      {formatCurrency(expPipeline.expectedBudgetWeightedByConversion, currency)}
                    </span>
                    <span className="text-xs text-slate-500">
                      expected weighted budget (NOT confirmed revenue)
                    </span>
                  </div>
                  <p className="font-mono text-xs text-slate-600 tabular-nums">
                    Uncertainty Range:{' '}
                    {formatCurrency(expPipeline.uncertaintyLowBudget ?? 0, currency)} –{' '}
                    {formatCurrency(expPipeline.uncertaintyHighBudget ?? 0, currency)}
                  </p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    {expPipeline.confirmedRevenueDisclaimer}
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5 text-xs text-slate-600">
                  <p className="font-medium text-slate-800">
                    Probability-weighted pipeline budget unavailable
                  </p>
                  <p>{expPipeline.unavailableReason}</p>
                  <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Uncalibrated Active Pipeline Budget:{' '}
                    {formatCurrency(expPipeline.activePipelineBudgetTotal, currency)} across{' '}
                    {expPipeline.leadsWithBudgetCount} leads
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Demand & Volume Trends */}
          <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Lead Volume &amp; Next-Month Demand Projection
                </h3>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                  {demandTrends.direction === 'increasing' && (
                    <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                  {demandTrends.direction === 'decreasing' && (
                    <TrendingDown className="h-3.5 w-3.5 text-rose-600" />
                  )}
                  {demandTrends.direction.replace('_', ' ')}
                </span>
              </div>

              {demandTrends.nextMonthProjectedLeads.available ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 text-xs space-y-1">
                  <p className="font-semibold text-slate-900 tabular-nums">
                    Next-Month Projected Lead Volume: ~{demandTrends.nextMonthProjectedLeads.expected}{' '}
                    leads (Range: {demandTrends.nextMonthProjectedLeads.low}–
                    {demandTrends.nextMonthProjectedLeads.high})
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Method: {demandTrends.nextMonthProjectedLeads.method}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-600">
                  {demandTrends.nextMonthProjectedLeads.unavailableReason}
                </p>
              )}

              <ul className="space-y-1 text-xs text-slate-600">
                {demandTrends.trendObservations.map((obs) => (
                  <li key={obs} className="leading-relaxed">
                    · {obs}
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-slate-500 italic">
                {demandTrends.nonCausationNotice}
              </p>
            </div>

            {/* Source & Workload Snapshot */}
            <div className="space-y-3 lg:border-l lg:border-slate-100 lg:pl-6">
              <h3 className="text-xs font-semibold text-slate-900">
                Source Momentum &amp; Team Workload Concentration
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] text-slate-500">
                      <th className="py-1.5 pr-3">Source</th>
                      <th className="py-1.5 px-2 text-right">Total</th>
                      <th className="py-1.5 px-2 text-right">Hist. Win</th>
                      <th className="py-1.5 pl-2 text-right">Shift</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {demandTrends.sourceTrends.map((src) => (
                      <tr key={src.source}>
                        <td className="py-2 pr-3 font-medium text-slate-800">{src.source}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-700">
                          {src.totalLeads}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-700">
                          {src.historicalWinRatePercent !== null
                            ? `${src.historicalWinRatePercent}% (${src.closedSampleSize})`
                            : '—'}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums text-slate-600">
                          {src.changePercent !== null
                            ? `${src.changePercent > 0 ? '+' : ''}${src.changePercent}%`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {demandTrends.workloadTrends.length > 0 && (
                <div className="pt-2 space-y-1.5">
                  <p className="text-[11px] font-semibold text-slate-700">
                    Active Workload Distribution
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {demandTrends.workloadTrends.slice(0, 4).map((w) => (
                      <div
                        key={w.repUid}
                        className="flex items-center justify-between border border-slate-200 rounded-md px-2.5 py-1.5"
                      >
                        <span className="font-medium text-slate-800 truncate">{w.repName}</span>
                        <span className="font-mono tabular-nums text-slate-600 shrink-0 ml-2">
                          {w.activeLeadCount} active ({w.workloadStatus})
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Time-Based Validation & Data Quality Diagnostics */}
      {activeTab === 'model_validation' && (
        <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-slate-900">
                Chronological Out-of-Time Validation Metrics
              </h3>
              <span className="text-[11px] text-slate-500">{modelMetadata.modelName}</span>
            </div>

            {!validation.validationAvailable ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 text-amber-900">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <div>
                  <p className="font-semibold">Time-Based Holdout Validation Unavailable</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed">
                    {validation.unavailableReason}
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div className="border border-slate-200 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">Brier Score</p>
                    <p className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                      {formatMetric(validation.brierScore)}
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">ROC-AUC</p>
                    <p className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                      {formatMetric(validation.rocAuc)}
                    </p>
                  </div>
                  <div className="border border-slate-200 rounded-lg p-3">
                    <p className="text-[11px] text-slate-500">F1 Score (@0.5)</p>
                    <p className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                      {formatMetric(validation.f1Score)}
                    </p>
                  </div>
                </div>
                <p className="font-mono text-[11px] text-slate-600 tabular-nums">
                  MAE: {formatMetric(validation.mae)} · Precision: {formatMetric(validation.precision)} ·
                  Recall: {formatMetric(validation.recall)} · Holdout Split:{' '}
                  {validation.splitTimestamp?.slice(0, 10) ?? 'N/A'}
                </p>

                <div>
                  <p className="text-[11px] font-semibold text-slate-700 mb-1.5">
                    Calibration Buckets (Holdout Cohort)
                  </p>
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-2">Predicted Band</th>
                        <th className="py-1.5 px-2 text-right">Count</th>
                        <th className="py-1.5 px-2 text-right">Mean Pred</th>
                        <th className="py-1.5 pl-2 text-right">Actual Won</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {validation.calibrationBuckets.map((b) => (
                        <tr key={b.rangeLabel}>
                          <td className="py-1.5 pr-2 font-sans text-slate-700">{b.rangeLabel}</td>
                          <td className="py-1.5 px-2 text-right">{b.sampleCount}</td>
                          <td className="py-1.5 px-2 text-right">
                            {b.avgPredictedPercent !== null ? `${b.avgPredictedPercent}%` : '—'}
                          </td>
                          <td className="py-1.5 pl-2 text-right">
                            {b.observedWinRatePercent !== null
                              ? `${b.observedWinRatePercent}%`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <div className="space-y-4 lg:border-l lg:border-slate-100 lg:pl-6">
            <h3 className="font-semibold text-slate-900">
              Data Quality, Leakage Guard &amp; Architecture Readiness
            </h3>
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <span className="font-sans text-slate-500 block">Explicit Stage History</span>
                <span className="font-bold text-slate-900">
                  {diagnostics.closedWithExplicitStageHistoryCount}/{diagnostics.closedLeadCount} closed
                </span>
              </div>
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <span className="font-sans text-slate-500 block">Missing Budgets</span>
                <span className="font-bold text-slate-900">
                  {diagnostics.missingBudgetCount}/{diagnostics.totalAccessibleLeads} leads
                </span>
              </div>
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <span className="font-sans text-slate-500 block">Missing Last Contact</span>
                <span className="font-bold text-slate-900">
                  {diagnostics.missingLastContactCount}/{diagnostics.totalAccessibleLeads} leads
                </span>
              </div>
              <div className="border border-slate-200 rounded-md px-3 py-2">
                <span className="font-sans text-slate-500 block">Class Balance Ratio</span>
                <span className="font-bold text-slate-900">
                  {diagnostics.classBalanceRatio !== null ? diagnostics.classBalanceRatio : 'N/A'}
                </span>
              </div>
            </div>

            {diagnostics.classImbalanceWarning && (
              <p className="text-[11px] font-medium text-amber-800">
                Class Imbalance Alert: {diagnostics.classImbalanceWarning}
              </p>
            )}

            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-slate-800">
                Leakage Prevention Guarantees
              </p>
              <ul className="space-y-1 text-[11px] text-slate-600">
                {diagnostics.leakagePreventionNotes.map((note) => (
                  <li key={note}>· {note}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-slate-800">
                Retraining Architecture Status
              </p>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Automated background retraining active:{' '}
                <strong className="text-slate-900">
                  {modelMetadata.automatedRetrainingActive ? 'Yes' : 'No (On-Demand Empirical)'}
                </strong>
                . {modelMetadata.futureBackendAdapterNote}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
