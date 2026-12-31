import {
  AlertTriangle,
  ArrowUpCircle,
  BadgeCheck,
  Blocks,
  CheckCircle2,
  Code2,
  ExternalLink,
  Info,
  KeyRound,
  Lock,
  Power,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  canManageCompanyExtensions,
  canManagePlatformMarketplace,
} from '../services/permissions';
import {
  buildDefaultExtensionConfig,
} from '../services/marketplace/compatibility';
import {
  EXTENSION_CATEGORY_LABELS,
  EXTENSION_POINT_LABELS,
} from '../services/marketplace/extensionCatalog';
import { PERMISSION_DESCRIPTORS } from '../services/marketplace/permissionGuard';
import type { UserRole } from '../types/crm';
import {
  EXTENSION_SANDBOX_MODE,
  EXTENSION_SDK_VERSION,
  SMART_SALES_PLATFORM_VERSION,
} from '../types/marketplace';
import type {
  ExtensionCategory,
  ExtensionPermission,
  MarketplaceAuditEntry,
  PlatformApprovalStatus,
  ResolvedCatalogExtension,
} from '../types/marketplace';
import { formatShortDate } from '../utils/formatters';

interface MarketplacePageProps {
  companyId: string;
  companyName: string;
  currentUserRole: UserRole;
  catalogExtensions: ResolvedCatalogExtension[];
  companyAuditLogs: MarketplaceAuditEntry[];
  platformAuditLogs: MarketplaceAuditEntry[];
  onInstallExtension: (params: {
    extensionId: string;
    approvedPermissions: ExtensionPermission[];
    initialConfig?: Record<string, unknown>;
  }) => unknown;
  onToggleExtensionEnabled: (extensionId: string, enabled: boolean) => unknown;
  onSaveExtensionConfig: (
    extensionId: string,
    rawConfig: Record<string, unknown>
  ) => unknown;
  onSaveExtensionPermissions: (
    extensionId: string,
    grantedPermissions: ExtensionPermission[]
  ) => unknown;
  onUpgradeExtensionVersion: (
    extensionId: string,
    targetVersion: string
  ) => unknown;
  onUninstallExtension: (extensionId: string) => unknown;
  onUpdatePlatformGovernance: (params: {
    extensionId: string;
    approvalStatus?: PlatformApprovalStatus;
    visibleInCatalog?: boolean;
    developerVerifiedOverride?: boolean;
    reviewNote?: string;
  }) => unknown;
}

type MarketplaceTab =
  | 'discover'
  | 'installed'
  | 'developer'
  | 'platform_admin';

function approvalStatusLabel(status: PlatformApprovalStatus): {
  label: string;
  textClass: string;
} {
  if (status === 'approved') {
    return { label: 'Platform Approved', textClass: 'text-emerald-700' };
  }
  if (status === 'pending_review') {
    return { label: 'Pending Review / Backend', textClass: 'text-amber-700' };
  }
  if (status === 'rejected') {
    return { label: 'Rejected', textClass: 'text-rose-700' };
  }
  return { label: 'Disabled Globally', textClass: 'text-rose-700' };
}

import { useI18n } from '../i18n';
export function MarketplacePage({
  companyId,
  companyName,
  currentUserRole,
  catalogExtensions,
  companyAuditLogs,
  platformAuditLogs,
  onInstallExtension,
  onToggleExtensionEnabled,
  onSaveExtensionConfig,
  onSaveExtensionPermissions,
  onUpgradeExtensionVersion,
  onUninstallExtension,
  onUpdatePlatformGovernance,
}: MarketplacePageProps) {
  const { t } = useI18n();
  const extAr: Record<string, { name: string; tagline: string }> = {
    ext_exec_deal_brief: { name: 'بريفينج الصفقة والمخاطر التنفيذي', tagline: 'قارن سكور الأولويات بقوة توقع التحويل ومخاطر الفقدان.' },
    ext_sla_guardian: { name: 'حارس الـSLA وإيقاع المتابعة', tagline: 'تابع فجوات التواصل مقابل الـSLA وابدأ متابعة استرداد بضغطة.' },
    ext_industry_b2b_saas: { name: 'حزمة فئات ومراحل صفقات B2B SaaS', tagline: 'قسّم صحة الـpipeline على فئات الميزانية: صغيرة ومتوسطة ومؤسسات.' },
    ext_automation_digest: { name: 'مراقب اختناقات الـpipeline والتحويل', tagline: 'شخّص نقاط التسريب بين المراحل واختناقات المتابعة في الفانل.' },
    ext_sheets_sync_companion: { name: 'رفيق مزامنة Google Sheets', tagline: 'اعرض تغطية مزامنة Google Sheets ومصدرها جوه النظرة العامة.' },
    ext_whatsapp_cloud: { name: 'محوّل WhatsApp Business Cloud', tagline: 'رسائل WhatsApp في الاتجاهين وتنبيهات قوالب متزامنة مع تاريخ العميل.' },
    ext_call_intelligence: { name: 'تحليل مكالمات المبيعات والتفريغ', tagline: 'حلّل مكالمات الاستكشاف المسجّلة: الاعتراضات والخطوات الجاية ونسب الكلام.' },
    ext_company_enrichment: { name: 'موصّل إثراء الشركات والعملاء', tagline: 'إثراء بيانات الشركات بعدد الموظفين والقطاع ومرحلة التمويل.' },
  };
  const catAr: Record<string, string> = {
    sales_intelligence: 'ذكاء المبيعات',
    productivity_tools: 'أدوات إنتاجية',
    industry_extensions: 'إضافات قطاعية',
    automation_packages: 'حزم أتمتة',
    crm_extensions: 'إضافات CRM',
    communication_integrations: 'تكاملات تواصل',
    custom_business_tools: 'أدوات أعمال مخصصة',
  };
  const isAr = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const extName = (mm: { id: string; name: string }) => (isAr ? (extAr[mm.id]?.name ?? mm.name) : mm.name);
  const extTag = (mm: { id: string; tagline: string }) => (isAr ? (extAr[mm.id]?.tagline ?? mm.tagline) : mm.tagline);
  const extCat = (c: string) => (isAr ? (catAr[c] ?? c) : ((EXTENSION_CATEGORY_LABELS as Record<string, string>)[c] ?? c));
  const isCompanyManager = canManageCompanyExtensions(currentUserRole);
  const isPlatformAdmin = canManagePlatformMarketplace(currentUserRole);

  const [activeTab, setActiveTab] = useState<MarketplaceTab>('discover');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<
    ExtensionCategory | 'all'
  >('all');
  const [runtimeFilter, setRuntimeFilter] = useState<
    'all' | 'controlled_internal_module' | 'external_adapter_manifest'
  >('all');
  const [collectionFilter, setCollectionFilter] = useState<
    'all' | 'featured' | 'recent' | 'installed'
  >('all');

  const [detailExtensionId, setDetailExtensionId] = useState<string | null>(
    null
  );
  const [installModalExtId, setInstallModalExtId] = useState<string | null>(
    null
  );
  const [consentPermissions, setConsentPermissions] = useState<
    Set<ExtensionPermission>
  >(() => new Set());
  const [installConfigDraft, setInstallConfigDraft] = useState<
    Record<string, string | number | boolean>
  >({});

  const [configModalExtId, setConfigModalExtId] = useState<string | null>(null);
  const [configDraft, setConfigDraft] = useState<
    Record<string, string | number | boolean>
  >({});

  const [permModalExtId, setPermModalExtId] = useState<string | null>(null);
  const [permDraft, setPermDraft] = useState<Set<ExtensionPermission>>(
    () => new Set()
  );

  const [uninstallConfirmId, setUninstallConfirmId] = useState<string | null>(
    null
  );
  const [modalError, setModalError] = useState<string | null>(null);
  const [platformReviewNotes, setPlatformReviewNotes] = useState<
    Record<string, string>
  >({});

  const installedExtensions = useMemo(
    () => catalogExtensions.filter((e) => e.installation !== null),
    [catalogExtensions]
  );

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalogExtensions.filter((item) => {
      if (categoryFilter !== 'all' && item.manifest.category !== categoryFilter) {
        return false;
      }
      if (
        runtimeFilter !== 'all' &&
        item.manifest.runtimeKind !== runtimeFilter
      ) {
        return false;
      }
      if (collectionFilter === 'featured' && !item.manifest.featured) {
        return false;
      }
      if (collectionFilter === 'recent' && !item.manifest.recentlyAdded) {
        return false;
      }
      if (collectionFilter === 'installed' && !item.installation) {
        return false;
      }
      if (!q) return true;
      return (
        item.manifest.name.toLowerCase().includes(q) ||
        item.manifest.tagline.toLowerCase().includes(q) ||
        item.manifest.developer.name.toLowerCase().includes(q) ||
        EXTENSION_CATEGORY_LABELS[item.manifest.category]
          .toLowerCase()
          .includes(q)
      );
    });
  }, [
    catalogExtensions,
    searchQuery,
    categoryFilter,
    runtimeFilter,
    collectionFilter,
  ]);

  const featuredExtensions = useMemo(
    () => catalogExtensions.filter((e) => e.manifest.featured),
    [catalogExtensions]
  );

  const detailEntry =
    catalogExtensions.find((e) => e.manifest.id === detailExtensionId) ?? null;
  const installModalEntry =
    catalogExtensions.find((e) => e.manifest.id === installModalExtId) ?? null;
  const configModalEntry =
    catalogExtensions.find((e) => e.manifest.id === configModalExtId) ?? null;
  const permModalEntry =
    catalogExtensions.find((e) => e.manifest.id === permModalExtId) ?? null;

  const openInstallModal = (entry: ResolvedCatalogExtension) => {
    setModalError(null);
    const initialPerms = new Set<ExtensionPermission>([
      ...entry.manifest.requiredPermissions,
      ...entry.manifest.optionalPermissions,
    ]);
    setConsentPermissions(initialPerms);
    setInstallConfigDraft(
      buildDefaultExtensionConfig(entry.manifest.configSchema)
    );
    setInstallModalExtId(entry.manifest.id);
  };

  const openConfigModal = (entry: ResolvedCatalogExtension) => {
    setModalError(null);
    setConfigDraft({
      ...buildDefaultExtensionConfig(entry.manifest.configSchema),
      ...(entry.installation?.config ?? {}),
    });
    setConfigModalExtId(entry.manifest.id);
  };

  const openPermModal = (entry: ResolvedCatalogExtension) => {
    setModalError(null);
    const effective = (entry.installation?.grantedPermissions ?? []).filter(
      (p) => !(entry.installation?.revokedPermissions ?? []).includes(p)
    );
    setPermDraft(new Set(effective));
    setPermModalExtId(entry.manifest.id);
  };

  const handleConfirmInstall = (e: FormEvent) => {
    e.preventDefault();
    if (!installModalEntry) return;
    setModalError(null);
    try {
      onInstallExtension({
        extensionId: installModalEntry.manifest.id,
        approvedPermissions: Array.from(consentPermissions),
        initialConfig: installConfigDraft,
      });
      setInstallModalExtId(null);
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Installation failed.'
      );
    }
  };

  const handleSaveConfig = (e: FormEvent) => {
    e.preventDefault();
    if (!configModalEntry) return;
    setModalError(null);
    try {
      onSaveExtensionConfig(configModalEntry.manifest.id, configDraft);
      setConfigModalExtId(null);
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Configuration validation failed.'
      );
    }
  };

  const handleSavePermissions = (e: FormEvent) => {
    e.preventDefault();
    if (!permModalEntry) return;
    setModalError(null);
    try {
      onSaveExtensionPermissions(
        permModalEntry.manifest.id,
        Array.from(permDraft)
      );
      setPermModalExtId(null);
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Unable to update permissions.'
      );
    }
  };

  const handleToggleEnabled = (entry: ResolvedCatalogExtension) => {
    if (!entry.installation) return;
    setModalError(null);
    try {
      onToggleExtensionEnabled(
        entry.manifest.id,
        !entry.installation.enabled
      );
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Unable to update status.'
      );
    }
  };

  const handleUpgrade = (entry: ResolvedCatalogExtension) => {
    setModalError(null);
    try {
      onUpgradeExtensionVersion(
        entry.manifest.id,
        entry.latestRelease.version
      );
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Update rejected.'
      );
    }
  };

  const handleConfirmUninstall = (extensionId: string) => {
    setModalError(null);
    try {
      onUninstallExtension(extensionId);
      setUninstallConfirmId(null);
      if (detailExtensionId === extensionId) {
        setDetailExtensionId(null);
      }
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Uninstall failed.'
      );
    }
  };

  // Strict RBAC guard: ensure tab cannot remain on platform_admin if role changes
  const effectiveTab: MarketplaceTab =
    activeTab === 'platform_admin' && !isPlatformAdmin ? 'discover' : activeTab;

  return (
    <div className="space-y-6">
      {/* Header + Workspace Scope */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm text-slate-600">
            {t('mp.subtitle')}{' '}
            <strong className="font-semibold text-slate-900">
              {companyName}
            </strong>
            .
          </p>
          <p className="text-xs text-slate-500">
            {t('mp.platformPrefix')}{SMART_SALES_PLATFORM_VERSION}{t('mp.sdkLabel')}{EXTENSION_SDK_VERSION}{t('mp.execMode')}
          </p>
        </div>

        {/* Sub-navigation */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
          <button
            type="button"
            onClick={() => setActiveTab('discover')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              effectiveTab === 'discover'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Store className="h-3.5 w-3.5" />
            {t('mp.tabDiscover')} ({catalogExtensions.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('installed')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              effectiveTab === 'installed'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Blocks className="h-3.5 w-3.5" />
            {t('mp.tabInstalled')} ({installedExtensions.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('developer')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              effectiveTab === 'developer'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            {t('mp.devSdk')}
          </button>

          {isPlatformAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('platform_admin')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                effectiveTab === 'platform_admin'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              Platform Governance
            </button>
          )}
        </div>
      </div>

      {/* Persistence & Sandbox Honesty Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-5 py-3 text-xs text-slate-600">
        <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-slate-900">
            {t('mp.persistTitle')}
          </strong>{' '}
          {t('mp.persistBody1')} ({companyId}) {t('mp.persistBody2')}
        </p>
      </div>

      {!isCompanyManager && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-5 py-3 text-xs text-amber-900">
          <Lock className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
          <p>
            You are viewing the Marketplace with a{' '}
            <strong className="font-semibold">Sales Representative</strong>{' '}
            role. Installing, configuring, toggling permissions, or uninstalling
            workspace extensions requires Sales Manager, Company Admin, or Super
            Admin permissions.
          </p>
        </div>
      )}

      {modalError && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{modalError}</span>
          </div>
          <button
            type="button"
            onClick={() => setModalError(null)}
            className="text-rose-700 hover:text-rose-900 font-medium whitespace-nowrap"
          >
            {t('mp.dismiss')}
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 1: DISCOVER MARKETPLACE                                         */}
      {/* =================================================================== */}
      {effectiveTab === 'discover' && (
        <div className="space-y-6">
          {/* Curated Featured Strip */}
          {!searchQuery &&
            categoryFilter === 'all' &&
            collectionFilter === 'all' &&
            runtimeFilter === 'all' && (
              <section
                aria-label={t('mp.featuredAria')}
                className="space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    {t('mp.featuredTitle')}
                  </h2>
                  <span className="text-xs text-slate-500">
                    {t('mp.featuredSub')}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {featuredExtensions.map((item) => {
                    const installed = item.installation !== null;
                    return (
                      <div
                        key={item.manifest.id}
                        className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                            <span>
                              {extCat(item.manifest.category)}
                            </span>
                            <span className="font-mono tabular-nums">
                              v{item.manifest.version}
                            </span>
                          </div>
                          <h3 className="font-display text-sm font-semibold text-slate-900">
                            {extName(item.manifest)}
                          </h3>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {extTag(item.manifest)}
                          </p>
                          <div className="flex items-center gap-1.5 pt-1 text-[11px] text-slate-500">
                            <span>{item.manifest.developer.name}</span>
                            {item.manifest.developer.verified && (
                              <BadgeCheck className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                          <button
                            type="button"
                            onClick={() =>
                              setDetailExtensionId(item.manifest.id)
                            }
                            className="text-xs font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
                          >
                            {t('mp.inspect')}
                          </button>

                          {installed ? (
                            <span className="text-xs font-semibold text-emerald-700 whitespace-nowrap">
                              {t('mp.installed')} ·{' '}
                              {item.installation?.enabled
                                ? t('mp.active')
                                : t('mp.disabled')}
                            </span>
                          ) : isCompanyManager ? (
                            <button
                              type="button"
                              disabled={
                                !item.compatibility.compatible ||
                                item.governance.approvalStatus !== 'approved'
                              }
                              onClick={() => openInstallModal(item)}
                              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-45 whitespace-nowrap"
                            >
                              {t('mp.install')}
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {t('mp.managerRequired')}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

          {/* Filter Toolbar */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col lg:flex-row lg:items-center gap-3">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('mp.searchPlaceholder')}
                aria-label={t('mp.searchAria')}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t('mp.filterCollection')}
                value={collectionFilter}
                onChange={(e) =>
                  setCollectionFilter(
                    e.target.value as
                      | 'all'
                      | 'featured'
                      | 'recent'
                      | 'installed'
                  )
                }
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
              >
                <option value="all">{t('mp.allCollections')}</option>
                <option value="featured">{t('mp.featuredOnly')}</option>
                <option value="recent">{t('mp.recentlyAdded')}</option>
                <option value="installed">Installed in Workspace</option>
              </select>

              <select
                aria-label={t('mp.filterCategory')}
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(
                    e.target.value as ExtensionCategory | 'all'
                  )
                }
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
              >
                <option value="all">{t('mp.allCategories')}</option>
                {Object.entries(EXTENSION_CATEGORY_LABELS).map(
                  ([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  )
                )}
              </select>

              <select
                aria-label={t('mp.filterRuntime')}
                value={runtimeFilter}
                onChange={(e) =>
                  setRuntimeFilter(
                    e.target.value as
                      | 'all'
                      | 'controlled_internal_module'
                      | 'external_adapter_manifest'
                  )
                }
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 focus:border-blue-500 focus:outline-none"
              >
                <option value="all">{t('mp.allRuntime')}</option>
                <option value="controlled_internal_module">
                  {t('mp.liveSdk')}
                </option>
                <option value="external_adapter_manifest">
                  {t('mp.requiresBackend')}
                </option>
              </select>
            </div>
          </div>

          {/* Catalog Grid */}
          {filteredCatalog.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
              {t('mp.noMatch')}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredCatalog.map((item) => {
                const { manifest, governance, compatibility, installation } =
                  item;
                const statusMeta = approvalStatusLabel(
                  governance.approvalStatus
                );
                const isExternalPending =
                  manifest.runtimeKind === 'external_adapter_manifest' &&
                  governance.approvalStatus !== 'approved';

                return (
                  <article
                    key={manifest.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-slate-500">
                          {extCat(manifest.category)} ·{' '}
                          {manifest.extensionPoints
                            .map((pt) => EXTENSION_POINT_LABELS[pt])
                            .join(', ')}
                        </span>
                        <span
                          className={`font-semibold ${statusMeta.textClass}`}
                        >
                          {statusMeta.label === 'Platform Approved' ? t('mp.platformApproved') : statusMeta.label}
                        </span>
                      </div>

                      <div>
                        <h3 className="font-display text-base font-semibold text-slate-900">
                          {extName(manifest)}
                        </h3>
                        <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                          {extTag(manifest)}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          {t('mp.developer')}{' '}
                          <strong className="font-medium text-slate-800">
                            {manifest.developer.name}
                          </strong>
                          {manifest.developer.verified && (
                            <BadgeCheck className="h-3.5 w-3.5 text-blue-600" />
                          )}
                        </span>
                        <span className="font-mono tabular-nums">
                          v{manifest.version}
                        </span>
                        <span>
                          {t('mp.minVersion')} 
                          {manifest.supportedPlatformRange.minVersion}
                        </span>
                      </div>

                      {manifest.backendDependency.requiresBackend && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900">
                          <strong className="font-semibold">
                            Backend Required:
                          </strong>{' '}
                          {manifest.backendDependency.summary}
                        </div>
                      )}

                      {!compatibility.compatible && (
                        <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-[11px] text-rose-900">
                          {compatibility.reason}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      <button
                        type="button"
                        onClick={() => setDetailExtensionId(manifest.id)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        {t('mp.viewDetails')}
                      </button>

                      <div className="flex items-center gap-2">
                        {installation ? (
                          <>
                            <span
                              className={`text-xs font-semibold ${
                                installation.enabled
                                  ? 'text-emerald-700'
                                  : 'text-slate-500'
                              }`}
                            >
                              {installation.enabled ? t('mp.active') : t('mp.disabled')} (v
                              {installation.installedVersion})
                            </span>
                            {isCompanyManager && (
                              <button
                                type="button"
                                onClick={() => setActiveTab('installed')}
                                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                Manage
                              </button>
                            )}
                          </>
                        ) : isExternalPending ? (
                          <span className="text-[11px] font-medium text-amber-700">
                            Blocked until backend provisioned
                          </span>
                        ) : isCompanyManager ? (
                          <button
                            type="button"
                            disabled={
                              !compatibility.compatible ||
                              governance.approvalStatus !== 'approved'
                            }
                            onClick={() => openInstallModal(item)}
                            className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-45 whitespace-nowrap"
                          >
                            {t('mp.installExtension')}
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {t('mp.viewOnlyRep')}
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: INSTALLED WORKSPACE EXTENSIONS & AUDIT LOGS                  */}
      {/* =================================================================== */}
      {effectiveTab === 'installed' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Installed Extensions ({installedExtensions.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Manage lifecycle status, validated config settings, updates,
                  and permission grants for {companyName}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('discover')}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
              >
                {t('mp.browseCatalog')}
              </button>
            </div>

            {installedExtensions.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-3">
                <p className="text-sm font-medium text-slate-900">
                  {t('mp.noInstalled')}
                </p>
                <p className="text-xs text-slate-500">
                  Visit the Discover tab to inspect and install extensions for
                  your Overview, Lead Drawer, and Analytics surfaces.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('discover')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                >
                  {t('mp.explore')}
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {installedExtensions.map((item) => {
                  const inst = item.installation!;
                  const isPlatformApproved =
                    item.governance.approvalStatus === 'approved';
                  const activePerms = inst.grantedPermissions.filter(
                    (p) => !inst.revokedPermissions.includes(p)
                  );

                  return (
                    <div key={item.manifest.id} className="p-5 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display text-sm font-semibold text-slate-900">
                              {extName(item.manifest)}
                            </h3>
                            <span className="font-mono text-xs text-slate-500 tabular-nums">
                              v{inst.installedVersion}
                            </span>
                            <span
                              className={`text-xs font-semibold ${
                                !isPlatformApproved
                                  ? 'text-rose-700'
                                  : inst.enabled
                                    ? 'text-emerald-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              ·{' '}
                              {!isPlatformApproved
                                ? `Blocked (${item.governance.approvalStatus})`
                                : inst.enabled
                                  ? 'Enabled'
                                  : t('mp.disabled')}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600">
                            {extTag(item.manifest)}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Installed by {inst.installedByName} on{' '}
                            {formatShortDate(inst.installedAt)} · Granted{' '}
                            {activePerms.length} permission(s)
                            {inst.revokedPermissions.length > 0
                              ? ` · Revoked: ${inst.revokedPermissions.join(', ')}`
                              : ''}
                          </p>
                        </div>

                        {isCompanyManager && (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggleEnabled(item)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              <Power className="h-3.5 w-3.5" />
                              {inst.enabled ? 'Disable' : 'Enable'}
                            </button>

                            {item.manifest.configSchema.length > 0 && (
                              <button
                                type="button"
                                onClick={() => openConfigModal(item)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <Settings2 className="h-3.5 w-3.5" />
                                {t('mp.configure')}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => openPermModal(item)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              {t('mp.permissions')}
                            </button>

                            {uninstallConfirmId === item.manifest.id ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleConfirmUninstall(item.manifest.id)
                                  }
                                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 whitespace-nowrap"
                                >
                                  {t('mp.confirmUninstall')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setUninstallConfirmId(null)}
                                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  setUninstallConfirmId(item.manifest.id)
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {t('mp.uninstall')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {inst.lastError && (
                        <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs text-rose-900">
                          Last Runtime Error ({inst.errorCount}x):{' '}
                          {inst.lastError}
                        </div>
                      )}

                      {item.updateAvailable && (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50/60 px-4 py-2.5 text-xs">
                          <div>
                            <p className="font-semibold text-slate-900">
                              Release v{item.latestRelease.version} available:{' '}
                              <span className="font-normal text-slate-600">
                                {item.latestRelease.releaseNotes}
                              </span>
                            </p>
                            {!item.updateCompatible && (
                              <p className="mt-0.5 text-rose-700 font-medium">
                                Incompatible with current platform:{' '}
                                {item.updateCompatibilityReason}
                              </p>
                            )}
                          </div>
                          {isCompanyManager && (
                            <button
                              type="button"
                              disabled={!item.updateCompatible}
                              onClick={() => handleUpgrade(item)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-45 whitespace-nowrap"
                            >
                              <ArrowUpCircle className="h-3.5 w-3.5" />
                              {item.updateCompatible
                                ? `Update to v${item.latestRelease.version}`
                                : 'Blocked (Incompatible)'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Company Marketplace Audit Trail */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Workspace Extension Audit Log ({companyAuditLogs.length})
              </h2>
              <p className="text-xs text-slate-500">
                Tenant-isolated record of installations, permission changes,
                config saves, updates, and errors
              </p>
            </div>
            {companyAuditLogs.length === 0 ? (
              <p className="px-5 py-8 text-center text-xs text-slate-500">
                {t('mp.noAudit')}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {companyAuditLogs.slice(0, 20).map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">
                        {entry.extensionName} ·{' '}
                        <span className="uppercase font-mono text-[11px] text-blue-700">
                          {entry.action}
                        </span>
                      </p>
                      <p className="mt-0.5 text-slate-600">{entry.details}</p>
                    </div>
                    <div className="text-right text-[11px] text-slate-500 shrink-0">
                      <p>
                        {entry.actorName} ({entry.actorRole})
                      </p>
                      <p className="font-mono tabular-nums">
                        {formatShortDate(entry.createdAt)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: DEVELOPER SDK & EXTENSION ARCHITECTURE                       */}
      {/* =================================================================== */}
      {effectiveTab === 'developer' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Platform Contract</p>
              <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
                v{SMART_SALES_PLATFORM_VERSION}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Extension SDK v{EXTENSION_SDK_VERSION}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Execution Boundary</p>
              <p className="mt-1.5 font-mono text-sm font-bold text-slate-900">
                {EXTENSION_SANDBOX_MODE}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Capability-scoped SDK + React ErrorBoundary isolation
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs text-slate-500">Active Extension Slots</p>
              <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
                3 Live / 4 Spec
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Overview, Lead Drawer, and Analytics live hosts
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              SDK Capability Guardrails &amp; Sandbox Boundary
            </h2>
            <ul className="space-y-2 text-xs text-slate-600 leading-relaxed list-disc pl-5">
              <li>
                <strong className="text-slate-900">
                  Zero Credential or Database Exposure:
                </strong>{' '}
                Extensions never receive Firestore <code>db</code> handles,
                Firebase Auth sessions, Google OAuth access tokens, or server
                secrets.
              </li>
              <li>
                <strong className="text-slate-900">
                  Strict Multi-Tenant &amp; RBAC Intersection:
                </strong>{' '}
                Even if an extension holds <code>leads:read</code>, a{' '}
                <code>sales_rep</code> user only passes leads assigned to or
                created by that rep inside the active <code>companyId</code>.
              </li>
              <li>
                <strong className="text-slate-900">
                  Honest Sandbox Limitation:
                </strong>{' '}
                Third-party arbitrary remote JS execution (isolated cross-origin
                iframes, Web Workers, or cloud webhooks) is NOT implemented in
                this frontend-only environment. Only vetted TypeScript extension
                bundles registered via <code>registerExtensionBundle()</code>{' '}
                execute locally, while external server adapters remain blocked
                until backend endpoints are provisioned.
              </li>
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Declared SDK Permission Registry
              </h2>
              <p className="text-xs text-slate-500">
                Least-privilege scopes enforced at runtime inside{' '}
                <code>createScopedExtensionSdkContext</code>
              </p>
            </div>
            <div className="divide-y divide-slate-100">
              {Object.values(PERMISSION_DESCRIPTORS).map((perm) => (
                <div
                  key={perm.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs"
                >
                  <div>
                    <p className="font-mono font-semibold text-slate-900">
                      {perm.id}{' '}
                      <span className="font-sans font-normal text-slate-500">
                        · {perm.label}
                      </span>
                    </p>
                    <p className="mt-0.5 text-slate-600">{perm.description}</p>
                  </div>
                  <span
                    className={`font-mono text-[11px] font-semibold uppercase ${
                      perm.riskTier === 'write'
                        ? 'text-amber-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {perm.riskTier}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: PLATFORM-LEVEL ADMINISTRATION (STRICTLY SUPER ADMIN ONLY)    */}
      {/* =================================================================== */}
      {effectiveTab === 'platform_admin' && isPlatformAdmin && (
        <div className="space-y-6">
          <div className="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50/70 px-5 py-3 text-xs text-slate-700">
            <ShieldAlert className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
            <p>
              <strong className="font-semibold text-slate-900">
                Platform-Wide Marketplace Governance (Super Admin Only):
              </strong>{' '}
              Changes here govern catalog visibility, global kill-switches, and
              developer verification across the platform. Ordinary Company
              Admins and Sales Managers never have access to this control plane.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Registered Marketplace Manifests ({catalogExtensions.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {catalogExtensions.map((item) => {
                const { manifest, governance } = item;
                const noteVal =
                  platformReviewNotes[manifest.id] ?? governance.reviewNote;
                const statusMeta = approvalStatusLabel(
                  governance.approvalStatus
                );

                return (
                  <div key={manifest.id} className="p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-sm font-semibold text-slate-900">
                            {extName(manifest)}
                          </h3>
                          <span className="font-mono text-[11px] text-slate-500">
                            {manifest.id}
                          </span>
                          <span
                            className={`text-xs font-semibold ${statusMeta.textClass}`}
                          >
                            · {statusMeta.label === 'Platform Approved' ? t('mp.platformApproved') : statusMeta.label}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500">
                          {t('mp.developer')} {manifest.developer.name} (
                          {manifest.developer.verified
                            ? 'Verified'
                            : 'Unverified'}
                          ) · Runtime: {manifest.runtimeKind}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdatePlatformGovernance({
                              extensionId: manifest.id,
                              approvalStatus: 'approved',
                              reviewNote: noteVal,
                            })
                          }
                          className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 whitespace-nowrap"
                        >
                          {t('mp.approve')}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdatePlatformGovernance({
                              extensionId: manifest.id,
                              approvalStatus: 'disabled',
                              reviewNote: noteVal,
                            })
                          }
                          className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                        >
                          {t('mp.disableGlobally')}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdatePlatformGovernance({
                              extensionId: manifest.id,
                              visibleInCatalog: !governance.visibleInCatalog,
                            })
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          {governance.visibleInCatalog
                            ? 'Hide from Catalog'
                            : 'Show in Catalog'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdatePlatformGovernance({
                              extensionId: manifest.id,
                              developerVerifiedOverride:
                                !manifest.developer.verified,
                            })
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          {manifest.developer.verified
                            ? 'Revoke Dev Verification'
                            : 'Verify Developer'}
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={noteVal}
                        onChange={(e) =>
                          setPlatformReviewNotes((prev) => ({
                            ...prev,
                            [manifest.id]: e.target.value,
                          }))
                        }
                        aria-label={`Platform review note for ${extName(manifest)}`}
                        placeholder="Platform governance review note..."
                        className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          onUpdatePlatformGovernance({
                            extensionId: manifest.id,
                            reviewNote: noteVal,
                          })
                        }
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        {t('mp.saveNote')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Platform Governance Audit Log ({platformAuditLogs.length})
              </h2>
            </div>
            {platformAuditLogs.length === 0 ? (
              <p className="px-5 py-8 text-center text-xs text-slate-500">
                {t('mp.noGov')}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {platformAuditLogs.slice(0, 20).map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs"
                  >
                    <div>
                      <p className="font-medium text-slate-900">
                        {entry.extensionName} ·{' '}
                        <span className="font-mono text-[11px] text-blue-700 uppercase">
                          {entry.action}
                        </span>
                      </p>
                      <p className="text-slate-600">{entry.details}</p>
                    </div>
                    <div className="text-right text-[11px] text-slate-500">
                      <p>{entry.actorName}</p>
                      <p className="font-mono tabular-nums">
                        {formatShortDate(entry.createdAt)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: EXTENSION DETAIL VIEW                                        */}
      {/* =================================================================== */}
      {detailEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Details for ${detailEntry.manifest.name}`}
          onClick={() => setDetailExtensionId(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
              <div>
                <p className="text-xs text-slate-500">
                  {EXTENSION_CATEGORY_LABELS[detailEntry.manifest.category]} · v
                  {detailEntry.manifest.version}
                </p>
                <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                  {detailEntry.manifest.name}
                </h2>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
                  <span>{detailEntry.manifest.developer.name}</span>
                  {detailEntry.manifest.developer.verified && (
                    <BadgeCheck className="h-3.5 w-3.5 text-blue-600" />
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{detailEntry.manifest.developer.supportEmail}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailExtensionId(null)}
                aria-label="Close extension details"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              <p className="text-sm text-slate-700 leading-relaxed">
                {detailEntry.manifest.description}
              </p>

              {/* Previews */}
              {detailEntry.manifest.previews.length > 0 && (
                <div className="space-y-2">
                  <h3 className="font-semibold text-slate-900">
                    {t('mp.surface')}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {detailEntry.manifest.previews.map((p) => (
                      <div
                        key={p.title}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1.5"
                      >
                        <p className="font-semibold text-slate-900">
                          {p.title}
                        </p>
                        <p className="text-slate-600">{p.caption}</p>
                        <p className="text-[11px] text-slate-500">
                          Slot: {EXTENSION_POINT_LABELS[p.surface]} ·{' '}
                          {p.highlights.join(' · ')}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Capabilities */}
              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900">Capabilities</h3>
                <ul className="list-disc pl-5 space-y-1 text-slate-600">
                  {detailEntry.manifest.capabilities.map((cap) => (
                    <li key={cap}>{cap}</li>
                  ))}
                </ul>
              </div>

              {/* Required & Optional Permissions */}
              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900">
                  {t('mp.requestedPerms')}
                </h3>
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {[
                    ...detailEntry.manifest.requiredPermissions.map((p) => ({
                      perm: p,
                      required: true,
                    })),
                    ...detailEntry.manifest.optionalPermissions.map((p) => ({
                      perm: p,
                      required: false,
                    })),
                  ].map(({ perm, required }) => {
                    const desc = PERMISSION_DESCRIPTORS[perm];
                    return (
                      <div
                        key={perm}
                        className="flex items-start justify-between gap-3 px-4 py-2.5"
                      >
                        <div>
                          <p className="font-mono font-semibold text-slate-900">
                            {perm}
                          </p>
                          <p className="text-slate-600">{desc.description}</p>
                        </div>
                        <span className="font-medium text-slate-500 whitespace-nowrap">
                          {required ? 'Required' : 'Optional'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Backend Dependency Disclosure if any */}
              {detailEntry.manifest.backendDependency.requiresBackend && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-1.5 text-amber-900">
                  <p className="font-semibold">
                    {t('mp.missingDeps')}
                  </p>
                  <p>{detailEntry.manifest.backendDependency.summary}</p>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {detailEntry.manifest.backendDependency.missingComponents.map(
                      (c) => (
                        <li key={c}>{c}</li>
                      )
                    )}
                  </ul>
                </div>
              )}

              {/* Version History */}
              <div className="space-y-2">
                <h3 className="font-semibold text-slate-900">
                  Release History &amp; Compatibility
                </h3>
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {detailEntry.manifest.versions.map((v) => (
                    <div
                      key={v.version}
                      className="flex items-start justify-between gap-3 px-4 py-2.5"
                    >
                      <div>
                        <p className="font-mono font-semibold text-slate-900">
                          v{v.version}{' '}
                          <span className="font-sans font-normal text-slate-500">
                            (Min Platform v{v.minPlatformVersion})
                          </span>
                        </p>
                        <p className="text-slate-600">{v.releaseNotes}</p>
                      </div>
                      <span className="font-mono text-slate-400 tabular-nums shrink-0">
                        {v.releasedAt}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-4">
              <a
                href={detailEntry.manifest.developer.website}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"
              >
                {t('mp.devDocs')}
                <ExternalLink className="h-3 w-3" />
              </a>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDetailExtensionId(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
                {!detailEntry.installation &&
                  isCompanyManager &&
                  detailEntry.governance.approvalStatus === 'approved' &&
                  detailEntry.compatibility.compatible && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = detailEntry;
                        setDetailExtensionId(null);
                        openInstallModal(target);
                      }}
                      className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      Review Permissions &amp; Install
                    </button>
                  )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: EXPLICIT PERMISSION CONSENT & INSTALL                        */}
      {/* =================================================================== */}
      {installModalEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Install ${installModalEntry.manifest.name}`}
          onClick={() => setInstallModalExtId(null)}
        >
          <form
            onSubmit={handleConfirmInstall}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Approve Permissions &amp; Install
                </h2>
                <p className="text-xs text-slate-500">
                  {installModalEntry.manifest.name} v
                  {installModalEntry.manifest.version} for {companyName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInstallModalExtId(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="space-y-2">
                <p className="font-semibold text-slate-900">
                  {t('mp.consent')}
                </p>
                <div className="space-y-2">
                  {[
                    ...installModalEntry.manifest.requiredPermissions.map(
                      (p) => ({ perm: p, required: true })
                    ),
                    ...installModalEntry.manifest.optionalPermissions.map(
                      (p) => ({ perm: p, required: false })
                    ),
                  ].map(({ perm, required }) => {
                    const desc = PERMISSION_DESCRIPTORS[perm];
                    const checked = consentPermissions.has(perm);
                    return (
                      <label
                        key={perm}
                        className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 cursor-pointer hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(consentPermissions);
                            if (e.target.checked) next.add(perm);
                            else next.delete(perm);
                            setConsentPermissions(next);
                          }}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-slate-900">
                              {perm}
                            </span>
                            <span className="text-[11px] font-medium text-slate-500">
                              {required ? 'Required' : 'Optional'}
                            </span>
                          </div>
                          <p className="mt-0.5 text-slate-600">
                            {desc.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {installModalEntry.manifest.configSchema.length > 0 && (
                <div className="space-y-3 border-t border-slate-100 pt-4">
                  <p className="font-semibold text-slate-900">
                    Initial Workspace Settings
                  </p>
                  {installModalEntry.manifest.configSchema.map((field) => (
                    <div key={field.key} className="space-y-1">
                      <label className="block font-medium text-slate-800">
                        {field.label}
                      </label>
                      {field.type === 'boolean' ? (
                        <label className="inline-flex items-center gap-2 text-slate-600">
                          <input
                            type="checkbox"
                            checked={Boolean(installConfigDraft[field.key])}
                            onChange={(e) =>
                              setInstallConfigDraft((prev) => ({
                                ...prev,
                                [field.key]: e.target.checked,
                              }))
                            }
                          />
                          <span>{field.description}</span>
                        </label>
                      ) : field.type === 'select' ? (
                        <select
                          value={String(installConfigDraft[field.key] ?? '')}
                          onChange={(e) =>
                            setInstallConfigDraft((prev) => ({
                              ...prev,
                              [field.key]: e.target.value,
                            }))
                          }
                          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900"
                        >
                          {(field.options ?? []).map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={field.type === 'number' ? 'number' : 'text'}
                          value={String(installConfigDraft[field.key] ?? '')}
                          onChange={(e) =>
                            setInstallConfigDraft((prev) => ({
                              ...prev,
                              [field.key]:
                                field.type === 'number'
                                  ? Number(e.target.value)
                                  : e.target.value,
                            }))
                          }
                          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <button
                type="button"
                onClick={() => setInstallModalExtId(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Approve &amp; Install
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: CONFIGURE EXTENSION SETTINGS                                 */}
      {/* =================================================================== */}
      {configModalEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setConfigModalExtId(null)}
        >
          <form
            onSubmit={handleSaveConfig}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Configure {configModalEntry.manifest.name}
              </h2>
              <button
                type="button"
                onClick={() => setConfigModalExtId(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              {configModalEntry.manifest.configSchema.map((field) => (
                <div key={field.key} className="space-y-1">
                  <label className="block font-medium text-slate-800">
                    {field.label}
                  </label>
                  <p className="text-[11px] text-slate-500">
                    {field.description}
                  </p>
                  {field.type === 'boolean' ? (
                    <label className="inline-flex items-center gap-2 pt-1 text-slate-700">
                      <input
                        type="checkbox"
                        checked={Boolean(configDraft[field.key])}
                        onChange={(e) =>
                          setConfigDraft((prev) => ({
                            ...prev,
                            [field.key]: e.target.checked,
                          }))
                        }
                      />
                      <span>Enabled</span>
                    </label>
                  ) : field.type === 'select' ? (
                    <select
                      value={String(configDraft[field.key] ?? '')}
                      onChange={(e) =>
                        setConfigDraft((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900"
                    >
                      {(field.options ?? []).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={field.type === 'number' ? 'number' : 'text'}
                      value={String(configDraft[field.key] ?? '')}
                      onChange={(e) =>
                        setConfigDraft((prev) => ({
                          ...prev,
                          [field.key]:
                            field.type === 'number'
                              ? Number(e.target.value)
                              : e.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900"
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <button
                type="button"
                onClick={() => setConfigModalExtId(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Save Configuration
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: MANAGE / REVOKE EXTENSION PERMISSIONS                        */}
      {/* =================================================================== */}
      {permModalEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPermModalExtId(null)}
        >
          <form
            onSubmit={handleSavePermissions}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Manage Permissions · {permModalEntry.manifest.name}
                </h2>
                <p className="text-xs text-slate-500">
                  Revoking a permission immediately blocks those SDK calls at
                  runtime.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPermModalExtId(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-6 space-y-2.5 text-xs">
              {[
                ...permModalEntry.manifest.requiredPermissions.map((p) => ({
                  perm: p,
                  required: true,
                })),
                ...permModalEntry.manifest.optionalPermissions.map((p) => ({
                  perm: p,
                  required: false,
                })),
              ].map(({ perm, required }) => {
                const desc = PERMISSION_DESCRIPTORS[perm];
                return (
                  <label
                    key={perm}
                    className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 cursor-pointer hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={permDraft.has(perm)}
                      onChange={(e) => {
                        const next = new Set(permDraft);
                        if (e.target.checked) next.add(perm);
                        else next.delete(perm);
                        setPermDraft(next);
                      }}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-slate-900">
                          {perm}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {required ? 'Required' : 'Optional'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-slate-600">
                        {desc.description}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <button
                type="button"
                onClick={() => setPermModalExtId(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Apply Permissions
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
