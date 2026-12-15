import { jsPDF } from 'jspdf';
import type { WorkspaceSettings } from '../types/crm.ts';
import type { EnterpriseIntelligenceReport } from '../types/enterprise.ts';
import { formatCurrency } from './formatters.ts';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnLetters(colIndex: number): string {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

type CellValue = string | number;

function buildWorksheetXml(rows: CellValue[][]): string {
  const rowXml = rows
    .map((row, rIdx) => {
      const cellsXml = row
        .map((val, cIdx) => {
          const ref = `${columnLetters(cIdx)}${rIdx + 1}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(val ?? ''))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXml}</sheetData>
</worksheet>`;
}

// Standard IEEE 802.3 CRC-32 lookup table for Store-mode ZIP archive
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createStoreZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);
    const sum = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true);
    ldv.setUint16(8, 0, true); // Store
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0, true);
    ldv.setUint32(14, sum, true);
    ldv.setUint32(18, dataBytes.length, true);
    ldv.setUint32(22, dataBytes.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0, true);
    cdv.setUint32(16, sum, true);
    cdv.setUint32(20, dataBytes.length, true);
    cdv.setUint32(24, dataBytes.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const archive = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  archive.set(eocd, cursor);
  return archive;
}

export function buildEnterpriseReportXlsxBytes(
  report: EnterpriseIntelligenceReport,
  companyName: string
): Uint8Array {
  const sheets: Array<{ name: string; rows: CellValue[][] }> = [
    {
      name: 'Summary',
      rows: [
        ['SmartSales AI — Enterprise Sales Intelligence Report'],
        ['Company', companyName],
        ['Period', report.period],
        ['Start Date', report.startDateIso],
        ['End Date', report.endDateIso],
        ['Timezone', report.timezone],
        ['Generated At', report.generatedAt],
        [],
        ['Metric', 'Value', 'Basis'],
        ['Total Leads', report.summary.totalLeads, 'Measured'],
        ['New Leads In Period', report.summary.newLeadsInPeriod, 'Measured'],
        ['Active Pipeline Leads', report.summary.activePipelineCount, 'Measured'],
        ['Won Leads', report.summary.wonCount, 'Measured'],
        ['Lost Leads', report.summary.lostCount, 'Measured'],
        [
          'Conversion Rate (%)',
          report.summary.conversionRate ?? 'Insufficient data',
          'Measured',
        ],
        ['Estimated Pipeline Budget', report.summary.estimatedPipelineBudget, 'Estimated'],
        ['Estimated Won Budget', report.summary.estimatedWonBudget, 'Estimated'],
        ['Overdue Follow-ups', report.summary.overdueFollowUps, 'Measured'],
        [
          'Uncontacted High-Priority Leads',
          report.summary.uncontactedHighPriorityLeads,
          'Measured',
        ],
        ['Meetings In Period', report.summary.meetingsInPeriod, 'Measured'],
        ['Logged Activities In Period', report.summary.activitiesInPeriod, 'Measured'],
        [],
        ['Methodology Note', report.forecastingNotice],
      ],
    },
    {
      name: 'Team Performance',
      rows: [
        [
          'Employee',
          'Role',
          'Region',
          'Total Leads',
          'Active Leads',
          'Won',
          'Lost',
          'Win Rate (%)',
          'Won Budget (Est.)',
          'Pipeline Budget (Est.)',
          'Activities Logged',
          'Meetings Held',
          'Overdue Follow-ups',
          'Trend',
        ],
        ...report.employees.map((e) => [
          e.fullName,
          e.role,
          e.region,
          e.totalLeads,
          e.activeLeads,
          e.wonLeads,
          e.lostLeads,
          e.winRate ?? 'N/A',
          e.estimatedWonBudget,
          e.pipelineBudget,
          e.activitiesLogged,
          e.meetingsHeld,
          e.overdueFollowUps,
          e.trend,
        ]),
      ],
    },
    {
      name: 'Pipeline Stages',
      rows: [
        ['Stage', 'Lead Count', 'Share (%)', 'Estimated Budget'],
        ...report.stageDistribution.map((s) => [
          s.stage,
          s.count,
          s.sharePercent,
          s.estimatedBudget,
        ]),
      ],
    },
    {
      name: 'Lead Sources',
      rows: [
        ['Source', 'Leads', 'Won Count', 'Win Rate (%)', 'Estimated Budget'],
        ...report.sourcePerformance.map((src) => [
          src.source,
          src.count,
          src.wonCount,
          src.winRate ?? 'N/A',
          src.estimatedBudget,
        ]),
      ],
    },
    {
      name: 'Insights',
      rows: [
        [
          'Title',
          'Severity',
          'What Happened',
          'Why It Happened',
          'Supporting Metrics',
          'Management Attention',
          'Recommended Next Action',
        ],
        ...report.insights.map((ins) => [
          ins.title,
          ins.severity,
          ins.whatHappened,
          ins.whyItHappened,
          ins.supportingMetrics.join(' | '),
          ins.managementAttention,
          ins.recommendedNextAction,
        ]),
      ],
    },
  ];

  const entries: Array<{ name: string; content: string }> = [
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${sheets
    .map(
      (_s, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n  ')}
</Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets
      .map(
        (s, i) =>
          `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
      )
      .join('\n    ')}
  </sheets>
</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_s, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('\n  ')}
</Relationships>`,
    },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildWorksheetXml(s.rows),
    })),
  ];

  return createStoreZip(entries);
}

export function exportEnterpriseReportToXlsx(
  report: EnterpriseIntelligenceReport,
  companyName: string
): void {
  const bytes = buildEnterpriseReportXlsxBytes(report, companyName);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateTag = report.generatedAt.slice(0, 10);
  a.href = url;
  a.download = `smartsales-intelligence-${report.period}-${dateTag}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function exportEnterpriseReportToPdf(
  report: EnterpriseIntelligenceReport,
  companyName: string,
  currency: WorkspaceSettings['currency']
): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 42;
  const maxWidth = pageWidth - margin * 2;
  let y = 48;

  const ensureSpace = (needed: number) => {
    if (y + needed > 790) {
      doc.addPage();
      y = 48;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text('SmartSales AI — Executive Intelligence Report', margin, y);
  y += 20;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${companyName}  |  Period: ${report.period.toUpperCase()} (${report.startDateIso.slice(0, 10)} to ${report.endDateIso.slice(0, 10)})  |  Timezone: ${report.timezone}`,
    margin,
    y
  );
  y += 22;

  // Executive KPIs
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Executive Summary (Measured & Estimated)', margin, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  const summaryLines = [
    `Total Leads: ${report.summary.totalLeads} (New in period: ${report.summary.newLeadsInPeriod}, Active Pipeline: ${report.summary.activePipelineCount})`,
    `Win Rate: ${report.summary.conversionRate !== null ? `${report.summary.conversionRate}%` : 'Insufficient closed data'} (${report.summary.wonCount} Won / ${report.summary.lostCount} Lost)`,
    `Estimated Won Budget: ${formatCurrency(report.summary.estimatedWonBudget, currency)}  |  Active Pipeline Budget (Est.): ${formatCurrency(report.summary.estimatedPipelineBudget, currency)}`,
    `Meetings In Period: ${report.summary.meetingsInPeriod}  |  Overdue Follow-ups: ${report.summary.overdueFollowUps}  |  Uncontacted High-Priority: ${report.summary.uncontactedHighPriorityLeads}`,
  ];
  for (const line of summaryLines) {
    doc.text(line, margin, y);
    y += 15;
  }

  y += 10;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Team Performance Comparison', margin, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  for (const emp of report.employees.slice(0, 15)) {
    ensureSpace(20);
    doc.text(
      `${emp.fullName} (${emp.role}) — Leads: ${emp.totalLeads} | Won: ${emp.wonLeads} | Win Rate: ${emp.winRate !== null ? `${emp.winRate}%` : '—'} | Meetings: ${emp.meetingsHeld} | Overdue: ${emp.overdueFollowUps}`,
      margin,
      y
    );
    y += 14;
  }

  y += 12;
  ensureSpace(40);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Explainable Intelligence Insights', margin, y);
  y += 16;

  for (const ins of report.insights) {
    ensureSpace(75);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(`[${ins.severity.toUpperCase()}] ${ins.title}`, margin, y);
    y += 13;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    const bodyLines = doc.splitTextToSize(
      `What happened: ${ins.whatHappened}\nWhy: ${ins.whyItHappened}\nNext action: ${ins.recommendedNextAction}`,
      maxWidth
    );
    doc.text(bodyLines, margin, y);
    y += bodyLines.length * 12 + 10;
  }

  ensureSpace(50);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  const noticeLines = doc.splitTextToSize(
    `Scope Notice: ${report.forecastingNotice}`,
    maxWidth
  );
  doc.text(noticeLines, margin, y);

  const dateTag = report.generatedAt.slice(0, 10);
  doc.save(`smartsales-intelligence-${report.period}-${dateTag}.pdf`);
}
