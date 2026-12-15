import { INTEGRATION_API_VERSION, IntegrationError } from '../../../types/integrations.ts';
import type {
  ExternalRawRecord,
  FieldMappingRule,
  IntegrationProviderDefinition,
  IntegrationSyncSettings,
} from '../../../types/integrations.ts';
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  IntegrationProviderAdapter,
  ProviderResourceSummary,
} from '../adapterInterface.ts';
import {
  inferSourceFieldType,
  inferTargetFieldFromHeader,
} from '../dataMappingEngine.ts';
import { GOOGLE_SHEETS_SCOPES } from '../googleWorkspaceAuth.ts';

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{10,128}$/;

export const GOOGLE_SHEETS_DEFINITION: IntegrationProviderDefinition = {
  id: 'google_sheets',
  name: 'Google Sheets',
  vendor: 'Google Workspace',
  category: 'business_app',
  description:
    'Connect authorized spreadsheets via Google Workspace OAuth to inspect sheet tabs, map columns, and import or update leads cleanly inside Smart Sales.',
  authMethod: 'firebase_google_oauth_pkce',
  authLabel: 'Google Workspace OAuth (Read-Only)',
  requiredScopes: [...GOOGLE_SHEETS_SCOPES],
  isLiveInCurrentRuntime: true,
  capabilities: {
    supportsRead: true,
    supportsWrite: false,
    supportsIncrementalSync: true,
    supportsWebhooks: false,
    supportsBidirectional: false,
    supportedSyncDirections: ['one_way_import'],
    apiVersion: INTEGRATION_API_VERSION,
  },
  backendRequirements: {
    requiresBackendOAuthProxy: false,
    requiredEnvVars: [],
    requiresWebhookEndpoint: false,
    requiresScheduledWorker: true,
    summary:
      'Authenticated read-only Google Sheets sync works directly in-browser using Firebase Google OAuth. Automated background polling and write-back export require a backend worker and expanded Sheets write scopes.',
  },
  defaultExternalFields: [
    { name: 'Full Name', label: 'Full Name', valueType: 'string', required: true, example: 'Jordan Vance' },
    { name: 'Email', label: 'Email', valueType: 'email', required: true, example: 'jordan@acme.example' },
    { name: 'Phone', label: 'Phone', valueType: 'phone', example: '+1 415 555 0140' },
    { name: 'Company', label: 'Company', valueType: 'string', example: 'Vance Logistics' },
    { name: 'Job Title', label: 'Job Title', valueType: 'string', example: 'VP Operations' },
    { name: 'Status', label: 'Status', valueType: 'enum_status', example: 'Qualified' },
    { name: 'Source', label: 'Source', valueType: 'enum_source', example: 'Inbound Web' },
    { name: 'Priority', label: 'Priority', valueType: 'enum_priority', example: 'High' },
    { name: 'Budget', label: 'Budget', valueType: 'currency_number', example: '$45,000' },
    { name: 'Interested Product', label: 'Interested Product', valueType: 'string', example: 'Core CRM' },
    { name: 'Notes', label: 'Notes', valueType: 'string', example: 'Requested commercial quote' },
    { name: 'External ID', label: 'External ID', valueType: 'identifier', example: 'GS-104' },
    { name: 'Updated At', label: 'Updated At', valueType: 'datetime', example: '2026-12-07T14:00:00Z' },
  ],
  resourcePromptLabel: 'Google Spreadsheet URL or Spreadsheet ID',
  resourcePlaceholder: 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit',
};

export function parseSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new IntegrationError({
      code: 'INVALID_RESOURCE',
      providerId: 'google_sheets',
      message: 'Enter a Google Spreadsheet URL or Spreadsheet ID.',
    });
  }

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  const candidate = urlMatch ? urlMatch[1] : trimmed;

  if (!SPREADSHEET_ID_REGEX.test(candidate)) {
    throw new IntegrationError({
      code: 'INVALID_RESOURCE',
      providerId: 'google_sheets',
      message:
        'Invalid Google Spreadsheet ID format. Paste the full Google Sheets URL or the alphanumeric spreadsheet ID.',
    });
  }
  return candidate;
}

export function sheetRowsToRawRecords(params: {
  values: unknown[][];
  spreadsheetId: string;
  sheetTitle: string;
}): {
  headers: string[];
  rawRecords: ExternalRawRecord[];
  warnings: string[];
} {
  const { values, spreadsheetId, sheetTitle } = params;
  const warnings: string[] = [];
  if (!Array.isArray(values) || values.length === 0) {
    return { headers: [], rawRecords: [], warnings: ['The selected sheet tab is empty.'] };
  }

  const rawHeaderRow = Array.isArray(values[0]) ? values[0] : [];
  const seenHeaders = new Map<string, number>();
  const headers: string[] = rawHeaderRow.map((cell, idx) => {
    const base = String(cell ?? '').trim() || `Column ${idx + 1}`;
    const count = (seenHeaders.get(base) ?? 0) + 1;
    seenHeaders.set(base, count);
    return count > 1 ? `${base} (${count})` : base;
  });

  if (headers.length === 0) {
    return {
      headers: [],
      rawRecords: [],
      warnings: ['No column headers were detected in row 1 of the selected sheet tab.'],
    };
  }

  const rawRecords: ExternalRawRecord[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = Array.isArray(values[i]) ? values[i] : [];
    const fields: Record<string, string> = {};
    let hasNonEmptyCell = false;

    for (let c = 0; c < headers.length; c++) {
      const val = String(row[c] ?? '').trim();
      if (val.length > 0) hasNonEmptyCell = true;
      fields[headers[c]] = val;
    }

    if (!hasNonEmptyCell) continue;

    const rowNumber = i + 1;
    const explicitId =
      fields['External ID'] ||
      fields['external_id'] ||
      fields['ID'] ||
      fields['id'] ||
      '';
    const externalId =
      explicitId.trim() || `${spreadsheetId}:${sheetTitle}:row_${rowNumber}`;

    const updatedCandidate =
      fields['Updated At'] ||
      fields['updatedAt'] ||
      fields['Last Modified'] ||
      fields['Modified At'] ||
      '';

    let updatedAt: string | null = null;
    if (updatedCandidate) {
      const parsed = new Date(updatedCandidate);
      if (!Number.isNaN(parsed.getTime())) {
        updatedAt = parsed.toISOString();
      }
    }

    rawRecords.push({
      externalId,
      rowNumber,
      updatedAt,
      fields,
    });
  }

  return { headers, rawRecords, warnings };
}

async function fetchWithRetry(
  url: string,
  accessToken: string,
  maxAttempts = 2
): Promise<Response> {
  let attempt = 0;
  let lastError: unknown = null;

  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });

      if (response.status === 429 || response.status >= 500) {
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 350 * attempt));
          continue;
        }
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 350 * attempt));
        continue;
      }
    }
  }

  throw new IntegrationError({
    code: 'PROVIDER_ERROR',
    providerId: 'google_sheets',
    retryable: true,
    message:
      lastError instanceof Error
        ? `Network error contacting Google Sheets API: ${lastError.message}`
        : 'Network error contacting Google Sheets API.',
  });
}

function throwForSheetsHttpError(status: number, bodyText: string): never {
  if (status === 401) {
    throw new IntegrationError({
      code: 'AUTH_FAILED',
      providerId: 'google_sheets',
      retryable: false,
      message:
        'Google Workspace session expired or token was rejected (401). Reconnect Google Sheets to authorize a fresh token.',
    });
  }
  if (status === 403) {
    throw new IntegrationError({
      code: 'PERMISSION_DENIED',
      providerId: 'google_sheets',
      retryable: false,
      message:
        'Access denied by Google Sheets (403). Verify the connected Google account has at least Viewer permission on this spreadsheet.',
    });
  }
  if (status === 404) {
    throw new IntegrationError({
      code: 'NOT_FOUND',
      providerId: 'google_sheets',
      retryable: false,
      message:
        'Spreadsheet or sheet tab not found (404). Verify the Spreadsheet URL/ID and sheet tab name.',
    });
  }
  if (status === 429) {
    throw new IntegrationError({
      code: 'RATE_LIMITED',
      providerId: 'google_sheets',
      retryable: true,
      message: 'Google Sheets API quota limit reached (429). Retry shortly.',
    });
  }
  throw new IntegrationError({
    code: 'PROVIDER_ERROR',
    providerId: 'google_sheets',
    retryable: status >= 500,
    message: `Google Sheets API error (${status}): ${bodyText.slice(0, 180)}`,
  });
}

export class GoogleSheetsAdapter implements IntegrationProviderAdapter {
  readonly definition = GOOGLE_SHEETS_DEFINITION;

  validateConfig(syncSettings: IntegrationSyncSettings): {
    valid: boolean;
    message?: string;
  } {
    try {
      parseSpreadsheetId(syncSettings.resourceId);
      if (syncSettings.direction !== 'one_way_import') {
        return {
          valid: false,
          message:
            'Google Sheets currently supports One-Way Import only (read-only OAuth scope).',
        };
      }
      return { valid: true };
    } catch (err) {
      return {
        valid: false,
        message: err instanceof Error ? err.message : 'Invalid Google Sheets configuration.',
      };
    }
  }

  buildDefaultMappings(detectedHeaders?: string[]): FieldMappingRule[] {
    const headers =
      detectedHeaders && detectedHeaders.length > 0
        ? detectedHeaders
        : this.definition.defaultExternalFields.map((f) => f.name);

    return headers.map((header, index) => {
      const targetField = inferTargetFieldFromHeader(header);
      return {
        id: `gs_map_${index}_${header.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
        sourceField: header,
        sourceType: inferSourceFieldType(header),
        targetField,
        required: targetField === 'fullName' || targetField === 'email',
      };
    });
  }

  async inspectResource(
    ctx: AdapterFetchContext
  ): Promise<ProviderResourceSummary> {
    if (!ctx.accessToken) {
      throw new IntegrationError({
        code: 'AUTH_REQUIRED',
        providerId: 'google_sheets',
        message: 'Connect a Google account before inspecting spreadsheet tabs.',
      });
    }

    const spreadsheetId = parseSpreadsheetId(ctx.syncSettings.resourceId);
    const metaUrl = `${SHEETS_API_BASE}/${encodeURIComponent(
      spreadsheetId
    )}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title,gridProperties)`;

    const res = await fetchWithRetry(metaUrl, ctx.accessToken);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throwForSheetsHttpError(res.status, text);
    }

    const data = (await res.json()) as {
      spreadsheetId?: string;
      properties?: { title?: string };
      sheets?: Array<{
        properties?: {
          sheetId?: number;
          title?: string;
          gridProperties?: { rowCount?: number; columnCount?: number };
        };
      }>;
    };

    const tabs = (data.sheets ?? [])
      .map((s) => s.properties)
      .filter((p): p is NonNullable<typeof p> => Boolean(p?.title))
      .map((p) => ({
        tabId: String(p.sheetId ?? p.title),
        title: String(p.title),
        rowCount: p.gridProperties?.rowCount,
        columnCount: p.gridProperties?.columnCount,
      }));

    if (tabs.length === 0) {
      throw new IntegrationError({
        code: 'INVALID_RESOURCE',
        providerId: 'google_sheets',
        message: 'No readable sheet tabs were found inside this spreadsheet.',
      });
    }

    return {
      resourceId: spreadsheetId,
      resourceTitle: data.properties?.title || spreadsheetId,
      tabs,
    };
  }

  async fetchExternalRecords(
    ctx: AdapterFetchContext
  ): Promise<AdapterFetchResult> {
    if (!ctx.accessToken) {
      throw new IntegrationError({
        code: 'AUTH_REQUIRED',
        providerId: 'google_sheets',
        message: 'Connect your Google account before synchronizing Google Sheets.',
      });
    }

    const meta = await this.inspectResource(ctx);
    const requestedTab = ctx.syncSettings.sheetTabName.trim();
    const matchedTab = requestedTab
      ? meta.tabs.find((t) => t.title === requestedTab)
      : meta.tabs[0];

    if (!matchedTab) {
      throw new IntegrationError({
        code: 'NOT_FOUND',
        providerId: 'google_sheets',
        message: `Sheet tab "${requestedTab}" does not exist in "${meta.resourceTitle}". Select one of: ${meta.tabs.map((t) => t.title).join(', ')}.`,
      });
    }

    const escapedTab = `'${matchedTab.title.replace(/'/g, "''")}'!A1:ZZ1000`;
    const valuesUrl = `${SHEETS_API_BASE}/${encodeURIComponent(
      meta.resourceId
    )}/values/${encodeURIComponent(escapedTab)}?majorDimension=ROWS`;

    const res = await fetchWithRetry(valuesUrl, ctx.accessToken);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throwForSheetsHttpError(res.status, text);
    }

    const payload = (await res.json()) as { values?: unknown[][] };
    const parsed = sheetRowsToRawRecords({
      values: payload.values ?? [],
      spreadsheetId: meta.resourceId,
      sheetTitle: matchedTab.title,
    });

    let records = parsed.rawRecords;
    const warnings = [...parsed.warnings];

    if (ctx.sinceIso) {
      const sinceMs = new Date(ctx.sinceIso).getTime();
      if (!Number.isNaN(sinceMs)) {
        const beforeCount = records.length;
        records = records.filter((r) => {
          if (!r.updatedAt) return true;
          const rMs = new Date(r.updatedAt).getTime();
          return Number.isNaN(rMs) || rMs >= sinceMs;
        });
        if (records.length < beforeCount) {
          warnings.push(
            `Incremental filter retained ${records.length} of ${beforeCount} row(s) updated on or after ${ctx.sinceIso}.`
          );
        }
      }
    }

    return {
      resourceLabel: `${meta.resourceTitle} (${matchedTab.title})`,
      headers: parsed.headers,
      rawRecords: records,
      fetchedAt: new Date().toISOString(),
      warnings,
    };
  }
}
