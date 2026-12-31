import type { LeadStatus, WorkspaceSettings } from '../types/crm.ts';
import type {
  FollowUpHealthStatus,
  LeadTemperature,
  RecommendationPriority,
} from '../types/intelligence.ts';

export function formatCurrency(
  amount: number,
  currency: WorkspaceSettings['currency'] = 'USD',
  compact = false
): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      notation: compact && Math.abs(amount) >= 100000 ? 'compact' : 'standard',
      maximumFractionDigits: compact && Math.abs(amount) >= 100000 ? 1 : 0,
    }).format(amount);
  } catch {
    return `$${amount.toLocaleString('en-US')}`;
  }
}

export function formatShortDate(dateValue: string | null | undefined): string {
  if (!dateValue) return '—';
  const normalized =
    dateValue.length === 10 ? `${dateValue}T00:00:00` : dateValue;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return dateValue;
  const locale = document.documentElement.dir === 'rtl' ? 'ar-EG' : 'en-US';
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(parsed);
}

export function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSeconds < 60) return 'Just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return formatShortDate(isoString);
}

export const LEAD_STATUS_META: Record<
  LeadStatus,
  { textClass: string; borderClass: string; surfaceClass: string; description: string }
> = {
  New: {
    textClass: 'text-[#f0d68c]',
    borderClass: 'border-[#c9a961]/45',
    surfaceClass: 'bg-[#c9a961]/12',
    description: 'Newly captured inbound or outbound inquiry',
  },
  Contacted: {
    textClass: 'text-ink-300',
    borderClass: 'border-ink-50/18',
    surfaceClass: 'bg-ink-50/[0.06]',
    description: 'Initial outreach sent or discovery scheduled',
  },
  Qualified: {
    textClass: 'text-[#e2c98d]',
    borderClass: 'border-[#c9a961]/30',
    surfaceClass: 'bg-[#c9a961]/[0.07]',
    description: 'Budget, authority, and timeline confirmed',
  },
  Negotiation: {
    textClass: 'text-ink-200',
    borderClass: 'border-ink-50/22',
    surfaceClass: 'bg-ink-50/[0.09]',
    description: 'Commercial proposal and legal terms under review',
  },
  Won: {
    textClass: 'text-[#1a1408]',
    borderClass: 'border-[#c9a961]/60',
    surfaceClass: 'bg-[#c9a961]',
    description: 'Signed agreement and handoff to onboarding',
  },
  Lost: {
    textClass: 'text-rose-700',
    borderClass: 'border-rose-200',
    surfaceClass: 'bg-rose-50/60',
    description: 'Closed-lost or deferred to future cycle',
  },
};

export const PIPELINE_STAGES: LeadStatus[] = [
  'New',
  'Contacted',
  'Qualified',
  'Negotiation',
  'Won',
  'Lost',
];

export const LEAD_TEMPERATURE_META: Record<
  LeadTemperature,
  { textClass: string; surfaceClass: string; borderClass: string; barClass: string }
> = {
  'Hot Lead': {
    textClass: 'text-emerald-700',
    surfaceClass: 'bg-emerald-50/70',
    borderClass: 'border-emerald-200',
    barClass: 'bg-emerald-600',
  },
  'Warm Lead': {
    textClass: 'text-amber-700',
    surfaceClass: 'bg-amber-50/70',
    borderClass: 'border-amber-200',
    barClass: 'bg-amber-500',
  },
  'Cold Lead': {
    textClass: 'text-slate-600',
    surfaceClass: 'bg-slate-100/80',
    borderClass: 'border-slate-200',
    barClass: 'bg-slate-400',
  },
  'At Risk': {
    textClass: 'text-rose-700',
    surfaceClass: 'bg-rose-50/80',
    borderClass: 'border-rose-200',
    barClass: 'bg-rose-600',
  },
};

export const FOLLOW_UP_HEALTH_META: Record<
  FollowUpHealthStatus,
  { textClass: string; surfaceClass: string }
> = {
  'On Track': { textClass: 'text-emerald-700', surfaceClass: 'bg-emerald-50/60' },
  'Due Soon': { textClass: 'text-amber-700', surfaceClass: 'bg-amber-50/60' },
  Overdue: { textClass: 'text-rose-700', surfaceClass: 'bg-rose-50/60' },
  Unscheduled: { textClass: 'text-slate-600', surfaceClass: 'bg-slate-100/70' },
  Closed: { textClass: 'text-slate-500', surfaceClass: 'bg-slate-50' },
};

export const RECOMMENDATION_PRIORITY_META: Record<
  RecommendationPriority,
  { textClass: string; borderClass: string }
> = {
  Critical: { textClass: 'text-rose-700', borderClass: 'border-rose-200' },
  High: { textClass: 'text-amber-700', borderClass: 'border-amber-200' },
  Medium: { textClass: 'text-blue-700', borderClass: 'border-blue-200' },
  Low: { textClass: 'text-slate-600', borderClass: 'border-slate-200' },
  None: { textClass: 'text-slate-500', borderClass: 'border-slate-200' },
};
