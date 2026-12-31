import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { motion } from 'motion/react';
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
  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      aria-label={t('brief.title')}
      className="rounded-xl border border-slate-200 bg-white overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-600 shrink-0" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('brief.title')}
            </h2>
            {briefing && (
              <span className="font-mono text-xs text-slate-500">
                · {locale === 'ar' && briefing.dateKey ? new Date(briefing.dateKey).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }) : briefing.dateKey} ({briefing.timezone})
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {briefing
              ? briefing.aiNarrative || (briefing.headlineItem ? t(briefing.headlineItem.key as never, briefing.headlineItem.params) : briefing.headline)
              : loading
                ? t('brief.loading')
                : t('brief.sub')}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('ai-assistant')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            {t('brief.openWorkspace')}
            <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label={t('brief.refreshAria')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('brief.refresh')}
          </button>
        </div>
      </div>

      {briefing ? (
        <div className="divide-y divide-slate-100">
          {/* Today telemetry strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
            <div className="px-5 py-3.5">
              <p className="text-[11px] font-medium text-slate-500">{t('brief.newLeadsToday')}</p>
              <p className="mt-1 font-display text-xl font-bold text-slate-900 tabular-nums">
                {briefing.metrics.newLeadsToday}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-[11px] font-medium text-slate-500">{t('brief.activitiesToday')}</p>
              <p className="mt-1 font-display text-xl font-bold text-slate-900 tabular-nums">
                {briefing.metrics.activitiesToday}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-[11px] font-medium text-slate-500">{t('brief.pendingFollowUps')}</p>
              <p className="mt-1 font-display text-xl font-bold text-slate-900 tabular-nums">
                {briefing.metrics.pendingFollowUps}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-[11px] font-medium text-slate-500">{t('brief.overdueTasks')}</p>
              <p
                className={`mt-1 font-display text-xl font-bold tabular-nums ${
                  briefing.metrics.overdueFollowUps > 0
                    ? 'text-rose-700'
                    : 'text-slate-900'
                }`}
              >
                {briefing.metrics.overdueFollowUps}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-[11px] font-medium text-slate-500">{t('brief.meetings48')}</p>
              <p className="mt-1 font-display text-xl font-bold text-blue-700 tabular-nums">
                {briefing.metrics.upcomingMeetingsCount}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-[11px] font-medium text-slate-500">
                {t('brief.uncontacted')}
              </p>
              <p
                className={`mt-1 font-display text-xl font-bold tabular-nums ${
                  briefing.metrics.uncontactedHighPriorityCount > 0
                    ? 'text-amber-700'
                    : 'text-slate-900'
                }`}
              >
                {briefing.metrics.uncontactedHighPriorityCount}
              </p>
            </div>
          </div>

          {/* 3-column operational details */}
          <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-slate-100">
            {/* Opportunities & Warnings */}
            <div className="p-5 space-y-3">
              <div>
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                  {t('brief.opportunities')}
                </p>
                <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                  {(briefing.opportunityItems && briefing.opportunityItems.length > 0 ? briefing.opportunityItems.map((it) => t(it.key as never, it.params)) : briefing.opportunities).map((op, i) => (
                    <li key={i} className="leading-relaxed">
                      · {op}
                    </li>
                  ))}
                </ul>
              </div>
              {briefing.warnings.length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {t('brief.attention')}
                  </p>
                  <ul className="mt-2 space-y-1.5 text-xs text-rose-700/90">
                    {(briefing.warningItems && briefing.warningItems.length > 0 ? briefing.warningItems.map((it) => t(it.key as never, it.params)) : briefing.warnings).map((w, i) => (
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
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <CalendarClock className="h-3.5 w-3.5 text-blue-600" />
                  {t('brief.upcomingMeetings')}
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('meetings')}
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
                >
                  {t('brief.openMeetings')}
                </button>
              </div>
              {briefing.upcomingMeetings.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500">
                  {t('brief.noMeetings')}
                </p>
              ) : (
                <div className="mt-2.5 space-y-2">
                  {briefing.upcomingMeetings.slice(0, 4).map((m) => (
                    <div key={m.id} className="text-xs">
                      <p className="font-medium text-slate-900 truncate">{m.title}</p>
                      <p className="text-[11px] text-slate-500 font-mono tabular-nums">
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
                <p className="text-xs font-semibold text-slate-900">
                  {t('brief.nextActions')}
                </p>
                <ul className="mt-2 space-y-1.5 text-xs text-slate-700">
                  {(briefing.nextActionItems && briefing.nextActionItems.length > 0 ? briefing.nextActionItems.map((it) => t(it.key as never, it.params)) : briefing.nextActions).map((act, i) => (
                    <li key={i} className="leading-relaxed">
                      {i + 1}. {act}
                    </li>
                  ))}
                </ul>
              </div>
              {briefing.employeeHighlights.length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <p className="text-xs font-semibold text-slate-900">{t('brief.team')}</p>
                  <div className="mt-1.5 space-y-1">
                    {briefing.employeeHighlights.slice(0, 3).map((emp) => (
                      <p key={emp.uid} className="text-[11px] text-slate-600 truncate">
                        <span className="font-semibold text-slate-800">{emp.fullName}:</span>{' '}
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
        <div className="px-5 py-6">
          {loading ? (
            <p className="text-xs text-slate-500">{t('brief.loadingPanel')}</p>
          ) : (
            <div className="flex items-start gap-3 rounded-xl bg-slate-50/80 p-4">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">
                  {t('brief.emptyTitle')}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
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
