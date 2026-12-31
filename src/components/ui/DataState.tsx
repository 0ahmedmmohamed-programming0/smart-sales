import { AlertCircle, Inbox, Info, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';

export function TableLoadingSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y divide-slate-100" role="status" aria-label="Loading records">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className="flex items-center justify-between gap-4 px-5 py-3.5 animate-pulse"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="h-8 w-8 rounded-full bg-slate-200/70 shrink-0" />
            <div className="space-y-1.5 flex-1 max-w-xs">
              <div className="h-3.5 w-36 rounded bg-slate-200/80" />
              <div className="h-2.5 w-24 rounded bg-slate-100" />
            </div>
          </div>
          <div className="hidden sm:block h-3 w-24 rounded bg-slate-100" />
          <div className="hidden md:block h-3 w-20 rounded bg-slate-100" />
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
      <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 mb-3">
        {icon ?? <Inbox className="h-5 w-5" />}
      </div>
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0"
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
  const [showDetails, setShowDetails] = useState(false);
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const adminSdkFriendly =
    (message.indexOf('ADMIN_SDK_UNAVAILABLE') >= 0 ||
      message.indexOf('Firestore Admin SDK') >= 0 ||
      message.indexOf('rate-limit store') >= 0) &&
    isRtl;
  if (adminSdkFriendly) {
    return (
      <div
        role="status"
        className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span className="font-semibold leading-6">
              {isRtl ? 'وضع محلي: البيانات بتتحفظ على الجهاز بس، لسه مش متصلة بقاعدة بيانات. مشتركين الفريق مش هيشوفوا نفس البيانات.' : 'Local mode: data is saved on this device only and is not connected to a database yet. Team members will not see the same data.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowDetails((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100 whitespace-nowrap shrink-0"
          >
            {isRtl ? 'التفاصيل' : 'Details'}
          </button>
        </div>
        {showDetails && (
          <p className="mt-2 break-words text-[11px] leading-5 text-amber-800/80">{message}</p>
        )}
      </div>
    );
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
    >
      <div className="flex items-center gap-2.5">
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t('an.retry')}
        </button>
      )}
    </div>
  );
}
