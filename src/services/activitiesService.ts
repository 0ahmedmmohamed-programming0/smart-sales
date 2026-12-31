import {
  Timestamp,
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  ActivityEvent,
  ActivityType,
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  Lead,
  UserRole,
} from '../types/crm.ts';
import { FIRESTORE_COLLECTIONS, db } from './firebaseConfig.ts';
import { OperationType, handleFirestoreError } from './firestoreError.ts';
import { canViewAllCompanyLeads } from './permissions.ts';

function requireDb() {
  if (!db) {
    throw new Error('Cloud Firestore is not configured.');
  }
  return db;
}

function toIsoOrNull(value: unknown): string | null {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === 'string' && value.length > 0) return value;
  return null;
}

function toIsoRequired(value: unknown): string {
  return toIsoOrNull(value) ?? new Date().toISOString();
}

export function deriveActivitySummaryI18n(
  summary: string,
  type: ActivityType
): { summaryI18nKey?: string; summaryI18nParams?: Record<string, string | number> } {
  const trimmed = summary.trim();
  if (!trimmed) return {};

  const createdForMatch = /^Lead created in stage ([^.]+?) for (.+?)\.?$/.exec(trimmed);
  if (createdForMatch) {
    return {
      summaryI18nKey: 'actFeed.leadCreatedFor',
      summaryI18nParams: {
        stage: createdForMatch[1].trim(),
        account: createdForMatch[2].trim(),
      },
    };
  }

  const createdMatch = /^Lead created in stage ([^.]+?)\.?$/.exec(trimmed);
  if (createdMatch) {
    return {
      summaryI18nKey: 'actFeed.leadCreated',
      summaryI18nParams: { stage: createdMatch[1].trim() },
    };
  }

  const movedMatch = /^Moved pipeline stage from (.+?) to (.+?)\.?$/.exec(trimmed);
  if (movedMatch) {
    return {
      summaryI18nKey: 'actFeed.stageMoved',
      summaryI18nParams: { from: movedMatch[1].trim(), to: movedMatch[2].trim() },
    };
  }

  const assignedMatch = /^Assigned lead to (.+?)\.?$/.exec(trimmed);
  if (assignedMatch) {
    return {
      summaryI18nKey: 'actFeed.assigned',
      summaryI18nParams: { name: assignedMatch[1].trim() },
    };
  }

  const scheduledMatch = /^Scheduled (call|demo|proposal|email) for (\d{4}-\d{2}-\d{2}) \(([^)]+)\): (.+)$/i.exec(trimmed);
  if (scheduledMatch) {
    return {
      summaryI18nKey: 'actFeed.followUpScheduled',
      summaryI18nParams: {
        type: scheduledMatch[1].toLowerCase(),
        date: scheduledMatch[2],
        time: scheduledMatch[3],
        title: scheduledMatch[4].trim(),
      },
    };
  }

  if (type === 'call' && /^Call logged\.?$/i.test(trimmed)) {
    return { summaryI18nKey: 'actFeed.callLogged' };
  }
  if (type === 'meeting' && /^Meeting logged\.?$/i.test(trimmed)) {
    return { summaryI18nKey: 'actFeed.meetingLogged' };
  }
  if (type === 'note' && /^Note logged\.?$/i.test(trimmed)) {
    return { summaryI18nKey: 'actFeed.noteLogged' };
  }

  return {};
}

export function formatActivitySummary(
  activity: Pick<ActivityEvent, 'summary' | 'summaryI18nKey' | 'summaryI18nParams'>,
  t: (key: never, vars?: Record<string, string | number>) => string
): string {
  if (!activity.summaryI18nKey) return activity.summary;
  const params: Record<string, string | number> = { ...(activity.summaryI18nParams ?? {}) };
  for (const stageKey of ['stage', 'from', 'to']) {
    if (typeof params[stageKey] === 'string') {
      params[stageKey] = t(('stage.' + params[stageKey]) as never);
    }
  }
  if (typeof params.type === 'string') {
    params.type = t(('actFeed.fuType.' + params.type.toLowerCase()) as never);
  }
  return t(activity.summaryI18nKey as never, params);
}

function mapActivity(
  data: Record<string, unknown>,
  id: string,
  companyId: string
): ActivityEvent {
  const type = (data.type as ActivityType) ?? 'note';
  const summary = String(data.summary ?? '');
  const i18n = deriveActivitySummaryI18n(summary, type);
  return {
    id: String(data.id ?? id),
    companyId: String(data.companyId ?? companyId),
    leadId: String(data.leadId ?? ''),
    leadName: String(data.leadName ?? 'Lead'),
    type,
    summary,
    ...i18n,
    previousStatus: String(data.previousStatus ?? ''),
    newStatus: String(data.newStatus ?? ''),
    leadAssignedTo: String(data.leadAssignedTo ?? ''),
    createdBy: String(data.createdBy ?? ''),
    createdByName: String(data.createdByName ?? 'Team Member'),
    createdAt: toIsoRequired(data.createdAt),
  };
}

function mapFollowUp(
  data: Record<string, unknown>,
  id: string,
  companyId: string
): FollowUp {
  return {
    id: String(data.id ?? id),
    companyId: String(data.companyId ?? companyId),
    leadId: String(data.leadId ?? ''),
    leadName: String(data.leadName ?? ''),
    leadAccount: String(data.leadAccount ?? ''),
    assignedTo: String(data.assignedTo ?? ''),
    type: (data.type as FollowUpType) ?? 'Call',
    priority: (data.priority as FollowUpPriority) ?? 'Normal',
    title: String(data.title ?? ''),
    dueDate: String(data.dueDate ?? ''),
    dueTime: String(data.dueTime ?? ''),
    dueAt: toIsoRequired(data.dueAt),
    completed: Boolean(data.completed ?? false),
    completedAt: toIsoOrNull(data.completedAt),
    createdBy: String(data.createdBy ?? ''),
    createdAt: toIsoRequired(data.createdAt),
    updatedAt: toIsoRequired(data.updatedAt),
  };
}

export function subscribeToActivities(
  companyId: string,
  uid: string,
  role: UserRole,
  onData: (activities: ActivityEvent[]) => void,
  onError: (error: Error) => void
): () => void {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.activities}`;
  const col = collection(firestore, path);

  if (canViewAllCompanyLeads(role)) {
    return onSnapshot(
      query(col, limit(100)),
      (snap) => {
        const list = snap.docs.map((d) => mapActivity(d.data(), d.id, companyId));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        onData(list);
      },
      (err) => onError(err)
    );
  }

  const assignedMap = new Map<string, ActivityEvent>();
  const createdMap = new Map<string, ActivityEvent>();

  const emit = () => {
    const merged = new Map<string, ActivityEvent>([...assignedMap, ...createdMap]);
    const list = Array.from(merged.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    onData(list);
  };

  const unsub1 = onSnapshot(
    query(col, where('leadAssignedTo', '==', uid), limit(60)),
    (snap) => {
      assignedMap.clear();
      snap.docs.forEach((d) => assignedMap.set(d.id, mapActivity(d.data(), d.id, companyId)));
      emit();
    },
    (err) => onError(err)
  );

  const unsub2 = onSnapshot(
    query(col, where('createdBy', '==', uid), limit(60)),
    (snap) => {
      createdMap.clear();
      snap.docs.forEach((d) => createdMap.set(d.id, mapActivity(d.data(), d.id, companyId)));
      emit();
    },
    (err) => onError(err)
  );

  return () => {
    unsub1();
    unsub2();
  };
}

export async function recordActivity(params: {
  companyId: string;
  lead: Lead;
  type: Extract<ActivityType, 'call' | 'meeting' | 'note'>;
  summary: string;
  actorUid: string;
  actorName: string;
}): Promise<void> {
  const firestore = requireDb();
  const { companyId, lead, type, summary, actorUid, actorName } = params;
  const activitiesPath = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.activities}`;
  const activityRef = doc(collection(firestore, activitiesPath));
  const leadRef = doc(
    firestore,
    `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.leads}/${lead.id}`
  );

  const batch = writeBatch(firestore);
  batch.set(activityRef, {
    id: activityRef.id,
    companyId,
    leadId: lead.id,
    leadName: lead.fullName,
    type,
    summary: summary.trim(),
    previousStatus: lead.status,
    newStatus: lead.status,
    leadAssignedTo: lead.assignedTo,
    createdBy: actorUid,
    createdByName: actorName,
    createdAt: serverTimestamp(),
  });

  batch.update(leadRef, {
    lastContactAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${activitiesPath}/${activityRef.id}`);
  }
}

export async function recordInternalNote(params: {
  companyId: string;
  lead: Lead;
  summary: string;
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const firestore = requireDb();
  const { companyId, lead, summary, actorUid, actorName } = params;
  const activitiesPath = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.activities}`;
  const activityRef = doc(collection(firestore, activitiesPath));

  const batch = writeBatch(firestore);
  batch.set(activityRef, {
    id: activityRef.id,
    companyId,
    leadId: lead.id,
    leadName: lead.fullName,
    type: 'note',
    summary: summary.trim().slice(0, 2000),
    previousStatus: lead.status,
    newStatus: lead.status,
    leadAssignedTo: lead.assignedTo,
    createdBy: actorUid,
    createdByName: actorName,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return activityRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${activitiesPath}/${activityRef.id}`);
  }
}

export function subscribeToFollowUps(
  companyId: string,
  uid: string,
  role: UserRole,
  onData: (items: FollowUp[]) => void,
  onError: (error: Error) => void
): () => void {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.followUps}`;
  const col = collection(firestore, path);

  if (canViewAllCompanyLeads(role)) {
    return onSnapshot(
      query(col, limit(150)),
      (snap) => {
        const list = snap.docs.map((d) => mapFollowUp(d.data(), d.id, companyId));
        list.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
        onData(list);
      },
      (err) => onError(err)
    );
  }

  const assignedMap = new Map<string, FollowUp>();
  const createdMap = new Map<string, FollowUp>();

  const emit = () => {
    const merged = new Map<string, FollowUp>([...createdMap, ...assignedMap]);
    const list = Array.from(merged.values()).sort((a, b) =>
      a.dueDate.localeCompare(b.dueDate)
    );
    onData(list);
  };

  const unsub1 = onSnapshot(
    query(col, where('assignedTo', '==', uid), limit(100)),
    (snap) => {
      assignedMap.clear();
      snap.docs.forEach((d) => assignedMap.set(d.id, mapFollowUp(d.data(), d.id, companyId)));
      emit();
    },
    (err) => onError(err)
  );

  const unsub2 = onSnapshot(
    query(col, where('createdBy', '==', uid), limit(100)),
    (snap) => {
      createdMap.clear();
      snap.docs.forEach((d) => createdMap.set(d.id, mapFollowUp(d.data(), d.id, companyId)));
      emit();
    },
    (err) => onError(err)
  );

  return () => {
    unsub1();
    unsub2();
  };
}

export async function scheduleFollowUp(params: {
  companyId: string;
  lead: Lead;
  assignedTo: string;
  type: FollowUpType;
  priority: FollowUpPriority;
  title: string;
  dueDate: string;
  dueTime: string;
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const firestore = requireDb();
  const {
    companyId,
    lead,
    assignedTo,
    type,
    priority,
    title,
    dueDate,
    dueTime,
    actorUid,
    actorName,
  } = params;

  const followUpsPath = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.followUps}`;
  const followUpRef = doc(collection(firestore, followUpsPath));
  const leadRef = doc(
    firestore,
    `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.leads}/${lead.id}`
  );
  const activityRef = doc(
    collection(
      firestore,
      `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.activities}`
    )
  );

  const parsedDue = new Date(`${dueDate}T09:00:00`);
  const dueTimestamp = Number.isNaN(parsedDue.getTime())
    ? Timestamp.now()
    : Timestamp.fromDate(parsedDue);

  const batch = writeBatch(firestore);

  batch.set(followUpRef, {
    id: followUpRef.id,
    companyId,
    leadId: lead.id,
    leadName: lead.fullName,
    leadAccount: lead.accountName,
    assignedTo,
    type,
    priority,
    title: title.trim(),
    dueDate,
    dueTime: dueTime.trim() || '10:00 AM',
    dueAt: dueTimestamp,
    completed: false,
    completedAt: null,
    createdBy: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.update(leadRef, {
    nextFollowUpAt: dueTimestamp,
    updatedAt: serverTimestamp(),
  });

  batch.set(activityRef, {
    id: activityRef.id,
    companyId,
    leadId: lead.id,
    leadName: lead.fullName,
    type: 'follow_up',
    summary: `Scheduled ${type.toLowerCase()} for ${dueDate} (${dueTime}): ${title.trim()}`,
    previousStatus: lead.status,
    newStatus: lead.status,
    leadAssignedTo: lead.assignedTo,
    createdBy: actorUid,
    createdByName: actorName,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return followUpRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${followUpsPath}/${followUpRef.id}`);
  }
}

export async function toggleFollowUpCompletion(params: {
  companyId: string;
  followUp: FollowUp;
}): Promise<void> {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.followUps}/${params.followUp.id}`;
  const nextCompleted = !params.followUp.completed;

  const batch = writeBatch(firestore);
  batch.update(doc(firestore, path), {
    completed: nextCompleted,
    completedAt: nextCompleted ? serverTimestamp() : null,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
