import { Check, Save } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { CompanyDelegationManager } from '../components/platform/CompanyDelegationManager';
import {
  FIRESTORE_COLLECTIONS,
  getFirebaseIntegrationStatus,
} from '../services/firebaseConfig';
import { canManageSettings } from '../services/permissions';
import { UserRole, WorkspaceSettings } from '../types/crm';

interface SettingsPageProps {
  companyId: string;
  settings: WorkspaceSettings;
  currentUserRole: UserRole;
  onSaveSettings: (updates: Partial<WorkspaceSettings>) => Promise<void>;
}

export function SettingsPage({
  companyId,
  settings,
  currentUserRole,
  onSaveSettings,
}: SettingsPageProps) {
  const [formState, setFormState] = useState<WorkspaceSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setFormState(settings);
  }, [settings]);

  const allowEdit = canManageSettings(currentUserRole);
  const firebaseReadiness = getFirebaseIntegrationStatus();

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
      name: 'AI Assistant Provider',
      purpose: 'Server-side generative AI drafting and automated call summarization',
      status: 'Not Connected Yet',
      detail: 'Template preview active in AI Assistant view',
    },
    {
      name: 'WhatsApp & Email Automation',
      purpose: 'Automated outbound sequences and messaging webhooks',
      status: 'Not Connected Yet',
      detail: 'Manual interaction logging active in Leads and Follow-ups',
    },
  ];

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Workspace Configuration Form */}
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

          <div className="space-y-3 border-t border-slate-100 pt-4">
            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900">Daily Follow-up Digest</p>
                <p className="text-xs text-slate-500">
                  Preference flag for morning reminder summaries
                </p>
              </div>
              <input
                type="checkbox"
                disabled={!allowEdit}
                checked={formState.digestNotifications}
                onChange={(e) =>
                  setFormState((s) => ({ ...s, digestNotifications: e.target.checked }))
                }
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
            </label>

            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900">Stage Movement Alerts</p>
                <p className="text-xs text-slate-500">
                  Highlight high-value deals entering Negotiation or Won
                </p>
              </div>
              <input
                type="checkbox"
                disabled={!allowEdit}
                checked={formState.dealAlerts}
                onChange={(e) =>
                  setFormState((s) => ({ ...s, dealAlerts: e.target.checked }))
                }
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
            </label>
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
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving...' : 'Save Preferences'}
              </button>
            )}
          </div>
        </div>
      </form>

      {currentUserRole === 'company_admin' && (
        <CompanyDelegationManager companyId={companyId} />
      )}

      {/* Integration Status */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-6 py-4">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Backend &amp; Integration Status
          </h2>
          <p className="text-xs text-slate-500">
            Live connection state for Firebase Authentication, Cloud Firestore, and external integrations.
          </p>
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
  );
}
