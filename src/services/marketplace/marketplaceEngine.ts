import type { UserRole } from '../../types/crm.ts';
import {
  ExtensionSecurityError,
  SMART_SALES_PLATFORM_VERSION,
} from '../../types/marketplace.ts';
import type {
  CompanyMarketplaceStore,
  ExtensionManifest,
  ExtensionPermission,
  ExtensionVersionRelease,
  InstalledExtensionRecord,
  MarketplaceAuditEntry,
  PlatformApprovalStatus,
  PlatformExtensionGovernance,
  PlatformMarketplaceStore,
  ResolvedCatalogExtension,
} from '../../types/marketplace.ts';
import { canManageCompanyExtensions, canManagePlatformMarketplace } from '../permissions.ts';
import {
  buildDefaultExtensionConfig,
  checkPlatformCompatibility,
  compareSemver,
  validateAndSanitizeExtensionConfig,
} from './compatibility.ts';
import {
  getControlledExtensionModule,
  getExtensionManifestById,
  listRegisteredExtensionManifests,
} from './extensionCatalog.ts';
import {
  loadCompanyMarketplaceStore,
  loadPlatformMarketplaceStore,
  saveCompanyMarketplaceStore,
  savePlatformMarketplaceStore,
} from './marketplaceStorage.ts';

function buildAuditEntry(params: {
  companyId: string;
  scope: 'company' | 'platform';
  extensionId: string;
  extensionName: string;
  action: MarketplaceAuditEntry['action'];
  details: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAt?: string;
}): MarketplaceAuditEntry {
  return {
    id: `mkt_audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    companyId: params.companyId,
    scope: params.scope,
    extensionId: params.extensionId,
    extensionName: params.extensionName,
    action: params.action,
    details: params.details,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    createdAt: params.createdAt ?? new Date().toISOString(),
  };
}

export function getEffectiveGovernance(
  manifest: ExtensionManifest,
  platformStore: PlatformMarketplaceStore
): PlatformExtensionGovernance {
  const stored = platformStore.governanceByExtensionId[manifest.id];
  if (stored) return stored;

  return {
    extensionId: manifest.id,
    approvalStatus:
      manifest.runtimeKind === 'controlled_internal_module'
        ? 'approved'
        : 'pending_review',
    visibleInCatalog: true,
    reviewNote:
      manifest.runtimeKind === 'controlled_internal_module'
        ? 'Approved controlled internal module.'
        : 'Awaiting backend infrastructure provisioning & platform security review.',
    updatedAt: manifest.releaseDate,
    updatedByUid: 'system_registry',
  };
}

export function resolveCatalogExtensions(params: {
  companyStore: CompanyMarketplaceStore;
  platformStore: PlatformMarketplaceStore;
  viewerRole: UserRole;
  platformVersion?: string;
}): ResolvedCatalogExtension[] {
  const {
    companyStore,
    platformStore,
    viewerRole,
    platformVersion = SMART_SALES_PLATFORM_VERSION,
  } = params;
  const isPlatformAdmin = canManagePlatformMarketplace(viewerRole);
  const manifests = listRegisteredExtensionManifests();

  return manifests
    .map((manifest) => {
      const governance = getEffectiveGovernance(manifest, platformStore);
      const effectiveManifest: ExtensionManifest = {
        ...manifest,
        developer: {
          ...manifest.developer,
          verified:
            governance.developerVerifiedOverride ?? manifest.developer.verified,
        },
      };

      const compatibility = checkPlatformCompatibility(
        effectiveManifest.supportedPlatformRange,
        platformVersion
      );
      const installation = companyStore.installations[manifest.id] ?? null;

      const sortedVersions = [...effectiveManifest.versions].sort((a, b) =>
        compareSemver(b.version, a.version)
      );
      const latestRelease: ExtensionVersionRelease = sortedVersions[0] ?? {
        version: effectiveManifest.version,
        releasedAt: effectiveManifest.releaseDate,
        minPlatformVersion: effectiveManifest.supportedPlatformRange.minVersion,
        maxPlatformVersion: effectiveManifest.supportedPlatformRange.maxVersion,
        releaseNotes: 'Current release.',
      };

      const updateCheck = checkPlatformCompatibility(
        {
          minVersion: latestRelease.minPlatformVersion,
          maxVersion: latestRelease.maxPlatformVersion,
        },
        platformVersion
      );

      const updateAvailable = Boolean(
        installation &&
          compareSemver(latestRelease.version, installation.installedVersion) > 0
      );

      return {
        manifest: effectiveManifest,
        governance,
        compatibility,
        installation,
        latestRelease,
        updateAvailable,
        updateCompatible: updateCheck.compatible,
        updateCompatibilityReason: updateCheck.reason,
      };
    })
    .filter((entry) => {
      if (isPlatformAdmin) return true;
      return entry.governance.visibleInCatalog || Boolean(entry.installation);
    });
}

function assertCompanyExtensionManager(role: UserRole, extensionId: string) {
  if (!canManageCompanyExtensions(role)) {
    throw new ExtensionSecurityError({
      code: 'PERMISSION_DENIED',
      extensionId,
      message:
        'Only Super Admins, Company Admins, or Sales Managers can install, configure, or uninstall workspace extensions.',
    });
  }
}

export function installCompanyExtension(params: {
  companyId: string;
  extensionId: string;
  approvedPermissions: ExtensionPermission[];
  initialConfig?: Record<string, unknown>;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  platformVersion?: string;
}): CompanyMarketplaceStore {
  const {
    companyId,
    extensionId,
    approvedPermissions,
    initialConfig,
    actorUid,
    actorName,
    actorRole,
    platformVersion = SMART_SALES_PLATFORM_VERSION,
  } = params;

  if (!companyId) {
    throw new ExtensionSecurityError({
      code: 'TENANT_ISOLATION_VIOLATION',
      extensionId,
      message: 'Active company workspace ID is required to install extensions.',
    });
  }
  assertCompanyExtensionManager(actorRole, extensionId);

  const manifest = getExtensionManifestById(extensionId);
  if (!manifest) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: `Extension "${extensionId}" does not exist in the registry.`,
    });
  }

  const platformStore = loadPlatformMarketplaceStore();
  const governance = getEffectiveGovernance(manifest, platformStore);

  if (governance.approvalStatus !== 'approved') {
    throw new ExtensionSecurityError({
      code: 'PLATFORM_BLOCKED',
      extensionId,
      message:
        manifest.runtimeKind === 'external_adapter_manifest'
          ? `${manifest.name} requires backend infrastructure and platform approval before installation (${manifest.backendDependency.summary}).`
          : `${manifest.name} is currently blocked by platform governance (${governance.approvalStatus}).`,
    });
  }

  const compat = checkPlatformCompatibility(
    manifest.supportedPlatformRange,
    platformVersion
  );
  if (!compat.compatible) {
    throw new ExtensionSecurityError({
      code: 'INCOMPATIBLE_VERSION',
      extensionId,
      message: compat.reason,
    });
  }

  const currentStore = loadCompanyMarketplaceStore(companyId);
  if (currentStore.installations[extensionId]) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: `${manifest.name} is already installed in this company workspace.`,
    });
  }

  // Enforce least-privilege explicit permission consent before installation
  const missingRequired = manifest.requiredPermissions.filter(
    (req) => !approvedPermissions.includes(req)
  );
  if (missingRequired.length > 0) {
    throw new ExtensionSecurityError({
      code: 'PERMISSION_DENIED',
      extensionId,
      message: `Cannot install without approving required permissions: ${missingRequired.join(', ')}.`,
    });
  }

  const allowedSet = new Set<ExtensionPermission>([
    ...manifest.requiredPermissions,
    ...manifest.optionalPermissions,
  ]);
  const sanitizedPermissions = approvedPermissions.filter((p) => allowedSet.has(p));

  const rawCfg =
    initialConfig ?? buildDefaultExtensionConfig(manifest.configSchema);
  const cfgValidation = validateAndSanitizeExtensionConfig(manifest, rawCfg);
  if (!cfgValidation.valid) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: cfgValidation.errors.join(' '),
    });
  }

  const mod = getControlledExtensionModule(extensionId);
  if (mod?.onValidateConfig) {
    const customCheck = mod.onValidateConfig(cfgValidation.sanitized);
    if (!customCheck.valid) {
      throw new ExtensionSecurityError({
        code: 'VALIDATION_ERROR',
        extensionId,
        message: customCheck.errors.join(' '),
      });
    }
  }

  const now = new Date().toISOString();
  const record: InstalledExtensionRecord = {
    companyId,
    extensionId,
    installedVersion: manifest.version,
    enabled: true,
    status: 'active',
    grantedPermissions: sanitizedPermissions,
    revokedPermissions: [],
    config: cfgValidation.sanitized,
    installedByUid: actorUid,
    installedByName: actorName,
    installedAt: now,
    updatedAt: now,
    lastExecutedAt: null,
    lastError: null,
    errorCount: 0,
  };

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest.name,
    action: 'installed',
    details: `Installed v${manifest.version} with permissions: ${sanitizedPermissions.join(', ')}.`,
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: {
      ...currentStore.installations,
      [extensionId]: record,
    },
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

export function setCompanyExtensionEnabled(params: {
  companyId: string;
  extensionId: string;
  enabled: boolean;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): CompanyMarketplaceStore {
  const { companyId, extensionId, enabled, actorUid, actorName, actorRole } = params;
  assertCompanyExtensionManager(actorRole, extensionId);

  const currentStore = loadCompanyMarketplaceStore(companyId);
  const existing = currentStore.installations[extensionId];
  if (!existing) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: 'Extension is not installed in this company workspace.',
    });
  }

  const manifest = getExtensionManifestById(extensionId);
  const platformStore = loadPlatformMarketplaceStore();
  if (enabled && manifest) {
    const gov = getEffectiveGovernance(manifest, platformStore);
    if (gov.approvalStatus !== 'approved') {
      throw new ExtensionSecurityError({
        code: 'PLATFORM_BLOCKED',
        extensionId,
        message: `Cannot enable "${manifest.name}" while platform status is "${gov.approvalStatus}".`,
      });
    }
  }

  const now = new Date().toISOString();
  const updated: InstalledExtensionRecord = {
    ...existing,
    enabled,
    status: enabled ? 'active' : 'disabled',
    updatedAt: now,
  };

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest?.name ?? extensionId,
    action: enabled ? 'enabled' : 'disabled',
    details: enabled ? 'Extension enabled for workspace.' : 'Extension disabled.',
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: {
      ...currentStore.installations,
      [extensionId]: updated,
    },
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

export function configureCompanyExtension(params: {
  companyId: string;
  extensionId: string;
  rawConfig: Record<string, unknown>;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): CompanyMarketplaceStore {
  const { companyId, extensionId, rawConfig, actorUid, actorName, actorRole } = params;
  assertCompanyExtensionManager(actorRole, extensionId);

  const manifest = getExtensionManifestById(extensionId);
  const currentStore = loadCompanyMarketplaceStore(companyId);
  const existing = currentStore.installations[extensionId];
  if (!manifest || !existing) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: 'Extension installation not found.',
    });
  }

  const cfgValidation = validateAndSanitizeExtensionConfig(manifest, rawConfig);
  if (!cfgValidation.valid) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: cfgValidation.errors.join(' '),
    });
  }

  const mod = getControlledExtensionModule(extensionId);
  if (mod?.onValidateConfig) {
    const customCheck = mod.onValidateConfig(cfgValidation.sanitized);
    if (!customCheck.valid) {
      throw new ExtensionSecurityError({
        code: 'VALIDATION_ERROR',
        extensionId,
        message: customCheck.errors.join(' '),
      });
    }
  }

  const now = new Date().toISOString();
  const updated: InstalledExtensionRecord = {
    ...existing,
    config: cfgValidation.sanitized,
    lastError: null,
    status: existing.enabled ? 'active' : 'disabled',
    updatedAt: now,
  };

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest.name,
    action: 'configured',
    details: 'Updated extension configuration.',
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: {
      ...currentStore.installations,
      [extensionId]: updated,
    },
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

export function updateCompanyExtensionPermissions(params: {
  companyId: string;
  extensionId: string;
  grantedPermissions: ExtensionPermission[];
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): CompanyMarketplaceStore {
  const {
    companyId,
    extensionId,
    grantedPermissions,
    actorUid,
    actorName,
    actorRole,
  } = params;
  assertCompanyExtensionManager(actorRole, extensionId);

  const manifest = getExtensionManifestById(extensionId);
  const currentStore = loadCompanyMarketplaceStore(companyId);
  const existing = currentStore.installations[extensionId];
  if (!manifest || !existing) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: 'Extension installation not found.',
    });
  }

  const declared = new Set<ExtensionPermission>([
    ...manifest.requiredPermissions,
    ...manifest.optionalPermissions,
  ]);
  const cleanGranted = grantedPermissions.filter((p) => declared.has(p));
  const revoked = Array.from(declared).filter((p) => !cleanGranted.includes(p));

  const now = new Date().toISOString();
  const updated: InstalledExtensionRecord = {
    ...existing,
    grantedPermissions: cleanGranted,
    revokedPermissions: revoked,
    updatedAt: now,
  };

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest.name,
    action: revoked.length > 0 ? 'permission_revoked' : 'permissions_updated',
    details: `Granted: [${cleanGranted.join(', ') || 'none'}]; Revoked: [${revoked.join(', ') || 'none'}].`,
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: {
      ...currentStore.installations,
      [extensionId]: updated,
    },
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

export function updateCompanyExtensionVersion(params: {
  companyId: string;
  extensionId: string;
  targetVersion: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  platformVersion?: string;
}): CompanyMarketplaceStore {
  const {
    companyId,
    extensionId,
    targetVersion,
    actorUid,
    actorName,
    actorRole,
    platformVersion = SMART_SALES_PLATFORM_VERSION,
  } = params;
  assertCompanyExtensionManager(actorRole, extensionId);

  const manifest = getExtensionManifestById(extensionId);
  const currentStore = loadCompanyMarketplaceStore(companyId);
  const existing = currentStore.installations[extensionId];
  if (!manifest || !existing) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: 'Extension installation not found.',
    });
  }

  const release = manifest.versions.find((v) => v.version === targetVersion);
  if (!release) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: `Version ${targetVersion} does not exist for ${manifest.name}.`,
    });
  }

  if (compareSemver(targetVersion, existing.installedVersion) <= 0) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: `Target version ${targetVersion} is not newer than installed v${existing.installedVersion}. Rollback snapshots are not supported in browser-local storage.`,
    });
  }

  const compat = checkPlatformCompatibility(
    {
      minVersion: release.minPlatformVersion,
      maxVersion: release.maxPlatformVersion,
    },
    platformVersion
  );
  if (!compat.compatible) {
    throw new ExtensionSecurityError({
      code: 'INCOMPATIBLE_VERSION',
      extensionId,
      message: `Update to v${targetVersion} blocked: ${compat.reason}`,
    });
  }

  const now = new Date().toISOString();
  const updated: InstalledExtensionRecord = {
    ...existing,
    installedVersion: targetVersion,
    updatedAt: now,
    lastError: null,
  };

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest.name,
    action: 'updated_version',
    details: `Updated from v${existing.installedVersion} to v${targetVersion}.`,
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: {
      ...currentStore.installations,
      [extensionId]: updated,
    },
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

export function uninstallCompanyExtension(params: {
  companyId: string;
  extensionId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): CompanyMarketplaceStore {
  const { companyId, extensionId, actorUid, actorName, actorRole } = params;
  assertCompanyExtensionManager(actorRole, extensionId);

  const currentStore = loadCompanyMarketplaceStore(companyId);
  const existing = currentStore.installations[extensionId];
  if (!existing) {
    return currentStore;
  }

  const manifest = getExtensionManifestById(extensionId);
  const nextInstallations = { ...currentStore.installations };
  delete nextInstallations[extensionId];

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest?.name ?? extensionId,
    action: 'uninstalled',
    details: `Uninstalled v${existing.installedVersion}. All core CRM leads, activities, and follow-ups remain preserved.`,
    actorUid,
    actorName,
    actorRole,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: nextInstallations,
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

export function recordExtensionRuntimeError(params: {
  companyId: string;
  extensionId: string;
  errorMessage: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): CompanyMarketplaceStore {
  const { companyId, extensionId, errorMessage, actorUid, actorName, actorRole } = params;
  const currentStore = loadCompanyMarketplaceStore(companyId);
  const existing = currentStore.installations[extensionId];
  if (!existing) return currentStore;

  const manifest = getExtensionManifestById(extensionId);
  const now = new Date().toISOString();
  const updated: InstalledExtensionRecord = {
    ...existing,
    status: 'error',
    lastError: errorMessage.slice(0, 400),
    errorCount: existing.errorCount + 1,
    updatedAt: now,
  };

  const audit = buildAuditEntry({
    companyId,
    scope: 'company',
    extensionId,
    extensionName: manifest?.name ?? extensionId,
    action: 'execution_error',
    details: errorMessage.slice(0, 300),
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return saveCompanyMarketplaceStore(companyId, {
    companyId,
    installations: {
      ...currentStore.installations,
      [extensionId]: updated,
    },
    auditLogs: [audit, ...currentStore.auditLogs],
  });
}

// ---------------------------------------------------------------------------
// Platform-Level Marketplace Administration (Strictly Super Admin Only)
// ---------------------------------------------------------------------------
export function updatePlatformExtensionGovernance(params: {
  extensionId: string;
  approvalStatus?: PlatformApprovalStatus;
  visibleInCatalog?: boolean;
  developerVerifiedOverride?: boolean;
  reviewNote?: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): PlatformMarketplaceStore {
  const {
    extensionId,
    approvalStatus,
    visibleInCatalog,
    developerVerifiedOverride,
    reviewNote,
    actorUid,
    actorName,
    actorRole,
  } = params;

  if (!canManagePlatformMarketplace(actorRole)) {
    throw new ExtensionSecurityError({
      code: 'PERMISSION_DENIED',
      extensionId,
      message:
        'Platform-wide marketplace administration is strictly restricted to Super Admins.',
    });
  }

  const manifest = getExtensionManifestById(extensionId);
  if (!manifest) {
    throw new ExtensionSecurityError({
      code: 'VALIDATION_ERROR',
      extensionId,
      message: `Unknown extension "${extensionId}".`,
    });
  }

  const platformStore = loadPlatformMarketplaceStore();
  const prev = getEffectiveGovernance(manifest, platformStore);
  const now = new Date().toISOString();

  const nextGov: PlatformExtensionGovernance = {
    ...prev,
    approvalStatus: approvalStatus ?? prev.approvalStatus,
    visibleInCatalog:
      visibleInCatalog !== undefined ? visibleInCatalog : prev.visibleInCatalog,
    developerVerifiedOverride:
      developerVerifiedOverride !== undefined
        ? developerVerifiedOverride
        : prev.developerVerifiedOverride,
    reviewNote: reviewNote !== undefined ? reviewNote.trim() : prev.reviewNote,
    updatedAt: now,
    updatedByUid: actorUid,
  };

  const action: MarketplaceAuditEntry['action'] =
    approvalStatus === 'approved'
      ? 'platform_approved'
      : approvalStatus === 'rejected'
        ? 'platform_rejected'
        : approvalStatus === 'disabled'
          ? 'platform_disabled'
          : developerVerifiedOverride !== undefined
            ? 'developer_verified_changed'
            : 'platform_visibility_changed';

  const audit = buildAuditEntry({
    companyId: 'PLATFORM',
    scope: 'platform',
    extensionId,
    extensionName: manifest.name,
    action,
    details: `Status: ${nextGov.approvalStatus}, Visible: ${nextGov.visibleInCatalog}${
      nextGov.reviewNote ? ` (${nextGov.reviewNote})` : ''
    }`,
    actorUid,
    actorName,
    actorRole,
    createdAt: now,
  });

  return savePlatformMarketplaceStore({
    governanceByExtensionId: {
      ...platformStore.governanceByExtensionId,
      [extensionId]: nextGov,
    },
    auditLogs: [audit, ...platformStore.auditLogs],
  });
}
