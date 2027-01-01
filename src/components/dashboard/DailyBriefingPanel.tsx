import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { motion } from 'motion/react';
import { aiTextSafe } from '../../lib/aiTextGuard';
import { useI18n } from '../../i18n/index.tsx';
import type { NavRoute } from '../../types/crm';
import type { DailySalesBriefing } from '../../types/enterprise';

interface DailyBriefingPanelProps {
  briefing: DailySalesBriefing | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (route: NavRoute) => void;
}

export function DailyBriefingPanel({
  briefing,
  loading,
  onRefresh,
  onNavigate,
}: DailyBriefingPanelProps) {
  const { t, locale } = useI18n();

  const tiles: { label: string; value: number; tone: string }[] = briefing
    ? [
        { label: t('brief.newLeadsToday'), value: briefing.metrics.newLeadsToday, tone: 'neutral' },
        { label: t('brief.activitiesToday'), value: briefing.metrics.activitiesToday, tone: 'neutral' },
        { label: t('brief.pendingFollowUps'), value: briefing.metrics.pendingFollowUps, tone: 'neutral' },
        {
          label: t('brief.overdueTasks'),
          value: briefing.metrics.overdueFollowUps,
          tone: briefing.metrics.overdueFollowUps > 0 ? 'danger' : 'neutral',
        },
        { label: t('brief.meetings48'), value: briefing.metrics.upcomingMeetingsCount, tone: 'info' },
        {
          label: t('brief.uncontacted'),
          value: briefing.metrics.uncontactedHighPriorityCount,
          tone: briefing.metrics.uncontactedHighPriorityCount > 0 ? 'warn' : 'neutral',
        },
      ]
    : [];
  const allTilesZero = tiles.length > 0 && tiles.every((tile) => !tile.value);

  // The strip must describe what actually needs attention. When the briefing has
  // warnings (at-risk leads, manager intervention, overdue work, bottlenecks) the
  // strip shows those instead of a row of zeros for today's activity.
  const attentionChips: string[] = briefing
    ? (briefing.warningItems && briefing.warningItems.length > 0
        ? briefing.warningItems
        : briefing.warnings.map((text) => ({ key: '', params: {}, text } as never))
      ).map((item: { key: string; params?: Record<string, string | number> }) => {
        if (!item.key) return String((item as { text?: string }).text ?? '');
        const params =
          item.key === 'brief.warn.bottleneck' && item.params && item.params.stage
            ? { ...item.params, stage: t(('stage.' + String(item.params.stage)) as never) }
            : item.params;
        return t(item.key as never, params as never);
      })
    : [];
  const hasAttention = attentionChips.length > 0;

  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      aria-label={t('brief.title')}
      className="card overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-brand-300 shrink-0" />
            <h2 className="font-display text-base font-semibold text-fg">
              {t('brief.title')}
            </h2>
            {briefing && (
              <span className="font-mono text-xs text-fg-subtle">
                · {locale === 'ar' && briefing.dateKey ? new Date(briefing.dateKey).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }) : briefing.dateKey} ({briefing.timezone})
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-fg-muted">
            {briefing
              ? (briefing.aiNarrative &&
                (locale === 'ar'
                  ? /[\u0600-\u06FF]/.test(briefing.aiNarrative) && aiTextSafe(briefing.aiNarrative, locale)
                  : /[A-Za-z]/.test(briefing.aiNarrative) && aiTextSafe(briefing.aiNarrative, locale))
                  ? briefing.aiNarrative
                  : null) ||
                (briefing.headlineItem
                  ? t(briefing.headlineItem.key as never, briefing.headlineItem.params)
                  : briefing.headline)
              : loading
                ? t('brief.loading')
                : t('brief.sub')}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('ai-assistant')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-canvas transition-colors"
          >
            {t('brief.openWorkspace')}
            <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label={t('brief.refreshAria')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-canvas px-3 py-1.5 text-xs font-medium text-fg-muted hover:bg-surface-sunken disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('brief.refresh')}
          </button>
        </div>
      </div>

      {briefing ? (
        <div className="divide-y divide-hairline">
          {/* Attention summary / today's telemetry / all-clear */}
          {hasAttention ? (
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <span className="text-[11px] font-semibold text-rose-700">{t('brief.needsAttention')}</span>
              {attentionChips.map((chip, index) => (
                <span
                  key={`${chip}-${index}`}
                  className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50/60 px-2.5 py-1 text-[11px] font-medium text-rose-700"
                >
                  {chip}
                </span>
              ))}
            </div>
          ) : allTilesZero ? (
            <p className="px-5 py-3.5 text-xs font-medium text-fg-subtle">
              {t('brief.allClear')}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-3 sm:gap-3 lg:grid-cols-6">
              {tiles.map((tile) => (
                <div
                  key={tile.label}
                  className={`rounded-xl border p-3 text-start transition-colors ${
                    tile.value === 0
                      ? 'border-hairline bg-surface/40'
                      : tile.tone === 'danger'
                        ? 'border-rose-200 bg-rose-50/70'
                        : tile.tone === 'warn'
                          ? 'border-amber-200 bg-amber-50/70'
                          : tile.tone === 'info'
                            ? 'border-brand-400/20 bg-brand-400/10'
                            : 'border-hairline bg-surface'
                  }`}
                >
                  <p
                    className={`font-display text-2xl font-bold leading-none tabular-nums ${
                      tile.value === 0
                        ? 'text-fg-subtle/45'
                        : tile.tone === 'danger'
                          ? 'text-rose-700'
                          : tile.tone === 'warn'
                            ? 'text-amber-700'
                            : tile.tone === 'info'
                              ? 'text-brand-300'
                              : 'text-fg'
                    }`}
                  >
                    {tile.value}
                  </p>
                  <p
                    className={`mt-1.5 text-[11px] font-medium leading-tight ${
                      tile.value === 0 ? 'text-fg-subtle/45' : 'text-fg-subtle'
                    }`}
                  >
                    {tile.label}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* 3-column operational details */}
          <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-hairline">
            {/* Opportunities & Warnings */}
            <div className="p-5 space-y-3">
              <div>
                <p className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                  {t('brief.opportunities')}
                </p>
                <ul className="mt-2 space-y-1.5 text-xs text-fg-muted">
                  {(briefing.opportunityItems && briefing.opportunityItems.length > 0 ? briefing.opportunityItems.map((it) => t(it.key as never, it.params)) : briefing.opportunities).map((op, i) => (
                    <li key={i} className="leading-relaxed">
                      · {op}
                    </li>
                  ))}
                </ul>
              </div>
              {briefing.warnings.length > 0 && (
                <div className="pt-2 border-t border-hairline">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {t('brief.attention')}
                  </p>
                  <ul className="mt-2 space-y-1.5 text-xs text-rose-700/90">
                    {(briefing.warningItems && briefing.warningItems.length > 0 ? briefing.warningItems.map((it) => t(it.key as never, it.key === 'brief.warn.bottleneck' && it.params && it.params.stage ? { ...it.params, stage: t(('stage.' + String(it.params.stage)) as never) } : it.params)) : briefing.warnings).map((w, i) => (
                      <li key={i} className="leading-relaxed">
                        · {w}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Upcoming Meetings */}
            <div className="p-5">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                  <CalendarClock className="h-3.5 w-3.5 text-brand-300" />
                  {t('brief.upcomingMeetings')}
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('meetings')}
                  className="text-[11px] font-medium text-brand-300 hover:text-brand-300"
                >
                  {t('brief.openMeetings')}
                </button>
              </div>
              {briefing.upcomingMeetings.length === 0 ? (
                <p className="mt-3 text-xs text-fg-subtle">
                  {t('brief.noMeetings')}
                </p>
              ) : (
                <div className="mt-2.5 space-y-2">
                  {briefing.upcomingMeetings.slice(0, 4).map((m) => (
                    <div key={m.id} className="text-xs">
                      <p className="font-medium text-fg truncate">{m.title}</p>
                      <p className="text-[11px] text-fg-subtle font-mono tabular-nums">
                        {new Date(m.startAtIso).toLocaleString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                          timeZone: briefing.timezone,
                        })}{' '}
                        · {m.assignedEmployeeName}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recommended Next Actions & Team Highlights */}
            <div className="p-5 space-y-3">
              <div>
                <p className="text-xs font-semibold text-fg">
                  {t('brief.nextActions')}
                </p>
                <ul className="mt-2 space-y-1.5 text-xs text-fg-muted">
                  {(briefing.nextActionItems && briefing.nextActionItems.length > 0 ? briefing.nextActionItems.map((it) => t(it.key as never, it.params)) : briefing.nextActions).map((act, i) => (
                    <li key={i} className="leading-relaxed">
                      {i + 1}. {act}
                    </li>
                  ))}
                </ul>
              </div>
              {briefing.employeeHighlights.length > 0 && (
                <div className="pt-2 border-t border-hairline">
                  <p className="text-xs font-semibold text-fg">{t('brief.team')}</p>
                  <div className="mt-1.5 space-y-1">
                    {briefing.employeeHighlights.slice(0, 3).map((emp) => (
                      <p key={emp.uid} className="text-[11px] text-fg-muted truncate">
                        <span className="font-semibold text-fg">{emp.fullName}:</span>{' '}
                        {emp.summaryItem ? t(emp.summaryItem.key as never, emp.summaryItem.params) : emp.summary}
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="px-5 py-4">
          {loading ? (
            <div className="flex items-center gap-2.5">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" />
              <p className="text-xs text-fg-subtle">{t('brief.loadingPanel')}</p>
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-xl bg-surface-muted p-4">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-400/10 text-brand-300">
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-fg">
                  {t('brief.emptyTitle')}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-fg-muted">
                  {t('brief.emptyBody')}
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </motion.section>
  );
}
