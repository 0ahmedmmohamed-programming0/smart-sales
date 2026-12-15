import { type CreateLeadInput } from '../leadsService.ts';
import { canManageIntegrations } from '../permissions.ts';
import { type Lead, type UserRole } from '../../types/crm.ts';
import {
  type ExternalLeadProvenance,
  type ExternalNormalizedLead,
  type FieldMappingRule,
  type IntegrationConnectionState,
  IntegrationError,
  type IntegrationHealthSummary,
  type IntegrationProviderId,
  type IntegrationStoreState,
  type IntegrationSyncSettings,
  type SyncConflictItem,
  type SyncErrorItem,
  type SyncOperationSummary,
} from '../../types/integrations.ts';
import {
  normalizeExternalRecord,
  validateFieldMappings,
} from './dataMappingEngine.ts';
import { getIntegrationAdapter } from './providerRegistry.ts';

export interface SyncLeadMutationCallbacks {
  createImportedLead: (input: CreateLeadInput) => Promise<string>;
  updateImportedLead: (
    leadId: string,
    updates: Partial<CreateLeadInput>
  ) => Promise<void>;
}

export interface RunSynchronizationParams {
  companyId: string;
  providerId: IntegrationProviderId;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  accessToken: string | null;
  connection: IntegrationConnectionState;
  existingLeads: Lead[];
  existingProvenance: ExternalLeadProvenance[];
  mode: SyncOperationSummary['mode'];
  dryRun: boolean;
  onlyExternalIds?: string[];
  mutations?: SyncLeadMutationCallbacks;
}

export interface RunSynchronizationResult {
  summary: SyncOperationSummary;
  normalizedLeads: ExternalNormalizedLead[];
  newProvenance: ExternalLeadProvenance[];
  detectedHeaders: string[];
  warnings: string[];
}

// Runtime loop prevention guard for concurrent sync runs
const activeProviderSyncs = new Set<string>();

function buildSyncLockKey(companyId: string, providerId: IntegrationProviderId): string {
  return `${companyId}:${providerId}`;
}

export function isSyncInProgress(
  companyId: string,
  providerId: IntegrationProviderId
): boolean {
  return activeProviderSyncs.has(buildSyncLockKey(companyId, providerId));
}

function resolveMatchingLead(params: {
  normalized: ExternalNormalizedLead;
  providerId: IntegrationProviderId;
  existingLeads: Lead[];
  existingProvenance: ExternalLeadProvenance[];
  strategy: IntegrationSyncSettings['duplicateMatchBy'];
}): { existingLead: Lead | null; matchedBy: 'external_id' | 'email' | null } {
  const { normalized, providerId, existingLeads, existingProvenance, strategy } =
    params;

  if (strategy === 'external_id_then_email' && normalized.externalId) {
    const prov = existingProvenance.find(
      (p) =>
        p.providerId === providerId &&
        p.externalRecordId === normalized.externalId
    );
    if (prov) {
      const lead = existingLeads.find((l) => l.id === prov.smartSalesLeadId);
      if (lead) return { existingLead: lead, matchedBy: 'external_id' };
    }
  }

  const emailLead = existingLeads.find(
    (l) => l.email.trim().toLowerCase() === normalized.email
  );
  if (emailLead) return { existingLead: emailLead, matchedBy: 'email' };

  return { existingLead: null, matchedBy: null };
}

function shouldSkipDueToNewerInternalRecord(params: {
  existingLead: Lead;
  externalUpdatedAt: string | null;
  policy: IntegrationSyncSettings['conflictPolicy'];
}): { skip: boolean; reason?: string } {
  const { existingLead, externalUpdatedAt, policy } = params;
  const internalMs = new Date(existingLead.updatedAt).getTime();
  const externalMs = externalUpdatedAt
    ? new Date(externalUpdatedAt).getTime()
    : Number.NaN;

  if (policy === 'flag_for_review') {
    return {
      skip: true,
      reason:
        'Conflict policy requires explicit review before overwriting an existing CRM lead.',
    };
  }

  if (policy === 'skip_if_newer_internal') {
    if (Number.isNaN(externalMs)) {
      return {
        skip: true,
        reason:
          'External row lacks a modification timestamp; skipped to avoid overwriting an existing Smart Sales lead.',
      };
    }
    if (!Number.isNaN(internalMs) && internalMs >= externalMs) {
      return {
        skip: true,
        reason: `Smart Sales lead was updated more recently (${existingLead.updatedAt}) than external record (${externalUpdatedAt}).`,
      };
    }
  }

  if (policy === 'prefer_external_if_newer') {
    if (!Number.isNaN(externalMs) && !Number.isNaN(internalMs) && internalMs > externalMs) {
      return {
        skip: true,
        reason: `External record (${externalUpdatedAt}) is older than internal CRM lead (${existingLead.updatedAt}).`,
      };
    }
  }

  return { skip: false };
}

export async function runProviderSynchronization(
  params: RunSynchronizationParams
): Promise<RunSynchronizationResult> {
  const {
    companyId,
    providerId,
    actorUid,
    actorName,
    actorRole,
    accessToken,
    connection,
    existingLeads,
    existingProvenance,
    mode,
    dryRun,
    onlyExternalIds,
    mutations,
  } = params;

  if (connection.companyId !== companyId) {
    throw new IntegrationError({
      code: 'TENANT_ISOLATION_VIOLATION',
      providerId,
      message: 'Tenant mismatch blocked synchronization execution.',
    });
  }

  if (!canManageIntegrations(actorRole)) {
    throw new IntegrationError({
      code: 'PERMISSION_DENIED',
      providerId,
      message:
        'Only Super Admins, Company Admins, or Sales Managers may execute CRM synchronization.',
    });
  }

  const adapter = getIntegrationAdapter(providerId);
  if (!adapter.definition.isLiveInCurrentRuntime) {
    throw new IntegrationError({
      code: 'BACKEND_REQUIRED',
      providerId,
      message: `${adapter.definition.name} requires backend OAuth infrastructure before synchronization can run.`,
    });
  }

  if (connection.syncSettings.direction === 'bidirectional') {
    if (
      !adapter.definition.capabilities.supportsBidirectional ||
      !connection.syncSettings.bidirectionalApprovedByUid
    ) {
      throw new IntegrationError({
        code: 'PERMISSION_DENIED',
        providerId,
        message:
          'Bidirectional synchronization is disabled until supported by the provider and explicitly approved by a Company Admin.',
      });
    }
  }

  if (connection.syncSettings.direction === 'one_way_export' && !adapter.definition.capabilities.supportsWrite) {
    throw new IntegrationError({
      code: 'PERMISSION_DENIED',
      providerId,
      message: `${adapter.definition.name} is configured with read-only access and cannot export records.`,
    });
  }

  const configCheck = adapter.validateConfig(connection.syncSettings);
  if (!configCheck.valid) {
    throw new IntegrationError({
      code: 'INVALID_RESOURCE',
      providerId,
      message: configCheck.message ?? 'Invalid integration configuration.',
    });
  }

  const mappingCheck = validateFieldMappings(connection.fieldMappings);
  if (!mappingCheck.valid) {
    const firstErr = mappingCheck.issues.find((i) => i.severity === 'error');
    throw new IntegrationError({
      code: 'INVALID_MAPPING',
      providerId,
      message:
        firstErr?.message ??
        'Field mappings contain validation errors that must be resolved before syncing.',
    });
  }

  const lockKey = buildSyncLockKey(companyId, providerId);
  if (activeProviderSyncs.has(lockKey)) {
    throw new IntegrationError({
      code: 'PROVIDER_ERROR',
      providerId,
      message: 'A synchronization operation is already running for this provider.',
    });
  }

  activeProviderSyncs.add(lockKey);
  const startedAt = new Date().toISOString();

  try {
    const fetchResult = await adapter.fetchExternalRecords({
      companyId,
      actorUid,
      accessToken,
      syncSettings: connection.syncSettings,
      sinceIso: mode === 'incremental_sync' ? connection.lastCursorIso : null,
    });

    const filterSet =
      onlyExternalIds && onlyExternalIds.length > 0
        ? new Set(onlyExternalIds)
        : null;

    const dedupedRawRecords = [];
    const seenExternalIdsInBatch = new Set<string>();
    let batchDuplicates = 0;

    for (const raw of fetchResult.rawRecords) {
      if (filterSet && !filterSet.has(raw.externalId)) continue;
      if (seenExternalIdsInBatch.has(raw.externalId)) {
        batchDuplicates += 1;
        continue;
      }
      seenExternalIdsInBatch.add(raw.externalId);
      dedupedRawRecords.push(raw);
    }

    const normalizedLeads: ExternalNormalizedLead[] = [];
    const newProvenance: ExternalLeadProvenance[] = [];
    const conflicts: SyncConflictItem[] = [];
    const errors: SyncErrorItem[] = [];
    const failedExternalIds: string[] = [];

    let importedCount = 0;
    let updatedCount = 0;
    let skippedDuplicateCount = batchDuplicates;

    // Ensure duplicate email detection also catches duplicates within the same import batch
    const batchEmailsSeen = new Set<string>();

    for (const raw of dedupedRawRecords) {
      const normalized = normalizeExternalRecord({
        providerId,
        rawRecord: raw,
        mappings: connection.fieldMappings,
        defaultStatus: connection.syncSettings.defaultStatus,
        defaultSource: connection.syncSettings.defaultSource,
      });
      normalizedLeads.push(normalized);

      if (normalized.validationErrors.length > 0) {
        errors.push({
          externalId: normalized.externalId,
          leadName: normalized.fullName || 'Unnamed Row',
          email: normalized.email || '(missing)',
          code: 'VALIDATION_ERROR',
          message: normalized.validationErrors.join(' '),
          retryable: false,
        });
        failedExternalIds.push(normalized.externalId);
        continue;
      }

      if (batchEmailsSeen.has(normalized.email)) {
        skippedDuplicateCount += 1;
        continue;
      }
      batchEmailsSeen.add(normalized.email);

      const { existingLead } = resolveMatchingLead({
        normalized,
        providerId,
        existingLeads: existingLeads.filter((l) => l.companyId === companyId),
        existingProvenance: existingProvenance.filter(
          (p) => p.companyId === companyId
        ),
        strategy: connection.syncSettings.duplicateMatchBy,
      });

      const leadInput: CreateLeadInput = {
        fullName: normalized.fullName,
        accountName: normalized.accountName,
        roleTitle: normalized.roleTitle,
        phone: normalized.phone,
        email: normalized.email,
        source: normalized.source,
        status: normalized.status,
        assignedTo: connection.syncSettings.defaultAssigneeUid || actorUid,
        notes: normalized.notes,
        interestedProduct: normalized.interestedProduct,
        budget: normalized.budget,
        priority: normalized.priority,
      };

      if (existingLead) {
        const conflictCheck = shouldSkipDueToNewerInternalRecord({
          existingLead,
          externalUpdatedAt: normalized.externalUpdatedAt,
          policy: connection.syncSettings.conflictPolicy,
        });

        if (conflictCheck.skip) {
          skippedDuplicateCount += 1;
          conflicts.push({
            externalId: normalized.externalId,
            leadName: normalized.fullName,
            email: normalized.email,
            existingLeadId: existingLead.id,
            internalUpdatedAt: existingLead.updatedAt,
            externalUpdatedAt: normalized.externalUpdatedAt,
            resolution:
              connection.syncSettings.conflictPolicy === 'flag_for_review'
                ? 'flagged_for_review'
                : 'skipped_newer_internal',
            reason: conflictCheck.reason || 'Conflict protection skipped overwrite.',
          });
          continue;
        }

        if (!dryRun && mutations) {
          try {
            await mutations.updateImportedLead(existingLead.id, leadInput);
            newProvenance.push({
              companyId,
              smartSalesLeadId: existingLead.id,
              providerId,
              providerName: adapter.definition.name,
              externalRecordId: normalized.externalId,
              externalResourceLabel: fetchResult.resourceLabel,
              externalUpdatedAt: normalized.externalUpdatedAt,
              importedAt: startedAt,
              lastSyncedAt: new Date().toISOString(),
              syncDirection: connection.syncSettings.direction,
            });
          } catch (err) {
            errors.push({
              externalId: normalized.externalId,
              leadName: normalized.fullName,
              email: normalized.email,
              code: 'FIRESTORE_WRITE_ERROR',
              message:
                err instanceof Error ? err.message : 'Failed to update CRM lead.',
              retryable: true,
            });
            failedExternalIds.push(normalized.externalId);
            continue;
          }
        }
        updatedCount += 1;
        conflicts.push({
          externalId: normalized.externalId,
          leadName: normalized.fullName,
          email: normalized.email,
          existingLeadId: existingLead.id,
          internalUpdatedAt: existingLead.updatedAt,
          externalUpdatedAt: normalized.externalUpdatedAt,
          resolution: 'updated_from_external',
          reason: `External record timestamp (${normalized.externalUpdatedAt}) is newer than Smart Sales lead.`,
        });
      } else {
        if (!dryRun && mutations) {
          try {
            const createdLeadId = await mutations.createImportedLead(leadInput);
            newProvenance.push({
              companyId,
              smartSalesLeadId: createdLeadId,
              providerId,
              providerName: adapter.definition.name,
              externalRecordId: normalized.externalId,
              externalResourceLabel: fetchResult.resourceLabel,
              externalUpdatedAt: normalized.externalUpdatedAt,
              importedAt: startedAt,
              lastSyncedAt: new Date().toISOString(),
              syncDirection: connection.syncSettings.direction,
            });
          } catch (err) {
            errors.push({
              externalId: normalized.externalId,
              leadName: normalized.fullName,
              email: normalized.email,
              code: 'FIRESTORE_WRITE_ERROR',
              message:
                err instanceof Error ? err.message : 'Failed to create CRM lead.',
              retryable: true,
            });
            failedExternalIds.push(normalized.externalId);
            continue;
          }
        }
        importedCount += 1;
      }
    }

    const completedAt = new Date().toISOString();
    const status: SyncOperationSummary['status'] =
      errors.length === 0
        ? 'succeeded'
        : importedCount + updatedCount > 0
          ? 'partial'
          : 'failed';

    const summary: SyncOperationSummary = {
      id: `sync_${providerId}_${Date.now()}`,
      companyId,
      providerId,
      providerName: adapter.definition.name,
      direction: connection.syncSettings.direction,
      mode,
      dryRun,
      startedAt,
      completedAt,
      status,
      resourceLabel: fetchResult.resourceLabel,
      totalFetched: fetchResult.rawRecords.length,
      importedCount,
      updatedCount,
      skippedDuplicateCount,
      conflictCount: conflicts.length,
      failedCount: errors.length,
      conflicts,
      errors,
      failedExternalIds,
      actorUid,
      actorName,
    };

    return {
      summary,
      normalizedLeads,
      newProvenance,
      detectedHeaders: fetchResult.headers,
      warnings: fetchResult.warnings,
    };
  } finally {
    activeProviderSyncs.delete(lockKey);
  }
}

export function computeIntegrationHealthSummary(
  companyId: string,
  store: IntegrationStoreState
): IntegrationHealthSummary {
  const connections = Object.values(store.connections).filter(
    (c) => c.companyId === companyId
  );
  const history = store.syncHistory.filter(
    (s) => s.companyId === companyId && !s.dryRun
  );
  const provenance = store.provenance.filter((p) => p.companyId === companyId);

  let connectedCount = 0;
  let requiresConfigCount = 0;
  let errorCount = 0;

  for (const conn of connections) {
    if (conn.status === 'Connected' || conn.status === 'Synchronizing') {
      connectedCount += 1;
    } else if (conn.status === 'Error') {
      errorCount += 1;
    } else if (conn.status === 'Requires Configuration') {
      requiresConfigCount += 1;
    }
  }

  let totalImports = 0;
  let totalUpdates = 0;
  let totalDuplicatesDetected = 0;
  let totalConflictsDetected = 0;
  let totalFailedOperations = 0;
  let lastSuccessfulSyncAt: string | null = null;

  for (const op of history) {
    totalImports += op.importedCount;
    totalUpdates += op.updatedCount;
    totalDuplicatesDetected += op.skippedDuplicateCount;
    totalConflictsDetected += op.conflictCount;
    if (op.status === 'failed' || op.failedCount > 0) {
      totalFailedOperations += 1;
    }
    if (op.status !== 'failed') {
      if (
        !lastSuccessfulSyncAt ||
        op.completedAt.localeCompare(lastSuccessfulSyncAt) > 0
      ) {
        lastSuccessfulSyncAt = op.completedAt;
      }
    }
  }

  return {
    connectedCount,
    requiresConfigCount,
    errorCount,
    totalExternalRecordsSynced: provenance.length,
    totalImports,
    totalUpdates,
    totalDuplicatesDetected,
    totalConflictsDetected,
    totalFailedOperations,
    lastSuccessfulSyncAt,
  };
}

export function mapMappingsFromDetectedHeaders(
  providerId: IntegrationProviderId,
  detectedHeaders: string[],
  existingMappings: FieldMappingRule[]
): FieldMappingRule[] {
  const existingBySource = new Map(
    existingMappings.map((m) => [m.sourceField.toLowerCase(), m])
  );
  const adapter = getIntegrationAdapter(providerId);
  const defaults = adapter.buildDefaultMappings(detectedHeaders);

  return defaults.map((defRule) => {
    const prev = existingBySource.get(defRule.sourceField.toLowerCase());
    if (!prev) return defRule;
    return {
      ...defRule,
      targetField: prev.targetField,
      required:
        prev.targetField === 'fullName' || prev.targetField === 'email',
    };
  });
}
