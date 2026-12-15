import {
  Building2,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchDelegatedTenantResource,
  fetchPlatformCompanies,
  fetchPlatformDelegationAudit,
  fetchPlatformDelegations,
} from '../../services/platformApi';
import type {
  DelegatedResourceCategory,
  DelegationAuditEntryDto,
  PlatformCompanyMetadataDto,
  TenantDelegationGrantDto,
} from '../../services/platformApi';

interface PlatformOwnerConsoleProps {
  user: User;
  onSignOut: () => void;
}

export function PlatformOwnerConsole({
  user,
  onSignOut,
}: PlatformOwnerConsoleProps) {
  const [companies, setCompanies] = useState<PlatformCompanyMetadataDto[]>([]);
  const [delegations, setDelegations] = useState<TenantDelegationGrantDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<DelegationAuditEntryDto[]>([]);
  const [durableMode, setDurableMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeDelegationId, setActiveDelegationId] = useState<string>('');
  const [selectedCategory, setSelectedCategory] =
    useState<DelegatedResourceCategory>('crm_leads');
  const [resourceLoading, setResourceLoading] = useState(false);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [resourceResult, setResourceResult] = useState<Record<
    string,
    unknown
  > | null>(null);

  const loadConsoleData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [compList, delRes, auditList] = await Promise.all([
        fetchPlatformCompanies(),
        fetchPlatformDelegations(),
        fetchPlatformDelegationAudit(),
      ]);
      setCompanies(compList);
      setDelegations(delRes.delegations);
      setDurableMode(delRes.durablePersistenceApproved);
      setAuditLogs(auditList);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Platform Owner console.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConsoleData();
  }, [loadConsoleData]);

  const activeDelegations = delegations.filter((d) => d.status === 'active');
  const selectedDelegation =
    delegations.find((d) => d.id === activeDelegationId) ?? null;

  const handleInspectResource = async () => {
    if (!selectedDelegation) {
      setResourceError(
        'DELEGATION_REQUIRED: Select an active company delegation before inspecting tenant resources.'
      );
      return;
    }
    setResourceLoading(true);
    setResourceError(null);
    setResourceResult(null);
    try {
      const res = await fetchDelegatedTenantResource({
        companyId: selectedDelegation.companyId,
        category: selectedCategory,
        delegationId: selectedDelegation.id,
      });
      setResourceResult(res.data);
      const latestAudit = await fetchPlatformDelegationAudit();
      setAuditLogs(latestAudit);
    } catch (err) {
      setResourceError(
        err instanceof Error ? err.message : 'Delegated resource request denied.'
      );
      try {
        const latestAudit = await fetchPlatformDelegationAudit();
        setAuditLogs(latestAudit);
      } catch {
        // Ignore secondary audit refresh failure
      }
    } finally {
      setResourceLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white px-4 py-3.5 sm:px-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-base font-semibold text-slate-900">
                SmartSales AI · Platform Owner Console
              </h1>
              <p className="text-xs text-slate-500">
                Zero-Trust Backend Admin SDK Isolation · No direct Client SDK access to tenant CRM collections
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline font-mono text-xs text-slate-500">
              {user.email} · UID: {user.uid}
            </span>
            <button
              type="button"
              onClick={() => void loadConsoleData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-8">
        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Sanitized Company Directory (Non-PII metadata only) */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
            <div className="flex items-center gap-2.5">
              <Building2 className="h-4 w-4 text-slate-600" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Registered Tenant Organizations (Sanitized Metadata)
                </h2>
                <p className="text-xs text-slate-500">
                  Loaded strictly via authenticated GET /api/platform/companies. Tenant leads, contacts, and employee PII remain isolated.
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              {companies.length} companies
            </span>
          </div>

          {companies.length === 0 ? (
            <p className="px-6 py-8 text-center text-xs text-slate-500">
              {loading
                ? 'Loading platform metadata...'
                : 'No registered company metadata returned by Admin SDK.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-6 py-2.5 font-medium">Company</th>
                    <th className="px-6 py-2.5 font-medium">Company ID</th>
                    <th className="px-6 py-2.5 font-medium">Plan</th>
                    <th className="px-6 py-2.5 font-medium">Status</th>
                    <th className="px-6 py-2.5 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {companies.map((c) => (
                    <tr key={c.id}>
                      <td className="px-6 py-3 font-medium text-slate-900">{c.name}</td>
                      <td className="px-6 py-3 font-mono text-slate-600">{c.id}</td>
                      <td className="px-6 py-3 capitalize text-slate-700">{c.plan}</td>
                      <td className="px-6 py-3 capitalize text-slate-700">
                        {c.accountStatus}
                      </td>
                      <td className="px-6 py-3 font-mono text-slate-500">
                        {new Date(c.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Delegated Support Session Explorer */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-4 w-4 text-slate-600" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Delegated Tenant Support Session
                </h2>
                <p className="text-xs text-slate-500">
                  Default workspace is null. Entering a support session requires an active Company Admin delegation and routes strictly through /api/platform/tenants/* with X-Delegation-Id.
                </p>
              </div>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              Store: {durableMode ? 'Firestore Admin SDK' : 'Runtime Memory'}
            </span>
          </div>

          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div>
                <label
                  htmlFor="po-delegation-select"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Active Delegation Grant ({activeDelegations.length})
                </label>
                <select
                  id="po-delegation-select"
                  value={activeDelegationId}
                  onChange={(e) => {
                    setActiveDelegationId(e.target.value);
                    setResourceResult(null);
                    setResourceError(null);
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                >
                  <option value="">No active delegation selected (Zero Access)</option>
                  {delegations.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.companyId} · {d.permissionScope} · {d.status.toUpperCase()} ({d.id.slice(0, 14)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="po-resource-category"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Target Resource Category
                </label>
                <select
                  id="po-resource-category"
                  value={selectedCategory}
                  onChange={(e) =>
                    setSelectedCategory(
                      e.target.value as DelegatedResourceCategory
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                >
                  <option value="crm_leads">crm_leads</option>
                  <option value="crm_activities">crm_activities</option>
                  <option value="crm_follow_ups">crm_follow_ups</option>
                  <option value="team_members">team_members</option>
                  <option value="workspace_settings">workspace_settings</option>
                  <option value="agent_governance">agent_governance</option>
                  <option value="agent_policies">agent_policies</option>
                  <option value="agent_approvals">agent_approvals</option>
                  <option value="agent_tasks">agent_tasks</option>
                  <option value="agent_audit">agent_audit</option>
                </select>
              </div>

              <button
                type="button"
                disabled={resourceLoading}
                onClick={() => void handleInspectResource()}
                className="inline-flex h-9 items-center justify-center rounded-lg bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {resourceLoading ? 'Querying Backend...' : 'Query Scoped Resource'}
              </button>
            </div>

            {selectedDelegation && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 space-y-1">
                <p>
                  <span className="font-semibold">Company:</span>{' '}
                  <span className="font-mono">{selectedDelegation.companyId}</span> ·{' '}
                  <span className="font-semibold">Scope:</span>{' '}
                  {selectedDelegation.permissionScope} ·{' '}
                  <span className="font-semibold">Status:</span>{' '}
                  {selectedDelegation.status}
                </p>
                <p>
                  <span className="font-semibold">Authorized Categories:</span>{' '}
                  {selectedDelegation.authorizedCategories.join(', ')}
                </p>
                <p>
                  <span className="font-semibold">Justification:</span>{' '}
                  {selectedDelegation.businessJustification}
                </p>
              </div>
            )}

            {resourceError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                {resourceError}
              </div>
            )}

            {resourceResult && (
              <pre className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-4 font-mono text-[11px] text-slate-100">
                {JSON.stringify(resourceResult, null, 2)}
              </pre>
            )}
          </div>
        </section>

        {/* Platform Owner Delegation Audit Log */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-6 py-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Your Platform Delegation Audit Log ({auditLogs.length})
            </h2>
          </div>
          {auditLogs.length === 0 ? (
            <p className="px-6 py-6 text-center text-xs text-slate-500">
              No delegation audit activity recorded yet.
            </p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
              {auditLogs.map((entry) => (
                <div key={entry.id} className="px-6 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {entry.eventType} · {entry.companyId} ({entry.resourceCategory})
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        entry.outcome === 'allowed'
                          ? 'text-emerald-700'
                          : 'text-rose-700'
                      }`}
                    >
                      {entry.outcome.toUpperCase()}
                    </span>
                  </div>
                  <p className="mt-0.5 text-slate-600">{entry.reason}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                    Delegation: {entry.delegationId ?? 'none'} · Impersonated:{' '}
                    {String(entry.impersonatedEmployee)} ·{' '}
                    {new Date(entry.timestamp).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
