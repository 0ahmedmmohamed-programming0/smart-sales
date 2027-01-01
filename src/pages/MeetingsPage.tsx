import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Users,
  XCircle,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { EmptyState, ErrorBanner } from '../components/ui/DataState';
import { Modal } from '../components/ui/Modal';
import {
  cancelMeeting,
  checkMeetingAvailability,
  fetchCompanyMeetingsWorkspace,
  fetchGmailEmailQueue,
  parseMeetingPrompt,
  retryGmailQueueItem,
  scheduleOrUpdateMeeting,
  submitMeetingOutcome,
} from '../services/enterpriseApi';
import type { MeetingTeamMemberSummary } from '../services/enterpriseApi';
import type { EffectiveAgentPermissions } from '../services/agents/agentAuthorization';
import type { Lead, NavRoute, UserRole } from '../types/crm';
import type {
  EmailQueueRecord,
  GmailIntegrationStatus,
  MeetingConflictInfo,
  MeetingOutcome,
  MeetingParticipant,
  MeetingRecord,
  MeetingType,
} from '../types/enterprise';

interface MeetingsPageProps {
  currentUserUid: string;
  currentUserRole: UserRole;
  leads: Lead[];
  effectivePermissions?: EffectiveAgentPermissions | null;
  onNavigate: (route: NavRoute) => void;
  onNotify: (msg: string) => void;
}

const MEETING_TYPES: Array<{ id: MeetingType; label: string }> = [
  { id: 'discovery', label: 'Discovery Call' },
  { id: 'demo', label: 'Product Demo' },
  { id: 'proposal_review', label: 'Proposal Review' },
  { id: 'negotiation', label: 'Negotiation' },
  { id: 'follow_up', label: 'Follow-up Sync' },
  { id: 'internal_sync', label: 'Internal Team Sync' },
];

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

import { useI18n } from '../i18n';
const MEETING_TYPE_AR: Record<string, string> = {
  discovery_call: 'مكالمة استكشافية',
  demo: 'عرض',
  follow_up: 'متابعة',
  negotiation: 'تفاوض',
  onboarding: 'تأهيل',
  check_in: 'اطمئنان',
  review: 'مراجعة',
};

const MEETING_STATUS_AR: Record<string, string> = {
  scheduled: 'مجدول',
  completed: 'مكتمل',
  cancelled: 'ملغي',
  no_show: 'مفيش حضور',
  in_progress: 'جاري',
};

const EMAIL_STATUS_AR: Record<string, string> = {
  sent: 'تم الإرسال',
  failed: 'فشل',
  pending: 'في الانتظار',
  not_requested: 'مطلوبة',
};

export function MeetingsPage({
  currentUserUid,
  currentUserRole,
  leads,
  effectivePermissions,
  onNavigate,
  onNotify,
}: MeetingsPageProps) {
  const { t } = useI18n();
  const isManagerOrAdmin =
    currentUserRole === 'company_admin' || currentUserRole === 'sales_manager';
  const isRep = currentUserRole === 'sales_rep';
  const isAuthorized =
    isManagerOrAdmin ||
    (isRep && Boolean(effectivePermissions?.allowedAgents.meeting_coordinator));
  const scopedLeads = useMemo(
    () =>
      isRep
        ? leads.filter(
            (l) => l.assignedTo === currentUserUid || l.createdBy === currentUserUid
          )
        : leads,
    [isRep, leads, currentUserUid]
  );

  const [tab, setTab] = useState<'upcoming' | 'history' | 'email-queue'>('upcoming');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [teamMembers, setTeamMembers] = useState<MeetingTeamMemberSummary[]>([]);
  const [gmailStatus, setGmailStatus] = useState<GmailIntegrationStatus | null>(null);
  const [timezone, setTimezone] = useState('Africa/Cairo');
  const [emailQueue, setEmailQueue] = useState<EmailQueueRecord[]>([]);

  // NL Quick Scheduler state
  const [nlPrompt, setNlPrompt] = useState('');
  const [parsingPrompt, setParsingPrompt] = useState(false);

  // Schedule Form state
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [meetingType, setMeetingType] = useState<MeetingType>('discovery');
  const [startLocal, setStartLocal] = useState(() => {
    const t = new Date(Date.now() + 24 * 3600_000);
    t.setMinutes(0, 0, 0);
    return toDatetimeLocalValue(t.toISOString());
  });
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [locationOrLink, setLocationOrLink] = useState('Google Meet / Online');
  const [leadId, setLeadId] = useState('');
  const [assignedEmployeeUid, setAssignedEmployeeUid] = useState(currentUserUid);
  const [extraEmail, setExtraEmail] = useState('');
  const [sendEmailInvite, setSendEmailInvite] = useState(true);
  const [conflictInfo, setConflictInfo] = useState<MeetingConflictInfo | null>(null);
  const [savingMeeting, setSavingMeeting] = useState(false);

  // Outcome Modal state
  const [outcomeTarget, setOutcomeTarget] = useState<MeetingRecord | null>(null);
  const [attendance, setAttendance] = useState<MeetingOutcome['attendance']>('attended');
  const [outcomeSummary, setOutcomeSummary] = useState('');
  const [outcomeDecisions, setOutcomeDecisions] = useState('');
  const [outcomeNextSteps, setOutcomeNextSteps] = useState('');
  const [createFollowUpTask, setCreateFollowUpTask] = useState(true);
  const [submittingOutcome, setSubmittingOutcome] = useState(false);

  // Cancel Modal state
  const [cancelTarget, setCancelTarget] = useState<MeetingRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [sendCancelEmail, setSendCancelEmail] = useState(true);
  const [cancelling, setCancelling] = useState(false);

  const loadWorkspace = useCallback(async () => {
    if (!isAuthorized) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ws, q] = await Promise.all([
        fetchCompanyMeetingsWorkspace(),
        isManagerOrAdmin
          ? fetchGmailEmailQueue().catch(() => [] as EmailQueueRecord[])
          : Promise.resolve([] as EmailQueueRecord[]),
      ]);
      setMeetings(ws.meetings);
      setTeamMembers(ws.teamMembers);
      setGmailStatus(ws.gmailStatus);
      setTimezone(ws.timezone || 'Africa/Cairo');
      setEmailQueue(q);
      if (isRep) {
        setAssignedEmployeeUid(currentUserUid);
        setSendEmailInvite(false);
        setSendCancelEmail(false);
      } else if (
        ws.teamMembers.length > 0 &&
        !ws.teamMembers.some((m) => m.uid === assignedEmployeeUid)
      ) {
        setAssignedEmployeeUid(ws.teamMembers[0].uid);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load Meeting Coordinator.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, isManagerOrAdmin, isRep, currentUserUid, assignedEmployeeUid]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const upcomingMeetings = useMemo(
    () =>
      meetings
        .filter((m) => m.status === 'scheduled' || m.status === 'rescheduled')
        .sort((a, b) => a.startAtIso.localeCompare(b.startAtIso)),
    [meetings]
  );

  const historyMeetings = useMemo(
    () =>
      meetings
        .filter(
          (m) =>
            m.status === 'completed' ||
            m.status === 'cancelled' ||
            m.status === 'no_show'
        )
        .sort((a, b) => b.startAtIso.localeCompare(a.startAtIso)),
    [meetings]
  );

  if (!isAuthorized) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8">
        <EmptyState
          title={t('me.mgrOnly')}
          description="منسّق الاجتماعات وأتمتة التقويم متاحة لمديري الشركة ومديري المبيعات بس."
        />
      </div>
    );
  }

  const handleParsePrompt = async (e: FormEvent) => {
    e.preventDefault();
    if (!nlPrompt.trim() || parsingPrompt) return;
    setParsingPrompt(true);
    setError(null);
    setConflictInfo(null);
    try {
      const draft = await parseMeetingPrompt({
        prompt: nlPrompt.trim(),
        timezone,
      });
      setTitle(draft.title);
      setDescription(draft.description);
      setMeetingType(draft.meetingType);
      setStartLocal(toDatetimeLocalValue(draft.startAtIso));
      setDurationMinutes(draft.durationMinutes);
      setLocationOrLink(draft.locationOrLink || 'Online Meeting');
      if (draft.matchedLeadId) setLeadId(draft.matchedLeadId);
      if (draft.matchedEmployeeUid) setAssignedEmployeeUid(draft.matchedEmployeeUid);
      const ext = draft.participants.find((p) => p.kind === 'external');
      setExtraEmail(ext?.email ?? '');
      onNotify(`Parsed draft (${draft.language.toUpperCase()}): ${draft.confidenceNote}`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to parse meeting request.'
      );
    } finally {
      setParsingPrompt(false);
    }
  };

  const buildParticipantPayload = (): MeetingParticipant[] => {
    const parts: MeetingParticipant[] = [];
    if (extraEmail.trim().includes('@')) {
      parts.push({
        name: extraEmail.trim().split('@')[0],
        email: extraEmail.trim().toLowerCase(),
        kind: 'external',
      });
    }
    return parts;
  };

  const handleCheckAvailability = async () => {
    setError(null);
    const iso = new Date(startLocal).toISOString();
    try {
      const selectedLead = leads.find((l) => l.id === leadId);
      const emp = teamMembers.find((m) => m.uid === assignedEmployeeUid);
      const emails = [
        emp?.email ?? '',
        selectedLead?.email ?? '',
        extraEmail.trim(),
      ].filter(Boolean);
      const info = await checkMeetingAvailability({
        startAtIso: iso,
        durationMinutes,
        participantEmails: emails,
        assignedEmployeeUid,
        timezone,
      });
      setConflictInfo(info);
      if (!info.hasConflict) {
        onNotify('Selected time window is clear for all participants.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Availability check failed.');
    }
  };

  const handleSubmitMeeting = async (
    e: FormEvent,
    allowOverlapOverride = false
  ) => {
    e.preventDefault();
    if (savingMeeting) return;
    if (!title.trim() || !assignedEmployeeUid) {
      setError(t('me.err.required'));
      return;
    }
    setSavingMeeting(true);
    setError(null);
    try {
      const startAtIso = new Date(startLocal).toISOString();
      const res = await scheduleOrUpdateMeeting({
        title: title.trim(),
        description: description.trim(),
        meetingType,
        startAtIso,
        durationMinutes,
        timezone,
        locationOrLink: locationOrLink.trim(),
        leadId: leadId || undefined,
        assignedEmployeeUid: isRep ? currentUserUid : assignedEmployeeUid,
        participants: buildParticipantPayload(),
        sendEmailInvite: isRep ? false : sendEmailInvite,
        allowOverlapOverride,
      });

      if (res.blockedByConflict) {
        setConflictInfo(res.conflictInfo);
        setSavingMeeting(false);
        return;
      }

      setConflictInfo(null);
      setTitle('');
      setDescription('');
      setNlPrompt('');
      setExtraEmail('');
      onNotify(
        res.emailQueue?.status === 'sent'
          ? 'Meeting scheduled and Gmail .ics invite delivered.'
          : res.emailQueue?.status === 'skipped_not_connected'
            ? 'Meeting scheduled in Firestore (connect Gmail in Settings for automatic .ics email delivery).'
            : 'Meeting scheduled in Firestore.'
      );
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to schedule meeting.');
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleRecordOutcome = async (e: FormEvent) => {
    e.preventDefault();
    if (!outcomeTarget || !outcomeSummary.trim() || submittingOutcome) return;
    setSubmittingOutcome(true);
    try {
      const res = await submitMeetingOutcome({
        meetingId: outcomeTarget.id,
        attendance,
        summary: outcomeSummary.trim(),
        keyDecisions: outcomeDecisions
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        nextSteps: outcomeNextSteps
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        createFollowUpTask: createFollowUpTask && Boolean(outcomeTarget.leadId),
      });
      setOutcomeTarget(null);
      setOutcomeSummary('');
      setOutcomeDecisions('');
      setOutcomeNextSteps('');
      onNotify(
        res.followUpId
          ? 'Outcome saved and post-meeting follow-up task created.'
          : 'Meeting outcome recorded.'
      );
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save outcome.');
    } finally {
      setSubmittingOutcome(false);
    }
  };

  const handleConfirmCancel = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    try {
      await cancelMeeting({
        meetingId: cancelTarget.id,
        sendCancelEmail: isRep ? false : sendCancelEmail,
        reason: cancelReason.trim() || undefined,
      });
      setCancelTarget(null);
      setCancelReason('');
      onNotify('Meeting cancelled.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel meeting.');
    } finally {
      setCancelling(false);
    }
  };

  const handleRetryQueue = async (queueId: string) => {
    try {
      const updated = await retryGmailQueueItem(queueId);
      onNotify(`Email retry status: ${updated.status}`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Email retry failed.');
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-6"
    >
      {error && <ErrorBanner message={error} onRetry={() => setError(null)} />}

      {/* Gmail Readiness Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-blue-600">
            <Mail className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900">
              {t('me.agentHeader', { timezone })}
            </p>
            <p className="text-xs text-slate-500 leading-relaxed break-words">
              {isRep
                ? 'Personal meeting coordination scope — meetings save to Cloud Firestore (company Gmail integration reserved for Admins/Managers)'
                : gmailStatus?.connected
                  ? `Gmail OAuth Active · Sending .ics calendar invites from ${gmailStatus.connectedEmail}`
                  : gmailStatus?.status === 'reconnect_required'
                    ? 'Gmail authorization expired — reconnect sender in Settings to deliver .ics invites'
                    : t('me.gmailNotConnected')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isManagerOrAdmin && (
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {gmailStatus?.connected ? t('me.gmailSettings') : t('me.connectGmail')}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('me.refresh')}
          </button>
        </div>
      </div>

      {/* Natural Language Quick Parser + Schedule Form */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-600" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('me.nlCoordinator')}
            </h2>
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            {t('me.nlHelp', { timezone })}
          </p>
          <form onSubmit={handleParsePrompt} className="space-y-3">
            <textarea
              rows={4}
              value={nlPrompt}
              onChange={(e) => setNlPrompt(e.target.value)}
              placeholder={t('me.nlPlaceholder')}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  setNlPrompt(
                    'Schedule a 30-minute product demo tomorrow at 2:00 PM with our highest-budget lead'
                  )
                }
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
              >
                {t('me.demoChip')}
              </button>
              <button
                type="button"
                onClick={() =>
                  setNlPrompt(
                    'حدد اجتماع متابعة غداً الساعة ٣ عصراً مدته ٣٠ دقيقة لمراجعة العرض الفني'
                  )
                }
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
              >
                اجتماع متابعة بالعربية
              </button>
            </div>
            <button
              type="submit"
              disabled={parsingPrompt || !nlPrompt.trim()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {parsingPrompt ? t('me.parsing') : t('me.parse')}
            </button>
          </form>
        </div>

        {/* Structured Meeting Form + Conflict Checker */}
        <form
          onSubmit={(e) => void handleSubmitMeeting(e, false)}
          className="xl:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t('me.schedule')}
            </h2>
            <span className="font-mono text-[11px] text-slate-500">
              {t('me.tz')} {timezone}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.title')}
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('me.phTitle')}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.type')}
              </label>
              <select
                value={meetingType}
                onChange={(e) => setMeetingType(e.target.value as MeetingType)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              >
                {MEETING_TYPES.map((mt) => (
                  <option key={mt.id} value={mt.id}>
                    {t(('me.mt.' + mt.id) as never)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.assignee')}
              </label>
              <select
                required
                value={assignedEmployeeUid}
                onChange={(e) => setAssignedEmployeeUid(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              >
                {teamMembers.map((m) => (
                  <option key={m.uid} value={m.uid}>
                    {m.fullName} ({t(('role.' + String(m.role)) as never)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.dateTime')}
              </label>
              <input
                type="datetime-local"
                required
                value={startLocal}
                onChange={(e) => {
                  setStartLocal(e.target.value);
                  setConflictInfo(null);
                }}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.duration')}
              </label>
              <select
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              >
                {[15, 30, 45, 60, 90, 120].map((d) => (
                  <option key={d} value={d}>
                    {d} {t('me.minutesShort')}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.linkedLead')}
              </label>
              <select
                value={leadId}
                onChange={(e) => setLeadId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t('me.internal')}</option>
                {scopedLeads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.fullName} {l.accountName ? `(${l.accountName})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.guestEmail')}
              </label>
              <input
                type="email"
                value={extraEmail}
                onChange={(e) => setExtraEmail(e.target.value)}
                placeholder="stakeholder@client.com"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.location')}
              </label>
              <input
                type="text"
                value={locationOrLink}
                onChange={(e) => setLocationOrLink(e.target.value)}
                placeholder={t('me.phLoc')}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t('me.agenda')}
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('me.phAgenda')}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          {conflictInfo?.hasConflict && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 space-y-2.5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {t('me.conflict')}
              </div>
              <ul className="space-y-1 text-amber-800">
                {conflictInfo.conflictingMeetings.map((c) => (
                  <li key={c.id}>
                    · Overlaps with <strong>{c.title}</strong> ({c.conflictingParticipants.join(', ')})
                  </li>
                ))}
              </ul>
              {conflictInfo.suggestedSlots.length > 0 && (
                <div className="pt-1">
                  <p className="font-medium text-amber-900 mb-1.5">
                    {t('me.conflictSlots')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {conflictInfo.suggestedSlots.map((slot) => (
                      <button
                        key={slot.startAtIso}
                        type="button"
                        onClick={() => {
                          setStartLocal(toDatetimeLocalValue(slot.startAtIso));
                          setConflictInfo(null);
                        }}
                        className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                      >
                        {slot.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={(e) => void handleSubmitMeeting(e, true)}
                className="rounded-md border border-amber-400 bg-white px-3 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
              >
                Schedule Anyway (Override Conflict)
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            {isManagerOrAdmin ? (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sendEmailInvite}
                  onChange={(e) => setSendEmailInvite(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                {t('me.sendInvite')}
              </label>
            ) : (
              <span className="text-xs text-slate-500">
                Scoped to your personal schedule (Gmail invite delivery is manager-only).
              </span>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCheckAvailability()}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {t('me.checkAvail')}
              </button>
              <button
                type="submit"
                disabled={savingMeeting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />
                {savingMeeting ? t('me.scheduling') : t('me.scheduleMeeting')}
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Meetings & Queue Tabs */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
            {(
              [
                { id: 'upcoming', label: `${t('me.upcoming')} (${upcomingMeetings.length})` },
                { id: 'history', label: `${t('me.history')} (${historyMeetings.length})` },
                ...(isManagerOrAdmin
                  ? [{ id: 'email-queue' as const, label: `${t('me.emailQueue')} (${emailQueue.length})` }]
                  : []),
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === t.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {tab !== 'email-queue' ? (
          (() => {
            const list = tab === 'upcoming' ? upcomingMeetings : historyMeetings;
            if (list.length === 0) {
              return (
                <div className="p-8">
                  <EmptyState
                    title={
                      tab === 'upcoming'
                        ? t('meet.emptyTitle')
                        : 'مفيش اجتماعات مكتملة أو ملغية لسه'
                    }
                    description={t('meet.emptyHint')}
                  />
                </div>
              );
            }
            return (
              <div className="divide-y divide-hairline">
                {list.map((mtg) => (
                  <div
                    key={mtg.id}
                    className="flex flex-wrap items-start justify-between gap-4 px-5 py-4 transition-colors hover:bg-ink-50/[0.03]"
                  >
                    <div className="space-y-2 min-w-0 max-w-2xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-fg">{mtg.title}</h3>
                        <span className="inline-flex items-center rounded-full border border-[#c9a961]/30 bg-[#c9a961]/10 px-2 py-0.5 text-[11px] font-medium text-[#e2c98d]">
                          {(MEETING_TYPE_AR as Record<string, string>)[mtg.meetingType] ??
                            mtg.meetingType.replace('_', ' ')}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                            mtg.status === 'cancelled' || mtg.status === 'no_show'
                              ? 'border-rose-200 bg-rose-50/70 text-rose-700'
                              : mtg.status === 'completed'
                                ? 'border-ink-50/18 bg-ink-50/[0.06] text-ink-200'
                                : 'border-[#c9a961]/35 bg-[#c9a961]/12 text-[#f0d68c]'
                          }`}
                        >
                          {(MEETING_STATUS_AR as Record<string, string>)[mtg.status] ?? mtg.status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#c9a961]/25 bg-[#c9a961]/[0.08] px-2.5 py-1 font-mono text-[11px] tabular-nums text-[#f0d68c]">
                          <CalendarClock className="h-3.5 w-3.5" />
                          {new Date(mtg.startAtIso).toLocaleString('ar-EG', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                            timeZone: mtg.timezone || timezone,
                          })}
                        </span>
                        <span className="inline-flex items-center rounded-lg border border-hairline bg-ink-50/[0.05] px-2.5 py-1 font-mono text-[11px] tabular-nums text-ink-200">
                          {mtg.durationMinutes} دقيقة
                        </span>
                        <span className="inline-flex items-center rounded-lg border border-hairline bg-ink-50/[0.05] px-2.5 py-1 font-mono text-[11px] text-ink-300">
                          {mtg.timezone || timezone}
                        </span>
                      </div>

                      <p className="text-xs text-fg-muted">
                        <Users className="mr-1 inline h-3.5 w-3.5 text-fg-subtle" />
                        المسؤول: <span className="font-medium text-fg">{mtg.assignedEmployeeName}</span>
                        {mtg.leadName ? ` · العميل: ${mtg.leadName}` : ''}
                        {mtg.locationOrLink ? ` · ${mtg.locationOrLink}` : ''}
                      </p>

                      {mtg.emailDeliveryStatus !== 'not_requested' && (
                        <p className="text-[11px] text-fg-subtle">
                          دعوة التقويم:{' '}
                          <span
                            className={`font-semibold ${
                              mtg.emailDeliveryStatus === 'sent'
                                ? 'text-[#e2c98d]'
                                : mtg.emailDeliveryStatus === 'failed'
                                  ? 'text-rose-700'
                                  : 'text-ink-200'
                            }`}
                          >
                            {(EMAIL_STATUS_AR as Record<string, string>)[mtg.emailDeliveryStatus] ??
                              mtg.emailDeliveryStatus}
                          </span>
                          {mtg.lastEmailError ? ` — ${mtg.lastEmailError}` : ''}
                        </p>
                      )}

                      {mtg.outcome && (
                        <div className="mt-2 rounded-xl border border-[#c9a961]/20 bg-ink-50/[0.04] p-3 text-xs text-fg-muted">
                          <p className="font-semibold text-fg">
                            النتيجة ({mtg.outcome.attendance}): {mtg.outcome.summary}
                          </p>
                          {mtg.outcome.nextSteps.length > 0 && (
                            <p className="mt-1 text-fg-muted">
                              الخطوات الجاية: {mtg.outcome.nextSteps.join(' · ')}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {tab === 'upcoming' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setOutcomeTarget(mtg);
                            setAttendance('attended');
                            setOutcomeSummary('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#c9a961]/30 bg-[#c9a961]/10 px-3 py-1.5 text-xs font-medium text-[#f0d68c] hover:bg-[#c9a961]/16 transition-colors"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t('me.recordOutcome')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setCancelTarget(mtg)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/40 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50/70 transition-colors"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {t('me.cancel')}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })()
        ) : emailQueue.length === 0 ? (
          <div className="p-8">
            <EmptyState
              title={t('me.noQueued')}
              description="سجل إرسال الدعوات والتحديثات والإلغاءات بيظهر هنا مع تتبع إعادة المحاولة."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pl-5 pr-3">{t('me.subject')}</th>
                  <th className="py-2.5 px-3">{t('me.recipients')}</th>
                  <th className="py-2.5 px-3">{t('me.status')}</th>
                  <th className="py-2.5 px-3 text-right">{t('me.attempts')}</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">{t('me.action')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {emailQueue.map((item) => (
                  <tr key={item.id}>
                    <td className="py-3 pl-5 pr-3 font-medium text-slate-900">
                      {item.subject}
                      {item.lastError && (
                        <p className="text-[11px] text-rose-600 mt-0.5">{item.lastError}</p>
                      )}
                    </td>
                    <td className="py-3 px-3 text-slate-600">{item.toEmails.join(', ')}</td>
                    <td className="py-3 px-3 font-semibold text-slate-800">{item.status}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      {item.attempts}/{item.maxAttempts}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right">
                      {item.status !== 'sent' && (
                        <button
                          type="button"
                          onClick={() => void handleRetryQueue(item.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                        >
                          <Send className="h-3 w-3" />
                          {t('me.retry')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Record Outcome Modal */}
      <Modal
        open={Boolean(outcomeTarget)}
        onClose={() => setOutcomeTarget(null)}
        title={`Record Outcome · ${outcomeTarget?.title ?? ''}`}
      >
        <form onSubmit={handleRecordOutcome} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {t('me.attendance')}
            </label>
            <select
              value={attendance}
              onChange={(e) =>
                setAttendance(e.target.value as MeetingOutcome['attendance'])
              }
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
            >
              <option value="attended">{t('me.attended')}</option>
              <option value="partial">{t('me.partial')}</option>
              <option value="no_show">{t('me.noshow')}</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {t('me.summary')}
            </label>
            <textarea
              required
              rows={3}
              value={outcomeSummary}
              onChange={(e) => setOutcomeSummary(e.target.value)}
              placeholder={t('me.phSummary')}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Key Decisions (one per line)
            </label>
            <textarea
              rows={2}
              value={outcomeDecisions}
              onChange={(e) => setOutcomeDecisions(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Next Steps (one per line)
            </label>
            <textarea
              rows={2}
              value={outcomeNextSteps}
              onChange={(e) => setOutcomeNextSteps(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          {outcomeTarget?.leadId && (
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={createFollowUpTask}
                onChange={(e) => setCreateFollowUpTask(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Auto-create high-priority follow-up task for {outcomeTarget.leadName}
            </label>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setOutcomeTarget(null)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
            >
              {t('me.close')}
            </button>
            <button
              type="submit"
              disabled={submittingOutcome}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {submittingOutcome ? 'Saving...' : 'Save Outcome'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Cancel Meeting Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Cancel Meeting · ${cancelTarget?.title ?? ''}`}
      >
        <form onSubmit={handleConfirmCancel} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Cancellation Reason (Optional)
            </label>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder={t('me.phReschedule')}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          {isManagerOrAdmin && (
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={sendCancelEmail}
                onChange={(e) => setSendCancelEmail(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              {t('me.sendCancel')}
            </label>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
            >
              {t('me.keep')}
            </button>
            <button
              type="submit"
              disabled={cancelling}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-60"
            >
              {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
            </button>
          </div>
        </form>
      </Modal>
    </motion.div>
  );
}
