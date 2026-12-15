import { KeyRound, RefreshCw, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  fetchPlatformDelegationAudit,
  fetchPlatformDelegations,
  grantPlatformDelegation,
  revokePlatformDelegation,
} from '../../services/platformApi';
import type {
  DelegatedResourceCategory,
  DelegationAuditEntryDto,
  DelegationPermissionScope,
  TenantDelegationGrantDto,
} from '../../services/platformApi';

const DELEGATION_CATEGORY_OPTIONS: Array<{
  id: DelegatedResourceCategory;
  label: string;
}> = [
  { id: 'crm_leads', label: 'CRM Leads' },
  { id: 'crm_activities', label: 'CRM Activities' },
  { id: 'crm_follow_ups', label: 'CRM Follow-ups' },
  { id: 'team_members', label: 'Team Directory' },
  { id: 'workspace_settings', label: 'Workspace Settings' },
  { id: 'agent_governance', label: 'Agent Governance' },
  { id: 'agent_policies', label: 'Agent Policies' },
  { id: 'agent_approvals', label: 'Agent Approvals' },
  { id: 'agent_tasks', label: 'Agent Tasks' },
  { id: 'agent_audit', label: 'Agent Audit Logs' },
  { id: 'ai_synthesis', label: 'AI Synthesis' },
];

interface CompanyDelegationManagerProps {
  companyId: string;
}

export function CompanyDelegationManager({
  companyId,
}: CompanyDelegationManagerProps) {
  const [delegations, setDelegations] = useState<TenantDelegationGrantDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<DelegationAuditEntryDto[]>([]);
  const [durableMode, setDurableMode] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [platformOwnerUid, setPlatformOwnerUid] = useState('');
  const [platformOwnerEmail, setPlatformOwnerEmail] = useState('');
  const [permissionScope, setPermissionScope] =
    useState<DelegationPermissionScope>('READ_ONLY');
  const [selectedCategories, setSelectedCategories] = useState<
    DelegatedResourceCategory[]
  >(['crm_leads', 'agent_governance']);
  const [durationHours, setDurationHours] = useState<number>(2);
  const [justification, setJustification] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [delRes, auditRes] = await Promise.all([
        fetchPlatformDelegations(),
        fetchPlatformDelegationAudit(),
      ]);
      setDurableMode(delRes.durablePersistenceApproved);
      setDelegations(delRes.delegations);
      setAuditLogs(auditRes);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load platform support delegations.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, companyId]);

  const toggleCategory = (cat: DelegatedResourceCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleGrant = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!platformOwnerUid.trim() || selectedCategories.length === 0) {
      setError(
        'Platform Owner UID and at least one resource category are required.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const expiresAt = new Date(
        Date.now() + Math.max(1, durationHours) * 3_600_000
      ).toISOString();
      const created = await grantPlatformDelegation({
        companyId,
        delegatedPlatformOwnerUid: platformOwnerUid.trim(),
        delegatedPlatformOwnerEmail:
          platformOwnerEmail.trim() || 'platform-owner@smartsales',
        authorizedCategories: selectedCategories,
        permissionScope,
        businessJustification: justification.trim(),
        expiresAt,
      });
      setNotice(
        `Delegation ${created.id} granted (${created.permissionScope}) until ${new Date(created.expiresAt).toLocaleString()}.`
      );
      setJustification('');
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to grant delegation.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (delegationId: string) => {
    setError(null);
    setNotice(null);
    setRevokingId(delegationId);
    try {
      await revokePlatformDelegation({
        delegationId,
        companyId,
        reason: 'Revoked immediately by Company Admin from Settings.',
      });
      setNotice(`Delegation ${delegationId} revoked immediately.`);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to revoke delegation.'
      );
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white shrink-0">
            <KeyRound className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Platform Support Access &amp; Delegations
            </h2>
            <p className="text-xs text-slate-500">
              Zero-trust tenant isolation: Platform Owners have zero default access to your CRM data unless you grant an explicit, time-limited delegation.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] text-slate-500">
            {durableMode ? 'Firestore Admin SDK' : 'Backend Runtime Store'}
          </span>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="p-6 space-y-6">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
            <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        <form onSubmit={handleGrant} className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            Grant Temporary Platform Support Delegation
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="del-owner-uid" className="block text-xs font-medium text-slate-700 mb-1">
                Platform Owner Firebase UID
              </label>
              <input
                id="del-owner-uid"
                type="text"
                required
                value={platformOwnerUid}
                onChange={(e) => setPlatformOwnerUid(e.target.value)}
                placeholder="e.g. Verified superAdmins UID"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="del-owner-email" className="block text-xs font-medium text-slate-700 mb-1">
                Platform Owner Email (for audit trail)
              </label>
              <input
                id="del-owner-email"
                type="email"
                value={platformOwnerEmail}
                onChange={(e) => setPlatformOwnerEmail(e.target.value)}
                placeholder="support-owner@example.com"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="del-scope" className="block text-xs font-medium text-slate-700 mb-1">
                Permission Scope
              </label>
              <select
                id="del-scope"
                value={permissionScope}
                onChange={(e) =>
                  setPermissionScope(e.target.value as DelegationPermissionScope)
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value="READ_ONLY">READ_ONLY (Inspection Only)</option>
                <option value="READ_WRITE">READ_WRITE (Diagnostics &amp; Remediation)</option>
              </select>
            </div>
            <div>
              <label htmlFor="del-duration" className="block text-xs font-medium text-slate-700 mb-1">
                Expiration Window
              </label>
              <select
                id="del-duration"
                value={durationHours}
                onChange={(e) => setDurationHours(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value={1}>1 hour</option>
                <option value={2}>2 hours</option>
                <option value={8}>8 hours</option>
                <option value={24}>24 hours</option>
              </select>
            </div>
          </div>

          <div>
            <p className="block text-xs font-medium text-slate-700 mb-2">
              Authorized Resource Categories
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {DELEGATION_CATEGORY_OPTIONS.map((cat) => (
                <label
                  key={cat.id}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 cursor-pointer hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={selectedCategories.includes(cat.id)}
                    onChange={() => toggleCategory(cat.id)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="truncate">{cat.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="del-justification" className="block text-xs font-medium text-slate-700 mb-1">
              Business Justification (min 5 characters)
            </label>
            <input
              id="del-justification"
              type="text"
              required
              minLength={5}
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
              placeholder="e.g. Support ticket #1042 — troubleshoot lead pipeline sync"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {submitting ? 'Granting...' : 'Grant Scoped Delegation'}
            </button>
          </div>
        </form>

        {/* Existing Delegations */}
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 mb-3">
            Tenant Delegations ({delegations.length})
          </h3>
          {delegations.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 px-4 py-5 text-center text-xs text-slate-500">
              No Platform Owner delegations have been granted for this workspace.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
              {delegations.map((del) => (
                <div
                  key={del.id}
                  className="flex flex-wrap items-start justify-between gap-4 px-4 py-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-slate-900">
                        {del.id}
                      </span>
                      <span
                        className={`font-semibold uppercase ${
                          del.status === 'active'
                            ? 'text-emerald-700'
                            : del.status === 'revoked'
                              ? 'text-rose-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {del.status}
                      </span>
                      <span className="font-mono text-slate-600">
                        {del.permissionScope}
                      </span>
                    </div>
                    <p className="text-slate-600">
                      Grantee: <span className="font-mono">{del.delegatedPlatformOwnerUid}</span>{' '}
                      ({del.delegatedPlatformOwnerEmail})
                    </p>
                    <p className="text-slate-600">
                      Categories: {del.authorizedCategories.join(', ')}
                    </p>
                    <p className="text-slate-500">
                      Justification: {del.businessJustification}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      Expires: {new Date(del.expiresAt).toLocaleString()}
                      {del.revokedAt
                        ? ` · Revoked: ${new Date(del.revokedAt).toLocaleString()}`
                        : ''}
                    </p>
                  </div>
                  {del.status === 'active' && (
                    <button
                      type="button"
                      disabled={revokingId === del.id}
                      onClick={() => void handleRevoke(del.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      {revokingId === del.id ? 'Revoking...' : 'Revoke Now'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Immutable Audit Log */}
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 mb-3">
            Delegation Audit Trail ({auditLogs.length})
          </h3>
          {auditLogs.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 px-4 py-4 text-center text-xs text-slate-500">
              No delegation audit events recorded yet.
            </p>
          ) : (
            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
              {auditLogs.map((entry) => (
                <div key={entry.id} className="px-4 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {entry.eventType} · {entry.resourceCategory}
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
                    Actor: {entry.actorEmail} ({entry.actorRole}) · Impersonated:{' '}
                    {String(entry.impersonatedEmployee)} ·{' '}
                    {new Date(entry.timestamp).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
