import {
  Bell,
  Check,
  Globe,
  Link2Off,
  Mail,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { CompanyDelegationManager } from '../components/platform/CompanyDelegationManager';
import {
  createGmailOAuthAuthorizeUrl,
  disconnectGmailIntegration,
  fetchEnterpriseSettings,
  fetchGmailIntegrationStatus,
  updateEnterpriseSettings,
} from '../services/enterpriseApi';
import {
  FIRESTORE_COLLECTIONS,
  getFirebaseIntegrationStatus,
} from '../services/firebaseConfig';
import { canManageSettings } from '../services/permissions';
import type { UserRole, WorkspaceSettings } from '../types/crm';
import type {
  AlertPreferences,
  GmailIntegrationStatus,
} from '../types/enterprise';

export type SettingsTabId =
  | 'workspace'
  | 'gmail'
  | 'automations'
  | 'integrations'
  | 'marketplace'
  | 'agents';

interface SettingsPageProps {
  companyId: string;
  settings: WorkspaceSettings;
  currentUserRole: UserRole;
  initialTab?: SettingsTabId;
  onSaveSettings: (updates: Partial<WorkspaceSettings>) => Promise<void>;
  onNotify?: (msg: string) => void;
  automationsSlot?: ReactNode;
  integrationsSlot?: ReactNode;
  marketplaceSlot?: ReactNode;
  agentsSlot?: ReactNode;
}

const COMMON_TIMEZONES = [
  'Africa/Cairo',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
];

export function SettingsPage({
  companyId,
  settings,
  currentUserRole,
  initialTab = 'workspace',
  onSaveSettings,
  onNotify,
  automationsSlot,
  integrationsSlot,
  marketplaceSlot,
  agentsSlot,
}: SettingsPageProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [formState, setFormState] = useState<WorkspaceSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const isManagerOrAdmin =
    currentUserRole === 'company_admin' || currentUserRole === 'sales_manager';
  const allowEdit = canManageSettings(currentUserRole);
  const firebaseReadiness = getFirebaseIntegrationStatus();

  // Enterprise timezone & smart alerts settings
  const [timezone, setTimezone] = useState('Africa/Cairo');
  const [alertPrefs, setAlertPrefs] = useState<AlertPreferences>({
    overdueFollowUps: true,
    uncontactedHighPriority: true,
    performanceDecline: true,
    upcomingMeetings: true,
    pipelineRisk: true,
    inAppBanner: true,
  });
  const [savingEnterprise, setSavingEnterprise] = useState(false);

  // Gmail OAuth 2.0 integration state
  const [gmailStatus, setGmailStatus] = useState<GmailIntegrationStatus | null>(null);
  const [gmailLoading, setGmailLoading] = useState(false);
  const [gmailError, setGmailError] = useState<string | null>(null);

  useEffect(() => {
    setFormState(settings);
  }, [settings]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const loadEnterpriseAndGmail = useCallback(async () => {
    if (!isManagerOrAdmin) return;
    setGmailLoading(true);
    try {
      const [cfg, gmail] = await Promise.all([
        fetchEnterpriseSettings().catch(() => null),
        fetchGmailIntegrationStatus().catch(() => null),
      ]);
      if (cfg) {
        setTimezone(cfg.timezone);
        setAlertPrefs(cfg.alertPreferences);
      }
      if (gmail) {
        setGmailStatus(gmail);
      }
    } finally {
      setGmailLoading(false);
    }
  }, [isManagerOrAdmin]);

  useEffect(() => {
    void loadEnterpriseAndGmail();
  }, [loadEnterpriseAndGmail]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; error?: string } | undefined;
      if (data?.type === 'GMAIL_OAUTH_SUCCESS') {
        setGmailError(null);
        onNotify?.('Gmail sender connected and refresh token encrypted.');
        void loadEnterpriseAndGmail();
      } else if (data?.type === 'GMAIL_OAUTH_ERROR') {
        setGmailError(data.error || 'Gmail OAuth authorization failed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadEnterpriseAndGmail, onNotify]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!allowEdit) return;
    setSaving(true);
    try {
      await onSaveSettings({
        workspaceName: formState.workspaceName,
        companyDomain: formState.companyDomain,
        currency: formState.currency,
        fiscalYearStart: formState.fiscalYearStart,
        defaultPipelineView: formState.defaultPipelineView,
        leadAssignmentMode: formState.leadAssignmentMode,
        digestNotifications: formState.digestNotifications,
        dealAlerts: formState.dealAlerts,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEnterpriseConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!allowEdit) return;
    setSavingEnterprise(true);
    try {
      const updated = await updateEnterpriseSettings({
        timezone,
        alertPreferences: alertPrefs,
      });
      setTimezone(updated.timezone);
      setAlertPrefs(updated.alertPreferences);
      onNotify?.(`Saved timezone (${updated.timezone}) & Smart Alert preferences.`);
    } catch (err) {
      setGmailError(
        err instanceof Error ? err.message : 'Unable to save timezone preferences.'
      );
    } finally {
      setSavingEnterprise(false);
    }
  };

  const handleConnectGmail = async () => {
    setGmailError(null);
    try {
      const res = await createGmailOAuthAuthorizeUrl();
      window.open(
        res.url,
        'smartsales_gmail_oauth',
        'width=540,height=680,noopener=false'
      );
    } catch (err) {
      setGmailError(
        err instanceof Error
          ? err.message
          : 'Unable to initiate Gmail OAuth 2.0 flow.'
      );
    }
  };

  const handleDisconnectGmail = async () => {
    setGmailError(null);
    try {
      await disconnectGmailIntegration();
      onNotify?.('Gmail integration disconnected.');
      await loadEnterpriseAndGmail();
    } catch (err) {
      setGmailError(
        err instanceof Error ? err.message : 'Failed to disconnect Gmail.'
      );
    }
  };

  const tabs: Array<{ id: SettingsTabId; label: string; visible: boolean }> = [
    { id: 'workspace', label: 'Workspace & Alerts', visible: true },
    { id: 'gmail', label: 'Gmail Integration', visible: isManagerOrAdmin },
    { id: 'automations', label: 'Automations', visible: Boolean(automationsSlot) },
    { id: 'integrations', label: 'CRM Integrations', visible: Boolean(integrationsSlot) },
    { id: 'marketplace', label: 'Marketplace', visible: Boolean(marketplaceSlot) },
    { id: 'agents', label: 'AI Governance Log', visible: isManagerOrAdmin && Boolean(agentsSlot) },
  ];

  const integrations = [
    {
      name: 'Firebase Authentication',
      purpose: 'Email/Password & Google Sign-In, session persistence, email verification',
      status: firebaseReadiness.firebaseAuthConfigured
        ? `Connected (${firebaseReadiness.configSource})`
        : 'Not Configured',
      detail: `Project: ${firebaseReadiness.projectId ?? 'None'}`,
    },
    {
      name: 'Cloud Firestore',
      purpose: `Collections: ${Object.values(FIRESTORE_COLLECTIONS).join(', ')}`,
      status: firebaseReadiness.firestoreConfigured ? 'Connected' : 'Not Configured',
      detail: `Database: ${firebaseReadiness.databaseId ?? '(default)'} · Tenant: ${companyId}`,
    },
    {
      name: 'Gmail OAuth 2.0 Calendar Invites',
      purpose: 'Server-side RFC 5545 .ics calendar delivery via company sender',
      status: gmailStatus?.connected
        ? `Connected (${gmailStatus.connectedEmail})`
        : gmailStatus?.oauthConfigured
          ? 'Ready to Connect'
          : 'Server OAuth Keys Pending',
      detail: gmailStatus?.redirectUri || '/api/integrations/gmail/oauth/callback',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Unified Settings Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1.5 w-fit">
        {tabs
          .filter((t) => t.visible)
          .map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
      </div>

      {activeTab === 'workspace' && (
        <div className="space-y-6 max-w-4xl">
          <form
            onSubmit={handleSubmit}
            className="rounded-xl border border-slate-200 bg-white overflow-hidden"
          >
            <div className="border-b border-slate-200 px-6 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Company Workspace Preferences
              </h2>
              <p className="text-xs text-slate-500">
                {allowEdit
                  ? 'Stored in Cloud Firestore under your isolated company settings document.'
                  : 'Read-only view. Company Admin permission is required to update workspace settings.'}
              </p>
            </div>

            <div className="p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div>
                  <label htmlFor="ws-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Workspace Name
                  </label>
                  <input
                    id="ws-name"
                    type="text"
                    disabled={!allowEdit}
                    value={formState.workspaceName}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, workspaceName: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="ws-domain" className="block text-xs font-medium text-slate-700 mb-1">
                    Company Domain
                  </label>
                  <input
                    id="ws-domain"
                    type="text"
                    disabled={!allowEdit}
                    value={formState.companyDomain}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, companyDomain: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                <div>
                  <label htmlFor="ws-currency" className="block text-xs font-medium text-slate-700 mb-1">
                    Display Currency
                  </label>
                  <select
                    id="ws-currency"
                    disabled={!allowEdit}
                    value={formState.currency}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        currency: e.target.value as WorkspaceSettings['currency'],
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="USD">USD ($)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="GBP">GBP (£)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="ws-fiscal" className="block text-xs font-medium text-slate-700 mb-1">
                    Fiscal Year Start
                  </label>
                  <select
                    id="ws-fiscal"
                    disabled={!allowEdit}
                    value={formState.fiscalYearStart}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, fiscalYearStart: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="January">January</option>
                    <option value="April">April</option>
                    <option value="July">July</option>
                    <option value="October">October</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="ws-assign" className="block text-xs font-medium text-slate-700 mb-1">
                    Lead Routing Mode
                  </label>
                  <select
                    id="ws-assign"
                    disabled={!allowEdit}
                    value={formState.leadAssignmentMode}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        leadAssignmentMode: e.target.value as WorkspaceSettings['leadAssignmentMode'],
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="Round Robin">Round Robin</option>
                    <option value="Territory">Territory</option>
                    <option value="Manual">Manual</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <span className="font-mono text-[11px] text-slate-500">
                Company ID: {companyId}
              </span>
              <div className="flex items-center gap-3">
                {savedNotice && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <Check className="h-3.5 w-3.5" />
                    Saved to Firestore
                  </span>
                )}
                {allowEdit && (
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? 'Saving...' : 'Save Preferences'}
                  </button>
                )}
              </div>
            </div>
          </form>

          {isManagerOrAdmin && (
            <form
              onSubmit={handleSaveEnterpriseConfig}
              className="rounded-xl border border-slate-200 bg-white overflow-hidden"
            >
              <div className="border-b border-slate-200 px-6 py-4">
                <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900">
                  <Globe className="h-4 w-4 text-blue-600" />
                  Timezone &amp; Smart Alert Rules
                </h2>
                <p className="text-xs text-slate-500">
                  Controls Meeting Coordinator schedule windows (default Africa/Cairo) and real CRM trigger alerts.
                </p>
              </div>

              <div className="p-6 space-y-5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Company Default Timezone (IANA)
                  </label>
                  <select
                    disabled={!allowEdit}
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                  >
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-3 border-t border-slate-100 pt-4">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Bell className="h-3.5 w-3.5 text-blue-600" />
                    Smart Alert Triggers
                  </p>
                  {(
                    [
                      ['overdueFollowUps', 'Overdue Follow-up Tasks'],
                      ['uncontactedHighPriority', 'Uncontacted High-Priority Leads'],
                      ['upcomingMeetings', 'Upcoming Meetings (Next 24h)'],
                      ['pipelineRisk', 'Stalled Pipeline Bottleneck Risk'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center justify-between gap-4 text-xs text-slate-700 cursor-pointer"
                    >
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        disabled={!allowEdit}
                        checked={alertPrefs[key]}
                        onChange={(e) =>
                          setAlertPrefs((p) => ({ ...p, [key]: e.target.checked }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-blue-600"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {allowEdit && (
                <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-6 py-3.5">
                  <button
                    type="submit"
                    disabled={savingEnterprise}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingEnterprise ? 'Saving...' : 'Save Timezone & Alerts'}
                  </button>
                </div>
              )}
            </form>
          )}

          {currentUserRole === 'company_admin' && (
            <CompanyDelegationManager companyId={companyId} />
          )}

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-6 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Backend &amp; Infrastructure Status
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {integrations.map((item) => (
                <div
                  key={item.name}
                  className="flex flex-wrap items-start justify-between gap-4 px-6 py-4"
                >
                  <div className="space-y-1 max-w-xl">
                    <p className="text-sm font-semibold text-slate-900">{item.name}</p>
                    <p className="text-xs text-slate-600">{item.purpose}</p>
                    <p className="font-mono text-[11px] text-slate-400">{item.detail}</p>
                  </div>
                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      item.status.startsWith('Connected')
                        ? 'text-emerald-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {item.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'gmail' && isManagerOrAdmin && (
        <div className="max-w-3xl space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900">
                  <Mail className="h-4 w-4 text-blue-600" />
                  Company Gmail OAuth 2.0 Integration
                </h2>
                <p className="text-xs text-slate-500">
                  Sends RFC 5545 .ics calendar invitations and updates from your verified company Gmail sender.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadEnterpriseAndGmail()}
                disabled={gmailLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${gmailLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              {gmailError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-rose-800">
                  {gmailError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                <div>
                  <p className="text-slate-500">Connection Status</p>
                  <p className="mt-1 font-semibold text-slate-900">
                    {gmailStatus?.connected
                      ? `Connected · ${gmailStatus.connectedEmail}`
                      : gmailStatus?.status === 'reconnect_required'
                        ? 'Reconnect Required (Token Revoked)'
                        : gmailStatus?.oauthConfigured
                          ? 'Disconnected'
                          : 'OAuth Client Env Vars Not Configured'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Encrypted Token Storage</p>
                  <p className="mt-1 flex items-center gap-1 font-semibold text-slate-900">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    AES-256-GCM (Server-Only Admin SDK)
                  </p>
                </div>
              </div>

              {gmailStatus && !gmailStatus.oauthConfigured && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-1.5 text-amber-900">
                  <p className="font-semibold">
                    Server Gmail OAuth Configuration Pending
                  </p>
                  <p>
                    Missing environment variables:{' '}
                    <span className="font-mono">
                      {gmailStatus.missingEnvVars.join(', ')}
                    </span>
                  </p>
                  <p>
                    Authorized Redirect URI:{' '}
                    <span className="font-mono break-all">
                      {gmailStatus.redirectUri}
                    </span>
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => void handleConnectGmail()}
                  disabled={!gmailStatus?.oauthConfigured}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Mail className="h-3.5 w-3.5" />
                  {gmailStatus?.connected ? 'Reconnect Gmail Sender' : 'Connect Gmail Account'}
                </button>
                {gmailStatus?.connected && (
                  <button
                    type="button"
                    onClick={() => void handleDisconnectGmail()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-4 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
                  >
                    <Link2Off className="h-3.5 w-3.5" />
                    Disconnect Sender
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'automations' && automationsSlot}
      {activeTab === 'integrations' && integrationsSlot}
      {activeTab === 'marketplace' && marketplaceSlot}
      {activeTab === 'agents' && isManagerOrAdmin && agentsSlot}
    </div>
  );
}
