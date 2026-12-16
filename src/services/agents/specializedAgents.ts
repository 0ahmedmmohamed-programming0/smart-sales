import type { ActivityEvent, FollowUp, Lead } from '../../types/crm.ts';
import type {
  AgentConfigRecord,
  AgentExecutionOutput,
  AgentFinding,
  AgentId,
  AgentProposedActionPayload,
  AgentRuntimeDataBundle,
  AgentToolCallLog,
} from '../../types/agents.ts';
import { formatCurrency } from '../../utils/formatters.ts';
import { canAssignLead } from '../permissions.ts';
import { AGENT_DEFINITIONS } from './agentCatalog.ts';
import {
  inspectAndSanitizeUntrustedText,
  scanLeadRecordsForPromptInjection,
} from './promptGuard.ts';
import { createAuthorizedToolRunner } from './toolRegistry.ts';
import type { ScopedAgentContext } from './toolRegistry.ts';
import type { CompanyAgentPermissionPolicy } from './agentAuthorization.ts';

function tomorrowIsoDate(refDate = new Date()): string {
  const next = new Date(refDate.getTime() + 86_400_000);
  return next.toISOString().slice(0, 10);
}

function daysSinceIso(iso: string | null | undefined, refDate = new Date()): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((refDate.getTime() - ms) / 86_400_000));
}

function buildLeadSafeDisplayName(lead: Lead): string {
  const name = inspectAndSanitizeUntrustedText(lead.fullName, 80).sanitizedText || lead.id;
  const account = inspectAndSanitizeUntrustedText(lead.accountName, 80).sanitizedText;
  return account ? `${name} (${account})` : name;
}

function selectTargetLead(
  leads: Lead[],
  runtime: AgentRuntimeDataBundle,
  targetLeadId?: string
): Lead | null {
  if (targetLeadId) {
    return leads.find((l) => l.id === targetLeadId) ?? null;
  }
  const active = leads.filter((l) => l.status !== 'Won' && l.status !== 'Lost');
  if (active.length === 0) return leads[0] ?? null;

  return [...active].sort((a, b) => {
    const scoreA = runtime.intelligenceMap.get(a.id)?.score ?? 0;
    const scoreB = runtime.intelligenceMap.get(b.id)?.score ?? 0;
    const riskA = runtime.predictiveReport.riskPredictionsMap.get(a.id)?.riskScore ?? 0;
    const riskB = runtime.predictiveReport.riskPredictionsMap.get(b.id)?.riskScore ?? 0;
    return scoreB + riskB - (scoreA + riskA);
  })[0];
}

function computeLeadGaps(lead: Lead, notesSanitized: string): string[] {
  const gaps: string[] = [];
  if (!lead.email) gaps.push('Missing email');
  if (!lead.phone) gaps.push('Missing phone');
  if (!lead.accountName) gaps.push('Missing company/account');
  if (!lead.roleTitle) gaps.push('Missing decision-maker role');
  if (!lead.interestedProduct) gaps.push('Missing interested product');
  if (!lead.budget || lead.budget <= 0) gaps.push('Missing estimated budget');
  if (!notesSanitized || notesSanitized.length < 15) gaps.push('Sparse discovery notes');
  return gaps;
}

export function runSpecializedAgent(params: {
  agentId: AgentId;
  config: AgentConfigRecord;
  runtime: AgentRuntimeDataBundle;
  scoped: ScopedAgentContext;
  objective: string;
  targetLeadId?: string;
  permissionPolicy?: CompanyAgentPermissionPolicy | null;
  delegated?: boolean;
}): AgentExecutionOutput {
  const {
    agentId,
    config,
    runtime,
    scoped,
    objective,
    targetLeadId,
    permissionPolicy,
    delegated,
  } = params;
  const def = AGENT_DEFINITIONS[agentId];
  const refDate = runtime.referenceDate ?? new Date();
  const toolCalls: AgentToolCallLog[] = [];
  const findings: AgentFinding[] = [];
  const proposedActions: AgentProposedActionPayload[] = [];
  const limitations: string[] = [];

  const objectiveGuard = inspectAndSanitizeUntrustedText(objective, 240);

  const runner = createAuthorizedToolRunner({
    agentId,
    config,
    runtime,
    scoped,
    toolLogs: toolCalls,
    permissionPolicy,
    delegated,
  });

  const allLeads =
    def.allowedTools.includes('get_lead_details') &&
    config.enabledTools.includes('get_lead_details')
      ? runner.getLeadDetails(targetLeadId)
      : targetLeadId
        ? scoped.leads.filter((l) => l.id === targetLeadId)
        : scoped.leads;

  const focusLead = selectTargetLead(allLeads, runtime, targetLeadId);
  const allActivities: ActivityEvent[] =
    def.allowedTools.includes('get_lead_activities') &&
    config.enabledTools.includes('get_lead_activities')
      ? runner.getLeadActivities(focusLead?.id)
      : [];
  const allFollowUps: FollowUp[] =
    def.allowedTools.includes('get_follow_ups') &&
    config.enabledTools.includes('get_follow_ups')
      ? runner.getFollowUps(focusLead?.id)
      : [];

  const injectionScan = scanLeadRecordsForPromptInjection({
    leads: focusLead ? [focusLead] : allLeads.slice(0, 12),
    activities: allActivities.slice(0, 20),
    followUps: allFollowUps.slice(0, 20),
    provenanceMap: runtime.provenanceMap,
  });

  const combinedInjectionSignals = [...injectionScan.details];
  if (objectiveGuard.injectionDetected) {
    combinedInjectionSignals.push(
      `Task objective flagged for untrusted instruction pattern(s): ${objectiveGuard.matchedSignals.join(', ')}`
    );
  }

  if (combinedInjectionSignals.length > 0) {
    findings.push({
      id: `f_inj_${agentId}`,
      title: 'Untrusted CRM text filtered for prompt-injection defense',
      detail: `${combinedInjectionSignals.length} field(s) contained instruction-like text and were neutralized before agent reasoning.`,
      severity: 'warning',
      factBasis: 'verified_crm_data',
      sourceRefs: ['promptGuard'],
      leadId: focusLead?.id,
    });
  }

  let summary = '';
  let confidenceNote = 'Grounded exclusively in company-scoped Firestore records.';

  switch (agentId) {
    case 'lead_research': {
      const integ =
        config.enabledTools.includes('get_approved_integrations')
          ? runner.getApprovedIntegrations(focusLead?.id)
          : null;

      if (!focusLead) {
        summary = 'No authorized leads available to research within your workspace scope.';
        limitations.push('Zero leads matched your companyId and RBAC scope.');
        break;
      }

      const safeName = buildLeadSafeDisplayName(focusLead);
      const sanitizedNotes =
        injectionScan.sanitizedNotesByLeadId.get(focusLead.id) ??
        inspectAndSanitizeUntrustedText(focusLead.notes, 400).sanitizedText;
      const gaps = computeLeadGaps(focusLead, sanitizedNotes);
      const intel = runtime.intelligenceMap.get(focusLead.id);
      const touchCount = allActivities.filter((a) => a.leadId === focusLead.id).length;

      findings.push({
        id: `f_res_profile_${focusLead.id}`,
        title: `Profile completeness audit for ${safeName}`,
        detail:
          gaps.length === 0
            ? `All core profile fields are populated. Logged activities: ${touchCount}.`
            : `${gaps.length} profile gap(s): ${gaps.join(', ')}. Logged activities: ${touchCount}.`,
        severity: gaps.length >= 3 ? 'warning' : 'info',
        factBasis: 'verified_crm_data',
        sourceRefs: [`leads/${focusLead.id}`, 'activities'],
        leadId: focusLead.id,
      });

      if (intel) {
        findings.push({
          id: `f_res_intel_${focusLead.id}`,
          title: `Lead Intelligence: ${intel.score}/100 (${intel.temperature})`,
          detail: `Follow-up health: ${intel.followUpHealth.label}. Next best action: ${intel.nextBestAction.action}.`,
          severity: intel.temperature === 'At Risk' ? 'warning' : 'opportunity',
          factBasis: 'statistical_estimate',
          sourceRefs: ['leadIntelligence'],
          leadId: focusLead.id,
        });
      }

      if (integ?.leadProvenance) {
        const safeProvider =
          inspectAndSanitizeUntrustedText(integ.leadProvenance.providerName, 60)
            .sanitizedText || 'External CRM';
        findings.push({
          id: `f_res_prov_${focusLead.id}`,
          title: `External CRM provenance (${safeProvider})`,
          detail: `Last synced at ${integ.leadProvenance.lastSyncedAt} (direction: ${integ.leadProvenance.syncDirection}).`,
          severity: 'info',
          factBasis: 'verified_crm_data',
          sourceRefs: ['integrations/provenance'],
          leadId: focusLead.id,
        });
      } else {
        limitations.push(
          'External firmographic enrichment (LinkedIn/web scraping) is not connected; audit relies strictly on CRM fields and approved Google Sheets sync provenance.'
        );
      }

      if (runner.canUserEditLead(focusLead)) {
        const noteBody = `AI Lead Research Audit (${refDate.toISOString().slice(0, 10)}): Score ${
          intel?.score ?? 'N/A'
        }/100 (${intel?.temperature ?? 'N/A'}). ${
          gaps.length > 0 ? `Missing fields: ${gaps.join('; ')}.` : 'Core fields complete.'
        } Activities logged: ${touchCount}.`;
        proposedActions.push({
          kind: 'create_internal_note',
          leadId: focusLead.id,
          leadName: safeName,
          summary: `Save research summary note for ${safeName}`,
          rationale: `Documents ${gaps.length} profile gap(s) and engagement context on the lead timeline.`,
          requiresExplicitApproval: true,
          noteText: noteBody,
        });
      }

      summary = `Researched ${safeName}: ${touchCount} logged activities, ${gaps.length} missing CRM fields, Phase 1 score ${intel?.score ?? 'N/A'}/100.`;
      break;
    }

    case 'lead_qualification': {
      if (!focusLead) {
        summary = 'No authorized leads available for qualification review.';
        limitations.push('Qualification requires at least one accessible lead.');
        break;
      }

      const safeName = buildLeadSafeDisplayName(focusLead);
      const intel = runtime.intelligenceMap.get(focusLead.id);
      const convPred = runtime.predictiveReport.conversionPredictionsMap.get(focusLead.id);
      const sanitizedNotes =
        injectionScan.sanitizedNotesByLeadId.get(focusLead.id) ??
        inspectAndSanitizeUntrustedText(focusLead.notes, 300).sanitizedText;
      const gaps = computeLeadGaps(focusLead, sanitizedNotes);
      const activitiesForLead = allActivities.filter((a) => a.leadId === focusLead.id);
      const hasBudget = focusLead.budget > 0;
      const hasEngagement = activitiesForLead.length >= 2;
      const readinessScore = intel?.score ?? 0;

      findings.push({
        id: `f_qual_readiness_${focusLead.id}`,
        title: `Qualification readiness: ${
          hasBudget && hasEngagement && readinessScore >= 65 ? 'Ready for Qualification Review' : 'Needs Additional Evidence'
        }`,
        detail: `Stage: ${focusLead.status} · Score: ${readinessScore}/100 · Budget: ${
          hasBudget ? formatCurrency(focusLead.budget, runtime.currency) : 'Not recorded'
        } · Activities: ${activitiesForLead.length} · ${
          convPred?.predictedProbabilityPercent !== null && convPred?.predictedProbabilityPercent !== undefined
            ? `Model conversion estimate: ${convPred.predictedProbabilityPercent}%`
            : 'Historical conversion model: insufficient closed samples'
        }.`,
        severity: gaps.length > 2 ? 'warning' : 'opportunity',
        factBasis: convPred?.isStatisticalModelValidated ? 'statistical_estimate' : 'verified_crm_data',
        sourceRefs: [`leads/${focusLead.id}`, 'leadIntelligence', 'predictiveIntelligence'],
        leadId: focusLead.id,
      });

      if (gaps.length > 0) {
        findings.push({
          id: `f_qual_gaps_${focusLead.id}`,
          title: 'Missing qualification signals',
          detail: `Verify before advancing stage: ${gaps.join(', ')}.`,
          severity: 'info',
          factBasis: 'verified_crm_data',
          sourceRefs: [`leads/${focusLead.id}`],
          leadId: focusLead.id,
        });
      }

      if (
        runner.canUserEditLead(focusLead) &&
        (focusLead.status === 'New' || focusLead.status === 'Contacted') &&
        readinessScore >= 60 &&
        hasBudget &&
        hasEngagement
      ) {
        proposedActions.push({
          kind: 'recommend_qualification_status',
          leadId: focusLead.id,
          leadName: safeName,
          summary: `Recommend moving ${safeName} from ${focusLead.status} to Qualified`,
          rationale: `Score ${readinessScore}/100, budget ${formatCurrency(focusLead.budget, runtime.currency)}, and ${activitiesForLead.length} logged activities meet qualification baseline.`,
          requiresExplicitApproval: true,
          sensitiveReason:
            'Stage changes to Qualified/Lost are approval-locked and never auto-executed by AI agents.',
          targetStatus: 'Qualified',
        });
      }

      if (
        runner.canUserEditLead(focusLead) &&
        focusLead.priority !== 'High' &&
        (focusLead.budget >= 25000 || readinessScore >= 75)
      ) {
        proposedActions.push({
          kind: 'recommend_priority_change',
          leadId: focusLead.id,
          leadName: safeName,
          summary: `Recommend raising priority of ${safeName} to High`,
          rationale: `Estimated budget (${formatCurrency(focusLead.budget, runtime.currency)}) and intelligence score (${readinessScore}/100) warrant High priority.`,
          requiresExplicitApproval: true,
          sensitiveReason: 'Lead priority mutation requires human approval.',
          targetPriority: 'High',
        });
      }

      limitations.push(
        'Agents never automatically mark leads as Qualified or Lost; status transitions always require human confirmation.'
      );
      summary = `Evaluated ${safeName} (${focusLead.status}): readiness score ${readinessScore}/100 with ${proposedActions.length} approval-gated recommendation(s).`;
      break;
    }

    case 'follow_up': {
      const pendingFollowUps = allFollowUps.filter((f) => !f.completed);
      const todayStr = refDate.toISOString().slice(0, 10);
      const overdue = pendingFollowUps.filter((f) => f.dueDate < todayStr);
      const silentLeads = allLeads.filter((l) => {
        if (l.status === 'Won' || l.status === 'Lost') return false;
        const days = daysSinceIso(l.lastContactAt ?? l.createdAt, refDate);
        return days !== null && days >= 5;
      });

      findings.push({
        id: `f_fu_queue`,
        title: `${overdue.length} overdue follow-up(s), ${silentLeads.length} silent active lead(s)`,
        detail: `${pendingFollowUps.length} total open follow-ups in your authorized queue.`,
        severity: overdue.length > 0 ? 'critical' : silentLeads.length > 0 ? 'warning' : 'info',
        factBasis: 'verified_crm_data',
        sourceRefs: ['followUps', 'leads'],
        leadId: focusLead?.id,
      });

      const candidate =
        focusLead ??
        silentLeads[0] ??
        allLeads.find((l) => l.status !== 'Won' && l.status !== 'Lost') ??
        null;

      if (candidate && runner.canUserEditLead(candidate)) {
        const safeName = buildLeadSafeDisplayName(candidate);
        const targetAssignee = candidate.assignedTo || runtime.viewerUid;
        proposedActions.push({
          kind: 'create_internal_follow_up',
          leadId: candidate.id,
          leadName: safeName,
          summary: `Schedule Call follow-up for ${safeName}`,
          rationale:
            overdue.some((f) => f.leadId === candidate.id)
              ? 'Lead has overdue follow-up tasks requiring immediate recovery touch.'
              : 'Maintains active engagement cadence within SLA window.',
          requiresExplicitApproval: true,
          followUpType: 'Call',
          followUpPriority: candidate.priority === 'High' ? 'High' : 'Normal',
          followUpTitle: `Agent follow-up: confirm next step with ${safeName}`,
          dueDate: tomorrowIsoDate(refDate),
          dueTime: '10:00 AM',
          assignedToUid: targetAssignee,
        });

        const safeProduct =
          inspectAndSanitizeUntrustedText(candidate.interestedProduct, 80).sanitizedText ||
          'your upcoming evaluation';
        proposedActions.push({
          kind: 'generate_communication_draft',
          leadId: candidate.id,
          leadName: safeName,
          summary: `Prepare outreach email draft for ${safeName} (human send required)`,
          rationale:
            'Drafts personalized check-in referencing only verified CRM product interest and next-step context.',
          requiresExplicitApproval: true,
          sensitiveReason:
            'External communication drafts are never auto-sent; rep must review and send manually.',
          draftChannel: 'Email',
          draftSubject: `Next steps regarding ${safeProduct}`,
          draftBody: `Hi ${
            inspectAndSanitizeUntrustedText(candidate.fullName, 60).sanitizedText || 'there'
          },\n\nFollowing up on ${safeProduct}. Could we align for a brief 15-minute call this week to confirm your timeline and key evaluation criteria?\n\nBest regards,\n${inspectAndSanitizeUntrustedText(runtime.viewerName, 60).sanitizedText}`,
        });
      }

      limitations.push(
        'Email/SMS/WhatsApp external delivery is disabled by safety policy; communication drafts require manual review and sending.'
      );
      summary = `Follow-Up Agent reviewed ${pendingFollowUps.length} pending tasks (${overdue.length} overdue) and prepared ${proposedActions.length} action item(s).`;
      break;
    }

    case 'sales_coaching': {
      const perf = runner.analyzeTeamPerformance();
      const targetRow =
        perf.teamPerformance.find((r) => r.uid === runtime.viewerUid) ??
        perf.teamPerformance[0];
      runner.generateReport('Sales Coaching Review');

      if (!targetRow) {
        summary = 'No rep performance metrics are currently available in your scope.';
        limitations.push('Assign leads or log activities to unlock activity-cadence coaching.');
        break;
      }

      const calls = allActivities.filter((a) => a.type === 'call').length;
      const meetings = allActivities.filter((a) => a.type === 'meeting').length;
      const notes = allActivities.filter((a) => a.type === 'note').length;

      findings.push({
        id: 'f_coach_cadence',
        title: `Rep activity & follow-up snapshot: ${targetRow.fullName}`,
        detail: `Active leads: ${targetRow.activeLeads} · Overdue follow-ups: ${targetRow.overdueFollowUps} · Conversion rate: ${
          targetRow.conversionRate !== null ? `${targetRow.conversionRate}%` : 'Insufficient closed data'
        } · Logged mix: ${calls} call(s), ${meetings} meeting(s), ${notes} note(s).`,
        severity: targetRow.overdueFollowUps >= 3 ? 'warning' : 'info',
        factBasis: 'verified_crm_data',
        sourceRefs: ['performanceIntelligence', 'activities', 'followUps'],
      });

      findings.push({
        id: 'f_coach_focus',
        title: 'Grounded coaching focus',
        detail:
          targetRow.overdueFollowUps > 0
            ? `Prioritize clearing ${targetRow.overdueFollowUps} overdue follow-up(s) and pair discovery calls with logged meeting notes.`
            : meetings === 0 && targetRow.activeLeads > 0
              ? 'Active leads show zero logged meetings—focus coaching on securing structured discovery/demo meetings.'
              : 'Maintain follow-up timeliness and document budget + decision role in lead notes.',
        severity: 'opportunity',
        factBasis: 'statistical_estimate',
        sourceRefs: ['performanceIntelligence'],
      });

      limitations.push(
        'Audio call recordings and transcripts do not exist in Firestore; coaching is grounded strictly in logged CRM activities, follow-up timeliness, and conversion ratios.'
      );
      summary = `Generated coaching review for ${targetRow.fullName} from ${targetRow.completedActivities} logged activities and ${targetRow.totalFollowUps} follow-ups.`;
      break;
    }

    case 'pipeline_management': {
      const { performance, predictive } = runner.analyzePipelineData();
      const activeLeads = allLeads.filter((l) => l.status !== 'Won' && l.status !== 'Lost');
      const unassignedActive = activeLeads.filter((l) => !l.assignedTo);
      const topRisk = predictive.highestRiskLeads[0];

      findings.push({
        id: 'f_pipe_health',
        title: `Pipeline bottleneck scan (${activeLeads.length} active deals)`,
        detail: `Stuck deals detected: ${performance.pipeline.stuckLeadsTotal}. Highest stage concentration: ${
          performance.pipeline.highestConcentrationStage ?? 'None'
        }. Unassigned active leads: ${unassignedActive.length}.`,
        severity:
          unassignedActive.length > 0 || performance.pipeline.stuckLeadsTotal > 0
            ? 'warning'
            : 'info',
        factBasis: 'verified_crm_data',
        sourceRefs: ['performanceIntelligence.pipeline', 'leads'],
      });

      if (topRisk) {
        const riskLead = activeLeads.find((l) => l.id === topRisk.leadId);
        findings.push({
          id: `f_pipe_risk_${topRisk.leadId}`,
          title: `Highest behavioral risk: ${riskLead ? buildLeadSafeDisplayName(riskLead) : topRisk.leadId} (${topRisk.riskScore}/100)`,
          detail: `${topRisk.riskCategory} · Inactivity: ${topRisk.inactivityDays}d · Overdue follow-ups: ${topRisk.overdueFollowUpCount}. ${topRisk.recommendedIntervention}`,
          severity: topRisk.riskCategory === 'Critical Loss Risk' ? 'critical' : 'warning',
          factBasis: 'statistical_estimate',
          sourceRefs: ['predictiveIntelligence.risk'],
          leadId: topRisk.leadId,
        });
      }

      if (unassignedActive.length > 0 && canAssignLead(runtime.viewerRole)) {
        const target = focusLead && !focusLead.assignedTo ? focusLead : unassignedActive[0];
        const activeTeam = scoped.teamMembers.filter((m) => m.status === 'Active');
        if (target && activeTeam.length > 0) {
          const bestAssignee = [...activeTeam].sort((a, b) => {
            const countA = activeLeads.filter((l) => l.assignedTo === a.uid).length;
            const countB = activeLeads.filter((l) => l.assignedTo === b.uid).length;
            return countA - countB;
          })[0];
          const safeName = buildLeadSafeDisplayName(target);
          proposedActions.push({
            kind: 'recommend_lead_assignment',
            leadId: target.id,
            leadName: safeName,
            summary: `Assign unassigned lead ${safeName} to ${bestAssignee.fullName}`,
            rationale: `${bestAssignee.fullName} has the lowest active lead load in this workspace.`,
            requiresExplicitApproval: true,
            sensitiveReason: 'Lead ownership assignment requires manager/admin authorization.',
            targetAssigneeUid: bestAssignee.uid,
            targetAssigneeName: bestAssignee.fullName,
          });
        }
      }

      if (topRisk) {
        const riskLead = activeLeads.find((l) => l.id === topRisk.leadId);
        if (riskLead && runner.canUserEditLead(riskLead)) {
          const safeName = buildLeadSafeDisplayName(riskLead);
          proposedActions.push({
            kind: 'create_internal_follow_up',
            leadId: riskLead.id,
            leadName: safeName,
            summary: `Schedule recovery check-in for stalled lead ${safeName}`,
            rationale: `Risk score ${topRisk.riskScore}/100 with ${topRisk.inactivityDays} days inactivity.`,
            requiresExplicitApproval: true,
            followUpType: 'Demo',
            followUpPriority: 'High',
            followUpTitle: `Pipeline intervention: re-engage ${safeName}`,
            dueDate: tomorrowIsoDate(refDate),
            dueTime: '02:00 PM',
            assignedToUid: riskLead.assignedTo || runtime.viewerUid,
          });
        }
      }

      limitations.push(
        'Dwell time falls back to lead creation date when explicit stage-change activity logs are absent.'
      );
      summary = `Analyzed ${activeLeads.length} active pipeline leads: ${performance.pipeline.stuckLeadsTotal} stalled, ${unassignedActive.length} unassigned.`;
      break;
    }

    case 'revenue_intelligence': {
      const { performance, predictive } = runner.analyzePipelineData();
      runner.analyzeTeamPerformance();
      runner.generateReport('Revenue & Budget Exposure Brief');

      const rev = performance.revenue;
      const forecast = predictive.revenueForecast;

      findings.push({
        id: 'f_rev_budgets',
        title: `Estimated Won budgets: ${formatCurrency(rev.estimatedWonBudget, runtime.currency)} · Active pipeline budgets: ${formatCurrency(rev.estimatedActivePipelineBudget, runtime.currency)}`,
        detail: `Budget coverage: ${rev.budgetCoveragePercent}% (${rev.leadsWithBudgetCount} leads with budget, ${rev.leadsMissingBudgetCount} missing). Decided win rate: ${
          rev.decidedWinRate !== null ? `${rev.decidedWinRate}%` : 'Insufficient closed data'
        }.`,
        severity: rev.budgetCoveragePercent < 50 ? 'warning' : 'info',
        factBasis: 'verified_crm_data',
        sourceRefs: ['performanceIntelligence.revenue'],
      });

      findings.push({
        id: 'f_rev_forecast',
        title: `Forecast readiness: ${forecast.confirmedRevenueStatus}`,
        detail: forecast.experimentalPipelineBudgetForecast.available
          ? `Experimental probability-weighted pipeline budget: ${formatCurrency(
              forecast.experimentalPipelineBudgetForecast.expectedBudgetWeightedByConversion ?? 0,
              runtime.currency
            )} (not confirmed revenue).`
          : forecast.experimentalPipelineBudgetForecast.unavailableReason || forecast.limitationExplanation,
        severity: 'info',
        factBasis: 'statistical_estimate',
        sourceRefs: ['predictiveIntelligence.revenueForecast'],
      });

      if (performance.leadSources.topConvertingSource) {
        findings.push({
          id: 'f_rev_source',
          title: `Top converting lead source: ${performance.leadSources.topConvertingSource}`,
          detail:
            performance.leadSources.highVolumeLowConversionSources.length > 0
              ? `Low-conversion high-volume source(s): ${performance.leadSources.highVolumeLowConversionSources.join(', ')}.`
              : 'All tracked sources are within normal conversion dispersion.',
          severity: 'opportunity',
          factBasis: 'statistical_estimate',
          sourceRefs: ['performanceIntelligence.leadSources'],
        });
      }

      limitations.push(rev.limitationSummary);
      confidenceNote =
        'Financial totals represent Lead.budget estimates, not invoiced/closed-won contract amounts.';
      summary = `Compiled revenue brief: ${formatCurrency(rev.estimatedWonBudget, runtime.currency)} estimated Won budgets across ${rev.wonCount} Won lead(s).`;
      break;
    }

    case 'sales_manager': {
      const { performance, predictive } = runner.analyzePipelineData();
      runner.analyzeTeamPerformance();
      runner.generateReport(objectiveGuard.sanitizedText || 'Sales Manager Operating Brief');

      const pendingFollowUps = allFollowUps.filter((f) => !f.completed);
      const todayStr = refDate.toISOString().slice(0, 10);
      const overdue = pendingFollowUps.filter((f) => f.dueDate < todayStr);
      const interventionLeads = allLeads.filter(
        (l) => runtime.intelligenceMap.get(l.id)?.needsManagerIntervention
      );
      const topOpportunity = predictive.topConversionOpportunities[0];

      findings.push({
        id: 'f_mgr_brief',
        title: `Workspace pulse: ${performance.summary.activeLeads} active leads · ${overdue.length} overdue follow-ups · ${interventionLeads.length} needing intervention`,
        detail: `Estimated active pipeline budget: ${formatCurrency(
          performance.revenue.estimatedActivePipelineBudget,
          runtime.currency
        )}. Objective: "${objectiveGuard.sanitizedText || 'Daily operating review'}".`,
        severity: interventionLeads.length > 0 || overdue.length > 0 ? 'warning' : 'info',
        factBasis: 'verified_crm_data',
        sourceRefs: ['performanceIntelligence', 'followUps', 'leadIntelligence'],
      });

      if (topOpportunity && topOpportunity.predictedProbabilityPercent !== null) {
        const oppLead = allLeads.find((l) => l.id === topOpportunity.leadId);
        findings.push({
          id: `f_mgr_opp_${topOpportunity.leadId}`,
          title: `Top statistical conversion candidate: ${
            oppLead ? buildLeadSafeDisplayName(oppLead) : topOpportunity.leadId
          } (${topOpportunity.predictedProbabilityPercent}%)`,
          detail: topOpportunity.recommendedNextAction,
          severity: 'opportunity',
          factBasis: 'statistical_estimate',
          sourceRefs: ['predictiveIntelligence.conversion'],
          leadId: topOpportunity.leadId,
        });
      }

      const priorityLead = focusLead ?? interventionLeads[0] ?? null;
      if (priorityLead && runner.canUserEditLead(priorityLead)) {
        const safeName = buildLeadSafeDisplayName(priorityLead);
        proposedActions.push({
          kind: 'create_internal_follow_up',
          leadId: priorityLead.id,
          leadName: safeName,
          summary: `Schedule priority follow-up for ${safeName}`,
          rationale:
            'Ensures highest-priority or manager-flagged deal has an active owner touchpoint.',
          requiresExplicitApproval: true,
          followUpType: 'Call',
          followUpPriority: 'High',
          followUpTitle: `Manager-directed check-in: ${safeName}`,
          dueDate: tomorrowIsoDate(refDate),
          dueTime: '09:30 AM',
          assignedToUid: priorityLead.assignedTo || runtime.viewerUid,
        });
      }

      if (!scoped.isCompanyWide) {
        limitations.push(
          'Your sales_rep role scopes this Sales Manager brief strictly to leads you own or created.'
        );
      }
      summary = `Sales Manager Agent reviewed ${allLeads.length} accessible lead(s): ${interventionLeads.length} needing intervention, ${overdue.length} overdue follow-ups.`;
      break;
    }
  }

  return {
    agentId,
    summary,
    findings,
    proposedActions,
    toolCalls,
    limitations: Array.from(new Set(limitations)),
    promptInjectionSignals: combinedInjectionSignals,
    confidenceNote,
    targetLeadId: focusLead?.id,
  };
}
