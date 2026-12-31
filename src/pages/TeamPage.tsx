// team page i18n 1798687762685
import { Check, Copy, Mail, MapPin, Plus, Search, UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ROLE_LABELS,
  canEditMemberRole,
  canManageTeam,
} from '../services/permissions';
import type {
  CompanyInvite,
  Lead,
  TeamMember,
  UserRole,
  WorkspaceSettings,
} from '../types/crm';
import { useI18n } from '../i18n';
import { formatCurrency } from '../utils/formatters';
import { Avatar } from '../components/ui/Avatar';
import { EmptyState } from '../components/ui/DataState';
import { Modal } from '../components/ui/Modal';

interface TeamPageProps {
  companyId: string;
  teamMembers: TeamMember[];
  invites: CompanyInvite[];
  leads: Lead[];
  currentUserUid: string;
  currentUserRole: UserRole;
  currency: WorkspaceSettings['currency'];
  globalSearch: string;
  onSelectLead: (lead: Lead) => void;
  onCreateInvite: (params: {
    email: string;
    fullName: string;
    role: 'sales_manager' | 'sales_rep';
    region: string;
  }) => Promise<void>;
  onUpdateMemberRole: (
    targetUid: string,
    role: 'company_admin' | 'sales_manager' | 'sales_rep'
  ) => Promise<void>;
}

export function TeamPage({
  companyId,
  teamMembers,
  invites,
  leads,
  currentUserUid,
  currentUserRole,
  currency,
  globalSearch,
  onSelectLead,
  onCreateInvite,
  onUpdateMemberRole,
}: TeamPageProps) {
  const { t } = useI18n();
  const roleAdminLabel = t('team.roleAdmin');
  const roleManagerLabel = t('team.roleManager');
  const roleRepLabel = t('team.roleRep');
  const roleRepLongLabel = t('team.roleRepLong');
  const roleLabelOf = (r: string) =>
    r === 'company_admin' ? roleAdminLabel : r === 'sales_manager' ? roleManagerLabel : roleRepLongLabel;
  const statusLabel = (s: string) => t(('stage.' + s) as never);
  const [localSearch, setLocalSearch] = useState('');
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(
    teamMembers[0]?.uid ?? null
  );
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'sales_manager' | 'sales_rep'>('sales_rep');
  const [inviteRegion, setInviteRegion] = useState('North America');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copiedCompanyId, setCopiedCompanyId] = useState(false);

  const allowTeamManage = canManageTeam(currentUserRole);

  const filteredMembers = useMemo(() => {
    const q = (localSearch || globalSearch).trim().toLowerCase();
    if (!q) return teamMembers;
    return teamMembers.filter((m) =>
      `${m.fullName} ${m.jobTitle} ${m.region} ${m.email} ${ROLE_LABELS[m.role]}`
        .toLowerCase()
        .includes(q)
    );
  }, [teamMembers, localSearch, globalSearch]);

  const selectedMember =
    teamMembers.find((m) => m.uid === selectedMemberId) ?? filteredMembers[0] ?? null;

  const selectedMemberLeads = useMemo(() => {
    if (!selectedMember) return [];
    return leads.filter((l) => l.assignedTo === selectedMember.uid);
  }, [leads, selectedMember]);

  const totalQuota = teamMembers.reduce((sum, m) => sum + m.quota, 0);
  const totalClosed = teamMembers.reduce((sum, m) => {
    const memberWon = leads
      .filter((l) => l.assignedTo === m.uid && l.status === 'Won')
      .reduce((acc, l) => acc + l.budget, 0);
    return sum + (memberWon || m.closedRevenue);
  }, 0);

  const handleCopyCompanyId = async () => {
    try {
      await navigator.clipboard.writeText(companyId);
      setCopiedCompanyId(true);
      setTimeout(() => setCopiedCompanyId(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmitInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !inviteName.trim()) {
      setInviteError('Full name and work email are required.');
      return;
    }
    setInviteBusy(true);
    setInviteError(null);
    try {
      await onCreateInvite({
        email: inviteEmail.trim(),
        fullName: inviteName.trim(),
        role: inviteRole,
        region: inviteRegion.trim(),
      });
      setInviteEmail('');
      setInviteName('');
      setInviteModalOpen(false);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Unable to send invite.');
    } finally {
      setInviteBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Summary Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div className="flex flex-wrap items-center gap-6 text-xs text-slate-600">
          <div>
            <span className="block text-slate-500">{t('team.members')}</span>
            <span className="font-display text-lg font-bold text-slate-900 tabular-nums">
              {teamMembers.length}
            </span>
          </div>
          <div className="h-8 w-px bg-slate-200 hidden sm:block" />
          <div>
            <span className="block text-slate-500">{t('team.closedWon')}</span>
            <span className="font-mono text-lg font-bold text-slate-900 tabular-nums">
              {formatCurrency(totalClosed, currency)}
            </span>
          </div>
          <div className="h-8 w-px bg-slate-200 hidden sm:block" />
          <div>
            <span className="block text-slate-500">{t('team.quotaAttainment')}</span>
            <span className="font-mono text-lg font-bold text-blue-700 tabular-nums">
              {Math.round((totalClosed / Math.max(totalQuota, 1)) * 100)}%
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-60">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              placeholder={t('team.filterPlaceholder')}
              aria-label={t('team.filterPlaceholder')}
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
            />
          </div>
          {allowTeamManage && (
            <button
              type="button"
              onClick={() => setInviteModalOpen(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              <UserPlus className="h-4 w-4" />
              {t('team.inviteMember')}
            </button>
          )}
        </div>
      </div>

      {/* Company ID banner for onboarding teammates */}
      {allowTeamManage && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-5 py-3 text-xs text-slate-600">
          <span>
            {t('team.companyIdShare')}{' '}
            <strong className="font-mono text-slate-900">{companyId}</strong>
          </span>
          <button
            type="button"
            onClick={handleCopyCompanyId}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {copiedCompanyId ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" /> {t('team.copiedId')}
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" /> {t('team.copyCompanyId')}
              </>
            )}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Directory Cards */}
        <div className="xl:col-span-2 space-y-6">
          {filteredMembers.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white">
              <EmptyState
                title="No team members match your search"
                description="Invite sales managers or representatives to collaborate inside your company workspace."
                actionLabel={allowTeamManage ? 'Invite Member' : undefined}
                onAction={allowTeamManage ? () => setInviteModalOpen(true) : undefined}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredMembers.map((member) => {
                const memberWon = leads
                  .filter((l) => l.assignedTo === member.uid && l.status === 'Won')
                  .reduce((sum, l) => sum + l.budget, 0);
                const effectiveRevenue = memberWon || member.closedRevenue;
                const attainment = Math.min(
                  100,
                  Math.round((effectiveRevenue / Math.max(member.quota, 1)) * 100)
                );
                const assignedLeads = leads.filter((l) => l.assignedTo === member.uid);
                const isSelected = selectedMember?.uid === member.uid;
                const allowRoleEdit = canEditMemberRole(
                  currentUserRole,
                  currentUserUid,
                  member
                );

                return (
                  <div
                    key={member.uid}
                    onClick={() => setSelectedMemberId(member.uid)}
                    className={`cursor-pointer text-left rounded-xl border bg-white p-5 transition-all ${
                      isSelected
                        ? 'border-blue-500 ring-2 ring-blue-500/15'
                        : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar
                          src={member.avatarUrl}
                          name={member.fullName}
                          initials={member.initials}
                          size="md"
                        />
                        <div className="min-w-0">
                          <h2 className="font-display text-sm font-semibold text-slate-900 truncate">
                            {member.fullName}
                          </h2>
                          <p className="text-xs text-slate-500 truncate">
                            {member.role === 'company_admin' ? roleAdminLabel : member.role === 'sales_manager' ? roleManagerLabel : roleRepLabel}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-medium shrink-0 ${
                          member.status === 'Active'
                            ? 'text-emerald-700'
                            : member.status === 'In Meeting'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {member.status === 'Active' ? t('team.statusActive') : member.status === 'In Meeting' ? t('team.statusInMeeting') : member.status}
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-slate-400" />
                        {member.region === 'Global' ? t('dash.allBranches') : member.region}
                      </span>
                      <span className="inline-flex items-center gap-1 truncate">
                        <Mail className="h-3.5 w-3.5 text-slate-400" />
                        {member.email}
                      </span>
                    </div>

                    <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3.5">
                      <div>
                        <p className="text-[11px] text-slate-500">{t('team.closed')}</p>
                        <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                          {formatCurrency(effectiveRevenue, currency, true)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500">{t('team.assigned')}</p>
                        <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                          {assignedLeads.length} {t('team.leads')}
                        </p>
                      </div>
                      <div onClick={(e) => e.stopPropagation()}>
                        <p className="text-[11px] text-slate-500">{t('team.accessRole')}</p>
                        {allowRoleEdit ? (
                          <select
                            aria-label={`${t('team.changeRoleFor')} ${member.fullName}`}
                            value={member.role}
                            onChange={(e) =>
                              onUpdateMemberRole(
                                member.uid,
                                e.target.value as
                                  | 'company_admin'
                                  | 'sales_manager'
                                  | 'sales_rep'
                              )
                            }
                            className="mt-0.5 w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-800 focus:border-blue-500 focus:outline-none"
                          >
                            <option value="company_admin">{roleAdminLabel}</option>
                            <option value="sales_manager">{roleManagerLabel}</option>
                            <option value="sales_rep">{roleRepLabel}</option>
                          </select>
                        ) : (
                          <p className="text-[11px] font-medium text-slate-700 truncate">
                            {member.role === 'company_admin' ? roleAdminLabel : member.role === 'sales_manager' ? roleManagerLabel : roleRepLabel}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="mt-3">
                      <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                        <span>{t('team.quotaProgress')}</span>
                        <span className="font-mono font-medium text-slate-700 tabular-nums">
                          {attainment}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-blue-600"
                          style={{ width: `${attainment}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Invites table for Managers/Admins */}
          {allowTeamManage && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    {t('team.invitationsTitle')} ({invites.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    {t('team.invitationsHint')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInviteModalOpen(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('team.newInvite')}
                </button>
              </div>
              {invites.length === 0 ? (
                <p className="px-5 py-6 text-xs text-slate-500">
                  {t('team.noInvites')}
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {invites.map((inv) => (
                    <div
                      key={inv.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">{inv.fullName}</p>
                        <p className="text-slate-500">
                          {inv.email} · {roleLabelOf(inv.role)} · {inv.region === 'Global' ? t('dash.allBranches') : inv.region}
                        </p>
                      </div>
                      <span
                        className={`font-semibold capitalize ${
                          inv.status === 'accepted'
                            ? 'text-emerald-700'
                            : inv.status === 'pending'
                              ? 'text-amber-700'
                              : 'text-slate-400'
                        }`}
                      >
                        {inv.status === 'accepted' ? t('team.accepted') : inv.status === 'pending' ? t('team.pending') : inv.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Selected Rep Detail Panel */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden h-fit">
          {selectedMember ? (
            <>
              <div className="border-b border-slate-200 px-5 py-4">
                <div className="flex items-center gap-3">
                  <Avatar
                    src={selectedMember.avatarUrl}
                    name={selectedMember.fullName}
                    initials={selectedMember.initials}
                    size="md"
                  />
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      {selectedMember.fullName}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {roleLabelOf(selectedMember.role)} · {selectedMember.region === 'Global' ? t('dash.allBranches') : selectedMember.region}
                    </p>
                  </div>
                </div>
              </div>

              <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/70">
                <p className="text-xs font-semibold text-slate-700">
                  {t('team.assignedLeads')} ({selectedMemberLeads.length})
                </p>
              </div>

              <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                {selectedMemberLeads.length === 0 ? (
                  <p className="px-5 py-8 text-center text-xs text-slate-500">
                    {t('team.noLeadsAssigned')}
                  </p>
                ) : (
                  selectedMemberLeads.map((lead) => (
                    <button
                      key={lead.id}
                      type="button"
                      onClick={() => onSelectLead(lead)}
                      className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-slate-50 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {lead.accountName || lead.fullName}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {lead.fullName} · {statusLabel(lead.status)}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums shrink-0">
                        {formatCurrency(lead.budget, currency)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </>
          ) : (
            <p className="p-6 text-xs text-slate-500">
              {t('team.selectMember')}
            </p>
          )}
        </div>
      </div>

      {/* Invite Modal */}
      <Modal
        open={inviteModalOpen}
        onClose={() => setInviteModalOpen(false)}
        title={t('team.inviteTitle')}
        subtitle={t('team.inviteSubtitle')}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSubmitInvite} className="space-y-4">
          {inviteError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
              {inviteError}
            </div>
          )}
          <div>
            <label htmlFor="inv-name" className="block text-xs font-medium text-slate-700 mb-1">
              {t('team.fullName')}
            </label>
            <input
              id="inv-name"
              type="text"
              required
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              placeholder={t('team.inviteNamePlaceholder')}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="inv-email" className="block text-xs font-medium text-slate-700 mb-1">
              {t('team.workEmail')}
            </label>
            <input
              id="inv-email"
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="teammate@company.com"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="inv-role" className="block text-xs font-medium text-slate-700 mb-1">
                {t('team.role')}
              </label>
              <select
                id="inv-role"
                value={inviteRole}
                onChange={(e) =>
                  setInviteRole(e.target.value as 'sales_manager' | 'sales_rep')
                }
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value="sales_rep">{roleRepLongLabel}</option>
                <option value="sales_manager">{roleManagerLabel}</option>
              </select>
            </div>
            <div>
              <label htmlFor="inv-region" className="block text-xs font-medium text-slate-700 mb-1">
                {t('team.region')}
              </label>
              <input
                id="inv-region"
                type="text"
                value={inviteRegion}
                onChange={(e) => setInviteRegion(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>
          <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setInviteModalOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {t('team.cancel')}
            </button>
            <button
              type="submit"
              disabled={inviteBusy}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {inviteBusy ? t('team.creatingInvite') : t('team.sendInvite')}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
