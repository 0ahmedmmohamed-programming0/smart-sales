import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  type Lead,
  type LeadPriority,
  type LeadSource,
  type LeadStatus,
  type UserRole,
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

function mapLead(data: Record<string, unknown>, id: string, companyId: string): Lead {
  return {
    id: String(data.id ?? id),
    companyId: String(data.companyId ?? companyId),
    fullName: String(data.fullName ?? ''),
    accountName: String(data.accountName ?? ''),
    roleTitle: String(data.roleTitle ?? ''),
    phone: String(data.phone ?? ''),
    email: String(data.email ?? ''),
    source: (data.source as LeadSource) ?? 'Inbound Web',
    status: (data.status as LeadStatus) ?? 'New',
    assignedTo: String(data.assignedTo ?? ''),
    notes: String(data.notes ?? ''),
    interestedProduct: String(data.interestedProduct ?? ''),
    budget: Number(data.budget ?? 0),
    priority: (data.priority as LeadPriority) ?? 'Normal',
    createdBy: String(data.createdBy ?? ''),
    createdAt: toIsoRequired(data.createdAt),
    updatedAt: toIsoRequired(data.updatedAt),
    lastContactAt: toIsoOrNull(data.lastContactAt),
    nextFollowUpAt: toIsoOrNull(data.nextFollowUpAt),
  };
}

export function subscribeToLeads(
  companyId: string,
  uid: string,
  role: UserRole,
  onData: (leads: Lead[]) => void,
  onError: (error: Error) => void
): () => void {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.leads}`;
  const leadsCol = collection(firestore, path);

  if (canViewAllCompanyLeads(role)) {
    const q = query(leadsCol, limit(200));
    return onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs.map((d) => mapLead(d.data(), d.id, companyId));
        rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        onData(rows);
      },
      (err) => {
        onError(err);
      }
    );
  }

  // Sales Representatives only query leads assigned to or created by them
  const assignedMap = new Map<string, Lead>();
  const createdMap = new Map<string, Lead>();

  const emitMerged = () => {
    const merged = new Map<string, Lead>([...createdMap, ...assignedMap]);
    const list = Array.from(merged.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    onData(list);
  };

  const unsubAssigned = onSnapshot(
    query(leadsCol, where('assignedTo', '==', uid), limit(150)),
    (snap) => {
      assignedMap.clear();
      snap.docs.forEach((d) => {
        assignedMap.set(d.id, mapLead(d.data(), d.id, companyId));
      });
      emitMerged();
    },
    (err) => onError(err)
  );

  const unsubCreated = onSnapshot(
    query(leadsCol, where('createdBy', '==', uid), limit(150)),
    (snap) => {
      createdMap.clear();
      snap.docs.forEach((d) => {
        createdMap.set(d.id, mapLead(d.data(), d.id, companyId));
      });
      emitMerged();
    },
    (err) => onError(err)
  );

  return () => {
    unsubAssigned();
    unsubCreated();
  };
}

export interface CreateLeadInput {
  fullName: string;
  accountName: string;
  roleTitle: string;
  phone: string;
  email: string;
  source: LeadSource;
  status: LeadStatus;
  assignedTo: string;
  notes: string;
  interestedProduct: string;
  budget: number;
  priority: LeadPriority;
}

export async function createLead(params: {
  companyId: string;
  actorUid: string;
  actorName: string;
  input: CreateLeadInput;
}): Promise<string> {
  const firestore = requireDb();
  const { companyId, actorUid, actorName, input } = params;
  const leadsPath = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.leads}`;
  const leadRef = doc(collection(firestore, leadsPath));
  const activityRef = doc(
    collection(
      firestore,
      `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.activities}`
    )
  );

  const batch = writeBatch(firestore);

  const cleanFullName = input.fullName.trim().slice(0, 120);
  const cleanAccountName = input.accountName.trim().slice(0, 120);
  const cleanActorName = (actorName.trim() || 'Team Member').slice(0, 120);
  const cleanBudget = Number.isFinite(Number(input.budget))
    ? Math.max(0, Number(input.budget))
    : 0;

  batch.set(leadRef, {
    id: leadRef.id,
    companyId,
    fullName: cleanFullName,
    accountName: cleanAccountName,
    roleTitle: input.roleTitle.trim().slice(0, 100),
    phone: input.phone.trim().slice(0, 40),
    email: input.email.trim().toLowerCase().slice(0, 200),
    source: input.source,
    status: input.status,
    assignedTo: input.assignedTo.slice(0, 128),
    notes: input.notes.trim().slice(0, 4000),
    interestedProduct: input.interestedProduct.trim().slice(0, 150),
    budget: cleanBudget,
    priority: input.priority,
    createdBy: actorUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastContactAt: null,
    nextFollowUpAt: null,
  });

  batch.set(activityRef, {
    id: activityRef.id,
    companyId,
    leadId: leadRef.id,
    leadName: cleanFullName,
    type: 'note',
    summary: `Lead created in stage ${input.status}${cleanAccountName ? ` for ${cleanAccountName}` : ''}.`.slice(0, 2000),
    previousStatus: '',
    newStatus: input.status,
    leadAssignedTo: input.assignedTo.slice(0, 128),
    createdBy: actorUid,
    createdByName: cleanActorName,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return leadRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${leadsPath}/${leadRef.id}`);
  }
}

export async function updateLead(params: {
  companyId: string;
  leadId: string;
  updates: Partial<CreateLeadInput>;
}): Promise<void> {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.leads}/${params.leadId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (params.updates.fullName !== undefined) payload.fullName = params.updates.fullName.trim().slice(0, 120);
  if (params.updates.accountName !== undefined) payload.accountName = params.updates.accountName.trim().slice(0, 120);
  if (params.updates.roleTitle !== undefined) payload.roleTitle = params.updates.roleTitle.trim().slice(0, 100);
  if (params.updates.phone !== undefined) payload.phone = params.updates.phone.trim().slice(0, 40);
  if (params.updates.email !== undefined) payload.email = params.updates.email.trim().toLowerCase().slice(0, 200);
  if (params.updates.source !== undefined) payload.source = params.updates.source;
  if (params.updates.status !== undefined) payload.status = params.updates.status;
  if (params.updates.assignedTo !== undefined) payload.assignedTo = params.updates.assignedTo.slice(0, 128);
  if (params.updates.notes !== undefined) payload.notes = params.updates.notes.trim().slice(0, 4000);
  if (params.updates.interestedProduct !== undefined) {
    payload.interestedProduct = params.updates.interestedProduct.trim().slice(0, 150);
  }
  if (params.updates.budget !== undefined) {
    const num = Number(params.updates.budget);
    payload.budget = Number.isFinite(num) ? Math.max(0, num) : 0;
  }
  if (params.updates.priority !== undefined) payload.priority = params.updates.priority;

  try {
    await updateDoc(doc(firestore, path), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function assignLead(params: {
  companyId: string;
  lead: Lead;
  newAssigneeUid: string;
  newAssigneeName: string;
  actorUid: string;
  actorName: string;
}): Promise<void> {
  const firestore = requireDb();
  const leadPath = `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.leads}/${params.lead.id}`;
  const activityRef = doc(
    collection(
      firestore,
      `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.activities}`
    )
  );

  const batch = writeBatch(firestore);
  batch.update(doc(firestore, leadPath), {
    assignedTo: params.newAssigneeUid,
    updatedAt: serverTimestamp(),
  });
  batch.set(activityRef, {
    id: activityRef.id,
    companyId: params.companyId,
    leadId: params.lead.id,
    leadName: params.lead.fullName,
    type: 'note',
    summary: `Assigned lead to ${params.newAssigneeName}.`,
    previousStatus: params.lead.status,
    newStatus: params.lead.status,
    leadAssignedTo: params.newAssigneeUid,
    createdBy: params.actorUid,
    createdByName: params.actorName,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, leadPath);
  }
}

export async function changeLeadStatus(params: {
  companyId: string;
  lead: Lead;
  newStatus: LeadStatus;
  actorUid: string;
  actorName: string;
}): Promise<void> {
  if (params.lead.status === params.newStatus) return;

  const firestore = requireDb();
  const leadPath = `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.leads}/${params.lead.id}`;
  const activityRef = doc(
    collection(
      firestore,
      `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.activities}`
    )
  );

  const batch = writeBatch(firestore);
  batch.update(doc(firestore, leadPath), {
    status: params.newStatus,
    lastContactAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(activityRef, {
    id: activityRef.id,
    companyId: params.companyId,
    leadId: params.lead.id,
    leadName: params.lead.fullName,
    type: 'status_change',
    summary: `Moved pipeline stage from ${params.lead.status} to ${params.newStatus}.`,
    previousStatus: params.lead.status,
    newStatus: params.newStatus,
    leadAssignedTo: params.lead.assignedTo,
    createdBy: params.actorUid,
    createdByName: params.actorName,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, leadPath);
  }
}

export async function deleteLead(companyId: string, leadId: string): Promise<void> {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.leads}/${leadId}`;
  try {
    await deleteDoc(doc(firestore, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
