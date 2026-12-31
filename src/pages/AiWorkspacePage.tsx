import {
  ArrowRight,
  CheckCircle2,
  ListChecks,
  MessageSquarePlus,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { EmptyState, ErrorBanner } from '../components/ui/DataState';
import {
  confirmCopilotAction,
  fetchCopilotConversations,
  fetchCopilotMessages,
  sendCopilotChat,
} from '../services/enterpriseApi';
import type { EffectiveAgentPermissions } from '../services/agents/agentAuthorization';
import type { NavRoute, UserRole } from '../types/crm';
import type {
  CopilotConversation,
  CopilotMessage,
  EnterpriseAgentId,
} from '../types/enterprise';
import { formatRelativeTime } from '../utils/formatters';

interface AiWorkspacePageProps {
  currentUserRole: UserRole;
  companyName: string;
  effectivePermissions?: EffectiveAgentPermissions | null;
  onNavigate: (route: NavRoute) => void;
  onNotify: (msg: string) => void;
}

const ENTERPRISE_AGENTS: Array<{
  id: EnterpriseAgentId;
  nameKey: string;
  subtitleKey: string;
  icon: typeof Sparkles;
  managerialOnly: boolean;
  quickPrompts: string[];
  quickPromptsAr: string[];
}> = [
  {
    id: 'follow_up',
    nameKey: 'ai.agent.followUp.name',
    subtitleKey: 'ai.agent.followUp.sub',
    icon: ListChecks,
    managerialOnly: true,
    quickPrompts: [
      'Who is overdue today, what is at risk, and what should I schedule next?',
      'Schedule the next follow-up for every lead that has gone quiet this week.',
      'مين متأخر النهاردة وإيه اللي محتاج متابعة قبل آخر اليوم؟',
    ],
    quickPromptsAr: [
      'مين متأخر النهاردة، إيه اللي في خطر، وإيه اللي أجدوله بعد كده؟',
      'جدول المتابعة الجاية لكل عميل سكت الأسبوع ده.',
      'مين متأخر النهاردة وإيه اللي محتاج متابعة قبل آخر اليوم؟',
    ],
  },
  {
    id: 'meeting_coordinator',
    nameKey: 'ai.agent.meeting.name',
    subtitleKey: 'ai.agent.meeting.sub',
    icon: Users,
    managerialOnly: true,
    quickPrompts: [
      'Which meetings this week need an agenda, and who is missing from them?',
      'Find the conflicts in our upcoming meetings and propose fixed times.',
      'جهز أجندة اجتماعات الأسبوع ده وقولي مين ناقص.',
    ],
    quickPromptsAr: [
      'أنهي اجتماعات الأسبوع ده محتاجة أجندة، ومين ناقص فيها؟',
      'لاقي التعارضات في الاجتماعات الجاية واقترح مواعيد بديلة.',
      'جهز أجندة اجتماعات الأسبوع ده وقولي مين ناقص.',
    ],
  },
  {
    id: 'sales_marketing_copilot',
    nameKey: 'ai.agent.sales.name',
    subtitleKey: 'ai.agent.sales.sub',
    icon: Sparkles,
    managerialOnly: false,
    quickPrompts: [
      'A customer says our price is too high compared to a competitor. What do I say?',
      'This deal is stuck in negotiation. Walk me through the next conversation.',
      'العميل بيقول السعر عالي ومش شايف القيمة. أرد عليه إزاي؟',
    ],
    quickPromptsAr: [
      'العميل بيقول سعرنا أعلى من المنافس. أرد عليه إزاي؟',
      'الصفقة واقفة في التفاوض. مشي معايا المحادثة الجاية خطوة خطوة.',
      'العميل بيقول السعر عالي ومش شايف القيمة. أرد عليه إزاي؟',
    ],
  },
];

export function AiWorkspacePage({
  currentUserRole,
  companyName,
  effectivePermissions,
  onNavigate,
  onNotify,
}: AiWorkspacePageProps) {
  const { t } = useI18n();
  const isManagerOrAdmin =
    currentUserRole === 'company_admin' || currentUserRole === 'sales_manager';

  const authorizedAgents = ENTERPRISE_AGENTS.filter((agent) => {
    if (currentUserRole === 'super_admin') return false;
    // Managerial agents are never offered to a rep, whatever permission they hold.
    if (agent.managerialOnly) return isManagerOrAdmin;
    return isManagerOrAdmin || Boolean(effectivePermissions?.allowedAgents[agent.id]);
  });

  const isAuthorized = authorizedAgents.length > 0;

  const [selectedAgent, setSelectedAgent] = useState<EnterpriseAgentId>(
    authorizedAgents[0]?.id ?? 'sales_marketing_copilot'
  );
  const [conversations, setConversations] = useState<CopilotConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    null
  );
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmingActionId, setConfirmingActionId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (
      authorizedAgents.length > 0 &&
      !authorizedAgents.some((a) => a.id === selectedAgent)
    ) {
      setSelectedAgent(authorizedAgents[0].id);
    }
  }, [authorizedAgents, selectedAgent]);

  const loadThreads = useCallback(
    async (agent: EnterpriseAgentId) => {
      if (!isAuthorized) {
        setLoadingThreads(false);
        return;
      }
      setLoadingThreads(true);
      try {
        const list = await fetchCopilotConversations(agent);
        setConversations(list);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t('ai.err.loadConvs' as never)
        );
      } finally {
        setLoadingThreads(false);
      }
    },
    [isAuthorized]
  );

  useEffect(() => {
    void loadThreads(selectedAgent);
    setActiveConversationId(null);
    setMessages([]);
  }, [selectedAgent, loadThreads]);

  useEffect(() => {
    if (messages.length > 0) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length]);

  if (!isAuthorized) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8">
        <EmptyState
          title="Explicit Agent Permission Required"
          description="Enterprise AI Workspace agents are managed by your Company Admin. Request explicit agent access or contact your administrator."
        />
      </div>
    );
  }

  const activeAgentMeta =
    authorizedAgents.find((a) => a.id === selectedAgent) ?? authorizedAgents[0];

  const handleSelectThread = async (convId: string) => {
    setActiveConversationId(convId);
    setLoadingMessages(true);
    setError(null);
    try {
      const msgs = await fetchCopilotMessages(convId);
      setMessages(msgs);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ai.err.loadMsgs' as never));
    } finally {
      setLoadingMessages(false);
    }
  };

  const handleSendMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    setInput('');
    try {
      const res = await sendCopilotChat({
        agentId: selectedAgent,
        conversationId: activeConversationId ?? undefined,
        message: trimmed,
      });
      setActiveConversationId(res.conversation.id);
      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      setConversations((prev) => [
        res.conversation,
        ...prev.filter((c) => c.id !== res.conversation.id),
      ]);
    } catch (err) {
      setInput(trimmed);
      setError(
        err instanceof Error ? err.message : t('ai.err.reach' as never)
      );
    } finally {
      setSending(false);
    }
  };

  const handleConfirmAction = async (
    messageId: string,
    actionId: string
  ) => {
    if (!activeConversationId || confirmingActionId) return;
    setConfirmingActionId(actionId);
    try {
      const res = await confirmCopilotAction({
        conversationId: activeConversationId,
        messageId,
        actionId,
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== messageId
            ? m
            : {
                ...m,
                proposedActions: m.proposedActions?.map((a) =>
                  a.id === actionId
                    ? { ...a, executed: true, executionResult: res.executionResult }
                    : a
                ),
              }
        )
      );
      onNotify(res.executionResult);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('ai.err.action' as never)
      );
    } finally {
      setConfirmingActionId(null);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-5"
    >
      {error && <ErrorBanner message={error} onRetry={() => setError(null)} />}

      {/* Permitted Enterprise Agents Selector */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {authorizedAgents.map((agent) => {
          const Icon = agent.icon;
          const active = agent.id === selectedAgent;
          return (
            <button
              key={agent.id}
              type="button"
              onClick={() => setSelectedAgent(agent.id)}
              className={`rounded-xl border p-4 text-left transition-colors ${
                active
                  ? 'border-blue-600 bg-blue-50/40'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Icon
                    className={`h-4 w-4 ${active ? 'text-blue-600' : 'text-slate-500'}`}
                  />
                  {t(agent.nameKey as never)}
                </span>
                {active && (
                  <span className="text-[11px] font-semibold text-blue-700">
                    {t('ai.active' as never)}
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                {t(agent.subtitleKey as never)}
              </p>
            </button>
          );
        })}
      </div>

      {/* Unified AI Workspace Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Thread History Rail */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="text-xs font-semibold text-slate-900">
              {t('ai.savedThreads' as never)}
            </h2>
            <button
              type="button"
              onClick={() => {
                setActiveConversationId(null);
                setMessages([]);
                setError(null);
              }}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
            >
              <MessageSquarePlus className="h-3 w-3" />
              {t('ai.newChat' as never)}
            </button>
          </div>
          <div className="max-h-[540px] divide-y divide-slate-100 overflow-y-auto">
            {loadingThreads ? (
              <p className="px-4 py-6 text-center text-xs text-slate-500">
                {t('ai.loadingConvs' as never)}
              </p>
            ) : conversations.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-500">
                {t('ai.noConvs' as never, { agent: t(activeAgentMeta.nameKey as never) })}
              </p>
            ) : (
              conversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => void handleSelectThread(conv.id)}
                  className={`w-full px-4 py-3 text-left transition-colors hover:bg-slate-50 ${
                    activeConversationId === conv.id ? 'bg-blue-50/50' : ''
                  }`}
                >
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {conv.title}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                    {conv.lastMessagePreview}
                  </p>
                  <p className="mt-1 font-mono text-[10px] text-slate-400">
                    {formatRelativeTime(conv.updatedAt)} · {t('ai.msgs' as never, { n: conv.messageCount })}
                  </p>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Right Main Conversation Canvas */}
        <section className="lg:col-span-9 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col min-h-[580px]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                {t(activeAgentMeta.nameKey as never)} · {companyName}
              </h2>
              <p className="text-[11px] text-slate-500">
                {t('ai.subtitleLine' as never)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {selectedAgent === 'meeting_coordinator' && (
                <button
                  type="button"
                  onClick={() => onNavigate('meetings')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                >
                  {t('ai.openScheduler' as never)} <ArrowRight className="h-3 w-3" />
                </button>
              )}
              {selectedAgent === 'follow_up' && (
                <button
                  type="button"
                  onClick={() => onNavigate('follow-ups')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                >
                  {t('ai.openFollowUps' as never)} <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-5 max-h-[540px]">
            {loadingMessages ? (
              <p className="py-12 text-center text-xs text-slate-500">
                {t('ai.loadingMsgs' as never)}
              </p>
            ) : messages.length === 0 ? (
              <div className="py-6 space-y-5">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5">
                  <p className="text-sm font-semibold text-slate-900">
                    {t('ai.startSession' as never, { agent: t(activeAgentMeta.nameKey as never) })}
                  </p>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    {t('ai.groundingNote' as never)}
                  </p>
                  <div className="mt-4 space-y-2">
                    <p className="text-[11px] font-semibold text-slate-500">
                      {t('ai.recommendedPrompts' as never)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(document.documentElement.dir === 'rtl' ? activeAgentMeta.quickPromptsAr : activeAgentMeta.quickPrompts).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => void handleSendMessage(p)}
                          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50/40"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-3xl rounded-xl border px-4 py-3.5 text-sm ${
                      msg.role === 'user'
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 bg-slate-50/60 text-slate-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-4 mb-1.5 text-[11px] opacity-80">
                      <span className="font-semibold">{msg.authorName}</span>
                      <span className="font-mono">
                        {formatRelativeTime(msg.createdAt)}
                      </span>
                    </div>

                    <div
                      dir={msg.language === 'ar' ? 'rtl' : 'ltr'}
                      className="whitespace-pre-wrap text-xs sm:text-[13px] leading-relaxed"
                    >
                      {msg.content}
                    </div>

                    {/* Structured Verified Metrics */}
                    {msg.metrics && msg.metrics.length > 0 && (
                      <div className="mt-3.5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        {msg.metrics.map((m) => (
                          <div
                            key={m.label}
                            className="rounded-lg border border-slate-200 bg-white p-2.5"
                          >
                            <p className="text-[10px] font-medium text-slate-500">
                              {m.label} · {m.basis}
                            </p>
                            <p className="mt-1 font-display text-base font-bold text-slate-900 tabular-nums">
                              {m.value}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Structured Tables */}
                    {msg.tables &&
                      msg.tables.map((tbl) => (
                        <div
                          key={tbl.title}
                          className="mt-3.5 rounded-lg border border-slate-200 bg-white overflow-hidden"
                        >
                          <p className="border-b border-slate-100 px-3 py-2 text-[11px] font-semibold text-slate-800">
                            {tbl.title}
                          </p>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead>
                                <tr className="border-b border-slate-100 bg-slate-50 text-[10px] text-slate-500">
                                  {tbl.columns.map((c) => (
                                    <th key={c} className="px-3 py-1.5">
                                      {c}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {tbl.rows.map((r, idx) => (
                                  <tr key={idx}>
                                    {r.map((cell, cIdx) => (
                                      <td
                                        key={cIdx}
                                        className="px-3 py-1.5 font-mono text-[11px] tabular-nums"
                                      >
                                        {cell}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}

                    {/* Inline Bar Chart */}
                    {msg.chart && msg.chart.bars.length > 0 && (
                      <div className="mt-3.5 rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                        <p className="text-[11px] font-semibold text-slate-800">
                          {msg.chart.title}
                        </p>
                        {(() => {
                          const maxVal = Math.max(
                            1,
                            ...msg.chart!.bars.map((b) => b.value)
                          );
                          return msg.chart!.bars.map((bar) => (
                            <div key={bar.label} className="space-y-1 text-[11px]">
                              <div className="flex justify-between">
                                <span className="text-slate-700">{bar.label}</span>
                                <span className="font-mono text-slate-600 tabular-nums">
                                  {bar.displayValue}
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-slate-100">
                                <div
                                  className="h-full rounded-full bg-blue-600"
                                  style={{
                                    width: `${Math.max(5, Math.round((bar.value / maxVal) * 100))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          ));
                        })()}
                      </div>
                    )}

                    {/* Confirmation-Gated Proposed CRM Actions */}
                    {msg.proposedActions && msg.proposedActions.length > 0 && (
                      <div className="mt-3.5 space-y-2">
                        {msg.proposedActions.map((act) => (
                          <div
                            key={act.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-white px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="flex items-center gap-1.5 font-semibold text-slate-900">
                                <ShieldCheck className="h-3.5 w-3.5 text-blue-600" />
                                {act.label}
                              </p>
                              <p className="mt-0.5 text-[11px] text-slate-600">
                                {act.summary}
                              </p>
                              {act.executionResult && (
                                <p className="mt-1 text-[11px] font-medium text-emerald-700">
                                  <CheckCircle2 className="mr-1 inline h-3 w-3" />
                                  {act.executionResult}
                                </p>
                              )}
                            </div>
                            {!act.executed && (
                              <button
                                type="button"
                                disabled={confirmingActionId === act.id}
                                onClick={() =>
                                  void handleConfirmAction(msg.id, act.id)
                                }
                                className="rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-60 shrink-0"
                              >
                                {confirmingActionId === act.id
                                  ? 'Executing...'
                                  : 'Confirm & Save to CRM'}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Follow-up Suggestion Chips */}
                    {msg.suggestedFollowUps && msg.suggestedFollowUps.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5 pt-2 border-t border-slate-200/70">
                        {msg.suggestedFollowUps.map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => void handleSendMessage(q)}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-700"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
            {sending && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                Querying Firestore CRM tools and synthesizing response...
              </div>
            )}
            <div ref={threadEndRef} />
          </div>

          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void handleSendMessage(input);
            }}
            className="border-t border-slate-200 bg-slate-50/70 p-3.5 flex items-center gap-2.5"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Message ${t(activeAgentMeta.nameKey as never)} in English or Arabic...`}
              className="flex-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60 shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              {t('ai.send')}
            </button>
          </form>
        </section>
      </div>
    </motion.div>
  );
}
