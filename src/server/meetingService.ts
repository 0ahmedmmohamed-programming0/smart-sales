import crypto from 'node:crypto';
import { Type } from '@google/genai';
import { Timestamp } from 'firebase-admin/firestore';
import { assertValidFirestoreId } from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  GeminiUnavailableError,
  generateGeminiStructuredJson,
  isServerGeminiConfigured,
  sanitizeForPrompt,
} from './geminiClient.ts';
import { enqueueAndSendMeetingEmail } from './gmailService.ts';
import type { GmailOAuthConfig } from './gmailService.ts';
import type {
  EmailQueueRecord,
  MeetingConflictInfo,
  MeetingOutcome,
  MeetingParticipant,
  MeetingRecord,
  MeetingStatus,
  MeetingType,
  ParsedMeetingDraft,
  SupportedLanguage,
} from '../types/enterprise.ts';
import type { Lead, TeamMember, UserRole } from '../types/crm.ts';

export const DEFAULT_COMPANY_TIMEZONE = 'Africa/Cairo';

function toIso(val: unknown, fallback = ''): string {
  if (val && typeof val === 'object' && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return fallback;
}

function mapTeamMemberDoc(data: Record<string, unknown>, id: string): TeamMember {
  return {
    uid: String(data.uid ?? id),
    companyId: String(data.companyId ?? ''),
    fullName: String(data.fullName ?? 'Team Member'),
    email: String(data.email ?? '').toLowerCase(),
    role: (data.role as TeamMember['role']) ?? 'sales_rep',
    jobTitle: String(data.jobTitle ?? ''),
    region: String(data.region ?? ''),
    status: (data.status as TeamMember['status']) ?? 'Active',
    quota: Number(data.quota ?? 0),
    closedRevenue: Number(data.closedRevenue ?? 0),
    winRate: Number(data.winRate ?? 0),
    avgResponseHours: Number(data.avgResponseHours ?? 0),
    avatarUrl: String(data.avatarUrl ?? ''),
    initials: String(data.fullName ?? 'TM').slice(0, 2).toUpperCase(),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
  };
}

function mapLeadDoc(data: Record<string, unknown>, id: string): Lead {
  return {
    id: String(data.id ?? id),
    companyId: String(data.companyId ?? ''),
    fullName: String(data.fullName ?? ''),
    accountName: String(data.accountName ?? ''),
    roleTitle: String(data.roleTitle ?? ''),
    phone: String(data.phone ?? ''),
    email: String(data.email ?? '').toLowerCase(),
    source: (data.source as Lead['source']) ?? 'Inbound Web',
    status: (data.status as Lead['status']) ?? 'New',
    assignedTo: String(data.assignedTo ?? ''),
    notes: String(data.notes ?? ''),
    interestedProduct: String(data.interestedProduct ?? ''),
    budget: Number(data.budget ?? 0),
    priority: (data.priority as Lead['priority']) ?? 'Normal',
    createdBy: String(data.createdBy ?? ''),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
    lastContactAt: data.lastContactAt ? toIso(data.lastContactAt) : null,
    nextFollowUpAt: data.nextFollowUpAt ? toIso(data.nextFollowUpAt) : null,
  };
}

function detectLanguage(text: string): SupportedLanguage {
  return /[\u0600-\u06FF]/.test(text) ? 'ar' : 'en';
}

export async function listCompanyTeamForMeetings(
  db: AdminFirestoreLike,
  companyId: string
): Promise<TeamMember[]> {
  const safeCompanyId = assertValidFirestoreId(companyId, 'companyId');
  const snap = await db.collection(`companies/${safeCompanyId}/users`).limit(150).get();
  return snap.docs.map((d) => mapTeamMemberDoc(d.data() ?? {}, d.id));
}

export async function listCompanyMeetings(params: {
  db: AdminFirestoreLike;
  companyId: string;
  limitCount?: number;
}): Promise<MeetingRecord[]> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const snap = await params.db
    .collection(`companies/${safeCompanyId}/meetings`)
    .orderBy('startAtIso', 'desc')
    .limit(params.limitCount ?? 150)
    .get();
  return snap.docs
    .map((d) => d.data() as unknown as MeetingRecord)
    .filter((m) => Boolean(m && m.id));
}

export function checkMeetingConflicts(params: {
  existingMeetings: MeetingRecord[];
  startAtIso: string;
  durationMinutes: number;
  participantEmails: string[];
  assignedEmployeeUid?: string;
  excludeMeetingId?: string;
  timezone?: string;
}): MeetingConflictInfo {
  const startMs = new Date(params.startAtIso).getTime();
  const durationMs = Math.max(15, params.durationMinutes) * 60_000;
  const endMs = startMs + durationMs;
  const targetEmails = new Set(
    params.participantEmails.map((e) => e.trim().toLowerCase()).filter(Boolean)
  );
  const tz = params.timezone || DEFAULT_COMPANY_TIMEZONE;

  const activeMeetings = params.existingMeetings.filter(
    (m) =>
      m.id !== params.excludeMeetingId &&
      m.status !== 'cancelled' &&
      m.status !== 'no_show'
  );

  const findOverlaps = (candStartMs: number, candEndMs: number) => {
    const conflicts: MeetingConflictInfo['conflictingMeetings'] = [];
    for (const m of activeMeetings) {
      const mStart = new Date(m.startAtIso).getTime();
      const mEnd = new Date(m.endAtIso).getTime();
      if (Number.isNaN(mStart) || Number.isNaN(mEnd)) continue;
      if (candStartMs < mEnd && candEndMs > mStart) {
        const overlappingPeople: string[] = [];
        if (
          params.assignedEmployeeUid &&
          m.assignedEmployeeUid === params.assignedEmployeeUid
        ) {
          overlappingPeople.push(m.assignedEmployeeName || m.assignedEmployeeUid);
        }
        for (const p of m.participants ?? []) {
          if (targetEmails.has(p.email.trim().toLowerCase())) {
            overlappingPeople.push(p.name || p.email);
          }
        }
        if (overlappingPeople.length > 0) {
          conflicts.push({
            id: m.id,
            title: m.title,
            startAtIso: m.startAtIso,
            endAtIso: m.endAtIso,
            conflictingParticipants: Array.from(new Set(overlappingPeople)),
          });
        }
      }
    }
    return conflicts;
  };

  const conflictingMeetings = findOverlaps(startMs, endMs);
  const suggestedSlots: MeetingConflictInfo['suggestedSlots'] = [];

  if (conflictingMeetings.length > 0) {
    // Search next 24 slots in 30-minute increments for conflict-free windows
    for (let step = 1; step <= 32 && suggestedSlots.length < 3; step += 1) {
      const slotStartMs = startMs + step * 30 * 60_000;
      const slotEndMs = slotStartMs + durationMs;
      if (findOverlaps(slotStartMs, slotEndMs).length === 0) {
        const slotStartIso = new Date(slotStartMs).toISOString();
        const slotEndIso = new Date(slotEndMs).toISOString();
        const label = new Intl.DateTimeFormat('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZone: tz,
        }).format(new Date(slotStartMs));
        suggestedSlots.push({
          startAtIso: slotStartIso,
          endAtIso: slotEndIso,
          label: `${label} (${tz})`,
        });
      }
    }
  }

  return {
    hasConflict: conflictingMeetings.length > 0,
    conflictingMeetings,
    suggestedSlots,
  };
}

export async function parseNaturalLanguageMeeting(params: {
  db: AdminFirestoreLike;
  companyId: string;
  prompt: string;
  timezone: string;
  actorUid: string;
  actorRole?: UserRole;
  nowMs?: () => number;
  geminiApiKeyOverride?: string | null;
}): Promise<ParsedMeetingDraft> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const tz = params.timezone || DEFAULT_COMPANY_TIMEZONE;
  const language = detectLanguage(params.prompt);
  const now = new Date((params.nowMs ?? Date.now)());

  const [teamSnap, leadsSnap] = await Promise.all([
    params.db.collection(`companies/${safeCompanyId}/users`).limit(100).get(),
    params.db.collection(`companies/${safeCompanyId}/leads`).limit(150).get(),
  ]);

  const rawMembers = teamSnap.docs.map((d) => mapTeamMemberDoc(d.data() ?? {}, d.id));
  const rawLeads = leadsSnap.docs.map((d) => mapLeadDoc(d.data() ?? {}, d.id));
  const isRep = params.actorRole === 'sales_rep';
  const members = isRep
    ? rawMembers.filter((m) => m.uid === params.actorUid)
    : rawMembers;
  const leads = isRep
    ? rawLeads.filter(
        (l) => l.assignedTo === params.actorUid || l.createdBy === params.actorUid
      )
    : rawLeads;

  const cleanPrompt = sanitizeForPrompt(params.prompt, 1200);

  if (isServerGeminiConfigured(params.geminiApiKeyOverride)) {
    const memberRoster = members.map((m) => ({
      uid: m.uid,
      name: m.fullName,
      email: m.email,
      role: m.role,
    }));
    const leadRoster = leads.slice(0, 80).map((l) => ({
      id: l.id,
      fullName: l.fullName,
      accountName: l.accountName,
      email: l.email,
      assignedTo: l.assignedTo,
    }));

    const aiDraft = await generateGeminiStructuredJson<{
      title: string;
      description: string;
      meetingType: MeetingType;
      startAtIso: string;
      durationMinutes: number;
      locationOrLink: string;
      matchedLeadId?: string;
      matchedEmployeeUid?: string;
      extraExternalEmails?: string[];
      confidenceNote: string;
      warnings?: string[];
    }>({
      apiKeyOverride: params.geminiApiKeyOverride,
      systemInstruction: [
        'You are the SmartSales Enterprise Meeting Coordinator parser.',
        'Extract a single structured meeting from the user request (Arabic or English).',
        `Reference current UTC time: ${now.toISOString()}. Company timezone: ${tz}.`,
        'Return startAtIso strictly in ISO-8601 UTC format (ending with Z), accurately converting relative dates like "tomorrow", "غدا", "Thursday 2pm" from the company timezone to UTC.',
        'ONLY match employees from the provided company employee roster by uid, and leads from the provided company leads roster by id. Never invent fake company employees or leads.',
      ].join(' '),
      userPrompt: JSON.stringify({
        requestText: cleanPrompt,
        companyTimezone: tz,
        employees: memberRoster,
        leads: leadRoster,
      }),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          meetingType: {
            type: Type.STRING,
            enum: ['discovery', 'demo', 'proposal_review', 'negotiation', 'internal_sync', 'follow_up'],
          },
          startAtIso: { type: Type.STRING },
          durationMinutes: { type: Type.NUMBER },
          locationOrLink: { type: Type.STRING },
          matchedLeadId: { type: Type.STRING },
          matchedEmployeeUid: { type: Type.STRING },
          extraExternalEmails: { type: Type.ARRAY, items: { type: Type.STRING } },
          confidenceNote: { type: Type.STRING },
          warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: [
          'title',
          'description',
          'meetingType',
          'startAtIso',
          'durationMinutes',
          'locationOrLink',
          'confidenceNote',
        ],
      },
    });

    const matchedLead = aiDraft.matchedLeadId
      ? leads.find((l) => l.id === aiDraft.matchedLeadId)
      : undefined;
    const matchedEmployee =
      (aiDraft.matchedEmployeeUid
        ? members.find((m) => m.uid === aiDraft.matchedEmployeeUid)
        : undefined) ??
      (matchedLead?.assignedTo
        ? members.find((m) => m.uid === matchedLead.assignedTo)
        : undefined) ??
      members.find((m) => m.uid === params.actorUid) ??
      members[0];

    const participants: MeetingParticipant[] = [];
    if (matchedEmployee) {
      participants.push({
        uid: matchedEmployee.uid,
        name: matchedEmployee.fullName,
        email: matchedEmployee.email,
        kind: 'employee',
        rsvpStatus: 'accepted',
      });
    }
    if (matchedLead && matchedLead.email) {
      participants.push({
        name: matchedLead.fullName,
        email: matchedLead.email,
        kind: 'lead',
        rsvpStatus: 'pending',
      });
    }
    for (const extEmail of aiDraft.extraExternalEmails ?? []) {
      const cleanedEmail = extEmail.trim().toLowerCase();
      if (
        cleanedEmail.includes('@') &&
        !participants.some((p) => p.email.toLowerCase() === cleanedEmail)
      ) {
        participants.push({
          name: cleanedEmail.split('@')[0] || cleanedEmail,
          email: cleanedEmail,
          kind: 'external',
          rsvpStatus: 'pending',
        });
      }
    }

    const parsedDate = new Date(aiDraft.startAtIso);
    const safeStartIso = Number.isNaN(parsedDate.getTime())
      ? new Date(now.getTime() + 24 * 60 * 60_000).toISOString()
      : parsedDate.toISOString();

    return {
      title: aiDraft.title || 'Customer Sales Meeting',
      description: aiDraft.description || cleanPrompt,
      meetingType: aiDraft.meetingType || 'discovery',
      startAtIso: safeStartIso,
      durationMinutes: Math.min(240, Math.max(15, Number(aiDraft.durationMinutes || 30))),
      timezone: tz,
      locationOrLink: aiDraft.locationOrLink || 'Online Meeting',
      matchedLeadId: matchedLead?.id,
      matchedLeadName: matchedLead?.fullName,
      matchedEmployeeUid: matchedEmployee?.uid,
      matchedEmployeeName: matchedEmployee?.fullName,
      participants,
      language,
      confidenceNote: aiDraft.confidenceNote,
      warnings: Array.isArray(aiDraft.warnings) ? aiDraft.warnings : [],
    };
  }

  throw new GeminiUnavailableError(
    'GEMINI_NOT_CONFIGURED',
    'Natural-language meeting parsing requires GEMINI_API_KEY configured on the server.'
  );
}

export async function createOrUpdateMeeting(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorName: string;
  actorEmail: string;
  input: {
    meetingId?: string;
    title: string;
    description?: string;
    meetingType: MeetingType;
    startAtIso: string;
    durationMinutes: number;
    timezone?: string;
    locationOrLink?: string;
    leadId?: string;
    assignedEmployeeUid: string;
    participants?: MeetingParticipant[];
    sendEmailInvite?: boolean;
    allowOverlapOverride?: boolean;
  };
  oauthConfigOverride?: Partial<GmailOAuthConfig>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}): Promise<{
  meeting: MeetingRecord;
  conflictInfo: MeetingConflictInfo;
  emailQueue?: EmailQueueRecord;
  blockedByConflict: boolean;
}> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const now = (params.nowMs ?? Date.now)();
  const nowIso = new Date(now).toISOString();

  const startDate = new Date(params.input.startAtIso);
  if (Number.isNaN(startDate.getTime())) {
    throw new Error('INVALID_MEETING_TIME: Valid ISO start date/time is required.');
  }
  const durationMinutes = Math.min(480, Math.max(15, Number(params.input.durationMinutes || 30)));
  const startAtIso = startDate.toISOString();
  const endAtIso = new Date(startDate.getTime() + durationMinutes * 60_000).toISOString();
  const timezone = params.input.timezone?.trim() || DEFAULT_COMPANY_TIMEZONE;

  const [team, existingMeetings, leadSnap] = await Promise.all([
    listCompanyTeamForMeetings(params.db, safeCompanyId),
    listCompanyMeetings({ db: params.db, companyId: safeCompanyId }),
    params.input.leadId
      ? params.db
          .doc(
            `companies/${safeCompanyId}/leads/${assertValidFirestoreId(
              params.input.leadId,
              'leadId'
            )}`
          )
          .get()
      : Promise.resolve(null),
  ]);

  const assignedEmployee = team.find(
    (m) => m.uid === params.input.assignedEmployeeUid
  );
  if (!assignedEmployee) {
    throw new Error(
      'INVALID_COMPANY_EMPLOYEE: Assigned employee must belong to your company.'
    );
  }

  let matchedLead: Lead | null = null;
  if (leadSnap && leadSnap.exists) {
    matchedLead = mapLeadDoc(leadSnap.data() ?? {}, leadSnap.id);
    if (matchedLead.companyId && matchedLead.companyId !== safeCompanyId) {
      throw new Error('TENANT_ISOLATION_VIOLATION: Cross-company lead reference blocked.');
    }
  }

  const participantsMap = new Map<string, MeetingParticipant>();
  participantsMap.set(assignedEmployee.email.toLowerCase(), {
    uid: assignedEmployee.uid,
    name: assignedEmployee.fullName,
    email: assignedEmployee.email,
    kind: 'employee',
    rsvpStatus: 'accepted',
  });
  if (matchedLead?.email) {
    participantsMap.set(matchedLead.email.toLowerCase(), {
      name: matchedLead.fullName,
      email: matchedLead.email,
      kind: 'lead',
      rsvpStatus: 'pending',
    });
  }
  for (const p of params.input.participants ?? []) {
    const email = p.email.trim().toLowerCase();
    if (!email.includes('@')) continue;
    if (!participantsMap.has(email)) {
      participantsMap.set(email, {
        uid: p.uid,
        name: p.name.trim() || email.split('@')[0],
        email,
        kind: p.kind || 'external',
        rsvpStatus: p.rsvpStatus || 'pending',
      });
    }
  }
  const participants = Array.from(participantsMap.values());

  const conflictInfo = checkMeetingConflicts({
    existingMeetings,
    startAtIso,
    durationMinutes,
    participantEmails: participants.map((p) => p.email),
    assignedEmployeeUid: assignedEmployee.uid,
    excludeMeetingId: params.input.meetingId,
    timezone,
  });

  if (conflictInfo.hasConflict && !params.input.allowOverlapOverride) {
    const draftMeeting: MeetingRecord = {
      id: params.input.meetingId ?? 'pending_conflict',
      companyId: safeCompanyId,
      title: params.input.title.trim().slice(0, 200),
      description: (params.input.description ?? '').trim().slice(0, 2000),
      meetingType: params.input.meetingType,
      status: 'scheduled',
      startAtIso,
      endAtIso,
      durationMinutes,
      timezone,
      locationOrLink: (params.input.locationOrLink ?? '').trim().slice(0, 300),
      leadId: matchedLead?.id,
      leadName: matchedLead?.fullName,
      organizerUid: params.actorUid,
      organizerName: params.actorName,
      organizerEmail: params.actorEmail,
      assignedEmployeeUid: assignedEmployee.uid,
      assignedEmployeeName: assignedEmployee.fullName,
      participants,
      icsUid: '',
      sequence: 1,
      emailDeliveryStatus: 'not_requested',
      createdByUid: params.actorUid,
      createdByName: params.actorName,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return {
      meeting: draftMeeting,
      conflictInfo,
      blockedByConflict: true,
    };
  }

  let existingMeeting: MeetingRecord | undefined;
  if (params.input.meetingId) {
    const safeMid = assertValidFirestoreId(params.input.meetingId, 'meetingId');
    const snap = await params.db
      .doc(`companies/${safeCompanyId}/meetings/${safeMid}`)
      .get();
    if (snap.exists) {
      existingMeeting = snap.data() as unknown as MeetingRecord;
    }
  }

  const meetingId =
    existingMeeting?.id ??
    `mtg_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const isReschedule = Boolean(
    existingMeeting &&
      (existingMeeting.startAtIso !== startAtIso ||
        existingMeeting.durationMinutes !== durationMinutes)
  );
  const sequence = existingMeeting ? existingMeeting.sequence + 1 : 1;

  const meeting: MeetingRecord = {
    id: meetingId,
    companyId: safeCompanyId,
    title: params.input.title.trim().slice(0, 200),
    description: (params.input.description ?? '').trim().slice(0, 2000),
    meetingType: params.input.meetingType,
    status: isReschedule ? 'rescheduled' : existingMeeting?.status ?? 'scheduled',
    startAtIso,
    endAtIso,
    durationMinutes,
    timezone,
    locationOrLink: (params.input.locationOrLink ?? 'Online Meeting').trim().slice(0, 300),
    leadId: matchedLead?.id ?? existingMeeting?.leadId,
    leadName: matchedLead?.fullName ?? existingMeeting?.leadName,
    organizerUid: existingMeeting?.organizerUid ?? params.actorUid,
    organizerName: existingMeeting?.organizerName ?? params.actorName,
    organizerEmail: existingMeeting?.organizerEmail ?? params.actorEmail,
    assignedEmployeeUid: assignedEmployee.uid,
    assignedEmployeeName: assignedEmployee.fullName,
    participants,
    icsUid: existingMeeting?.icsUid ?? `${meetingId}@smartsales.ai`,
    sequence,
    emailDeliveryStatus: params.input.sendEmailInvite ? 'queued' : 'not_requested',
    sourceLanguage: detectLanguage(params.input.title),
    createdByUid: existingMeeting?.createdByUid ?? params.actorUid,
    createdByName: existingMeeting?.createdByName ?? params.actorName,
    createdAt: existingMeeting?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  let emailQueue: EmailQueueRecord | undefined;
  if (params.input.sendEmailInvite) {
    emailQueue = await enqueueAndSendMeetingEmail({
      db: params.db,
      companyId: safeCompanyId,
      meeting,
      eventType: existingMeeting ? 'update' : 'invite',
      actorUid: params.actorUid,
      oauthConfigOverride: params.oauthConfigOverride,
      fetchFn: params.fetchFn,
      nowMs: params.nowMs,
    });
    meeting.emailDeliveryStatus =
      emailQueue.status === 'sending' ? 'queued' : emailQueue.status;
    meeting.lastEmailError = emailQueue.lastError || undefined;
  }

  await params.db
    .doc(`companies/${safeCompanyId}/meetings/${meeting.id}`)
    .set(meeting as unknown as Record<string, unknown>);

  // Log CRM activity if linked to a lead
  if (meeting.leadId && meeting.leadName) {
    const actId = `act_mtg_${now}_${crypto.randomBytes(3).toString('hex')}`;
    await params.db
      .doc(`companies/${safeCompanyId}/activities/${actId}`)
      .create({
        id: actId,
        companyId: safeCompanyId,
        leadId: meeting.leadId,
        leadName: meeting.leadName,
        type: 'meeting',
        summary: `${existingMeeting ? 'Updated' : 'Scheduled'} meeting "${meeting.title}" with ${meeting.assignedEmployeeName} for ${startAtIso}.`,
        previousStatus: matchedLead?.status ?? '',
        newStatus: matchedLead?.status ?? '',
        leadAssignedTo: meeting.assignedEmployeeUid,
        createdBy: params.actorUid,
        createdByName: params.actorName,
        createdAt: Timestamp.fromDate(new Date(now)),
      });
  }

  return {
    meeting,
    conflictInfo,
    emailQueue,
    blockedByConflict: false,
  };
}

export async function cancelCompanyMeeting(params: {
  db: AdminFirestoreLike;
  companyId: string;
  meetingId: string;
  actorUid: string;
  actorName: string;
  sendCancelEmail?: boolean;
  reason?: string;
  oauthConfigOverride?: Partial<GmailOAuthConfig>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}): Promise<{ meeting: MeetingRecord; emailQueue?: EmailQueueRecord }> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const safeMid = assertValidFirestoreId(params.meetingId, 'meetingId');
  const ref = params.db.doc(`companies/${safeCompanyId}/meetings/${safeMid}`);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new Error('MEETING_NOT_FOUND: Meeting not found.');
  }
  const current = snap.data() as unknown as MeetingRecord;
  const nowIso = new Date((params.nowMs ?? Date.now)()).toISOString();

  const updated: MeetingRecord = {
    ...current,
    status: 'cancelled',
    sequence: (current.sequence ?? 1) + 1,
    description: params.reason
      ? `${current.description ? `${current.description}\n\n` : ''}Cancellation reason: ${params.reason}`
      : current.description,
    updatedAt: nowIso,
  };

  let emailQueue: EmailQueueRecord | undefined;
  if (params.sendCancelEmail) {
    emailQueue = await enqueueAndSendMeetingEmail({
      db: params.db,
      companyId: safeCompanyId,
      meeting: updated,
      eventType: 'cancel',
      actorUid: params.actorUid,
      oauthConfigOverride: params.oauthConfigOverride,
      fetchFn: params.fetchFn,
      nowMs: params.nowMs,
    });
    updated.emailDeliveryStatus =
      emailQueue.status === 'sending' ? 'queued' : emailQueue.status;
    updated.lastEmailError = emailQueue.lastError || undefined;
  }

  await ref.set(updated as unknown as Record<string, unknown>);
  return { meeting: updated, emailQueue };
}

export async function recordMeetingOutcomeAndFollowUp(params: {
  db: AdminFirestoreLike;
  companyId: string;
  meetingId: string;
  actorUid: string;
  actorName: string;
  attendance: MeetingOutcome['attendance'];
  summary: string;
  keyDecisions?: string[];
  nextSteps?: string[];
  createFollowUpTask?: boolean;
  followUpTitle?: string;
  followUpDueDate?: string;
  nowMs?: () => number;
}): Promise<{ meeting: MeetingRecord; followUpId?: string }> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const safeMid = assertValidFirestoreId(params.meetingId, 'meetingId');
  const ref = params.db.doc(`companies/${safeCompanyId}/meetings/${safeMid}`);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new Error('MEETING_NOT_FOUND: Meeting not found.');
  }
  const current = snap.data() as unknown as MeetingRecord;
  const now = (params.nowMs ?? Date.now)();
  const nowIso = new Date(now).toISOString();

  let followUpId: string | undefined;
  if (params.createFollowUpTask && current.leadId) {
    followUpId = `fu_mtg_${now}_${crypto.randomBytes(3).toString('hex')}`;
    const dueDate =
      params.followUpDueDate ||
      new Date(now + 2 * 24 * 60 * 60_000).toISOString().slice(0, 10);
    const dueTime = '10:00 AM';
    const dueAtDate = new Date(`${dueDate}T10:00:00Z`);

    await params.db
      .doc(`companies/${safeCompanyId}/followUps/${followUpId}`)
      .create({
        id: followUpId,
        companyId: safeCompanyId,
        leadId: current.leadId,
        leadName: current.leadName || 'Lead',
        leadAccount: current.leadName || '',
        assignedTo: current.assignedEmployeeUid,
        type: 'Call',
        priority: 'High',
        title: (
          params.followUpTitle?.trim() ||
          `Post-meeting follow-up: ${current.title}`
        ).slice(0, 240),
        dueDate,
        dueTime,
        dueAt: Timestamp.fromDate(dueAtDate),
        completed: false,
        completedAt: null,
        createdBy: params.actorUid,
        createdAt: Timestamp.fromDate(new Date(now)),
        updatedAt: Timestamp.fromDate(new Date(now)),
      });
  }

  const nextStatus: MeetingStatus =
    params.attendance === 'no_show' ? 'no_show' : 'completed';

  const outcome: MeetingOutcome = {
    attendance: params.attendance,
    summary: params.summary.trim().slice(0, 2000),
    keyDecisions: (params.keyDecisions ?? []).map((s) => s.trim()).filter(Boolean),
    nextSteps: (params.nextSteps ?? []).map((s) => s.trim()).filter(Boolean),
    followUpCreatedId: followUpId,
    recordedByUid: params.actorUid,
    recordedByName: params.actorName,
    recordedAt: nowIso,
  };

  const updated: MeetingRecord = {
    ...current,
    status: nextStatus,
    outcome,
    updatedAt: nowIso,
  };

  await ref.set(updated as unknown as Record<string, unknown>);

  if (current.leadId && current.leadName) {
    const actId = `act_out_${now}_${crypto.randomBytes(3).toString('hex')}`;
    await params.db
      .doc(`companies/${safeCompanyId}/activities/${actId}`)
      .create({
        id: actId,
        companyId: safeCompanyId,
        leadId: current.leadId,
        leadName: current.leadName,
        type: 'meeting',
        summary: `Meeting "${current.title}" (${params.attendance}): ${outcome.summary}`,
        previousStatus: '',
        newStatus: '',
        leadAssignedTo: current.assignedEmployeeUid,
        createdBy: params.actorUid,
        createdByName: params.actorName,
        createdAt: Timestamp.fromDate(new Date(now)),
      });
  }

  return { meeting: updated, followUpId };
}
