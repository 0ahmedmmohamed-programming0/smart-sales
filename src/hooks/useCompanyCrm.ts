import { useEffect, useState } from 'react';
import {
  subscribeToActivities,
  subscribeToFollowUps,
} from '../services/activitiesService';
import {
  subscribeToCompanyInvites,
  subscribeToCompanySettings,
  subscribeToCompanyTeam,
} from '../services/companyService';
import { formatFirebaseError } from '../services/firestoreError';
import { subscribeToLeads } from '../services/leadsService';
import { canManageTeam } from '../services/permissions';
import {
  type ActivityEvent,
  type CompanyInvite,
  type FollowUp,
  type Lead,
  type TeamMember,
  type UserRole,
  type WorkspaceSettings,
} from '../types/crm';

export interface CompanyCrmData {
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  teamMembers: TeamMember[];
  invites: CompanyInvite[];
  settings: WorkspaceSettings;
  loading: boolean;
  error: string | null;
}

const FALLBACK_SETTINGS: WorkspaceSettings = {
  id: 'general',
  companyId: '',
  workspaceName: 'SmartSales AI Workspace',
  companyDomain: '',
  currency: 'USD',
  fiscalYearStart: 'January',
  defaultPipelineView: 'kanban',
  leadAssignmentMode: 'Round Robin',
  digestNotifications: true,
  dealAlerts: true,
  initialized: false,
  updatedAt: '',
};

export function useCompanyCrm(
  companyId: string | null,
  uid: string | null,
  role: UserRole | null
): CompanyCrmData {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [activities, setActivities] = useState<ActivityEvent[]>([]);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [invites, setInvites] = useState<CompanyInvite[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings>(FALLBACK_SETTINGS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!companyId || !uid || !role) {
      setLeads([]);
      setActivities([]);
      setFollowUps([]);
      setTeamMembers([]);
      setInvites([]);
      setSettings(FALLBACK_SETTINGS);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    const handleErr = (err: Error) => {
      setError(formatFirebaseError(err));
      setLoading(false);
    };

    const unsubLeads = subscribeToLeads(
      companyId,
      uid,
      role,
      (rows) => {
        setLeads(rows);
        setLoading(false);
      },
      handleErr
    );

    const unsubActivities = subscribeToActivities(
      companyId,
      uid,
      role,
      (rows) => setActivities(rows),
      handleErr
    );

    const unsubFollowUps = subscribeToFollowUps(
      companyId,
      uid,
      role,
      (rows) => setFollowUps(rows),
      handleErr
    );

    const unsubTeam = subscribeToCompanyTeam(
      companyId,
      (rows) => setTeamMembers(rows),
      handleErr
    );

    const unsubSettings = subscribeToCompanySettings(
      companyId,
      (s) => setSettings(s),
      handleErr
    );

    const unsubInvites = canManageTeam(role)
      ? subscribeToCompanyInvites(
          companyId,
          (rows) => setInvites(rows),
          handleErr
        )
      : () => {};

    return () => {
      unsubLeads();
      unsubActivities();
      unsubFollowUps();
      unsubTeam();
      unsubSettings();
      unsubInvites();
    };
  }, [companyId, uid, role]);

  return {
    leads,
    activities,
    followUps,
    teamMembers,
    invites,
    settings,
    loading,
    error,
  };
}
