import type { Lead, MonthlyPerformancePoint } from '../types/crm.ts';

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * Computes monthly lead growth and closed revenue points directly from
 * live Firestore leads so charts reflect real company data with zero mock arrays.
 */
export function computeMonthlyPerformance(
  leads: Lead[],
  monthsBack = 8
): MonthlyPerformancePoint[] {
  const now = new Date();
  const buckets = new Map<
    string,
    { label: string; newLeads: number; qualifiedLeads: number; revenue: number }
  >();

  for (let i = monthsBack - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    buckets.set(key, {
      label: monthLabelFor(d.getMonth()),
      newLeads: 0,
      qualifiedLeads: 0,
      revenue: 0,
    });
  }

  leads.forEach((lead) => {
    const dt = new Date(lead.createdAt);
    if (Number.isNaN(dt.getTime())) return;
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const bucket = buckets.get(key);
    if (!bucket) return;

    bucket.newLeads += 1;
    if (['Qualified', 'Negotiation', 'Won'].includes(lead.status)) {
      bucket.qualifiedLeads += 1;
    }
    if (lead.status === 'Won') {
      bucket.revenue += lead.budget;
    }
  });

  const avgRevenue =
    leads.length > 0
      ? Math.max(
          25000,
          Math.round(
            leads.reduce((sum, l) => sum + l.budget, 0) / Math.max(monthsBack, 1)
          )
        )
      : 0;

  return Array.from(buckets.values()).map((b) => ({
    month: b.label,
    newLeads: b.newLeads,
    qualifiedLeads: b.qualifiedLeads,
    revenue: b.revenue,
    target: avgRevenue,
  }));
}

const MONTH_NAMES_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function monthLabelFor(index: number): string {
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  return (isRtl ? MONTH_NAMES_AR : MONTH_NAMES)[index] ?? '';
}
