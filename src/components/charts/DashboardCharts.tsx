import { useI18n } from '../../i18n';
import { useState } from 'react';
import type { MonthlyPerformancePoint, WorkspaceSettings } from '../../types/crm';
import { formatCurrency } from '../../utils/formatters';

interface LeadsGrowthChartProps {
  data: MonthlyPerformancePoint[];
}

export function LeadsGrowthChart({ data }: LeadsGrowthChartProps) {
  const { t } = useI18n();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 560;
  const height = 220;
  const padLeft = 38;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const maxVal = Math.max(...data.map((d) => d.newLeads), 100) * 1.15;

  const getX = (index: number) =>
    padLeft + (data.length > 1 ? (index / (data.length - 1)) * chartW : chartW / 2);
  const getY = (val: number) => padTop + chartH - (val / maxVal) * chartH;

  const newPoints = data.map((d, i) => `${getX(i)},${getY(d.newLeads)}`).join(' ');
  const qualifiedPoints = data
    .map((d, i) => `${getX(i)},${getY(d.qualifiedLeads)}`)
    .join(' ');

  const areaPath = `M ${getX(0)},${padTop + chartH} ${data
    .map((d, i) => `L ${getX(i)},${getY(d.newLeads)}`)
    .join(' ')} L ${getX(data.length - 1)},${padTop + chartH} Z`;

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    y: padTop + chartH - ratio * chartH,
    label: Math.round(maxVal * ratio),
  }));

  const activePoint = hoveredIdx !== null ? data[hoveredIdx] : data[data.length - 1];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" />
            {t('chart.newLeads')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-800" />
            {t('chart.qualifiedLeads')}
          </span>
        </div>
        {activePoint && (
          <div className="font-mono text-xs text-slate-600 tabular-nums">
            {activePoint.month}: <span className="font-semibold text-slate-900">{activePoint.newLeads}</span> {t('chart.newShort')} ·{' '}
            <span className="font-semibold text-slate-900">{activePoint.qualifiedLeads}</span> {t('chart.qualifiedShort')}
          </div>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-52 overflow-visible"
        role="img"
        aria-label="Leads growth chart over recent months"
      >
        <defs>
          <linearGradient id="leadsAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2563EB" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#2563EB" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {gridLines.map((line, i) => (
          <g key={i}>
            <line
              x1={padLeft}
              y1={line.y}
              x2={width - padRight}
              y2={line.y}
              stroke="#E2E8F0"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <text
              x={padLeft - 8}
              y={line.y + 4}
              textAnchor="end"
              className="fill-slate-400 text-[10px] font-mono"
            >
              {line.label}
            </text>
          </g>
        ))}

        <path d={areaPath} fill="url(#leadsAreaGrad)" />

        <polyline
          fill="none"
          stroke="#2563EB"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={newPoints}
        />

        <polyline
          fill="none"
          stroke="#1E293B"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="4 3"
          points={qualifiedPoints}
        />

        {data.map((d, i) => {
          const cx = getX(i);
          const cyNew = getY(d.newLeads);
          const cyQual = getY(d.qualifiedLeads);
          const isHovered = hoveredIdx === i;

          return (
            <g
              key={d.month}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              {isHovered && (
                <line
                  x1={cx}
                  y1={padTop}
                  x2={cx}
                  y2={padTop + chartH}
                  stroke="#94A3B8"
                  strokeWidth="1"
                />
              )}
              <circle
                cx={cx}
                cy={cyNew}
                r={isHovered ? 5 : 3.5}
                fill="#FFFFFF"
                stroke="#2563EB"
                strokeWidth="2"
              />
              <circle
                cx={cx}
                cy={cyQual}
                r={isHovered ? 4.5 : 3}
                fill="#FFFFFF"
                stroke="#1E293B"
                strokeWidth="2"
              />
              <text
                x={cx}
                y={height - 8}
                textAnchor="middle"
                className={`text-[11px] font-medium ${
                  isHovered ? 'fill-slate-900' : 'fill-slate-500'
                }`}
              >
                {d.month}
              </text>
              {/* Invisible wider hit target */}
              <rect
                x={cx - 18}
                y={padTop}
                width="36"
                height={chartH + 22}
                fill="transparent"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

interface SalesPerformanceChartProps {
  data: MonthlyPerformancePoint[];
  currency: WorkspaceSettings['currency'];
}

export function SalesPerformanceChart({
  data,
  currency,
}: SalesPerformanceChartProps) {
  const { t } = useI18n();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 560;
  const height = 220;
  const padLeft = 48;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 30;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const maxRevenue =
    Math.max(...data.flatMap((d) => [d.revenue, d.target]), 10000) * 1.12;

  const groupW = chartW / Math.max(data.length, 1);
  const barW = Math.min(18, Math.max(10, groupW * 0.28));

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const val = maxRevenue * ratio;
    const label =
      val >= 1000 ? `$${Math.round(val / 1000)}k` : `$${Math.round(val)}`;
    return {
      y: padTop + chartH - ratio * chartH,
      label,
    };
  });

  const activePoint = hoveredIdx !== null ? data[hoveredIdx] : data[data.length - 1];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" />
            {t('chart.wonBudget')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-300" />
            {t('chart.avgBaseline')}
          </span>
        </div>
        {activePoint && (
          <div className="font-mono text-xs text-slate-600 tabular-nums">
            {activePoint.month}:{' '}
            <span className="font-semibold text-slate-900">
              {formatCurrency(activePoint.revenue, currency)}
            </span>{' '}
            vs {formatCurrency(activePoint.target, currency)}
          </div>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-52 overflow-visible"
        role="img"
        aria-label="Estimated Won lead budget compared against pacing baseline"
      >
        {gridLines.map((line, i) => (
          <g key={i}>
            <line
              x1={padLeft}
              y1={line.y}
              x2={width - padRight}
              y2={line.y}
              stroke="#E2E8F0"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <text
              x={padLeft - 8}
              y={line.y + 4}
              textAnchor="end"
              className="fill-slate-400 text-[10px] font-mono"
            >
              {line.label}
            </text>
          </g>
        ))}

        {data.map((d, i) => {
          const groupCenter = padLeft + groupW * i + groupW / 2;
          const targetH = (d.target / maxRevenue) * chartH;
          const revH = (d.revenue / maxRevenue) * chartH;
          const isHovered = hoveredIdx === i;

          return (
            <g
              key={d.month}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              {isHovered && (
                <rect
                  x={groupCenter - barW - 6}
                  y={padTop}
                  width={barW * 2 + 16}
                  height={chartH}
                  rx="6"
                  fill="#F1F5F9"
                />
              )}
              <rect
                x={groupCenter - barW - 2}
                y={padTop + chartH - targetH}
                width={barW}
                height={targetH}
                rx="3"
                fill="#CBD5E1"
              />
              <rect
                x={groupCenter + 2}
                y={padTop + chartH - revH}
                width={barW}
                height={revH}
                rx="3"
                fill={isHovered ? '#1D4ED8' : '#2563EB'}
              />
              <text
                x={groupCenter}
                y={height - 8}
                textAnchor="middle"
                className={`text-[11px] font-medium ${
                  isHovered ? 'fill-slate-900' : 'fill-slate-500'
                }`}
              >
                {d.month}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
