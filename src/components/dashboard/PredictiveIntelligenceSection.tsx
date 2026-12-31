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
import type { Lead, NavRoute, WorkspaceSettings } from '../../types/crm';
import type {
  DataSufficiencyLevel,
  LeadConversionPrediction,
  LeadRiskPrediction,
  PredictiveIntelligenceReport,
  SalesRiskCategory,
} from '../../types/predictive';
import { formatCurrency } from '../../utils/formatters';
import { useI18n } from '../../i18n';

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
  'Moderate Data Support': 'text-brand-300',
  'Low Data Support': 'text-amber-700',
  'Insufficient Data': 'text-rose-700',
};

const RISK_TEXT_CLASS: Record<SalesRiskCategory, string> = {
  'Low Risk': 'text-emerald-700',
  'Moderate Risk': 'text-fg-muted',
  'Elevated Risk': 'text-amber-700',
  'Critical Loss Risk': 'text-rose-700',
};

const REC_TEXT_KEYS: Record<string, string> = {
  'Review onboarding & post-sale records': 'pi.rec.reviewOnboarding',
  'Archive outcome reason for future model calibration': 'pi.rec.archiveOutcome',
  'Assign lead owner and log initial discovery call': 'pi.rec.assignOwnerDiscovery',
  'Log first outreach activity to build interaction history': 'pi.rec.logFirstOutreach',
  'Progress qualification and record outcome milestones when closed': 'pi.rec.progressQualification',
  'Resolve overdue follow-ups before advancing deal stage': 'pi.rec.resolveOverdue',
  'Assign an owner to establish outreach accountability': 'pi.rec.assignOwnerAccountability',
  'Prioritize stage progression toward proposal/closing': 'pi.rec.prioritizeProposal',
  'Schedule discovery call to validate buyer intent': 'pi.rec.scheduleDiscovery',
  'Deepen qualification around budget and decision timeline': 'pi.rec.deepenQualification',
  'Assign representative immediately to avoid unworked abandonment': 'pi.rec.assignImmediately',
  'Complete overdue follow-up task and re-confirm buyer timeline': 'pi.rec.completeOverdue',
  'Re-engage decision maker or perform manager pipeline review (lead remains active — never auto-closed)': 'pi.rec.reengageDecisionMaker',
  'Schedule concrete next follow-up milestone': 'pi.rec.scheduleMilestone',
  'Maintain scheduled cadence': 'pi.rec.maintainCadence',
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
  const { t } = useI18n();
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
    <tr className="bg-surface-muted">
      <td colSpan={6} className="px-5 py-4 border-t border-hairline">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-fg">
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
                <p className="text-[11px] text-fg-muted leading-relaxed">
                  {t('pi.method')} {conv.modelMethod} · {t('pi.period')} {conv.dataPeriodUsed}
                </p>
                <ul className="space-y-1 text-[11px] text-fg-muted">
                  {conv.supportingFactors.map((f) => (
                    <li key={f.id}>
                      <span className="font-semibold text-fg">{f.label}:</span>{' '}
                      {f.detail}
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] font-medium text-brand-300">
                  {t('pi.nextAction')} {conv.recommendedNextAction}
                </p>
              </>
            ) : (
              <p className="text-fg-subtle">{t('pi.noConv')}</p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-fg">{t('pi.lossEvidence')}</span>
              {risk && (
                <span className={`font-semibold ${RISK_TEXT_CLASS[risk.riskCategory]}`}>
                  {risk.riskCategory} ({risk.riskScore}/100)
                </span>
              )}
            </div>
            {risk ? (
              <>
                <p className="text-[11px] text-fg-muted leading-relaxed">
                  Inactivity: {risk.inactivityDays}d · Stage Dwell: {risk.stageDwellDays}d · Overdue
                  Tasks: {risk.overdueFollowUpCount} · Lead remains active (never auto-closed)
                </p>
                <ul className="space-y-1 text-[11px] text-fg-muted">
                  {risk.supportingFactors.map((f) => (
                    <li key={f.id}>
                      <span className="font-semibold text-fg">{f.label}:</span>{' '}
                      {f.detail}
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] font-medium text-amber-800">
                  Intervention: {risk.recommendedIntervention}
                </p>
              </>
            ) : (
              <p className="text-fg-subtle">{t('pi.noRisk')}</p>
            )}
          </div>
        </div>
      </td>
    </tr>
  );

  return (
    <section
      aria-label={t('pi.engineAria')}
      className="card overflow-hidden"
    >
      {/* Header & Interactive View Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline px-5 py-4">
        <div>
          <h2 className="font-display text-base font-semibold text-fg">{t('pi.title')}</h2>
          <p className="text-xs text-fg-subtle">
            {t('pi.sub')} ·{' '}
            <span className={`font-semibold ${SUFFICIENCY_TEXT_CLASS[modelMetadata.sufficiency]}`}>
              {modelMetadata.sufficiency === 'Insufficient Data' ? t('common.insufficientData') : modelMetadata.sufficiency}
            </span>
          </p>
        </div>

        <div
          role="tablist"
          aria-label={t('pi.viewsAria')}
          className="flex flex-wrap items-center gap-1 rounded-lg border border-hairline bg-canvas p-1"
        >
          {(
            [
              { id: 'opportunities_risk', label: t('pi.tab.risk') },
              { id: 'revenue_demand', label: t('pi.tab.forecast') },
              { id: 'model_validation', label: t('pi.tab.validation') },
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
                  ? 'bg-surface text-fg shadow-xs'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit Separation Notice: Facts vs Estimates & Heuristic Score Independence */}
      <div className="flex items-start gap-2.5 border-b border-hairline bg-surface-muted px-5 py-3 text-xs text-fg-muted">
        <Info className="h-4 w-4 shrink-0 text-brand-300 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-fg">{t('pi.scopeStrong')}</strong>{' '}
          {modelMetadata.sufficiencyReason} {t('pi.independence')}
        </p>
      </div>

      {/* Top 4 Grounded Summary Indicators */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-hairline border-b border-hairline">
        <div className="p-5">
          <p className="text-xs font-medium text-fg-subtle">{t('pi.histClosed')}</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-fg tabular-nums">
            {diagnostics.closedLeadCount}
          </p>
          <p className="mt-1.5 text-xs text-fg-subtle tabular-nums">
            {diagnostics.wonLeadCount} {t('pi.won')} · {diagnostics.lostLeadCount} {t('pi.lost')} ·{' '}
            {diagnostics.historicalSpanDays} {t('pi.daysSpan')}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-fg-subtle">{t('pi.outOfTime')}</p>
          <p className="mt-1.5 font-display text-2xl font-bold text-fg tabular-nums">
            {validation.validationAvailable && validation.rocAuc !== null
              ? `AUC ${validation.rocAuc.toFixed(2)}`
              : validation.validationAvailable && validation.brierScore !== null
                ? `Brier ${validation.brierScore.toFixed(2)}`
                : t('pi.unavailable')}
          </p>
          <p className="mt-1.5 text-xs text-fg-subtle tabular-nums">
            {validation.validationAvailable
              ? `${validation.trainSampleCount} train / ${validation.validationSampleCount} holdout`
              : t('pi.insufficientChrono')}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-fg-subtle">{t('pi.lossRisk')}</p>
          <p
            className={`mt-1.5 font-display text-2xl font-bold tabular-nums ${
              report.highestRiskLeads.filter((r) => r.riskScore >= 50).length > 0
                ? 'text-rose-700'
                : 'text-fg'
            }`}
          >
            {report.highestRiskLeads.filter((r) => r.riskScore >= 50).length}
          </p>
          <p className="mt-1.5 text-xs text-fg-subtle tabular-nums">{t('pi.retentionRisk')}</p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-fg-subtle">{t('pi.confirmedForecast')}</p>
          <p className="mt-1.5 font-display text-lg font-bold text-amber-700">{t('pi.schemaLimited')}</p>
          <p className="mt-1.5 text-xs text-fg-subtle">
            {expPipeline.available && expPipeline.expectedBudgetWeightedByConversion !== null
              ? `Exp. pipeline budget (est.): ${formatCurrency(
                  expPipeline.expectedBudgetWeightedByConversion,
                  currency
                )}`
              : t('pi.noClosedValues')}
          </p>
        </div>
      </div>

      {/* TAB 1: Opportunities & Risk */}
      {activeTab === 'opportunities_risk' && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-3.5">
            <div>
              <h3 className="text-xs font-semibold text-fg">
                {t('pi.watchTitle')}
              </h3>
              <p className="text-[11px] text-fg-subtle">
                {t('pi.expandHint')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('leads')}
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-300 hover:text-brand-300 whitespace-nowrap"
            >{t('pi.openFullLeads')}<ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeConversionList.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-fg-subtle">{t('pi.noActiveLeads')}</div>
          ) : (
            <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-hairline bg-surface-muted text-[11px] font-semibold text-fg-subtle">
                    <th className="py-2.5 pl-5 pr-3">{t('pi.th.lead')}</th>
                    <th className="py-2.5 px-3">{t('pi.th.conv')}</th>
                    <th className="py-2.5 px-3">{t('pi.th.support')}</th>
                    <th className="py-2.5 px-3">{t('pi.th.lossRisk')}</th>
                    <th className="py-2.5 px-3 hidden md:table-cell">{t('pi.th.action')}</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">{t('pi.th.evidence')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline text-xs">
                  {activeConversionList.map((conv) => {
                    const lead = leadsById.get(conv.leadId);
                    if (!lead) return null;
                    const risk = report.riskPredictionsMap.get(lead.id);
                    const isExpanded = expandedLeadId === lead.id;

                    return (
                      <Fragment key={lead.id}>
                        <tr
                          onClick={() => onSelectLead(lead)}
                          className="cursor-pointer hover:bg-surface-muted transition-colors"
                        >
                          <td className="py-3 pl-5 pr-3">
                            <p className="font-semibold text-fg">{lead.fullName}</p>
                            <p className="text-[11px] text-fg-subtle">
                              {t(('stage.' + String(lead.status)) as never)} · {lead.source} ·{' '}
                              <span className="font-mono tabular-nums">
                                {formatCurrency(lead.budget, currency)}
                              </span>
                            </p>
                          </td>

                          <td className="py-3 px-3">
                            {conv.predictedProbabilityPercent !== null ? (
                              <div>
                                <span className="font-mono font-bold text-fg tabular-nums">
                                  {conv.predictedProbabilityPercent}%
                                </span>{' '}
                                <span className="text-fg-muted">· {conv.category}</span>
                              </div>
                            ) : (
                              <div>
                                <span className="font-medium text-amber-700">{t('pi.insufficientHistory')}</span>
                                {conv.historicalBaseWinRatePercent !== null && (
                                  <p className="text-[11px] text-fg-subtle tabular-nums">
                                    {t('dash.rawBaseRate', { value: conv.historicalBaseWinRatePercent })}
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
                              {conv.confidenceLabel === 'Insufficient Data' ? t('common.insufficientData') : conv.confidenceLabel}
                            </span>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap">
                            {risk ? (
                              <div>
                                <span className="font-mono font-semibold text-fg tabular-nums">
                                  {risk.riskScore}/100
                                </span>{' '}
                                <span className={`font-semibold ${RISK_TEXT_CLASS[risk.riskCategory]}`}>
                                  · {risk.riskCategory === 'Moderate Risk' ? t('risk.moderate') : risk.riskCategory}
                                </span>
                              </div>
                            ) : (
                              <span className="text-fg-subtle">—</span>
                            )}
                          </td>

                          <td className="py-3 px-3 text-fg-muted max-w-[260px] hidden md:table-cell">
                            <p className="line-clamp-2">
                              {(() => {
                                const raw =
                                  risk && risk.riskScore >= 50
                                    ? risk.recommendedIntervention
                                    : conv.recommendedNextAction;
                                return REC_TEXT_KEYS[raw] ? t(REC_TEXT_KEYS[raw] as never) : raw;
                              })()}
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
                              className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2.5 py-1 text-[11px] font-medium text-fg-muted hover:bg-canvas whitespace-nowrap"
                            >
                              {isExpanded ? (
                                <>
                                  Hide <ChevronUp className="h-3 w-3" />
                                </>
                              ) : (
                                <>
                                  {t('pi.inspect')} <ChevronDown className="h-3 w-3" />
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

            <div className="divide-y divide-hairline md:hidden">
              {activeConversionList.map((conv) => {
                const lead = leadsById.get(conv.leadId);
                if (!lead) return null;
                return (
                  <button
                    key={lead.id}
                    type="button"
                    onClick={() => onSelectLead(lead)}
                    className="block w-full px-4 py-3 text-start transition-colors active:bg-canvas"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-fg">{lead.fullName}</p>
                        <p className="text-[11px] text-fg-subtle">
                          {t(('stage.' + String(lead.status)) as never)} · {lead.source} ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatCurrency(lead.budget, currency)}
                          </span>
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-sm font-bold text-fg tabular-nums">
                        {conv.predictedProbabilityPercent !== null ? `${conv.predictedProbabilityPercent}%` : '—'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: Revenue Schema Honesty & Demand Trends */}
      {activeTab === 'revenue_demand' && (
        <div className="divide-y divide-hairline">
          {/* Revenue Forecast Honesty Block */}
          <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-800">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>Confirmed Revenue Forecast: {revenueForecast.confirmedRevenueStatus}</span>
              </div>
              <p className="text-xs text-fg-muted leading-relaxed">
                {revenueForecast.limitationExplanation}
              </p>
              <div className="text-[11px] text-fg-muted">
                <p className="font-semibold text-fg mb-1">{t('pi.missingFields')}</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {revenueForecast.missingSchemaFields.map((field) => (
                    <li key={field}>{field}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="space-y-3 lg:border-l lg:border-hairline lg:pl-6">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-fg">{t('pi.experimentalPipeline')}</span>
                <span
                  className={`text-[11px] font-semibold ${
                    SUFFICIENCY_TEXT_CLASS[expPipeline.confidenceLabel]
                  }`}
                >
                  {expPipeline.confidenceLabel === 'Insufficient Data' ? t('common.insufficientData') : expPipeline.confidenceLabel}
                </span>
              </div>

              {expPipeline.available && expPipeline.expectedBudgetWeightedByConversion !== null ? (
                <div className="space-y-2">
                  <div className="flex items-baseline gap-3">
                    <span className="font-display text-2xl font-bold text-fg tabular-nums">
                      {formatCurrency(expPipeline.expectedBudgetWeightedByConversion, currency)}
                    </span>
                    <span className="text-xs text-fg-subtle">
                      expected weighted budget (NOT confirmed revenue)
                    </span>
                  </div>
                  <p className="font-mono text-xs text-fg-muted tabular-nums">
                    Uncertainty Range:{' '}
                    {formatCurrency(expPipeline.uncertaintyLowBudget ?? 0, currency)} –{' '}
                    {formatCurrency(expPipeline.uncertaintyHighBudget ?? 0, currency)}
                  </p>
                  <p className="text-[11px] text-fg-subtle leading-relaxed">
                    {expPipeline.confirmedRevenueDisclaimer}
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5 text-xs text-fg-muted">
                  <p className="font-medium text-fg">{t('pi.pipelineUnavailable')}</p>
                  <p>{expPipeline.unavailableReason}</p>
                  <p className="font-mono text-[11px] text-fg-subtle tabular-nums">
                    {t('pi.uncalibratedBudget')}{' '}
                    {formatCurrency(expPipeline.activePipelineBudgetTotal, currency)} across{' '}
                    {expPipeline.leadsWithBudgetCount} {t('pi.leadsWord')}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Demand & Volume Trends */}
          <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-fg">
                  Lead Volume &amp; Next-Month Demand Projection
                </h3>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-fg-muted">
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
                <div className="rounded-lg border border-hairline bg-surface-muted p-3.5 text-xs space-y-1">
                  <p className="font-semibold text-fg tabular-nums">
                    Next-Month Projected Lead Volume: ~{demandTrends.nextMonthProjectedLeads.expected}{' '}
                    leads (Range: {demandTrends.nextMonthProjectedLeads.low}–
                    {demandTrends.nextMonthProjectedLeads.high})
                  </p>
                  <p className="text-[11px] text-fg-subtle">
                    Method: {demandTrends.nextMonthProjectedLeads.method}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-fg-muted">
                  {demandTrends.nextMonthProjectedLeads.unavailableReason}
                </p>
              )}

              <ul className="space-y-1 text-xs text-fg-muted">
                {demandTrends.trendObservations.map((obs) => (
                  <li key={obs} className="leading-relaxed">
                    · {obs}
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-fg-subtle italic">
                {demandTrends.nonCausationNotice}
              </p>
            </div>

            {/* Source & Workload Snapshot */}
            <div className="space-y-3 lg:border-l lg:border-hairline lg:pl-6">
              <h3 className="text-xs font-semibold text-fg">
                Source Momentum &amp; Team Workload Concentration
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-hairline text-[11px] text-fg-subtle">
                      <th className="py-1.5 pr-3">{t('pi.th.source')}</th>
                      <th className="py-1.5 px-2 text-right">{t('pi.th.total')}</th>
                      <th className="py-1.5 px-2 text-right">{t('pi.th.histWin')}</th>
                      <th className="py-1.5 pl-2 text-right">{t('pi.th.shift')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {demandTrends.sourceTrends.map((src) => (
                      <tr key={src.source}>
                        <td className="py-2 pr-3 font-medium text-fg">{src.source}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-fg-muted">
                          {src.totalLeads}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-fg-muted">
                          {src.historicalWinRatePercent !== null
                            ? `${src.historicalWinRatePercent}% (${src.closedSampleSize})`
                            : '—'}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums text-fg-muted">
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
                  <p className="text-[11px] font-semibold text-fg-muted">{t('pi.activeWorkload')}</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {demandTrends.workloadTrends.slice(0, 4).map((w) => (
                      <div
                        key={w.repUid}
                        className="flex items-center justify-between border border-hairline rounded-md px-2.5 py-1.5"
                      >
                        <span className="font-medium text-fg truncate">{w.repName}</span>
                        <span className="font-mono tabular-nums text-fg-muted shrink-0 ml-2">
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
              <h3 className="font-semibold text-fg">
                {t('pi.chronoMetrics')}
              </h3>
              <span className="text-[11px] text-fg-subtle">{modelMetadata.modelName}</span>
            </div>

            {!validation.validationAvailable ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 text-amber-900">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <div>
                  <p className="font-semibold">{t('pi.holdout')}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed">
                    {validation.unavailableReason}
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div className="border border-hairline rounded-lg p-3">
                    <p className="text-[11px] text-fg-subtle">{t('pi.brier')}</p>
                    <p className="mt-1 font-mono text-base font-bold text-fg tabular-nums">
                      {formatMetric(validation.brierScore)}
                    </p>
                  </div>
                  <div className="border border-hairline rounded-lg p-3">
                    <p className="text-[11px] text-fg-subtle">{t('pi.rocAuc')}</p>
                    <p className="mt-1 font-mono text-base font-bold text-fg tabular-nums">
                      {formatMetric(validation.rocAuc)}
                    </p>
                  </div>
                  <div className="border border-hairline rounded-lg p-3">
                    <p className="text-[11px] text-fg-subtle">{t('pi.f1')}</p>
                    <p className="mt-1 font-mono text-base font-bold text-fg tabular-nums">
                      {formatMetric(validation.f1Score)}
                    </p>
                  </div>
                </div>
                <p className="font-mono text-[11px] text-fg-muted tabular-nums">
                  MAE: {formatMetric(validation.mae)} · Precision: {formatMetric(validation.precision)} ·
                  Recall: {formatMetric(validation.recall)} · Holdout Split:{' '}
                  {validation.splitTimestamp?.slice(0, 10) ?? 'N/A'}
                </p>

                <div>
                  <p className="text-[11px] font-semibold text-fg-muted mb-1.5">
                    Calibration Buckets (Holdout Cohort)
                  </p>
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-hairline text-fg-subtle">
                        <th className="py-1.5 pr-2">{t('pi.th.band')}</th>
                        <th className="py-1.5 px-2 text-right">{t('pi.th.count')}</th>
                        <th className="py-1.5 px-2 text-right">{t('pi.th.meanPred')}</th>
                        <th className="py-1.5 pl-2 text-right">{t('pi.th.actualWon')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline font-mono tabular-nums">
                      {validation.calibrationBuckets.map((b) => (
                        <tr key={b.rangeLabel}>
                          <td className="py-1.5 pr-2 font-sans text-fg-muted">{b.rangeLabel}</td>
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

          <div className="space-y-4 lg:border-l lg:border-hairline lg:pl-6">
            <h3 className="font-semibold text-fg">
              Data Quality, Leakage Guard &amp; Architecture Readiness
            </h3>
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
              <div className="border border-hairline rounded-md px-3 py-2">
                <span className="font-sans text-fg-subtle block">{t('pi.stageHistory')}</span>
                <span className="font-bold text-fg">
                  {diagnostics.closedWithExplicitStageHistoryCount}/{diagnostics.closedLeadCount} closed
                </span>
              </div>
              <div className="border border-hairline rounded-md px-3 py-2">
                <span className="font-sans text-fg-subtle block">{t('pi.missingBudgets')}</span>
                <span className="font-bold text-fg">
                  {diagnostics.missingBudgetCount}/{diagnostics.totalAccessibleLeads} leads
                </span>
              </div>
              <div className="border border-hairline rounded-md px-3 py-2">
                <span className="font-sans text-fg-subtle block">{t('pi.missingLastContact')}</span>
                <span className="font-bold text-fg">
                  {diagnostics.missingLastContactCount}/{diagnostics.totalAccessibleLeads} leads
                </span>
              </div>
              <div className="border border-hairline rounded-md px-3 py-2">
                <span className="font-sans text-fg-subtle block">{t('pi.classBalance')}</span>
                <span className="font-bold text-fg">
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
              <p className="text-[11px] font-semibold text-fg">{t('pi.leakage')}</p>
              <ul className="space-y-1 text-[11px] text-fg-muted">
                {diagnostics.leakagePreventionNotes.map((note) => (
                  <li key={note}>· {note}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-fg">{t('pi.retraining')}</p>
              <p className="text-[11px] text-fg-muted leading-relaxed">
                Automated background retraining active:{' '}
                <strong className="text-fg">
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
