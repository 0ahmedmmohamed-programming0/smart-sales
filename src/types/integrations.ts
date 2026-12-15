import { type LeadPriority, type LeadSource, type LeadStatus } from './crm.ts';

export const INTEGRATION_API_VERSION = '2026-12-01.v1' as const;

export type IntegrationProviderId =
  | 'google_sheets'
  | 'salesforce'
  | 'hubspot'
  | 'zoho_crm'
  | 'pipedrive'
  | 'microsoft_dynamics_365'
  | 'microsoft_excel_onedrive'
  | 'slack'
  | 'microsoft_teams';

export type IntegrationCategory = 'crm' | 'business_app';

export type IntegrationConnectionStatus =
  | 'Available'
  | 'Connected'
  | 'Synchronizing'
  | 'Error'
  | 'Disconnected'
  | 'Requires Configuration';

export type IntegrationAuthMethod =
  | 'firebase_google_oauth_pkce'
  | 'oauth2_authorization_code_backend'
  | 'bot_oauth_backend';

export type SyncDirection =
  | 'one_way_import'
  | 'one_way_export'
  | 'bidirectional';

export type SyncConflictPolicy =
  | 'skip_if_newer_internal'
  | 'prefer_external_if_newer'
  | 'flag_for_review';

export type DuplicateMatchStrategy =
  | 'external_id_then_email'
  | 'email_only';

export type MappingFieldValueType =
  | 'string'
  | 'email'
  | 'phone'
  | 'enum_status'
  | 'enum_source'
  | 'enum_priority'
  | 'currency_number'
  | 'datetime'
  | 'identifier';

export type SmartSalesTargetField =
  | 'externalId'
  | 'fullName'
  | 'email'
  | 'phone'
  | 'accountName'
  | 'roleTitle'
  | 'status'
  | 'source'
  | 'priority'
  | 'budget'
  | 'interestedProduct'
  | 'notes'
  | 'externalUpdatedAt'
  | 'ignore';

export interface ExternalFieldDefinition {
  name: string;
  label: string;
  valueType: MappingFieldValueType;
  required?: boolean;
  example?: string;
}

export interface IntegrationCapabilityMatrix {
  supportsRead: boolean;
  supportsWrite: boolean;
  supportsIncrementalSync: boolean;
  supportsWebhooks: boolean;
  supportsBidirectional: boolean;
  supportedSyncDirections: SyncDirection[];
  apiVersion: string;
  webhookSignatureHeader?: string;
}

export interface IntegrationBackendRequirements {
  requiresBackendOAuthProxy: boolean;
  requiredEnvVars: string[];
  requiresWebhookEndpoint: boolean;
  requiresScheduledWorker: boolean;
  oauthAuthorizeEndpoint?: string;
  summary: string;
}

export interface IntegrationProviderDefinition {
  id: IntegrationProviderId;
  name: string;
  vendor: string;
  category: IntegrationCategory;
  description: string;
  authMethod: IntegrationAuthMethod;
  authLabel: string;
  requiredScopes: string[];
  isLiveInCurrentRuntime: boolean;
  capabilities: IntegrationCapabilityMatrix;
  backendRequirements: IntegrationBackendRequirements;
  defaultExternalFields: ExternalFieldDefinition[];
  resourcePromptLabel: string;
  resourcePlaceholder: string;
}

export interface FieldMappingRule {
  id: string;
  sourceField: string;
  sourceType: MappingFieldValueType;
  targetField: SmartSalesTargetField;
  required: boolean;
}

export interface MappingValidationIssue {
  field: string;
  targetField: SmartSalesTargetField;
  severity: 'error' | 'warning';
  code:
    | 'incompatible_type'
    | 'missing_required_target'
    | 'duplicate_target'
    | 'unauthorized_field'
    | 'empty_source_field';
  message: string;
}

export interface FieldMappingValidationResult {
  valid: boolean;
  issues: MappingValidationIssue[];
}

export interface ExternalRawRecord {
  externalId: string;
  rowNumber?: number;
  updatedAt: string | null;
  fields: Record<string, string>;
}

export interface ExternalNormalizedLead {
  externalId: string;
  providerId: IntegrationProviderId;
  externalUpdatedAt: string | null;
  fullName: string;
  accountName: string;
  roleTitle: string;
  phone: string;
  email: string;
  source: LeadSource;
  status: LeadStatus;
  notes: string;
  interestedProduct: string;
  budget: number;
  priority: LeadPriority;
  warnings: string[];
  validationErrors: string[];
  rawFields: Record<string, string>;
}

export interface ExternalLeadProvenance {
  companyId: string;
  smartSalesLeadId: string;
  providerId: IntegrationProviderId;
  providerName: string;
  externalRecordId: string;
  externalResourceLabel: string;
  externalUpdatedAt: string | null;
  importedAt: string;
  lastSyncedAt: string;
  syncDirection: SyncDirection;
}

export interface IntegrationSyncSettings {
  direction: SyncDirection;
  bidirectionalApprovedByUid: string | null;
  bidirectionalApprovedAt: string | null;
  conflictPolicy: SyncConflictPolicy;
  duplicateMatchBy: DuplicateMatchStrategy;
  defaultAssigneeUid: string;
  defaultStatus: LeadStatus;
  defaultSource: LeadSource;
  resourceId: string;
  resourceLabel: string;
  sheetTabName: string;
  syncIntervalMinutes: number;
}

export interface SyncConflictItem {
  externalId: string;
  leadName: string;
  email: string;
  existingLeadId: string;
  internalUpdatedAt: string;
  externalUpdatedAt: string | null;
  resolution: 'skipped_newer_internal' | 'flagged_for_review' | 'updated_from_external';
  reason: string;
}

export interface SyncErrorItem {
  externalId: string;
  leadName: string;
  email: string;
  code: string;
  message: string;
  retryable: boolean;
}

export interface SyncOperationSummary {
  id: string;
  companyId: string;
  providerId: IntegrationProviderId;
  providerName: string;
  direction: SyncDirection;
  mode: 'initial_import' | 'incremental_sync' | 'manual_sync' | 'retry_failed';
  dryRun: boolean;
  startedAt: string;
  completedAt: string;
  status: 'succeeded' | 'partial' | 'failed';
  resourceLabel: string;
  totalFetched: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicateCount: number;
  conflictCount: number;
  failedCount: number;
  conflicts: SyncConflictItem[];
  errors: SyncErrorItem[];
  failedExternalIds: string[];
  actorUid: string;
  actorName: string;
}

export interface IntegrationActivityLogEntry {
  id: string;
  companyId: string;
  providerId: IntegrationProviderId;
  eventType:
    | 'oauth_connected'
    | 'oauth_disconnected'
    | 'mapping_updated'
    | 'sync_previewed'
    | 'sync_completed'
    | 'sync_failed'
    | 'bidirectional_approved';
  message: string;
  actorUid: string;
  actorName: string;
  createdAt: string;
}

export interface IntegrationConnectionState {
  companyId: string;
  providerId: IntegrationProviderId;
  status: IntegrationConnectionStatus;
  connectedAccountLabel: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastSuccessfulSyncAt: string | null;
  lastError: string | null;
  lastCursorIso: string | null;
  syncSettings: IntegrationSyncSettings;
  fieldMappings: FieldMappingRule[];
  updatedAt: string;
}

export interface IntegrationStoreState {
  connections: Record<string, IntegrationConnectionState>;
  syncHistory: SyncOperationSummary[];
  activityLogs: IntegrationActivityLogEntry[];
  provenance: ExternalLeadProvenance[];
}

export interface IntegrationHealthSummary {
  connectedCount: number;
  requiresConfigCount: number;
  errorCount: number;
  totalExternalRecordsSynced: number;
  totalImports: number;
  totalUpdates: number;
  totalDuplicatesDetected: number;
  totalConflictsDetected: number;
  totalFailedOperations: number;
  lastSuccessfulSyncAt: string | null;
}

export interface WebhookEventEnvelope {
  apiVersion: typeof INTEGRATION_API_VERSION;
  providerId: IntegrationProviderId;
  companyId: string;
  eventId: string;
  eventType: 'lead.created' | 'lead.updated' | 'lead.status_changed' | 'message.posted';
  occurredAt: string;
  signatureVerified: boolean;
  payload: Record<string, unknown>;
}

export type IntegrationErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_FAILED'
  | 'PERMISSION_DENIED'
  | 'INVALID_RESOURCE'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'INVALID_MAPPING'
  | 'BACKEND_REQUIRED'
  | 'TENANT_ISOLATION_VIOLATION';

export class IntegrationError extends Error {
  readonly code: IntegrationErrorCode;
  readonly providerId: IntegrationProviderId;
  readonly retryable: boolean;

  constructor(params: {
    code: IntegrationErrorCode;
    providerId: IntegrationProviderId;
    message: string;
    retryable?: boolean;
  }) {
    super(params.message);
    this.name = 'IntegrationError';
    this.code = params.code;
    this.providerId = params.providerId;
    this.retryable = Boolean(params.retryable);
  }
}
