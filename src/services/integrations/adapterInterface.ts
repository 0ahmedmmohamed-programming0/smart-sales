import {
  type ExternalRawRecord,
  type FieldMappingRule,
  type IntegrationProviderDefinition,
  type IntegrationSyncSettings,
  type WebhookEventEnvelope,
} from '../../types/integrations.ts';

export interface ProviderResourceSummary {
  resourceId: string;
  resourceTitle: string;
  tabs: Array<{
    tabId: string;
    title: string;
    rowCount?: number;
    columnCount?: number;
  }>;
}

export interface AdapterFetchContext {
  companyId: string;
  actorUid: string;
  accessToken?: string | null;
  syncSettings: IntegrationSyncSettings;
  sinceIso?: string | null;
}

export interface AdapterFetchResult {
  resourceLabel: string;
  headers: string[];
  rawRecords: ExternalRawRecord[];
  fetchedAt: string;
  warnings: string[];
}

export interface IntegrationProviderAdapter {
  readonly definition: IntegrationProviderDefinition;

  validateConfig(syncSettings: IntegrationSyncSettings): {
    valid: boolean;
    message?: string;
  };

  buildDefaultMappings(detectedHeaders?: string[]): FieldMappingRule[];

  inspectResource?(
    ctx: AdapterFetchContext
  ): Promise<ProviderResourceSummary>;

  fetchExternalRecords(
    ctx: AdapterFetchContext
  ): Promise<AdapterFetchResult>;

  handleWebhookEvent?(
    envelope: WebhookEventEnvelope
  ): Promise<{ accepted: boolean; reason: string }>;
}
