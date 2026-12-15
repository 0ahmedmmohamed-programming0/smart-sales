import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  Copy,
  FileText,
  Info,
  Mail,
  MessageSquare,
  PhoneCall,
  RotateCcw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, ErrorBanner } from '../components/ui/DataState';
import { Modal } from '../components/ui/Modal';
import {
  clearAssistantHistory,
  loadAssistantHistory,
  saveAssistantHistory,
} from '../services/assistantStorage';
import { ROLE_LABELS, canViewAllCompanyLeads } from '../services/permissions';
import {
  getSuggestedPromptsForRole,
  querySalesAssistant,
} from '../services/salesAssistantEngine';
import {
  type AssistantConversationTurn,
  type AssistantExecutableAction,
  type AssistantMessage,
  type AssistantMetricTone,
} from '../types/assistant';
import { type AutomationDashboardMetrics } from '../types/automation';
import {
  type ActivityEvent,
  type FollowUp,
  type Lead,
  type NavRoute,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from '../types/crm';
import {
  type LeadIntelligence,
  type LeadTemperature,
  type RecommendedActionType,
} from '../types/intelligence';
import { type PerformanceIntelligenceReport } from '../types/performanceIntelligence';
import { formatCurrency, formatRelativeTime, formatShortDate } from '../utils/formatters';

interface AiAssistantPageProps {
  companyId: string;
  companyName: string;
  currentUserUid: string;
  currentUserName: string;
  currentUserRole: UserRole;
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  currency: WorkspaceSettings['currency'];
  intelligenceMap: Map<string, LeadIntelligence>;
  performanceReport: PerformanceIntelligenceReport;
  automationMetrics?: AutomationDashboardMetrics;
  loading?: boolean;
  onAddLead: () => void;
  onNavigate: (route: NavRoute) => void;
  onInspectLeadsFilter: (options: {
    temperature?: LeadTemperature | 'All';
    interventionOnly?: boolean;
  }) => void;
  onTriggerRecommendedAction: (
    lead: Lead,
    actionType: RecommendedActionType
  ) => void;
}

type AssistantTab = 'analyst' | 'drafts';
type TemplateMode = 'follow-up-email' | 'call-brief' | 'deal-summary';

function toneValueClass(tone: AssistantMetricTone | undefined): string {
  switch (tone) {
    case 'emerald':
      return 'text-emerald-700';
    case 'amber':
      return 'text-amber-700';
    case 'rose':
      return 'text-rose-700';
    case 'blue':
      return 'text-blue-700';
    default:
      return 'text-slate-900';
  }
}

function toneBarClass(tone: AssistantMetricTone | undefined): string {
  switch (tone) {
    case 'emerald':
      return 'bg-emerald-600';
    case 'amber':
      return 'bg-amber-500';
    case 'rose':
      return 'bg-rose-600';
    case 'blue':
      return 'bg-blue-600';
    default:
      return 'bg-slate-600';
  }
}

function priorityTextClass(priority: string): string {
  switch (priority) {
    case 'Critical':
      return 'text-rose-700';
    case 'High':
      return 'text-amber-700';
    case 'Medium':
      return 'text-blue-700';
    default:
      return 'text-slate-600';
  }
}

export function AiAssistantPage({
  companyId,
  companyName,
  currentUserUid,
  currentUserName,
  currentUserRole,
  leads,
  activities,
  followUps,
  teamMembers,
  currency,
  intelligenceMap,
  performanceReport,
  automationMetrics,
  loading = false,
  onAddLead,
  onNavigate,
  onInspectLeadsFilter,
  onTriggerRecommendedAction,
}: AiAssistantPageProps) {
  const [activeTab, setActiveTab] = useState<AssistantTab>('analyst');

  // Conversational Analyst State (isolated per companyId + currentUserUid)
  const [messages, setMessages] = useState<AssistantMessage[]>(() =>
    loadAssistantHistory(companyId, currentUserUid)
  );
  const [questionInput, setQuestionInput] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<Extract<
    AssistantExecutableAction,
    { kind: 'lead_action' }
  > | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMessages(loadAssistantHistory(companyId, currentUserUid));
    setQueryError(null);
    setPendingConfirmation(null);
  }, [companyId, currentUserUid]);

  useEffect(() => {
    if (messages.length > 0) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length]);

  const suggestedPrompts = useMemo(
    () => getSuggestedPromptsForRole(currentUserRole),
    [currentUserRole]
  );

  const scopeTitle = canViewAllCompanyLeads(currentUserRole)
    ? 'Company-wide Authorized Scope'
    : 'Personal Assigned Scope';

  const handleAskQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || analyzing) return;

    setQueryError(null);
    setAnalyzing(true);
    setQuestionInput('');

    const userMsg: AssistantMessage = {
      id: `msg_u_${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
      analysisOrigin: 'rule_based_engine',
    };

    const historyTurns: AssistantConversationTurn[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
      intent: m.intent,
      referencedLeadIds: m.referencedLeadIds,
    }));

    try {
      const response = await querySalesAssistant({
        question: trimmed,
        companyId,
        viewerUid: currentUserUid,
        viewerRole: currentUserRole,
        viewerName: currentUserName,
        currency,
        leads,
        activities,
        followUps,
        teamMembers,
        intelligenceMap,
        performanceReport,
        automationMetrics,
        history: historyTurns,
      });

      const assistantMsg: AssistantMessage = {
        id: `msg_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: response.answer,
        createdAt: new Date().toISOString(),
        analysisOrigin: response.analysisOrigin,
        intent: response.intent,
        scopeLabel: response.scopeLabel,
        factsSummary: response.factsSummary,
        limitations: response.limitations,
        metrics: response.metrics,
        chart: response.chart,
        table: response.table,
        recommendations: response.recommendations,
        suggestedFollowUps: response.suggestedFollowUps,
        referencedLeadIds: response.referencedLeadIds,
      };

      const nextMessages = [...messages, userMsg, assistantMsg];
      const saved = saveAssistantHistory(companyId, currentUserUid, nextMessages);
      setMessages(saved);
    } catch (err) {
      setQueryError(
        err instanceof Error
          ? err.message
          : 'Unable to analyze workspace records right now.'
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void handleAskQuestion(questionInput);
  };

  const handleClearConversation = () => {
    clearAssistantHistory(companyId, currentUserUid);
    setMessages([]);
    setQueryError(null);
  };

  const executeActionImmediately = (action: AssistantExecutableAction) => {
    if (action.kind === 'navigate_route') {
      onNavigate(action.route);
      return;
    }
    if (action.kind === 'filter_leads') {
      onInspectLeadsFilter({
        temperature: action.temperature,
        interventionOnly: action.interventionOnly,
      });
      return;
    }
    if (action.kind === 'lead_action') {
      const targetLead = leads.find(
        (l) => l.id === action.leadId && l.companyId === companyId
      );
      if (!targetLead) {
        setQueryError(
          `Lead "${action.leadName}" is no longer available in your current workspace scope.`
        );
        return;
      }
      onTriggerRecommendedAction(targetLead, action.actionType);
    }
  };

  const handleActionClick = (action: AssistantExecutableAction) => {
    if (action.kind === 'lead_action' && action.requiresConfirmation) {
      setPendingConfirmation(action);
      return;
    }
    executeActionImmediately(action);
  };

  // ---------------------------------------------------------------------------
  // Secondary Tab: Structured Outreach Drafts (Preserved from Phase 1)
  // ---------------------------------------------------------------------------
  const [selectedLeadId, setSelectedLeadId] = useState(leads[0]?.id ?? '');
  const [mode, setMode] = useState<TemplateMode>('follow-up-email');
  const [copied, setCopied] = useState(false);

  const selectedLead = leads.find((l) => l.id === selectedLeadId) ?? leads[0] ?? null;
  const rep = selectedLead
    ? teamMembers.find((m) => m.uid === selectedLead.assignedTo)
    : undefined;

  const leadActivities = useMemo(() => {
    if (!selectedLead) return [];
    return activities.filter((a) => a.leadId === selectedLead.id);
  }, [activities, selectedLead]);

  const generatedPreview = useMemo(() => {
    if (!selectedLead) {
      return 'Add a lead to generate structured outreach and call preparation templates.';
    }

    const repName = rep?.fullName ?? 'Account Team';
    const firstName = selectedLead.fullName.split(' ')[0];
    const valueText = formatCurrency(selectedLead.budget, currency);
    const companyLabel = selectedLead.accountName || selectedLead.fullName;

    if (mode === 'follow-up-email') {
      return `Subject: Next steps for ${companyLabel}

Hi ${firstName},

Thank you for connecting regarding ${selectedLead.interestedProduct || 'your revenue workflow goals'}. Based on your current stage (${selectedLead.status}), here is a quick summary of what we aligned on:

- Context: ${selectedLead.notes || 'Pipeline organization and team follow-up tracking'}
- Estimated Scope: ${valueText}
- Primary Contact: ${selectedLead.fullName}${selectedLead.roleTitle ? ` (${selectedLead.roleTitle})` : ''}

Would Thursday at 10:00 AM work for a 20-minute review to confirm next milestones?

Best regards,
${repName}`;
    }

    if (mode === 'call-brief') {
      return `CALL PREPARATION BRIEF — ${companyLabel}
Contact: ${selectedLead.fullName} (${selectedLead.roleTitle || 'Contact'})
Stage: ${selectedLead.status} · Source: ${selectedLead.source} · Priority: ${selectedLead.priority}
Budget: ${valueText} · Owner: ${repName}

1. Qualification Notes
${selectedLead.notes || 'No qualification notes recorded yet.'}

2. Recommended Discovery Questions
- What bottleneck is slowing down your team between initial lead capture and ${selectedLead.status}?
- Which stakeholders need sign-off before moving to the next commercial milestone?
- What target rollout date are you aiming for?

3. Recent Logged Touchpoints (${leadActivities.length})
${
  leadActivities.length > 0
    ? leadActivities
        .slice(0, 6)
        .map((i) => `- [${formatShortDate(i.createdAt)}] ${i.type}: ${i.summary}`)
        .join('\n')
    : '- No prior interactions logged yet.'
}`;
    }

    return `DEAL SUMMARY — ${companyLabel}
Lead Owner: ${repName}
Pipeline Stage: ${selectedLead.status}
Estimated Budget: ${valueText}
Interested Product: ${selectedLead.interestedProduct || 'General'}
Origin Channel: ${selectedLead.source}
Created Date: ${formatShortDate(selectedLead.createdAt)}

Qualification Summary:
${selectedLead.notes || 'Pending detailed discovery notes.'}

Logged Activities: ${leadActivities.length}
Last Contact: ${formatShortDate(selectedLead.lastContactAt)}`;
  }, [selectedLead, rep, mode, currency, leadActivities]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(generatedPreview);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="space-y-6">
      {/* Architecture & Grounding Disclosure */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div className="flex items-start gap-3">
          <Info className="h-5 w-5 shrink-0 text-blue-600 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-slate-900">
              Sales Intelligence Analyst · Deterministic Query Engine
            </p>
            <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
              Answers are computed deterministically from your authorized Cloud Firestore records ({companyName} · {ROLE_LABELS[currentUserRole]} · {scopeTitle}). No external paid LLM API is connected, and no data is fabricated or modified automatically.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 shrink-0 self-start sm:self-center">
          <button
            type="button"
            onClick={() => setActiveTab('analyst')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'analyst'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Analyst Console
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('drafts')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'drafts'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            Outreach Drafts
          </button>
        </div>
      </div>

      {activeTab === 'analyst' ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Context & Quick Prompts Rail */}
          <aside className="xl:col-span-4 space-y-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Authorized Context
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    {scopeTitle}
                  </p>
                </div>
                <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
                  <p className="text-slate-500">Visible Leads</p>
                  <p className="mt-1 font-display text-lg font-bold text-slate-900 tabular-nums">
                    {loading ? '—' : performanceReport.summary.totalLeads}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
                  <p className="text-slate-500">Active Pipeline</p>
                  <p className="mt-1 font-display text-lg font-bold text-blue-700 tabular-nums">
                    {loading ? '—' : performanceReport.pipeline.totalActiveLeads}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
                  <p className="text-slate-500">Overdue Tasks</p>
                  <p
                    className={`mt-1 font-display text-lg font-bold tabular-nums ${
                      performanceReport.summary.overdueFollowUps > 0
                        ? 'text-rose-700'
                        : 'text-slate-900'
                    }`}
                  >
                    {loading ? '—' : performanceReport.summary.overdueFollowUps}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
                  <p className="text-slate-500">Won Win Rate</p>
                  <p className="mt-1 font-display text-lg font-bold text-slate-900 tabular-nums">
                    {loading
                      ? '—'
                      : performanceReport.revenue.decidedWinRate !== null
                        ? `${performanceReport.revenue.decidedWinRate}%`
                        : 'N/A'}
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Suggested Questions
                </h2>
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearConversation}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset Chat
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Click a prompt or ask any question about leads, follow-ups, pipeline bottlenecks, lead sources, or performance.
              </p>
              <div className="space-y-2 pt-1">
                {suggestedPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={analyzing}
                    onClick={() => void handleAskQuestion(prompt)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50/40 hover:text-slate-900 disabled:opacity-60 transition-colors"
                  >
                    <span>{prompt}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  </button>
                ))}
              </div>
            </div>
          </aside>

          {/* Right Conversational Analyst Thread */}
          <section
            aria-label="AI Sales Analyst Conversation"
            className="xl:col-span-8 rounded-xl border border-slate-200 bg-white flex flex-col min-h-[540px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Business Analyst Conversation
                </h2>
                <p className="text-xs text-slate-500">
                  Rule-based sales intelligence · Supports contextual follow-up questions
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {messages.length} message{messages.length === 1 ? '' : 's'}
              </span>
            </div>

            {queryError && (
              <div className="px-5 pt-4">
                <ErrorBanner
                  message={queryError}
                  onRetry={() => setQueryError(null)}
                />
              </div>
            )}

            <div className="flex-1 p-5 space-y-6 overflow-y-auto max-h-[720px]">
              {messages.length === 0 ? (
                <div className="py-10 text-center space-y-4">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                    <Bot className="h-5 w-5" />
                  </div>
                  <div className="space-y-1 max-w-lg mx-auto">
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Ask a question about your authorized sales pipeline
                    </h3>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Every response is grounded strictly in live Firestore leads, follow-ups, and activities for {companyName}, and distinguishes confirmed records from budget estimates.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 pt-2">
                    {suggestedPrompts.slice(0, 3).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void handleAskQuestion(p)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[85%] rounded-xl bg-slate-900 px-4 py-3 text-sm text-white">
                          <p className="leading-relaxed">{msg.content}</p>
                          <p className="mt-1.5 text-[11px] text-slate-300">
                            {currentUserName} · {formatRelativeTime(msg.createdAt)}
                          </p>
                        </div>
                      </div>
                    );
                  }

                  const maxBar =
                    msg.chart && msg.chart.bars.length > 0
                      ? Math.max(1, ...msg.chart.bars.map((b) => b.value))
                      : 1;

                  return (
                    <article
                      key={msg.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/40 p-5 space-y-5"
                    >
                      {/* Header Metadata (Zero-Pill Rule) */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 border-b border-slate-200/80 pb-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">
                            Sales Intelligence Analyst
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {msg.analysisOrigin === 'llm_augmented'
                              ? 'LLM-Augmented'
                              : 'Rule-Based Engine'}
                          </span>
                          {msg.scopeLabel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{msg.scopeLabel}</span>
                            </>
                          )}
                        </div>
                        <span className="font-mono text-[11px] tabular-nums">
                          {formatRelativeTime(msg.createdAt)}
                        </span>
                      </div>

                      {/* Primary Answer */}
                      <p className="text-sm leading-relaxed text-slate-800">
                        {msg.content}
                      </p>

                      {/* Structured Metric Strip */}
                      {msg.metrics && msg.metrics.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {msg.metrics.map((m) => (
                            <div
                              key={m.label}
                              className="rounded-lg border border-slate-200 bg-white p-3"
                            >
                              <p className="text-[11px] font-medium text-slate-500">
                                {m.label}
                              </p>
                              <p
                                className={`mt-1 font-display text-base font-bold tabular-nums ${toneValueClass(
                                  m.tone
                                )}`}
                              >
                                {m.value}
                              </p>
                              {m.detail && (
                                <p className="mt-0.5 text-[11px] text-slate-400">
                                  {m.detail}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Inline Bar Chart */}
                      {msg.chart && msg.chart.bars.length > 0 && (
                        <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                          <div>
                            <h3 className="text-xs font-semibold text-slate-900">
                              {msg.chart.title}
                            </h3>
                            {msg.chart.subtitle && (
                              <p className="text-[11px] text-slate-500">
                                {msg.chart.subtitle}
                              </p>
                            )}
                          </div>
                          <div className="space-y-2.5">
                            {msg.chart.bars.map((bar) => {
                              const pct = Math.max(
                                bar.value > 0 ? 6 : 0,
                                Math.round((bar.value / maxBar) * 100)
                              );
                              return (
                                <div key={bar.label} className="space-y-1">
                                  <div className="flex items-center justify-between text-xs">
                                    <span className="font-medium text-slate-700 truncate pr-3">
                                      {bar.label}
                                    </span>
                                    <span className="font-mono text-slate-900 tabular-nums shrink-0">
                                      {bar.displayValue}
                                    </span>
                                  </div>
                                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${toneBarClass(bar.tone)}`}
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Structured Evidence Table */}
                      {msg.table && msg.table.rows.length > 0 && (
                        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                          <div className="border-b border-slate-200 px-4 py-2.5">
                            <h3 className="text-xs font-semibold text-slate-900">
                              {msg.table.title}
                            </h3>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                                <tr>
                                  {msg.table.columns.map((col) => (
                                    <th
                                      key={col}
                                      className="px-3.5 py-2 font-semibold whitespace-nowrap"
                                    >
                                      {col}
                                    </th>
                                  ))}
                                  {msg.table.rows.some((r) => Boolean(r.leadId)) && (
                                    <th className="px-3.5 py-2 font-semibold text-right whitespace-nowrap">
                                      Action
                                    </th>
                                  )}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {msg.table.rows.map((row, idx) => {
                                  const hasLeadActions = msg.table!.rows.some((r) =>
                                    Boolean(r.leadId)
                                  );
                                  const matchedLead = row.leadId
                                    ? leads.find((l) => l.id === row.leadId)
                                    : undefined;

                                  return (
                                    <tr key={idx} className="hover:bg-slate-50/70">
                                      {row.cells.map((cell, cIdx) => (
                                        <td
                                          key={cIdx}
                                          className="px-3.5 py-2 text-slate-700 font-mono text-[11px] tabular-nums"
                                        >
                                          {cell}
                                        </td>
                                      ))}
                                      {hasLeadActions && (
                                        <td className="px-3.5 py-2 text-right whitespace-nowrap">
                                          {matchedLead ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                onTriggerRecommendedAction(
                                                  matchedLead,
                                                  'open_details'
                                                )
                                              }
                                              className="font-medium text-blue-600 hover:text-blue-700 hover:underline"
                                            >
                                              Inspect Lead
                                            </button>
                                          ) : (
                                            <span className="text-slate-400">—</span>
                                          )}
                                        </td>
                                      )}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Verified Facts & Limitations */}
                      {((msg.factsSummary && msg.factsSummary.length > 0) ||
                        (msg.limitations && msg.limitations.length > 0)) && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                          {msg.factsSummary && msg.factsSummary.length > 0 && (
                            <div className="space-y-1.5">
                              <h3 className="text-xs font-semibold text-slate-900">
                                Verified Facts
                              </h3>
                              <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                                {msg.factsSummary.map((fact, idx) => (
                                  <li key={idx}>{fact}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {msg.limitations && msg.limitations.length > 0 && (
                            <div className="space-y-1.5">
                              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                                Data Scope &amp; Limitations
                              </h3>
                              <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                                {msg.limitations.map((lim, idx) => (
                                  <li key={idx}>{lim}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Actionable Recommendations */}
                      {msg.recommendations && msg.recommendations.length > 0 && (
                        <div className="space-y-2.5 border-t border-slate-200/80 pt-4">
                          <h3 className="text-xs font-semibold text-slate-900">
                            Recommended Actions
                          </h3>
                          <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                            {msg.recommendations.map((rec) => (
                              <div
                                key={rec.id}
                                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                              >
                                <div className="space-y-1 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2 text-xs">
                                    <span
                                      className={`font-semibold ${priorityTextClass(
                                        rec.priority
                                      )}`}
                                    >
                                      {rec.priority}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-semibold text-slate-900">
                                      {rec.action}
                                    </span>
                                  </div>
                                  <p className="text-xs text-slate-600">{rec.reason}</p>
                                  <p className="text-[11px] font-mono text-slate-500">
                                    Evidence: {rec.supportingData}
                                  </p>
                                </div>

                                {rec.executableAction && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleActionClick(rec.executableAction!)
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-blue-300 hover:bg-blue-50 whitespace-nowrap shrink-0 self-start sm:self-center transition-colors"
                                  >
                                    {rec.executableAction.label}
                                    <ArrowRight className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Contextual Follow-Up Chips */}
                      {msg.suggestedFollowUps && msg.suggestedFollowUps.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <span className="text-[11px] font-medium text-slate-500">
                            Follow-up:
                          </span>
                          {msg.suggestedFollowUps.map((followUpPrompt) => (
                            <button
                              key={followUpPrompt}
                              type="button"
                              disabled={analyzing}
                              onClick={() => void handleAskQuestion(followUpPrompt)}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 disabled:opacity-60 transition-colors"
                            >
                              {followUpPrompt}
                            </button>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })
              )}

              {analyzing && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                  Analyzing authorized Cloud Firestore metrics...
                </div>
              )}
              <div ref={threadEndRef} />
            </div>

            {/* Natural-Language Input Bar */}
            <form
              onSubmit={handleSubmit}
              className="border-t border-slate-200 p-4 flex flex-col sm:flex-row gap-2.5"
            >
              <input
                type="text"
                value={questionInput}
                onChange={(e) => setQuestionInput(e.target.value)}
                placeholder="Ask about priorities, overdue follow-ups, pipeline risks, lead sources, or performance..."
                aria-label="Ask the AI Sales Analyst a question"
                className="flex-1 h-10 rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
              <button
                type="submit"
                disabled={!questionInput.trim() || analyzing}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                Analyze
              </button>
            </form>
          </section>
        </div>
      ) : leads.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white">
          <EmptyState
            title="No company leads available yet"
            description="Create a lead in Cloud Firestore to generate structured follow-up drafts and call preparation briefs."
            actionLabel="Add First Lead"
            onAction={onAddLead}
            icon={<Bot className="h-5 w-5" />}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Controls */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5 h-fit">
            <div>
              <label
                htmlFor="ai-lead-select"
                className="block text-xs font-semibold text-slate-900 mb-1.5"
              >
                1. Select Firestore Lead
              </label>
              <select
                id="ai-lead-select"
                value={selectedLead?.id ?? ''}
                onChange={(e) => setSelectedLeadId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                {leads.map((lead) => (
                  <option key={lead.id} value={lead.id}>
                    {lead.accountName || lead.fullName} — {lead.fullName}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-900">
                2. Choose Template Structure
              </p>
              {(
                [
                  {
                    id: 'follow-up-email',
                    title: 'Follow-up Email Draft',
                    desc: 'Structured recap and next-step ask',
                    icon: Mail,
                  },
                  {
                    id: 'call-brief',
                    title: 'Call Preparation Brief',
                    desc: 'Talking points and logged history',
                    icon: PhoneCall,
                  },
                  {
                    id: 'deal-summary',
                    title: 'Executive Deal Summary',
                    desc: 'Concise status snapshot for handoffs',
                    icon: FileText,
                  },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMode(opt.id)}
                    className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                      active
                        ? 'border-blue-500 bg-blue-50/50'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 mt-0.5 shrink-0 ${
                        active ? 'text-blue-600' : 'text-slate-400'
                      }`}
                    />
                    <div>
                      <p className="text-xs font-semibold text-slate-900">{opt.title}</p>
                      <p className="text-[11px] text-slate-500">{opt.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Draft Preview */}
          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Structured Draft Preview
                </h2>
                <p className="text-xs text-slate-500">
                  Populated from live Cloud Firestore lead &amp; activity records (no auto-sending)
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Draft
                  </>
                )}
              </button>
            </div>

            <div className="p-5 flex-1">
              <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-800 rounded-xl border border-slate-200 bg-slate-50/60 p-5">
                {generatedPreview}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Explicit User Confirmation Gate Before Any Data-Changing Action */}
      <Modal
        open={Boolean(pendingConfirmation)}
        onClose={() => setPendingConfirmation(null)}
        title="Confirm Recommended Action"
        subtitle="SmartSales requires explicit user approval before opening any action workflow that modifies CRM records."
      >
        {pendingConfirmation && (
          <div className="space-y-4">
            <p className="text-sm text-slate-700 leading-relaxed">
              {pendingConfirmation.confirmationPrompt ||
                `Proceed with "${pendingConfirmation.label}" for ${pendingConfirmation.leadName}?`}
            </p>
            <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setPendingConfirmation(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingConfirmation;
                  setPendingConfirmation(null);
                  executeActionImmediately(target);
                }}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Confirm &amp; Open
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
