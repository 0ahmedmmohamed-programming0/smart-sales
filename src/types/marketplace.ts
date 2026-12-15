import {
  type ActivityEvent,
  type FollowUp,
  type FollowUpPriority,
  type FollowUpType,
  type Lead,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from './crm.ts';
import { type LeadIntelligence } from './intelligence.ts';
import { type ExternalLeadProvenance, type IntegrationConnectionState, type IntegrationProviderId } from './integrations.ts';
import { type PerformanceIntelligenceReport } from './performanceIntelligence.ts';
import { type PredictiveIntelligenceReport } from './predictive.ts';

export const SMART_SALES_PLATFORM_VERSION = '2.7.0' as const;
export const EXTENSION_SDK_VERSION = '1.0.0' as const;
export const EXTENSION_SANDBOX_MODE = 'capability_scoped_sdk_adapter' as const;

export type ExtensionCategory =
  | 'crm_extensions'
  | 'sales_intelligence'
  | 'automation_packages'
  | 'analytics_reporting'
  | 'communication_integrations'
  | 'productivity_tools'
  | 'custom_business_tools'
  | 'industry_extensions';

export type ExtensionPermission =
  | 'leads:read'
  | 'activities:read'
  | 'pipeline:read'
  | 'analytics:read'
  | 'intelligence:read'
  | 'predictive:read'
  | 'followups:create'
  | 'leads:update_permitted'
  | 'integrations:read'
  | 'automation:subscribe';

export type ExtensionPointType =
  | 'dashboard_widget'
  | 'lead_panel'
  | 'analytics_module'
  | 'workflow_action'
  | 'navigation_module'
  | 'integration_adapter'
  | 'custom_report';

export type ExtensionRuntimeKind =
  | 'controlled_internal_module'
  | 'external_adapter_manifest';

export type PlatformApprovalStatus =
  | 'approved'
  | 'pending_review'
  | 'rejected'
  | 'disabled';

export type ExtensionInstallStatus =
  | 'active'
  | 'disabled'
  | 'error'
  | 'blocked_by_platform'
  | 'requires_backend_setup';

export interface ExtensionConfigField {
  key: string;
  label: string;
  description: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  required: boolean;
  defaultValue: string | number | boolean;
  min?: number;
  max?: number;
  options?: Array<{ label: string; value: string }>;
}

export interface ExtensionVersionRelease {
  version: string;
  releasedAt: string;
  minPlatformVersion: string;
  maxPlatformVersion?: string;
  releaseNotes: string;
  breakingChanges?: boolean;
}

export interface ExtensionPreviewCard {
  title: string;
  caption: string;
  surface: ExtensionPointType;
  highlights: string[];
}

export interface ExtensionDeveloperInfo {
  id: string;
  name: string;
  verified: boolean;
  supportEmail: string;
  website: string;
}

export interface ExtensionBackendDependency {
  requiresBackend: boolean;
  requiresPaidApi: boolean;
  requiresNewFirestoreSchema: boolean;
  summary: string;
  missingComponents: string[];
}

export interface ExtensionManifest {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  description: string;
  category: ExtensionCategory;
  version: string;
  supportedPlatformRange: {
    minVersion: string;
    maxVersion?: string;
  };
  sdkVersion: typeof EXTENSION_SDK_VERSION;
  developer: ExtensionDeveloperInfo;
  runtimeKind: ExtensionRuntimeKind;
  requiredPermissions: ExtensionPermission[];
  optionalPermissions: ExtensionPermission[];
  extensionPoints: ExtensionPointType[];
  capabilities: string[];
  configSchema: ExtensionConfigField[];
  lifecycleHooks: Array<
    | 'onInstall'
    | 'onConfigure'
    | 'onEnable'
    | 'onDisable'
    | 'onUninstall'
    | 'onRenderWidget'
    | 'onRenderLeadPanel'
    | 'onRenderAnalytics'
  >;
  releaseDate: string;
  featured: boolean;
  recentlyAdded: boolean;
  previews: ExtensionPreviewCard[];
  versions: ExtensionVersionRelease[];
  backendDependency: ExtensionBackendDependency;
}

export interface CompatibilityCheckResult {
  compatible: boolean;
  platformVersion: string;
  requiredMinVersion: string;
  requiredMaxVersion?: string;
  reason: string;
}

export interface InstalledExtensionRecord {
  companyId: string;
  extensionId: string;
  installedVersion: string;
  enabled: boolean;
  status: ExtensionInstallStatus;
  grantedPermissions: ExtensionPermission[];
  revokedPermissions: ExtensionPermission[];
  config: Record<string, string | number | boolean>;
  installedByUid: string;
  installedByName: string;
  installedAt: string;
  updatedAt: string;
  lastExecutedAt: string | null;
  lastError: string | null;
  errorCount: number;
}

export interface MarketplaceAuditEntry {
  id: string;
  companyId: string; // 'PLATFORM' for platform-wide super_admin governance events
  scope: 'company' | 'platform';
  extensionId: string;
  extensionName: string;
  action:
    | 'installed'
    | 'uninstalled'
    | 'enabled'
    | 'disabled'
    | 'configured'
    | 'permissions_updated'
    | 'permission_revoked'
    | 'updated_version'
    | 'execution_error'
    | 'platform_approved'
    | 'platform_rejected'
    | 'platform_disabled'
    | 'platform_visibility_changed'
    | 'developer_verified_changed';
  details: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAt: string;
}

export interface PlatformExtensionGovernance {
  extensionId: string;
  approvalStatus: PlatformApprovalStatus;
  visibleInCatalog: boolean;
  developerVerifiedOverride?: boolean;
  publishedVersionOverride?: string;
  reviewNote: string;
  updatedAt: string;
  updatedByUid: string;
}

export interface PlatformMarketplaceStore {
  governanceByExtensionId: Record<string, PlatformExtensionGovernance>;
  auditLogs: MarketplaceAuditEntry[];
}

export interface CompanyMarketplaceStore {
  companyId: string;
  installations: Record<string, InstalledExtensionRecord>;
  auditLogs: MarketplaceAuditEntry[];
}

export class ExtensionSecurityError extends Error {
  readonly code:
    | 'PERMISSION_DENIED'
    | 'EXTENSION_DISABLED'
    | 'PLATFORM_BLOCKED'
    | 'TENANT_ISOLATION_VIOLATION'
    | 'INCOMPATIBLE_VERSION'
    | 'VALIDATION_ERROR'
    | 'BACKEND_REQUIRED';
  readonly extensionId: string;

  constructor(params: {
    code: ExtensionSecurityError['code'];
    extensionId: string;
    message: string;
  }) {
    super(params.message);
    this.name = 'ExtensionSecurityError';
    this.code = params.code;
    this.extensionId = params.extensionId;
  }
}

export interface ExtensionSdkCreateFollowUpInput {
  leadId: string;
  type: FollowUpType;
  priority: FollowUpPriority;
  title: string;
  dueDate: string;
  dueTime: string;
}

/**
 * Capability-scoped SDK context injected into controlled internal extension handlers.
 * Notice: No raw Firestore `db`, no Auth objects, no OAuth tokens, no secret keys,
 * and no unrestricted global/cross-tenant mutators exist on this interface.
 */
export interface ExtensionSdkContext {
  readonly extensionId: string;
  readonly companyId: string;
  readonly viewerUid: string;
  readonly viewerRole: UserRole;
  readonly currency: WorkspaceSettings['currency'];
  readonly grantedPermissions: ReadonlyArray<ExtensionPermission>;
  readonly config: Readonly<Record<string, string | number | boolean>>;
  hasPermission(permission: ExtensionPermission): boolean;
  getLeads(): Lead[];
  getActivities(leadId?: string): ActivityEvent[];
  getFollowUps(leadId?: string): FollowUp[];
  getPipelineCounts(): Record<Lead['status'], number>;
  getIntelligenceMap(): Map<string, LeadIntelligence>;
  getPredictiveReport(): PredictiveIntelligenceReport;
  getPerformanceSummary(): PerformanceIntelligenceReport['summary'];
  getIntegrationStatusSummary(): {
    googleSheetsConnected: boolean;
    syncedLeadsCount: number;
    connections: Partial<Record<IntegrationProviderId, IntegrationConnectionState['status']>>;
    provenanceByLeadId: Map<string, ExternalLeadProvenance>;
  };
  createFollowUp(input: ExtensionSdkCreateFollowUpInput): Promise<string>;
}

export interface ExtensionPanelSection {
  title: string;
  summary: string;
  metrics?: Array<{
    label: string;
    value: string;
    tone?: 'default' | 'positive' | 'warning' | 'danger';
  }>;
  items?: Array<{
    id: string;
    primary: string;
    secondary: string;
    actionLabel?: string;
    leadId?: string;
    followUpDraft?: ExtensionSdkCreateFollowUpInput;
  }>;
  notice?: string;
}

export interface ControlledExtensionModule {
  manifestId: string;
  onValidateConfig?(
    config: Record<string, string | number | boolean>
  ): { valid: boolean; errors: string[] };
  renderDashboardWidget?(sdk: ExtensionSdkContext): ExtensionPanelSection | null;
  renderLeadPanel?(sdk: ExtensionSdkContext, lead: Lead): ExtensionPanelSection | null;
  renderAnalyticsModule?(sdk: ExtensionSdkContext): ExtensionPanelSection | null;
}

export interface ResolvedCatalogExtension {
  manifest: ExtensionManifest;
  governance: PlatformExtensionGovernance;
  compatibility: CompatibilityCheckResult;
  installation: InstalledExtensionRecord | null;
  latestRelease: ExtensionVersionRelease;
  updateAvailable: boolean;
  updateCompatible: boolean;
  updateCompatibilityReason: string;
}
