import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Lead } from '../../types/crm.ts';
import { IntegrationError } from '../../types/integrations.ts';
import type { FieldMappingRule } from '../../types/integrations.ts';
import {
  normalizeBudget,
  normalizeExternalIsoDate,
  normalizeExternalRecord,
  normalizeLeadPriority,
  normalizeLeadSource,
  normalizeLeadStatus,
  validateFieldMappings,
} from './dataMappingEngine.ts';
import {
  GoogleSheetsAdapter,
  parseSpreadsheetId,
  sheetRowsToRawRecords,
} from './adapters/googleSheetsAdapter.ts';
import {
  clearInMemoryGoogleSheetsToken,
  getInMemoryGoogleSheetsAccessToken,
  setInMemoryGoogleSheetsTokenForTest,
} from './googleWorkspaceAuth.ts';
import {
  clearMemoryIntegrationStoresForTest,
  loadIntegrationStore,
  upsertProviderConnectionState,
} from './integrationStorage.ts';
import {
  createDefaultConnectionState,
  getIntegrationAdapter,
  listIntegrationDefinitions,
} from './providerRegistry.ts';
import {
  computeIntegrationHealthSummary,
  runProviderSynchronization,
} from './syncEngine.ts';
import {
  buildProvenanceMap,
  computeProvenanceBreakdown,
  evaluateExternalPreviewWithLeadIntelligence,
} from './externalIntelligenceBridge.ts';

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead_native_1',
    companyId: 'comp_1',
    fullName: 'Jordan Vance',
    accountName: 'Vance Logistics',
    roleTitle: 'VP Ops',
    phone: '+1 415 555 0100',
    email: 'jordan@vancelogistics.example',
    source: 'Inbound Web',
    status: 'Qualified',
    assignedTo: 'rep_1',
    notes: 'Existing internal CRM note',
    interestedProduct: 'Core CRM',
    budget: 35000,
    priority: 'High',
    createdBy: 'mgr_1',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-12-06T12:00:00.000Z',
    lastContactAt: '2026-12-05T10:00:00.000Z',
    nextFollowUpAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 5: Universal CRM Integrations & Business Ecosystem', () => {
  beforeEach(() => {
    clearMemoryIntegrationStoresForTest();
    clearInMemoryGoogleSheetsToken();
  });

  it('registers all 9 requested providers and distinguishes live vs backend-required adapters', async () => {
    const defs = listIntegrationDefinitions();
    assert.equal(defs.length, 9);

    const google = defs.find((d) => d.id === 'google_sheets');
    assert.ok(google);
    assert.equal(google.isLiveInCurrentRuntime, true);

    const preparedIds = [
      'salesforce',
      'hubspot',
      'zoho_crm',
      'pipedrive',
      'microsoft_dynamics_365',
      'microsoft_excel_onedrive',
      'slack',
      'microsoft_teams',
    ] as const;

    for (const id of preparedIds) {
      const adapter = getIntegrationAdapter(id);
      assert.equal(adapter.definition.isLiveInCurrentRuntime, false);
      const defaultConn = createDefaultConnectionState({
        companyId: 'comp_1',
        providerId: id,
      });
      assert.equal(defaultConn.status, 'Requires Configuration');

      await assert.rejects(
        () =>
          adapter.fetchExternalRecords({
            companyId: 'comp_1',
            actorUid: 'mgr_1',
            syncSettings: defaultConn.syncSettings,
          }),
        (err: unknown) =>
          err instanceof IntegrationError && err.code === 'BACKEND_REQUIRED'
      );
    }
  });

  it('validates field mappings and rejects invalid, duplicate, incompatible, or protected mappings', () => {
    const adapter = getIntegrationAdapter('google_sheets');
    const validDefaults = adapter.buildDefaultMappings();
    assert.equal(validateFieldMappings(validDefaults).valid, true);

    // Incompatible type (budget currency column mapped into email)
    const incompatible: FieldMappingRule[] = [
      { id: '1', sourceField: 'Full Name', sourceType: 'string', targetField: 'fullName', required: true },
      { id: '2', sourceField: 'Budget', sourceType: 'currency_number', targetField: 'email', required: true },
    ];
    const incompatibleRes = validateFieldMappings(incompatible);
    assert.equal(incompatibleRes.valid, false);
    assert.ok(incompatibleRes.issues.some((i) => i.code === 'incompatible_type'));

    // Duplicate target field & protected internal field
    const duplicateAndProtected: FieldMappingRule[] = [
      { id: '1', sourceField: 'Name A', sourceType: 'string', targetField: 'fullName', required: true },
      { id: '2', sourceField: 'Name B', sourceType: 'string', targetField: 'fullName', required: true },
      { id: '3', sourceField: 'Email', sourceType: 'email', targetField: 'email', required: true },
      {
        id: '4',
        sourceField: 'Tenant',
        sourceType: 'string',
        targetField: 'companyId' as unknown as FieldMappingRule['targetField'],
        required: false,
      },
    ];
    const dupRes = validateFieldMappings(duplicateAndProtected);
    assert.equal(dupRes.valid, false);
    assert.ok(dupRes.issues.some((i) => i.code === 'duplicate_target'));
    assert.ok(dupRes.issues.some((i) => i.code === 'unauthorized_field'));

    // Missing required targets
    const missingRequired = validateFieldMappings([
      { id: '1', sourceField: 'Phone', sourceType: 'phone', targetField: 'phone', required: false },
    ]);
    assert.equal(missingRequired.valid, false);
    assert.equal(
      missingRequired.issues.filter((i) => i.code === 'missing_required_target').length,
      2
    );
  });

  it('normalizes statuses, sources, currencies, dates, and handles missing optional fields cleanly', () => {
    assert.equal(normalizeLeadStatus('Closed Won').value, 'Won');
    assert.equal(normalizeLeadStatus('Proposal/Price Quote').value, 'Negotiation');
    assert.equal(normalizeLeadStatus('Open - Not Contacted').value, 'New');
    assert.equal(normalizeLeadSource('Organic Website Form').value, 'Inbound Web');
    assert.equal(normalizeLeadPriority('Urgent').value, 'High');
    assert.equal(normalizeBudget('$48,500.75').value, 48500.75);
    assert.equal(normalizeBudget('invalid').value, 0);
    assert.ok(normalizeExternalIsoDate('2026-12-05T08:00:00Z').value?.startsWith('2026-12-05'));
    assert.equal(normalizeExternalIsoDate('not-a-date').value, null);

    const adapter = getIntegrationAdapter('google_sheets');
    const normalized = normalizeExternalRecord({
      providerId: 'google_sheets',
      rawRecord: {
        externalId: 'row_2',
        updatedAt: null,
        fields: {
          'Full Name': 'Elena Rostova',
          Email: 'ELENA@NORTHSTAR.EXAMPLE',
          Status: 'MQL',
          Budget: '$75,000',
        },
      },
      mappings: adapter.buildDefaultMappings(['Full Name', 'Email', 'Status', 'Budget']),
    });

    assert.equal(normalized.email, 'elena@northstar.example');
    assert.equal(normalized.status, 'Qualified');
    assert.equal(normalized.budget, 75000);
    assert.equal(normalized.accountName, '');
    assert.equal(normalized.phone, '');
    assert.equal(normalized.validationErrors.length, 0);
  });

  it('parses Google Sheet IDs/URLs, rejects invalid URLs, and handles Google Sheets API responses & auth failures', async () => {
    assert.equal(
      parseSpreadsheetId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'),
      '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
    );
    assert.throws(
      () => parseSpreadsheetId('https://evil.example.com/not-a-sheet'),
      (err: unknown) => err instanceof IntegrationError && err.code === 'INVALID_RESOURCE'
    );

    const parsed = sheetRowsToRawRecords({
      values: [
        ['Full Name', 'Email', 'Status', 'Budget'],
        ['Marcus Chen', 'marcus@freight.example', 'Proposal', '$30,000'],
        ['', '', '', ''],
        ['Bad Row', 'not-an-email', 'New', ''],
      ],
      spreadsheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
      sheetTitle: 'Q4 Inbound',
    });
    assert.equal(parsed.rawRecords.length, 2);
    assert.equal(parsed.rawRecords[0].externalId, '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms:Q4 Inbound:row_2');

    // Mock global fetch to verify Google Sheets 401 Auth Failure handling
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), {
        status: 401,
      })) as typeof fetch;

    try {
      const sheets = new GoogleSheetsAdapter();
      const conn = createDefaultConnectionState({
        companyId: 'comp_1',
        providerId: 'google_sheets',
      });
      conn.syncSettings.resourceId = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';

      await assert.rejects(
        () =>
          sheets.inspectResource({
            companyId: 'comp_1',
            actorUid: 'mgr_1',
            accessToken: 'expired-token',
            syncSettings: conn.syncSettings,
          }),
        (err: unknown) => err instanceof IntegrationError && err.code === 'AUTH_FAILED'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('executes synchronization with duplicate detection, conflict protection, error reporting, and retry support', async () => {
    const origFetch = globalThis.fetch;
    let callCount = 0;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      callCount += 1;
      if (url.includes('fields=spreadsheetId')) {
        return new Response(
          JSON.stringify({
            spreadsheetId: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
            properties: { title: 'Enterprise Inbound Sheet' },
            sheets: [{ properties: { sheetId: 0, title: 'Leads_Tab' } }],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          values: [
            ['External ID', 'Full Name', 'Email', 'Status', 'Budget', 'Updated At'],
            // Row 2: Existing lead Jordan Vance with OLDER external timestamp -> must NOT overwrite!
            ['EXT-1', 'Jordan Vance', 'jordan@vancelogistics.example', 'New', '$10,000', '2026-12-01T10:00:00.000Z'],
            // Row 3: Valid new lead
            ['EXT-2', 'Elena Rostova', 'elena@northstar.example', 'Qualified', '$82,000', '2026-12-07T10:00:00.000Z'],
            // Row 4: Duplicate email inside same batch -> skipped duplicate
            ['EXT-3', 'Elena Duplicate', 'elena@northstar.example', 'New', '$1,000', '2026-12-07T10:00:00.000Z'],
            // Row 5: Invalid email -> validation error tracked cleanly
            ['EXT-4', 'Broken Row', 'bad-email', 'New', '$5,000', '2026-12-07T10:00:00.000Z'],
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    try {
      const conn = createDefaultConnectionState({
        companyId: 'comp_1',
        providerId: 'google_sheets',
        defaultAssigneeUid: 'rep_1',
      });
      conn.syncSettings.resourceId = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
      conn.syncSettings.sheetTabName = 'Leads_Tab';
      conn.fieldMappings = getIntegrationAdapter('google_sheets').buildDefaultMappings([
        'External ID',
        'Full Name',
        'Email',
        'Status',
        'Budget',
        'Updated At',
      ]);

      const createdLeads: string[] = [];
      let updatedCount = 0;

      const res = await runProviderSynchronization({
        companyId: 'comp_1',
        providerId: 'google_sheets',
        actorUid: 'mgr_1',
        actorName: 'Morgan Reid',
        actorRole: 'sales_manager',
        accessToken: 'live-memory-token',
        connection: conn,
        existingLeads: [makeLead()],
        existingProvenance: [],
        mode: 'initial_import',
        dryRun: false,
        mutations: {
          createImportedLead: async (input) => {
            createdLeads.push(input.email);
            return `new_lead_${createdLeads.length}`;
          },
          updateImportedLead: async () => {
            updatedCount += 1;
          },
        },
      });

      assert.ok(callCount >= 2);
      assert.equal(res.summary.importedCount, 1);
      assert.equal(updatedCount, 0);
      assert.equal(res.summary.conflictCount, 1);
      assert.equal(res.summary.conflicts[0].resolution, 'skipped_newer_internal');
      assert.equal(res.summary.skippedDuplicateCount, 2); // 1 batch dup + 1 conflict skip
      assert.equal(res.summary.failedCount, 1);
      assert.deepEqual(res.summary.failedExternalIds, ['EXT-4']);
      assert.equal(res.newProvenance.length, 1);
      assert.equal(res.newProvenance[0].externalRecordId, 'EXT-2');

      // Intelligence layer preview on normalized leads
      const previewIntel = evaluateExternalPreviewWithLeadIntelligence({
        companyId: 'comp_1',
        normalizedLeads: res.normalizedLeads,
        actorUid: 'mgr_1',
        providerName: 'Google Sheets',
      });
      assert.ok(previewIntel.length >= 2);
      assert.ok(previewIntel[0].originLabel.includes('External Preview'));

      // Provenance breakdown cleanly separates native vs external leads
      const provMap = buildProvenanceMap('comp_1', res.newProvenance);
      const breakdown = computeProvenanceBreakdown(
        [
          makeLead({ id: 'lead_native_1' }),
          makeLead({ id: 'new_lead_1', email: 'elena@northstar.example' }),
        ],
        provMap
      );
      assert.equal(breakdown.nativeLeadsCount, 1);
      assert.equal(breakdown.externalSyncedLeadsCount, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('enforces RBAC permissions, multi-tenant isolation, and zero-token persistence guarantees', async () => {
    const conn = createDefaultConnectionState({
      companyId: 'comp_1',
      providerId: 'google_sheets',
    });
    conn.syncSettings.resourceId = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';

    // Sales rep cannot execute CRM synchronization
    await assert.rejects(
      () =>
        runProviderSynchronization({
          companyId: 'comp_1',
          providerId: 'google_sheets',
          actorUid: 'rep_1',
          actorName: 'Alex Mercer',
          actorRole: 'sales_rep',
          accessToken: 'token',
          connection: conn,
          existingLeads: [],
          existingProvenance: [],
          mode: 'initial_import',
          dryRun: true,
        }),
      (err: unknown) => err instanceof IntegrationError && err.code === 'PERMISSION_DENIED'
    );

    // Cross-tenant sync blocked
    await assert.rejects(
      () =>
        runProviderSynchronization({
          companyId: 'comp_2',
          providerId: 'google_sheets',
          actorUid: 'mgr_2',
          actorName: 'Other Manager',
          actorRole: 'sales_manager',
          accessToken: 'token',
          connection: conn,
          existingLeads: [],
          existingProvenance: [],
          mode: 'initial_import',
          dryRun: true,
        }),
      (err: unknown) =>
        err instanceof IntegrationError && err.code === 'TENANT_ISOLATION_VIOLATION'
    );

    // Sensitive token keys are stripped if accidentally passed to storage
    const dirtyConnection = {
      ...conn,
      accessToken: 'secret-should-not-persist',
    } as typeof conn;
    upsertProviderConnectionState('comp_1', dirtyConnection);
    const loadedComp1 = loadIntegrationStore('comp_1');
    assert.equal(
      'accessToken' in (loadedComp1.connections.google_sheets as unknown as Record<string, unknown>),
      false
    );
    assert.equal(Object.keys(loadIntegrationStore('comp_2').connections).length, 0);

    // Volatile memory token helper clears cleanly on disconnect
    setInMemoryGoogleSheetsTokenForTest('uid_1', 'volatile_token');
    assert.equal(getInMemoryGoogleSheetsAccessToken('uid_1'), 'volatile_token');
    clearInMemoryGoogleSheetsToken('uid_1');
    assert.equal(getInMemoryGoogleSheetsAccessToken('uid_1'), null);

    // Health summary computes accurately without fabricated stats
    const health = computeIntegrationHealthSummary('comp_1', loadedComp1);
    assert.equal(health.connectedCount, 0);
    assert.equal(health.totalImports, 0);
    assert.equal(health.lastSuccessfulSyncAt, null);
  });
});
