import {
  Timestamp,
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type {
  Company,
  CompanyInvite,
  TeamMember,
  UserDirectoryEntry,
  UserRole,
  WorkspaceSettings,
} from '../types/crm.ts';
import { FIRESTORE_COLLECTIONS, db } from './firebaseConfig.ts';
import { OperationType, handleFirestoreError } from './firestoreError.ts';
import { fetchPlatformCompanies } from './platformApi.ts';

function requireDb() {
  if (!db) {
    throw new Error('Cloud Firestore is not configured.');
  }
  return db;
}

export function emailToInviteKey(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .slice(0, 120);
}

export function computeInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function toIsoString(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function generateCompanyId(companyName: string): string {
  const slug = companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `comp_${slug || 'org'}_${suffix}`;
}

function mapCompanyUser(data: Record<string, unknown>): TeamMember {
  const fullName = String(data.fullName ?? 'Team Member');
  return {
    uid: String(data.uid ?? ''),
    companyId: String(data.companyId ?? ''),
    fullName,
    email: String(data.email ?? ''),
    role: (data.role as UserRole) ?? 'sales_rep',
    jobTitle: String(data.jobTitle ?? 'Sales Representative'),
    region: String(data.region ?? 'Global'),
    status: (data.status as TeamMember['status']) ?? 'Active',
    quota: Number(data.quota ?? 100000),
    closedRevenue: Number(data.closedRevenue ?? 0),
    winRate: Number(data.winRate ?? 0),
    avgResponseHours: Number(data.avgResponseHours ?? 0),
    avatarUrl: String(data.avatarUrl ?? ''),
    initials: computeInitials(fullName),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapSettings(data: Record<string, unknown>): WorkspaceSettings {
  return {
    id: String(data.id ?? 'general'),
    companyId: String(data.companyId ?? ''),
    workspaceName: String(data.workspaceName ?? 'Workspace'),
    companyDomain: String(data.companyDomain ?? ''),
    currency: (data.currency as WorkspaceSettings['currency']) ?? 'USD',
    fiscalYearStart: String(data.fiscalYearStart ?? 'January'),
    defaultPipelineView:
      (data.defaultPipelineView as WorkspaceSettings['defaultPipelineView']) ?? 'kanban',
    leadAssignmentMode:
      (data.leadAssignmentMode as WorkspaceSettings['leadAssignmentMode']) ?? 'Round Robin',
    digestNotifications: Boolean(data.digestNotifications ?? true),
    dealAlerts: Boolean(data.dealAlerts ?? true),
    initialized: Boolean(data.initialized ?? true),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export interface ResolvedMembership {
  isSuperAdmin: boolean;
  directory: UserDirectoryEntry | null;
  company: Company | null;
  member: TeamMember | null;
}

export async function resolveUserMembership(uid: string): Promise<ResolvedMembership> {
  const firestore = requireDb();

  // Both reads are independent; running them together saves a full round trip
  // on a cold connection, which is the difference between two waits and one.
  const dirPath = `${FIRESTORE_COLLECTIONS.userDirectory}/${uid}`;
  const [superAdminResult, dirResult] = await Promise.all([
    getDoc(doc(firestore, FIRESTORE_COLLECTIONS.superAdmins, uid))
      .then((snap) => snap.exists())
      // Normal users do not have a superAdmins doc; permission denied or not found means false
      .catch(() => false),
    getDoc(doc(firestore, FIRESTORE_COLLECTIONS.userDirectory, uid))
      .then((snap) => snap)
      .catch((error) => {
        handleFirestoreError(error, OperationType.GET, dirPath);
        return null;
      }),
  ]);

  const superAdmin = superAdminResult;

  if (superAdmin) {
    // Option 1 Zero-Trust: Platform Owners never query tenant company or userDirectory docs via Client SDK.
    return {
      isSuperAdmin: true,
      directory: null,
      company: null,
      member: null,
    };
  }

  let directory: UserDirectoryEntry | null = null;
  const dirSnap = dirResult;
  if (dirSnap && dirSnap.exists()) {
    const raw = dirSnap.data();
    directory = {
      uid: String(raw.uid),
      companyId: String(raw.companyId),
      role: raw.role as UserRole,
      email: String(raw.email),
      createdAt: toIsoString(raw.createdAt),
    };
  }

  if (!directory) {
    return {
      isSuperAdmin: superAdmin,
      directory: null,
      company: null,
      member: null,
    };
  }

  const companyPath = `${FIRESTORE_COLLECTIONS.companies}/${directory.companyId}`;
  const memberPath = `${companyPath}/${FIRESTORE_COLLECTIONS.users}/${uid}`;

  try {
    const [companySnap, memberSnap] = await Promise.all([
      getDoc(doc(firestore, FIRESTORE_COLLECTIONS.companies, directory.companyId)),
      getDoc(
        doc(
          firestore,
          FIRESTORE_COLLECTIONS.companies,
          directory.companyId,
          FIRESTORE_COLLECTIONS.users,
          uid
        )
      ),
    ]);

    if (!companySnap.exists() || !memberSnap.exists()) {
      return {
        isSuperAdmin: superAdmin,
        directory,
        company: null,
        member: null,
      };
    }

    const cData = companySnap.data();
    const company: Company = {
      id: String(cData.id),
      name: String(cData.name),
      domain: String(cData.domain ?? ''),
      ownerId: String(cData.ownerId),
      createdAt: toIsoString(cData.createdAt),
      updatedAt: toIsoString(cData.updatedAt),
    };

    return {
      isSuperAdmin: superAdmin,
      directory,
      company,
      member: mapCompanyUser(memberSnap.data()),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, memberPath);
  }
}

export async function listAllCompaniesForSuperAdmin(): Promise<Company[]> {
  const companies = await fetchPlatformCompanies();
  return companies.map((c) => ({
    id: c.id,
    name: c.name,
    domain: '',
    ownerId: '',
    createdAt: c.createdAt,
    updatedAt: c.createdAt,
  }));
}

export interface RegisterCompanyParams {
  uid: string;
  email: string;
  fullName: string;
  companyName: string;
  companyDomain?: string;
}

/**
 * Safe atomic company initialization:
 * Creates the company document, first Company Admin profile, userDirectory index,
 * and initialized company settings in a single writeBatch.
 * Prevents duplicate initialization and forbids super_admin creation.
 */
export async function registerCompanyAndAdmin(
  params: RegisterCompanyParams
): Promise<ResolvedMembership> {
  const firestore = requireDb();
  const uid = params.uid.trim();
  const normalizedEmail = params.email.trim().toLowerCase().slice(0, 200);
  const cleanFullName = params.fullName.trim().slice(0, 120);
  const cleanCompanyName = params.companyName.trim().slice(0, 120);
  const cleanDomain = (params.companyDomain ?? '').trim().slice(0, 120);

  if (!uid || !normalizedEmail || !cleanFullName || !cleanCompanyName) {
    throw new Error('Full name, verified email, and company name are required.');
  }

  const dirPath = `${FIRESTORE_COLLECTIONS.userDirectory}/${uid}`;
  let existingDir;
  try {
    existingDir = await getDoc(doc(firestore, FIRESTORE_COLLECTIONS.userDirectory, uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, dirPath);
  }

  if (existingDir.exists()) {
    const existingMembership = await resolveUserMembership(uid);
    if (existingMembership.company && existingMembership.member) {
      return existingMembership;
    }
    throw new Error('This account is already initialized with a company workspace.');
  }

  const companyId = generateCompanyId(cleanCompanyName);
  const companyRef = doc(firestore, FIRESTORE_COLLECTIONS.companies, companyId);
  const userRef = doc(
    firestore,
    FIRESTORE_COLLECTIONS.companies,
    companyId,
    FIRESTORE_COLLECTIONS.users,
    uid
  );
  const settingsRef = doc(
    firestore,
    FIRESTORE_COLLECTIONS.companies,
    companyId,
    FIRESTORE_COLLECTIONS.settings,
    'general'
  );
  const dirRef = doc(firestore, FIRESTORE_COLLECTIONS.userDirectory, uid);

  const batch = writeBatch(firestore);

  batch.set(companyRef, {
    id: companyId,
    name: cleanCompanyName,
    domain: cleanDomain,
    ownerId: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(userRef, {
    uid,
    companyId,
    fullName: cleanFullName,
    email: normalizedEmail,
    role: 'company_admin',
    jobTitle: 'Company Admin',
    region: 'Global',
    status: 'Active',
    quota: 250000,
    closedRevenue: 0,
    winRate: 0,
    avgResponseHours: 0,
    avatarUrl: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(settingsRef, {
    id: 'general',
    companyId,
    workspaceName: cleanCompanyName,
    companyDomain: cleanDomain,
    currency: 'USD',
    fiscalYearStart: 'January',
    defaultPipelineView: 'kanban',
    leadAssignmentMode: 'Round Robin',
    digestNotifications: true,
    dealAlerts: true,
    initialized: true,
    updatedAt: serverTimestamp(),
  });

  batch.set(dirRef, {
    uid,
    companyId,
    role: 'company_admin',
    email: normalizedEmail,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `${FIRESTORE_COLLECTIONS.companies}/${companyId}`
    );
  }

  return resolveUserMembership(uid);
}

export async function joinCompanyWithInvite(params: {
  uid: string;
  email: string;
  fullName: string;
  companyId: string;
}): Promise<ResolvedMembership> {
  const firestore = requireDb();
  const uid = params.uid.trim();
  const normalizedCompanyId = params.companyId.trim();
  const normalizedEmail = params.email.trim().toLowerCase().slice(0, 200);
  const inviteId = emailToInviteKey(normalizedEmail);
  const invitePath = `${FIRESTORE_COLLECTIONS.companies}/${normalizedCompanyId}/${FIRESTORE_COLLECTIONS.invites}/${inviteId}`;
  const dirPath = `${FIRESTORE_COLLECTIONS.userDirectory}/${uid}`;

  let existingDir;
  try {
    existingDir = await getDoc(doc(firestore, FIRESTORE_COLLECTIONS.userDirectory, uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, dirPath);
  }
  if (existingDir.exists()) {
    throw new Error('This account already belongs to a company workspace.');
  }

  let inviteSnap;
  try {
    inviteSnap = await getDoc(
      doc(
        firestore,
        FIRESTORE_COLLECTIONS.companies,
        normalizedCompanyId,
        FIRESTORE_COLLECTIONS.invites,
        inviteId
      )
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, invitePath);
  }

  if (!inviteSnap.exists()) {
    throw new Error('No pending invitation found for your email under that Company ID.');
  }

  const inviteData = inviteSnap.data();
  if (inviteData.status !== 'pending') {
    throw new Error('This invitation has already been used or revoked.');
  }

  const assignedRole =
    inviteData.role === 'sales_manager' ? 'sales_manager' : 'sales_rep';

  const batch = writeBatch(firestore);

  batch.update(
    doc(
      firestore,
      FIRESTORE_COLLECTIONS.companies,
      normalizedCompanyId,
      FIRESTORE_COLLECTIONS.invites,
      inviteId
    ),
    { status: 'accepted' }
  );

  batch.set(
    doc(
      firestore,
      FIRESTORE_COLLECTIONS.companies,
      normalizedCompanyId,
      FIRESTORE_COLLECTIONS.users,
      uid
    ),
    {
      uid,
      companyId: normalizedCompanyId,
      fullName: (params.fullName.trim() || String(inviteData.fullName || 'Team Member')).slice(0, 120),
      email: normalizedEmail,
      role: assignedRole,
      jobTitle:
        assignedRole === 'sales_manager' ? 'Sales Manager' : 'Sales Representative',
      region: String(inviteData.region || 'Global').slice(0, 80),
      status: 'Active',
      quota: 150000,
      closedRevenue: 0,
      winRate: 0,
      avgResponseHours: 0,
      avatarUrl: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }
  );

  batch.set(doc(firestore, FIRESTORE_COLLECTIONS.userDirectory, uid), {
    uid,
    companyId: normalizedCompanyId,
    role: assignedRole,
    email: normalizedEmail,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, invitePath);
  }

  return resolveUserMembership(params.uid);
}

export function subscribeToCompanyTeam(
  companyId: string,
  onData: (members: TeamMember[]) => void,
  onError: (err: Error) => void
): () => void {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.users}`;
  const q = query(collection(firestore, path), limit(100));

  return onSnapshot(
    q,
    (snapshot) => {
      const members = snapshot.docs.map((d) => mapCompanyUser(d.data()));
      members.sort((a, b) => a.fullName.localeCompare(b.fullName));
      onData(members);
    },
    (error) => {
      onError(error);
    }
  );
}

export function subscribeToCompanyInvites(
  companyId: string,
  onData: (invites: CompanyInvite[]) => void,
  onError: (err: Error) => void
): () => void {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.invites}`;
  const q = query(collection(firestore, path), limit(100));

  return onSnapshot(
    q,
    (snapshot) => {
      const invites: CompanyInvite[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          companyId: String(data.companyId ?? companyId),
          email: String(data.email ?? ''),
          fullName: String(data.fullName ?? ''),
          role: data.role === 'sales_manager' ? 'sales_manager' : 'sales_rep',
          region: String(data.region ?? 'Global'),
          invitedBy: String(data.invitedBy ?? ''),
          status: (data.status as CompanyInvite['status']) ?? 'pending',
          createdAt: toIsoString(data.createdAt),
        };
      });
      onData(invites);
    },
    (error) => {
      onError(error);
    }
  );
}

export async function createTeamInvite(params: {
  companyId: string;
  invitedBy: string;
  email: string;
  fullName: string;
  role: 'sales_manager' | 'sales_rep';
  region: string;
}): Promise<void> {
  const firestore = requireDb();
  const normalizedEmail = params.email.trim().toLowerCase();
  const inviteId = emailToInviteKey(normalizedEmail);
  const path = `${FIRESTORE_COLLECTIONS.companies}/${params.companyId}/${FIRESTORE_COLLECTIONS.invites}/${inviteId}`;

  const batch = writeBatch(firestore);
  batch.set(
    doc(
      firestore,
      FIRESTORE_COLLECTIONS.companies,
      params.companyId,
      FIRESTORE_COLLECTIONS.invites,
      inviteId
    ),
    {
      id: inviteId,
      companyId: params.companyId,
      email: normalizedEmail,
      fullName: params.fullName.trim(),
      role: params.role,
      region: params.region.trim() || 'Global',
      invitedBy: params.invitedBy,
      status: 'pending',
      createdAt: serverTimestamp(),
    }
  );

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateTeamMember(
  companyId: string,
  targetUid: string,
  updates: Partial<
    Pick<
      TeamMember,
      | 'fullName'
      | 'role'
      | 'jobTitle'
      | 'region'
      | 'status'
      | 'quota'
      | 'closedRevenue'
      | 'winRate'
      | 'avgResponseHours'
    >
  >
): Promise<void> {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.users}/${targetUid}`;
  try {
    await updateDoc(doc(firestore, path), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeToCompanySettings(
  companyId: string,
  onData: (settings: WorkspaceSettings) => void,
  onError: (err: Error) => void
): () => void {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.settings}/general`;
  return onSnapshot(
    doc(firestore, path),
    (snapshot) => {
      if (snapshot.exists()) {
        onData(mapSettings(snapshot.data()));
      }
    },
    (error) => {
      onError(error);
    }
  );
}

export async function updateCompanySettings(
  companyId: string,
  updates: Partial<
    Pick<
      WorkspaceSettings,
      | 'workspaceName'
      | 'companyDomain'
      | 'currency'
      | 'fiscalYearStart'
      | 'defaultPipelineView'
      | 'leadAssignmentMode'
      | 'digestNotifications'
      | 'dealAlerts'
    >
  >
): Promise<void> {
  const firestore = requireDb();
  const path = `${FIRESTORE_COLLECTIONS.companies}/${companyId}/${FIRESTORE_COLLECTIONS.settings}/general`;
  try {
    await updateDoc(doc(firestore, path), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
