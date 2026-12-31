import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Database,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Link2Off,
  Play,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { FieldMappingStudio } from '../components/integrations/FieldMappingStudio';
import { EmptyState, ErrorBanner } from '../components/ui/DataState';
import { Modal } from '../components/ui/Modal';
import type { ProviderResourceSummary } from '../services/integrations/adapterInterface';
import {
  evaluateExternalPreviewWithLeadIntelligence,
  computeProvenanceBreakdown,
} from '../services/integrations/externalIntelligenceBridge';
import type { RunSynchronizationResult } from '../services/integrations/syncEngine';
import {
  ROLE_LABELS,
  canApproveBidirectionalSync,
  canManageIntegrations,
} from '../services/permissions';
import type { Lead, TeamMember, UserRole, WorkspaceSettings } from '../types/crm';
import { INTEGRATION_API_VERSION } from '../types/integrations';
import type {
  ExternalLeadProvenance,
  FieldMappingRule,
  IntegrationActivityLogEntry,
  IntegrationCategory,
  IntegrationConnectionState,
  IntegrationConnectionStatus,
  IntegrationHealthSummary,
  IntegrationProviderDefinition,
  IntegrationProviderId,
  IntegrationSyncSettings,
  SyncConflictPolicy,
  SyncOperationSummary,
} from '../types/integrations';
import { formatCurrency, formatRelativeTime, formatShortDate } from '../utils/formatters';

const ACT_TEXT_KEYS: Record<string, string> = {
  'No active sales action required': 'act.noAction',
  'Assign a sales representative': 'act.assignRep',
  'Follow up immediately': 'act.followUpNow',
  'Call lead for initial discovery': 'act.initialCall',
  'Schedule closing meeting or proposal review': 'act.scheduleClosing',
  'Log proposal check-in or stakeholder meeting': 'act.logProposal',
  'Send proposal update or advance closing terms': 'act.sendProposal',
  'Follow up to re-engage prospect': 'act.reengage',
  'Complete budget and qualification notes': 'act.completeBudget',
  'Prepare for scheduled follow-up': 'act.prepareFollowUp',
  'Create a follow-up for demo or proposal': 'act.createFollowUpDemo',
  'Create a follow-up task': 'act.createFollowUpTask',
};

interface IntegrationsPageProps {
  companyId: string;
  currentUserUid: string;
  currentUserRole: UserRole;
  currency: WorkspaceSettings['currency'];
  leads: Lead[];
  teamMembers: TeamMember[];
  definitions: IntegrationProviderDefinition[];
  connectionsMap: Record<IntegrationProviderId, IntegrationConnectionState>;
  syncHistory: SyncOperationSummary[];
  activityLogs: IntegrationActivityLogEntry[];
  provenanceMap: Map<string, ExternalLeadProvenance>;
  healthSummary: IntegrationHealthSummary;
  syncingProviderId: IntegrationProviderId | null;
  hasLiveGoogleToken: boolean;
  onConnectGoogleSheets: () => Promise<void>;
  onDisconnectProvider: (providerId: IntegrationProviderId) => void;
  onUpdateSettings: (
    providerId: IntegrationProviderId,
    settings: IntegrationSyncSettings,
    mappings?: FieldMappingRule[]
  ) => void;
  onUpdateMappings: (
    providerId: IntegrationProviderId,
    mappings: FieldMappingRule[]
  ) => void;
  onInspectResource: (
    providerId: IntegrationProviderId,
    overrideSettings?: IntegrationSyncSettings
  ) => Promise<ProviderResourceSummary>;
  onExecuteSync: (params: {
    providerId: IntegrationProviderId;
    mode: SyncOperationSummary['mode'];
    dryRun: boolean;
    onlyExternalIds?: string[];
  }) => Promise<RunSynchronizationResult>;
}

type IntegrationTab = 'center' | 'mapping' | 'history' | 'health';

function statusTextColor(status: IntegrationConnectionStatus): string {
  switch (status) {
    case 'Connected':
      return 'text-emerald-700';
    case 'Synchronizing':
      return 'text-blue-700';
    case 'Error':
      return 'text-rose-700';
    case 'Available':
      return 'text-slate-700';
    case 'Disconnected':
      return 'text-amber-700';
    default:
      return 'text-slate-500';
  }
}

import { useI18n } from '../i18n';
export function IntegrationsPage({
  companyId,
  currentUserUid,
  currentUserRole,
  currency,
  leads,
  teamMembers,
  definitions,
  connectionsMap,
  syncHistory,
  activityLogs,
  provenanceMap,
  healthSummary,
  syncingProviderId,
  hasLiveGoogleToken,
  onConnectGoogleSheets,
  onDisconnectProvider,
  onUpdateSettings,
  onUpdateMappings,
  onInspectResource,
  onExecuteSync,
}: IntegrationsPageProps) {
  const { t } = useI18n();
  const providerDescAr: Record<string, string> = {
    salesforce: 'محوّل CRM للمؤسسات، متجهّز لاستقبال العملاء والفرص، ومؤشرات SOQL التدريجية، وOAuth 2.0 عبر Connected App.',
    hubspot: 'محوّل متجهّز لواجهات HubSpot Contacts & Deals v3، وتوحيد مراحل دورة العميل، واستقبال Webhooks موقّعة.',
    zoho_crm: 'محوّل Zoho CRM v6 متعدد المناطق، متجهّز لمطابقة حقول وحدة Leads والمزامنة التدريجية بالتعديلات.',
    pipedrive: 'محوّل Pipedrive REST v1 متجهّز لمطابقة Deals وPersons ومراحل الـPipeline، مع أحداث Webhook.',
    microsoft_dynamics_365: 'محوّل Dataverse Web API v9.2 متجهّز لـDynamics 365 Sales عبر OAuth 2.0 من Microsoft Entra ID.',
    microsoft_excel_onedrive: 'محوّل Microsoft Graph v1.0 متجهّز لجداول Excel المحفوظة في OneDrive/SharePoint عبر OAuth من Entra ID.',
    slack: 'تكامل Slack لتنبيهات مساحة العمل وغرف الصفقات، متجهّز لتنبيهات المراحل وتصعيدات المديرين.',
    microsoft_teams: 'محوّل إشعارات قنوات Microsoft Teams، متجهّز لتصعيدات الـpipeline والتقارير التنفيذية الأسبوعية.',
    google_sheets: 'اربط جداول Google Workspace بصلاحية، واستعرض التابات واربط الأعمدة واستورد أو حدّث العملاء جوه Smart Sales.',
  };
  const providerDesc = (id: string, fallback: string) => (typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? (providerDescAr[id] ?? fallback) : fallback);
  const [activeTab, setActiveTab] = useState<IntegrationTab>('center');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | IntegrationCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | IntegrationConnectionStatus>('all');
  const [selectedProviderId, setSelectedProviderId] =
    useState<IntegrationProviderId>('google_sheets');
  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [inspectedResource, setInspectedResource] =
    useState<ProviderResourceSummary | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);

  // Sync Preview & Confirmation Gate State
  const [previewResult, setPreviewResult] = useState<RunSynchronizationResult | null>(null);
  const [confirmImportOpen, setConfirmImportOpen] = useState(false);
  const [pendingSyncMode, setPendingSyncMode] =
    useState<SyncOperationSummary['mode']>('initial_import');
  const [runningLiveSync, setRunningLiveSync] = useState(false);

  const allowManage = canManageIntegrations(currentUserRole);
  const allowBidirectional = canApproveBidirectionalSync(currentUserRole);

  const provenanceBreakdown = useMemo(
    () => computeProvenanceBreakdown(leads, provenanceMap),
    [leads, provenanceMap]
  );

  const filteredDefinitions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return definitions.filter((def) => {
      const conn = connectionsMap[def.id];
      if (categoryFilter !== 'all' && def.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && conn?.status !== statusFilter) return false;
      if (q) {
        const hay = `${def.name} ${def.vendor} ${providerDesc(def.id, def.description)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [definitions, connectionsMap, categoryFilter, statusFilter, searchQuery]);

  const activeDefinition =
    definitions.find((d) => d.id === selectedProviderId) ?? definitions[0];
  const activeConnection = connectionsMap[activeDefinition.id];

  const externalIntelligencePreview = useMemo(() => {
    if (!previewResult) return [];
    return evaluateExternalPreviewWithLeadIntelligence({
      companyId,
      normalizedLeads: previewResult.normalizedLeads,
      actorUid: currentUserUid,
      providerName: activeDefinition.name,
    });
  }, [previewResult, companyId, currentUserUid, activeDefinition.name]);

  const handleOpenConfig = (def: IntegrationProviderDefinition) => {
    setSelectedProviderId(def.id);
    const conn = connectionsMap[def.id];
    setSheetUrlInput(conn?.syncSettings.resourceId ?? '');
    setInspectedResource(null);
    setPreviewResult(null);
    setUiError(null);
    setConfigModalOpen(true);
  };

  const handleConnectGoogle = async () => {
    setUiError(null);
    setConnecting(true);
    try {
      await onConnectGoogleSheets();
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : 'Unable to connect Google Sheets.'
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleInspectSheetTabs = async () => {
    setUiError(null);
    setInspecting(true);
    try {
      const nextSettings: IntegrationSyncSettings = {
        ...activeConnection.syncSettings,
        resourceId: sheetUrlInput.trim(),
      };
      const summary = await onInspectResource(activeDefinition.id, nextSettings);
      setInspectedResource(summary);
    } catch (err) {
      setUiError(
        err instanceof Error
          ? err.message
          : 'Failed to inspect Google Spreadsheet.'
      );
    } finally {
      setInspecting(false);
    }
  };

  const handleRunPreview = async (
    mode: SyncOperationSummary['mode'] = 'initial_import',
    onlyExternalIds?: string[]
  ) => {
    setUiError(null);
    setPendingSyncMode(mode);
    try {
      const res = await onExecuteSync({
        providerId: activeDefinition.id,
        mode,
        dryRun: true,
        onlyExternalIds,
      });
      setPreviewResult(res);
      setConfirmImportOpen(true);
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : 'Unable to preview synchronization.'
      );
    }
  };

  const handleConfirmLiveImport = async () => {
    if (!previewResult) return;
    setUiError(null);
    setRunningLiveSync(true);
    try {
      await onExecuteSync({
        providerId: activeDefinition.id,
        mode: pendingSyncMode,
        dryRun: false,
      });
      setConfirmImportOpen(false);
      setPreviewResult(null);
      setConfigModalOpen(false);
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : 'Synchronization failed.'
      );
    } finally {
      setRunningLiveSync(false);
    }
  };

  const handleRetryFailedOp = async (op: SyncOperationSummary) => {
    if (op.failedExternalIds.length === 0) return;
    setSelectedProviderId(op.providerId);
    setUiError(null);
    setPendingSyncMode('retry_failed');
    try {
      const res = await onExecuteSync({
        providerId: op.providerId,
        mode: 'retry_failed',
        dryRun: true,
        onlyExternalIds: op.failedExternalIds,
      });
      setPreviewResult(res);
      setConfirmImportOpen(true);
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : 'Retry preparation failed.'
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header & Segmented Navigation */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">
            {t('ig.title')}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{t('ig.tenant')} {companyId}</span>
            <span aria-hidden="true">·</span>
            <span>{t('ig.apiContract')} {INTEGRATION_API_VERSION}</span>
            <span aria-hidden="true">·</span>
            <span>{t('ig.role')} {ROLE_LABELS[currentUserRole]}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {(
            [
              { id: 'center', label: t('ig.center') },
              { id: 'mapping', label: t('ig.mapping') },
              { id: 'history', label: t('ig.history') },
              { id: 'health', label: t('ig.health') },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {!allowManage && (
        <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
          <ShieldAlert className="h-4 w-4 text-slate-500 mt-0.5 shrink-0" />
          <span>
            Read-only integration visibility for {ROLE_LABELS[currentUserRole]}. Super Admin, Company Admin, or Sales Manager permissions are required to authorize external accounts, modify field mappings, or run imports.
          </span>
        </div>
      )}

      {uiError && (
        <ErrorBanner message={uiError} onRetry={() => setUiError(null)} />
      )}

      {/* Top Integration Health Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">{t('ig.connected')}</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {healthSummary.connectedCount}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {healthSummary.requiresConfigCount} {t('ig.awaitingBackend')}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">{t('ig.synced')}</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {provenanceBreakdown.externalSyncedLeadsCount}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {provenanceBreakdown.nativeLeadsCount} {t('ig.nativeLeads')}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">{t('ig.lastSync')}</p>
          <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
            {healthSummary.lastSuccessfulSyncAt
              ? formatShortDate(healthSummary.lastSuccessfulSyncAt)
              : t('ig.never')}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {healthSummary.lastSuccessfulSyncAt
              ? formatRelativeTime(healthSummary.lastSuccessfulSyncAt)
              : t('ig.noImports')}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">{t('ig.dupes')}</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {healthSummary.totalDuplicatesDetected} / {healthSummary.totalFailedOperations}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {healthSummary.totalConflictsDetected} {t('ig.conflictChecks')}
          </p>
        </div>
      </div>

      {/* TAB 1: CONNECTION CENTER */}
      {activeTab === 'center' && (
        <div className="space-y-5">
          {/* Search & Filters */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('ig.searchPlaceholder')}
                className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(e.target.value as 'all' | IntegrationCategory)
                }
                aria-label={t('ig.filterCat')}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-700"
              >
                <option value="all">{t('ig.allCategories')}</option>
                <option value="crm">{t('ig.crmPlatforms')}</option>
                <option value="business_app">{t('ig.bizApps')}</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(
                    e.target.value as 'all' | IntegrationConnectionStatus
                  )
                }
                aria-label={t('ig.filterStatus')}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-700"
              >
                <option value="all">{t('ig.allStatuses')}</option>
                <option value="Connected">{t('ig.connectedOpt')}</option>
                <option value="Available">{t('ig.available')}</option>
                <option value="Requires Configuration">{t('ig.requiresConfig')}</option>
                <option value="Disconnected">{t('ig.disconnectedOpt')}</option>
                <option value="Error">{t('ig.errorOpt')}</option>
              </select>
            </div>
          </div>

          {filteredDefinitions.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white">
              <EmptyState
                title="No matching integrations"
                description={t('ig.clearFilters')}
                actionLabel="Reset Filters"
                onAction={() => {
                  setSearchQuery('');
                  setCategoryFilter('all');
                  setStatusFilter('all');
                }}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredDefinitions.map((def) => {
                const conn = connectionsMap[def.id];
                const isGoogle = def.id === 'google_sheets';
                const isSyncing = syncingProviderId === def.id;

                return (
                  <article
                    key={def.id}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-[11px] text-slate-500">
                            {def.category === 'crm'
                              ? t('ig.crmPlatform')
                              : t('ig.bizApplication')}{' '}
                            · {def.vendor}
                          </p>
                          <h3 className="mt-0.5 font-display text-base font-semibold text-slate-900">
                            {def.name}
                          </h3>
                        </div>

                        <span
                          className={`text-xs font-semibold whitespace-nowrap shrink-0 ${statusTextColor(
                            conn.status
                          )}`}
                        >
                          {t(('ig.st.' + conn.status) as never)}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-600">
                        {providerDesc(def.id, def.description)}
                      </p>

                      <div className="border-t border-slate-100 pt-3 space-y-1.5 text-[11px] text-slate-500">
                        <div className="flex items-center justify-between gap-2">
                          <span>{t('ig.authFlow')}</span>
                          <span className="font-medium text-slate-700 text-right">
                            {def.isLiveInCurrentRuntime
                              ? 'Firebase Google OAuth'
                              : t('ig.backendOauthReq')}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span>{t('ig.lastSyncCol')}</span>
                          <span className="font-mono tabular-nums text-slate-700">
                            {conn.lastSuccessfulSyncAt
                              ? formatRelativeTime(conn.lastSuccessfulSyncAt)
                              : t('ig.never')}
                          </span>
                        </div>

                        {conn.connectedAccountLabel && (
                          <div className="flex items-center justify-between gap-2">
                            <span>Authorized Account</span>
                            <span className="truncate max-w-[170px] font-medium text-slate-700">
                              {conn.connectedAccountLabel}
                            </span>
                          </div>
                        )}
                      </div>

                      {conn.lastError && (
                        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
                          {conn.lastError}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                      {isGoogle ? (
                        <>
                          {!hasLiveGoogleToken ? (
                            <button
                              type="button"
                              disabled={!allowManage || connecting}
                              onClick={() => void handleConnectGoogle()}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                            >
                              <FileSpreadsheet className="h-3.5 w-3.5" />
                              {connecting ? 'Authorizing...' : t('ig.connectSheets')}
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={!allowManage || isSyncing}
                                onClick={() => handleOpenConfig(def)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5" />
                                Configure &amp; Sync
                              </button>
                              <button
                                type="button"
                                disabled={!allowManage || isSyncing}
                                onClick={() => onDisconnectProvider(def.id)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                <Link2Off className="h-3.5 w-3.5" />
                                {t('ig.disconnect')}
                              </button>
                            </>
                          )}

                          {conn.lastError && hasLiveGoogleToken && (
                            <button
                              type="button"
                              disabled={!allowManage || isSyncing}
                              onClick={() => {
                                setSelectedProviderId(def.id);
                                void handleRunPreview('manual_sync');
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              {t('ig.thRetry')}
                            </button>
                          )}
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleOpenConfig(def)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          <Server className="h-3.5 w-3.5" />
                          {t('ig.viewArch')}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: UNIVERSAL FIELD MAPPING */}
      {activeTab === 'mapping' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div>
              <p className="text-xs font-semibold text-slate-900">
                {t('ig.selectSchema')}
              </p>
              <p className="text-[11px] text-slate-500">
                Inspect or customize field normalization rules per provider.
              </p>
            </div>
            <select
              value={selectedProviderId}
              onChange={(e) =>
                setSelectedProviderId(e.target.value as IntegrationProviderId)
              }
              aria-label="Select provider for field mapping"
              className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-900"
            >
              {definitions
                .filter((d) => d.defaultExternalFields.length > 0)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.isLiveInCurrentRuntime ? 'Live Adapter' : 'Prepared Schema'})
                  </option>
                ))}
            </select>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <FieldMappingStudio
              key={activeDefinition.id}
              providerName={activeDefinition.name}
              mappings={activeConnection.fieldMappings}
              canEdit={allowManage}
              onSaveMappings={(next) =>
                onUpdateMappings(activeDefinition.id, next)
              }
            />
          </div>
        </div>
      )}

      {/* TAB 3: SYNC HISTORY & LOGS */}
      {activeTab === 'history' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                {t('ig.opsLog')}
              </h3>
              <p className="text-xs text-slate-500">
                Actual dry-run previews and committed synchronization executions for tenant {companyId}.
              </p>
            </div>

            {syncHistory.length === 0 ? (
              <EmptyState
                title="No synchronization history yet"
                description="{t('ig.connectSheets')} and run a Dry-Run Preview or Import to record real synchronization summaries here."
              />
            ) : (
                <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">{t('ig.thTime')}</th>
                      <th className="px-4 py-2.5 font-semibold">{t('ig.thProvider')}</th>
                      <th className="px-4 py-2.5 font-semibold">{t('ig.thMode')}</th>
                      <th className="px-4 py-2.5 font-semibold">{t('ig.thStatus')}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{t('ig.thImported')}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{t('ig.thUpdated')}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{t('ig.thDupes')}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{t('ig.thErrors')}</th>
                      <th className="px-4 py-2.5 font-semibold text-right">{t('ig.thRetry')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {syncHistory.map((op) => (
                      <tr key={op.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {formatShortDate(op.completedAt)}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{op.providerName}</p>
                          <p className="text-[11px] text-slate-500 truncate max-w-[200px]">
                            {op.resourceLabel}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                          {op.dryRun ? t('ig.dryRun') : op.mode.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              op.status === 'succeeded'
                                ? 'text-emerald-700'
                                : op.status === 'partial'
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {op.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                          {op.importedCount}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                          {op.updatedCount}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {op.skippedDuplicateCount}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                          {op.failedCount}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {op.failedExternalIds.length > 0 && allowManage ? (
                            <button
                              type="button"
                              onClick={() => void handleRetryFailedOp(op)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <RefreshCw className="h-3 w-3" />
                              {t('ig.thRetry')}
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
                  <div className="md:hidden divide-y divide-slate-100">
                    {syncHistory.map((op) => (
                      <div key={op.id} className="p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-semibold text-slate-900">{op.providerName}</p>
                          <span className={op.status === 'succeeded' ? 'text-[11px] font-semibold text-emerald-700' : op.status === 'partial' ? 'text-[11px] font-semibold text-amber-700' : 'text-[11px] font-semibold text-rose-700'}>{op.status}</span>
                        </div>
                        <p className="text-[11px] text-slate-500">{formatShortDate(op.completedAt)} · {op.resourceLabel}</p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                          <span>{t('ig.thImported')}: <span className="font-mono font-semibold">{op.importedCount}</span></span>
                          <span>{t('ig.thUpdated')}: <span className="font-mono font-semibold">{op.updatedCount}</span></span>
                          <span>{t('ig.thDupes')}: <span className="font-mono font-semibold">{op.skippedDuplicateCount}</span></span>
                          <span>{t('ig.thErrors')}: <span className="font-mono font-semibold text-rose-700">{op.failedCount}</span></span>
                        </div>
                      </div>
                    ))}
                  </div>
                  </>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Integration Security &amp; Activity Audit Trail
              </h3>
            </div>
            {activityLogs.length === 0 ? (
              <div className="px-5 py-6 text-xs text-slate-500">
                {t('ig.noEvents')}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {activityLogs.slice(0, 20).map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
                  >
                    <div>
                      <span className="font-medium text-slate-900">
                        {entry.message}
                      </span>
                      <p className="text-[11px] text-slate-500">
                        {entry.actorName} · {entry.eventType}
                      </p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {formatRelativeTime(entry.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: INTEGRATION HEALTH & DEVELOPER ARCHITECTURE */}
      {activeTab === 'health' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  {t('ig.provenance')}
                </h3>
                <p className="text-xs text-slate-500">
                  Native Smart Sales leads vs. records synchronized from external systems. No extra fields are injected into Firestore lead documents.
                </p>
              </div>
              <Database className="h-4 w-4 text-slate-400 shrink-0" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-100 pt-4 text-xs">
              <div>
                <p className="text-slate-500">Total Authorized Leads</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {provenanceBreakdown.totalLeads}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Native Smart Sales Leads</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {provenanceBreakdown.nativeLeadsCount}
                </p>
              </div>
              <div>
                <p className="text-slate-500">External Synced Leads</p>
                <p className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
                  {provenanceBreakdown.externalSyncedLeadsCount}
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  {t('ig.capMatrix')}
                </h3>
                <p className="text-xs text-slate-500">
                  {t('ig.capMatrixHint', { version: INTEGRATION_API_VERSION })}
                </p>
              </div>
              <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">{t('ig.thProvider')}</th>
                    <th className="px-4 py-2.5 font-semibold">{t('ig.thStatus')}</th>
                    <th className="px-4 py-2.5 font-semibold">{t('ig.thAuth')}</th>
                    <th className="px-4 py-2.5 font-semibold">{t('ig.thSyncModes')}</th>
                    <th className="px-4 py-2.5 font-semibold">{t('ig.thWebhooks')}</th>
                    <th className="px-4 py-2.5 font-semibold">{t('ig.thBackend')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {definitions.map((def) => {
                    const conn = connectionsMap[def.id];
                    return (
                      <tr key={def.id}>
                        <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                          {def.name}
                        </td>
                        <td
                          className={`px-4 py-3 font-semibold whitespace-nowrap ${statusTextColor(
                            conn.status
                          )}`}
                        >
                          {t(('ig.st.' + conn.status) as never)}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{def.authLabel}</td>
                        <td className="px-4 py-3 text-slate-600">
                          {def.capabilities.supportedSyncDirections.join(', ')}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {def.capabilities.supportsWebhooks
                            ? def.capabilities.webhookSignatureHeader || 'Signed'
                            : 'Polling only'}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {def.backendRequirements.requiresBackendOAuthProxy
                            ? `Backend OAuth Proxy (${def.backendRequirements.requiredEnvVars.join(', ')})`
                            : 'Live in browser (read-only OAuth)'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* CONFIGURATION & SYNC MODAL */}
      <Modal
        open={configModalOpen}
        onClose={() => setConfigModalOpen(false)}
        title={`Configure ${activeDefinition.name}`}
        subtitle={
          activeDefinition.isLiveInCurrentRuntime
            ? 'Configure authorized spreadsheet target, field mappings, and conflict safeguards.'
            : 'Enterprise adapter specification and required backend OAuth infrastructure.'
        }
        maxWidthClass="max-w-3xl"
      >
        {activeDefinition.isLiveInCurrentRuntime ? (
          <div className="space-y-5">
            {!hasLiveGoogleToken ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                <p className="text-xs font-semibold text-amber-900">
                  {t('ig.gwsSession')}
                </p>
                <p className="text-xs text-amber-800">
                  For security, OAuth tokens are stored strictly in volatile memory and cleared on sign-out or reload. Authorize Google Sheets read-only access to inspect tabs and import leads.
                </p>
                <button
                  type="button"
                  disabled={!allowManage || connecting}
                  onClick={() => void handleConnectGoogle()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {connecting ? 'Authorizing...' : 'Authorize Google Sheets'}
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="sheet-url-input"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      {activeDefinition.resourcePromptLabel}
                    </label>
                    <input
                      id="sheet-url-input"
                      type="text"
                      value={sheetUrlInput}
                      onChange={(e) => setSheetUrlInput(e.target.value)}
                      placeholder={activeDefinition.resourcePlaceholder}
                      className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="button"
                      disabled={!allowManage || inspecting || !sheetUrlInput.trim()}
                      onClick={() => void handleInspectSheetTabs()}
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {inspecting ? 'Fetching Tabs...' : 'Fetch Sheet Tabs'}
                    </button>
                  </div>
                </div>

                {(inspectedResource || activeConnection.syncSettings.sheetTabName) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                    <div>
                      <label
                        htmlFor="sheet-tab-select"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Sheet Tab ({inspectedResource?.resourceTitle || activeConnection.syncSettings.resourceLabel})
                      </label>
                      {inspectedResource ? (
                        <select
                          id="sheet-tab-select"
                          value={activeConnection.syncSettings.sheetTabName}
                          onChange={(e) =>
                            onUpdateSettings(activeDefinition.id, {
                              ...activeConnection.syncSettings,
                              sheetTabName: e.target.value,
                            })
                          }
                          className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                        >
                          {inspectedResource.tabs.map((tab) => (
                            <option key={tab.tabId} value={tab.title}>
                              {tab.title}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p className="text-xs font-medium text-slate-900 py-2">
                          {activeConnection.syncSettings.sheetTabName}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="conflict-policy-select"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        {t('ig.conflict')}
                      </label>
                      <select
                        id="conflict-policy-select"
                        value={activeConnection.syncSettings.conflictPolicy}
                        onChange={(e) =>
                          onUpdateSettings(activeDefinition.id, {
                            ...activeConnection.syncSettings,
                            conflictPolicy: e.target.value as SyncConflictPolicy,
                          })
                        }
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                      >
                        <option value="skip_if_newer_internal">
                          Never overwrite newer Smart Sales leads (Recommended)
                        </option>
                        <option value="flag_for_review">
                          Flag all matching existing leads for review
                        </option>
                        <option value="prefer_external_if_newer">
                          Update only if external timestamp is newer
                        </option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="default-assignee-select"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        {t('ig.defaultOwner')}
                      </label>
                      <select
                        id="default-assignee-select"
                        value={activeConnection.syncSettings.defaultAssigneeUid}
                        onChange={(e) =>
                          onUpdateSettings(activeDefinition.id, {
                            ...activeConnection.syncSettings,
                            defaultAssigneeUid: e.target.value,
                          })
                        }
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                      >
                        <option value="">Current User ({currentUserUid.slice(0, 6)}...)</option>
                        {teamMembers.map((m) => (
                          <option key={m.uid} value={m.uid}>
                            {m.fullName} ({ROLE_LABELS[m.role]})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-col justify-end">
                      <p className="text-[11px] text-slate-600">
                        Sync Direction: <span className="font-semibold text-slate-900">One-Way Import</span> (Bidirectional disabled for read-only safety)
                      </p>
                    </div>
                  </div>
                )}

                <FieldMappingStudio
                  key={`${activeDefinition.id}-${activeConnection.fieldMappings.length}`}
                  providerName={activeDefinition.name}
                  mappings={activeConnection.fieldMappings}
                  canEdit={allowManage}
                  onSaveMappings={(next) =>
                    onUpdateMappings(activeDefinition.id, next)
                  }
                />

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                  <span className="text-[11px] text-slate-500">
                    {t('ig.dryRun')}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={
                        !allowManage ||
                        syncingProviderId === activeDefinition.id ||
                        !activeConnection.syncSettings.resourceId
                      }
                      onClick={() => void handleRunPreview('initial_import')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Preview &amp; Import Leads
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-amber-900">
                <Server className="h-4 w-4 text-amber-600 shrink-0" />
                {t('ig.backendOauth')}
              </div>
              <p className="text-amber-800 leading-relaxed">
                {activeDefinition.backendRequirements.summary} Smart Sales will never expose client secrets or simulate a Connected state in frontend-only execution.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div>
                <p className="font-semibold text-slate-900">API &amp; Auth Specification</p>
                <p className="mt-1 text-slate-600">{activeDefinition.authLabel}</p>
                <p className="mt-1 font-mono text-[11px] text-slate-500">
                  {activeDefinition.capabilities.apiVersion}
                </p>
              </div>
              <div>
                <p className="font-semibold text-slate-900">Required Backend Environment Vars</p>
                <p className="mt-1 font-mono text-[11px] text-slate-700">
                  {activeDefinition.backendRequirements.requiredEnvVars.join(', ')}
                </p>
              </div>
              <div>
                <p className="font-semibold text-slate-900">Supported Sync Directions</p>
                <p className="mt-1 text-slate-600">
                  {activeDefinition.capabilities.supportedSyncDirections.join(' · ')}
                  {activeDefinition.capabilities.supportsBidirectional && !allowBidirectional
                    ? ' (Company Admin approval required for bidirectional)'
                    : ''}
                </p>
              </div>
              <div>
                <p className="font-semibold text-slate-900">Required OAuth Scopes</p>
                <p className="mt-1 font-mono text-[11px] text-slate-600">
                  {activeDefinition.requiredScopes.join(', ')}
                </p>
              </div>
            </div>

            {activeDefinition.backendRequirements.oauthAuthorizeEndpoint && (
              <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5">
                <span className="text-slate-600">Official OAuth Authorize Endpoint</span>
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-800">
                  {activeDefinition.backendRequirements.oauthAuthorizeEndpoint}
                  <ExternalLink className="h-3 w-3 text-slate-400" />
                </span>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* EXPLICIT CONFIRMATION MODAL BEFORE WRITING EXTERNAL RECORDS TO FIRESTORE */}
      <Modal
        open={confirmImportOpen && Boolean(previewResult)}
        onClose={() => {
          if (!runningLiveSync) setConfirmImportOpen(false);
        }}
        title="Review Synchronization Preview & Confirm Import"
        subtitle="Explicit approval is required before writing imported or updated leads into Cloud Firestore."
        maxWidthClass="max-w-3xl"
      >
        {previewResult && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
              <div>
                <p className="text-slate-500">Fetched</p>
                <p className="font-mono text-base font-semibold text-slate-900 tabular-nums">
                  {previewResult.summary.totalFetched}
                </p>
              </div>
              <div>
                <p className="text-slate-500">New Imports</p>
                <p className="font-mono text-base font-semibold text-emerald-700 tabular-nums">
                  {previewResult.summary.importedCount}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Updates</p>
                <p className="font-mono text-base font-semibold text-blue-700 tabular-nums">
                  {previewResult.summary.updatedCount}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Skipped / Conflicts</p>
                <p className="font-mono text-base font-semibold text-amber-700 tabular-nums">
                  {previewResult.summary.skippedDuplicateCount}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Validation Errors</p>
                <p className="font-mono text-base font-semibold text-rose-700 tabular-nums">
                  {previewResult.summary.failedCount}
                </p>
              </div>
            </div>

            {previewResult.summary.conflicts.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1 text-xs">
                <p className="font-semibold text-amber-900 flex items-center gap-1.5">
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  Conflict &amp; Duplicate Protection Summary
                </p>
                <ul className="list-disc pl-5 text-amber-800 space-y-0.5 max-h-28 overflow-y-auto">
                  {previewResult.summary.conflicts.slice(0, 6).map((c) => (
                    <li key={c.externalId}>
                      {c.leadName} ({c.email}) — {c.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {previewResult.summary.errors.length > 0 && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 space-y-1 text-xs">
                <p className="font-semibold text-rose-900 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Validation Errors (rows skipped safely)
                </p>
                <ul className="list-disc pl-5 text-rose-800 space-y-0.5 max-h-24 overflow-y-auto">
                  {previewResult.summary.errors.slice(0, 5).map((e) => (
                    <li key={e.externalId}>
                      {e.leadName}: {e.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {externalIntelligencePreview.length > 0 && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-blue-600" />
                    {t('ig.preview')}
                  </span>
                  <span className="text-slate-500">
                    {t('ig.showingFirst', { n: Math.min(6, externalIntelligencePreview.length) })}
                  </span>
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-medium">{t('ig.thLead')}</th>
                        <th className="px-3 py-2 font-medium">{t('ig.thStage')}</th>
                        <th className="px-3 py-2 font-medium text-right">{t('ig.thBudget')}</th>
                        <th className="px-3 py-2 font-medium text-right">{t('ig.thScore')}</th>
                        <th className="px-3 py-2 font-medium">{t('ig.thNext')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {externalIntelligencePreview.slice(0, 6).map((row) => (
                        <tr key={row.externalId}>
                          <td className="px-3 py-2">
                            <p className="font-medium text-slate-900">{row.fullName}</p>
                            <p className="text-[11px] text-slate-500">{row.email}</p>
                          </td>
                          <td className="px-3 py-2 text-slate-700">{row.status}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800">
                            {formatCurrency(row.budget, currency)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                            {row.intelligence.score} · {row.intelligence.temperatureI18nKey ? t(row.intelligence.temperatureI18nKey as never) : row.intelligence.temperature}
                          </td>
                          <td className="px-3 py-2 text-slate-700">
                            {ACT_TEXT_KEYS[row.intelligence.nextBestAction.action]
                              ? t(ACT_TEXT_KEYS[row.intelligence.nextBestAction.action] as never)
                              : row.intelligence.nextBestAction.i18nKey
                                ? t(row.intelligence.nextBestAction.i18nKey as never, row.intelligence.nextBestAction.i18nParams)
                                : row.intelligence.nextBestAction.action}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                  <div className="md:hidden divide-y divide-slate-100">
                    {externalIntelligencePreview.slice(0, 6).map((row) => (
                      <div key={row.externalId} className="p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-semibold text-slate-900">{row.fullName}</p>
                          <p className="font-mono text-xs font-semibold text-slate-900">{formatCurrency(row.budget, currency)}</p>
                        </div>
                        <p className="text-[11px] text-slate-500">{row.email} · {row.status}</p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                          <span>{t('ig.thScore')}: <span className="font-mono font-semibold">{row.intelligence.score}</span></span>
                          <span>{t('ig.thNext')}: <span className="font-semibold">{ACT_TEXT_KEYS[row.intelligence.nextBestAction.action] ? t(ACT_TEXT_KEYS[row.intelligence.nextBestAction.action] as never) : row.intelligence.nextBestAction.i18nKey ? t(row.intelligence.nextBestAction.i18nKey as never, row.intelligence.nextBestAction.i18nParams) : row.intelligence.nextBestAction.action}</span></span>
                        </div>
                      </div>
                    ))}
                  </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={runningLiveSync}
                onClick={() => setConfirmImportOpen(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  runningLiveSync ||
                  (previewResult.summary.importedCount === 0 &&
                    previewResult.summary.updatedCount === 0)
                }
                onClick={() => void handleConfirmLiveImport()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {runningLiveSync
                  ? 'Importing...'
                  : `Approve & Sync ${previewResult.summary.importedCount + previewResult.summary.updatedCount} Lead(s)`}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
