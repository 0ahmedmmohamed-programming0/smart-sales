import { AlertCircle, Inbox, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';

export function TableLoadingSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y divide-hairline" role="status" aria-label="Loading records">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className="flex items-center justify-between gap-4 px-5 py-3.5 animate-pulse"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="h-8 w-8 rounded-full bg-slate-200/70 shrink-0" />
            <div className="space-y-1.5 flex-1 max-w-xs">
              <div className="h-3.5 w-36 rounded bg-slate-200/80" />
              <div className="h-2.5 w-24 rounded bg-surface-sunken" />
            </div>
          </div>
          <div className="hidden sm:block h-3 w-24 rounded bg-surface-sunken" />
          <div className="hidden md:block h-3 w-20 rounded bg-surface-sunken" />
          <div className="h-3 w-16 rounded bg-slate-200/70" />
        </div>
      ))}
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: ReactNode;
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  icon,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center text-center px-6 py-12">
      <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-hairline bg-canvas text-fg-subtle mb-3">
        {icon ?? <Inbox className="h-5 w-5" />}
      </div>
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-fg-subtle">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-brand-400 px-4 py-2 text-sm font-medium text-ink-950 hover:bg-brand-300 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

interface ErrorBannerProps {
  message: string;
  onRetry?: () => void;
}

export function ErrorBanner({ message, onRetry }: ErrorBannerProps) {
  const { t } = useI18n();
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const looksLikeApiError = /"error"\s*:|\b(429|500|502|503|504)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|API key|timeout|ETIMEDOUT/i.test(message);
  let friendly: string | null = null;
  if (message.indexOf('ADMIN_SDK_UNAVAILABLE') >= 0 || message.indexOf('Firestore Admin SDK') >= 0) {
    friendly = isRtl ? t('err.adminSdk') : null;
  } else if (looksLikeApiError) {
    if (/429|RESOURCE_EXHAUSTED|quota/i.test(message)) friendly = t('err.aiQuota');
    else if (/timeout|ETIMEDOUT|aborted/i.test(message)) friendly = t('err.aiTimeout');
    else if (/API key|API_KEY_INVALID|\b401\b|\b403\b/i.test(message)) friendly = t('err.aiAuth');
    else if (/\b(500|502|503|504)\b|UNAVAILABLE|INTERNAL/i.test(message)) friendly = t('err.aiBusy');
    else friendly = t('err.aiGeneric');
    if (typeof console !== 'undefined') console.error('[provider-error]', message);
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
    >
      <div className="flex items-center gap-2.5">
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
        <span className="font-semibold">{friendly ?? message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-surface px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t('an.retry')}
        </button>
      )}
    </div>
  );
}
