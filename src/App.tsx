import { useCallback, useMemo, useState } from 'react';
import {
  AuthPortalView,
  CompanyOnboardingView,
  EmailVerificationView,
  FirebaseSetupRequiredView,
} from './components/auth/AuthScreens';
import { Sidebar } from './components/layout/Sidebar';
import { Topbar } from './components/layout/Topbar';
import {
  DrawerActionIntent,
  LeadDetailDrawer,
} from './components/leads/LeadDetailDrawer';
import { LeadFormModal } from './components/leads/LeadFormModal';
import { PlatformOwnerConsole } from './components/platform/PlatformOwnerConsole';
import { ErrorBanner } from './components/ui/DataState';
import { useAgentOrchestration } from './hooks/useAgentOrchestration';
import { useAuthSession } from './hooks/useAuthSession';
import { useCompanyCrm } from './hooks/useCompanyCrm';
import { useIntegrations } from './hooks/useIntegrations';
import { useMarketplace } from './hooks/useMarketplace';
import { useWorkflowAutomation } from './hooks/useWorkflowAutomation';
import { AgentsPage } from './pages/AgentsPage';
import { AiAssistantPage } from './pages/AiAssistantPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AutomationsPage } from './pages/AutomationsPage';
import { FollowUpsPage } from './pages/FollowUpsPage';
import { IntegrationsPage } from './pages/IntegrationsPage';
import { LeadsPage } from './pages/LeadsPage';
import { MarketplacePage } from './pages/MarketplacePage';
import { OverviewPage } from './pages/OverviewPage';
import { PipelinePage } from './pages/PipelinePage';
import { SettingsPage } from './pages/SettingsPage';
import { TeamPage } from './pages/TeamPage';
import {
  recordActivity,
  recordInternalNote,
  scheduleFollowUp,
  toggleFollowUpCompletion,
} from './services/activitiesService';
import { signOutUser } from './services/authService';
import {
  computeInitials,
  createTeamInvite,
  updateCompanySettings,
  updateTeamMember,
} from './services/companyService';
import { formatFirebaseError } from './services/firestoreError';
import {
  CreateLeadInput,
  assignLead,
  changeLeadStatus,
  createLead,
  deleteLead,
  updateLead,
} from './services/leadsService';
import {
  ActivityEvent,
  ActivityType,
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  Lead,
  LeadStatus,
  NavRoute,
  NotificationItem,
  TeamMember,
  WorkspaceSettings,
} from './types/crm';
import {
  computeDashboardIntelligenceSummary,
  evaluateLeadsMap,
} from './services/leadIntelligence';
import { evaluatePerformanceIntelligence } from './services/salesPerformanceIntelligence';
import { evaluatePredictiveIntelligence } from './services/predictiveIntelligence';
import {
  LeadTemperature,
  RecommendedActionType,
} from './types/intelligence';
import { computeMonthlyPerformance } from './utils/analytics';
import { formatRelativeTime } from './utils/formatters';

const PAGE_TITLES: Record<NavRoute, string> = {
  overview: 'Overview',
  leads: 'Leads',
  pipeline: 'Sales Pipeline',
  'follow-ups': 'Follow-ups',
  automations: 'Automations',
  integrations: 'Integrations',
  marketplace: 'Marketplace',
  team: 'Team Members',
  analytics: 'Analytics',
  'ai-assistant': 'AI Assistant',
  agents: 'AI Agents',
  settings: 'Settings',
};

export default function App() {
  const session = useAuthSession();

  const [activeRoute, setActiveRoute] = useState<NavRoute>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');

  const [leadModalOpen, setLeadModalOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [defaultModalStatus, setDefaultModalStatus] = useState<LeadStatus>('New');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [drawerActionIntent, setDrawerActionIntent] =
    useState<DrawerActionIntent>(null);
  const [leadsTempFilter, setLeadsTempFilter] = useState<LeadTemperature | 'All'>('All');
  const [leadsInterventionOnly, setLeadsInterventionOnly] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [readNotificationIds, setReadNotificationIds] = useState<Set<string>>(
    () => new Set()
  );

  const isPlatformOwner = Boolean(session.membership?.isSuperAdmin);
  const tenantCompanyId = isPlatformOwner ? null : session.activeCompanyId;

  const effectiveRole = isPlatformOwner
    ? 'super_admin'
    : session.membership?.member?.role ?? null;

  const crm = useCompanyCrm(
    tenantCompanyId,
    session.user?.uid ?? null,
    effectiveRole
  );

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    window.setTimeout(() => {
      setToastMessage((curr) => (curr === message ? null : curr));
    }, 2800);
  }, []);

  const currentMember: TeamMember | null = useMemo(() => {
    if (session.membership?.member) return session.membership.member;
    if (session.membership?.isSuperAdmin && session.user) {
      const displayName = session.user.displayName || 'Super Admin';
      return {
        uid: session.user.uid,
        companyId: session.activeCompanyId ?? '',
        fullName: displayName,
        email: session.user.email ?? '',
        role: 'super_admin',
        jobTitle: 'Platform Super Admin',
        region: 'Global',
        status: 'Active',
        quota: 0,
        closedRevenue: 0,
        winRate: 0,
        avgResponseHours: 0,
        avatarUrl: '',
        initials: computeInitials(displayName),
        createdAt: '',
        updatedAt: '',
      };
    }
    return null;
  }, [session.membership, session.user, session.activeCompanyId]);

  const notifications: NotificationItem[] = useMemo(() => {
    const items: NotificationItem[] = [];

    crm.followUps
      .filter((f) => !f.completed)
      .slice(0, 3)
      .forEach((f) => {
        const id = `notif-fu-${f.id}`;
        items.push({
          id,
          title: `${f.type} scheduled: ${f.leadName}`,
          detail: `${f.title} (${f.dueDate} · ${f.dueTime})`,
          timeAgo: f.dueDate,
          read: readNotificationIds.has(id),
          targetRoute: 'follow-ups',
        });
      });

    crm.activities.slice(0, 3).forEach((act) => {
      const id = `notif-act-${act.id}`;
      items.push({
        id,
        title: `${act.createdByName} · ${act.leadName}`,
        detail: act.summary,
        timeAgo: formatRelativeTime(act.createdAt),
        read: readNotificationIds.has(id),
        targetRoute: 'leads',
      });
    });

    return items;
  }, [crm.followUps, crm.activities, readNotificationIds]);

  const monthlyData = useMemo(
    () => computeMonthlyPerformance(crm.leads, 8),
    [crm.leads]
  );

  const intelligenceMap = useMemo(
    () => evaluateLeadsMap(crm.leads, crm.activities, crm.followUps),
    [crm.leads, crm.activities, crm.followUps]
  );

  const intelligenceSummary = useMemo(
    () =>
      computeDashboardIntelligenceSummary(
        crm.leads,
        intelligenceMap,
        crm.followUps
      ),
    [crm.leads, intelligenceMap, crm.followUps]
  );

  const performanceReport = useMemo(
    () =>
      evaluatePerformanceIntelligence({
        leads: crm.leads,
        activities: crm.activities,
        followUps: crm.followUps,
        teamMembers: crm.teamMembers,
        intelligenceMap,
        viewerUid: currentMember?.uid ?? '',
        viewerRole: currentMember?.role ?? 'sales_rep',
      }),
    [
      crm.leads,
      crm.activities,
      crm.followUps,
      crm.teamMembers,
      intelligenceMap,
      currentMember,
    ]
  );

  const predictiveReport = useMemo(
    () =>
      evaluatePredictiveIntelligence({
        companyId: tenantCompanyId ?? '',
        leads: crm.leads,
        activities: crm.activities,
        followUps: crm.followUps,
        teamMembers: crm.teamMembers,
        viewerUid: currentMember?.uid ?? '',
        viewerRole: currentMember?.role ?? 'sales_rep',
      }),
    [
      tenantCompanyId,
      crm.leads,
      crm.activities,
      crm.followUps,
      crm.teamMembers,
      currentMember,
    ]
  );

  const selectedLead = crm.leads.find((l) => l.id === selectedLeadId) ?? null;
  const selectedLeadIntelligence = selectedLead
    ? intelligenceMap.get(selectedLead.id) ?? null
    : null;
  const selectedLeadConversionPrediction = selectedLead
    ? predictiveReport.conversionPredictionsMap.get(selectedLead.id) ?? null
    : null;
  const selectedLeadRiskPrediction = selectedLead
    ? predictiveReport.riskPredictionsMap.get(selectedLead.id) ?? null
    : null;

  const automation = useWorkflowAutomation({
    companyId: tenantCompanyId,
    currentMember,
    leads: crm.leads,
    activities: crm.activities,
    followUps: crm.followUps,
    teamMembers: crm.teamMembers,
    intelligenceMap,
    onExecutionToast: showToast,
  });

  const integrations = useIntegrations({
    companyId: tenantCompanyId,
    currentMember,
    leads: crm.leads,
    onCreateImportedLead: async (input) => {
      if (!session.activeCompanyId || !currentMember) {
        throw new Error('Workspace session is not active.');
      }
      return createLead({
        companyId: session.activeCompanyId,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
        input,
      });
    },
    onUpdateImportedLead: async (leadId, updates) => {
      if (!session.activeCompanyId) {
        throw new Error('Workspace session is not active.');
      }
      await updateLead({
        companyId: session.activeCompanyId,
        leadId,
        updates,
      });
    },
    onNotify: showToast,
  });

  const marketplace = useMarketplace({
    companyId: tenantCompanyId,
    currentMember,
    currency: crm.settings.currency,
    leads: crm.leads,
    activities: crm.activities,
    followUps: crm.followUps,
    intelligenceMap,
    performanceReport,
    predictiveReport,
    integrationConnections: integrations.connectionsMap,
    provenanceMap: integrations.provenanceMap,
    onScheduleFollowUp: async (params) => {
      if (!session.activeCompanyId || !currentMember) {
        throw new Error('Workspace session is not active.');
      }
      const id = await scheduleFollowUp({
        companyId: session.activeCompanyId,
        ...params,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
      });
      showToast(`Scheduled ${params.type} for ${params.lead.fullName}`);
      return id;
    },
    onNotify: showToast,
  });

  const agents = useAgentOrchestration({
    companyId: tenantCompanyId,
    currentMember,
    currency: crm.settings.currency,
    leads: crm.leads,
    activities: crm.activities,
    followUps: crm.followUps,
    teamMembers: crm.teamMembers,
    intelligenceMap,
    performanceReport,
    predictiveReport,
    integrationConnections: integrations.connectionsMap,
    provenanceMap: integrations.provenanceMap,
    writeHandlers: {
      onCreateFollowUp: async (p) => {
        if (!session.activeCompanyId || !currentMember) {
          throw new Error('Workspace session is not active.');
        }
        return scheduleFollowUp({
          companyId: session.activeCompanyId,
          ...p,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
        });
      },
      onCreateInternalNote: async (p) => {
        if (!session.activeCompanyId || !currentMember) {
          throw new Error('Workspace session is not active.');
        }
        return recordInternalNote({
          companyId: session.activeCompanyId,
          lead: p.lead,
          summary: p.summary,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
        });
      },
      onAssignLead: async (p) => {
        if (!session.activeCompanyId || !currentMember) {
          throw new Error('Workspace session is not active.');
        }
        await assignLead({
          companyId: session.activeCompanyId,
          lead: p.lead,
          newAssigneeUid: p.newAssigneeUid,
          newAssigneeName: p.newAssigneeName,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
        });
      },
      onUpdateLeadPriority: async (p) => {
        if (!session.activeCompanyId) {
          throw new Error('Workspace session is not active.');
        }
        await updateLead({
          companyId: session.activeCompanyId,
          leadId: p.lead.id,
          updates: { priority: p.priority },
        });
      },
      onChangeLeadStatus: async (p) => {
        if (!session.activeCompanyId || !currentMember) {
          throw new Error('Workspace session is not active.');
        }
        await changeLeadStatus({
          companyId: session.activeCompanyId,
          lead: p.lead,
          newStatus: p.newStatus,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
        });
      },
    },
    onNotify: showToast,
  });

  const combinedNotifications: NotificationItem[] = useMemo(() => {
    const autoItems: NotificationItem[] = automation.automationNotifications
      .slice(0, 6)
      .map((an) => ({
        id: an.id,
        title: an.title,
        detail: an.detail,
        timeAgo: formatRelativeTime(an.createdAt),
        read: readNotificationIds.has(an.id),
        targetRoute: an.targetRoute,
      }));
    return [...autoItems, ...notifications].slice(0, 12);
  }, [automation.automationNotifications, notifications, readNotificationIds]);

  // -------------------------------------------------------------------------
  // Auth & Tenant Gate Rendering
  // -------------------------------------------------------------------------
  if (!session.configured) {
    return <FirebaseSetupRequiredView />;
  }

  if (!session.authReady || session.membershipLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-5 text-center shadow-xs">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
          <p className="mt-3 text-xs font-medium text-slate-600">
            Loading SmartSales AI workspace...
          </p>
        </div>
      </div>
    );
  }

  if (!session.user) {
    return <AuthPortalView connectionError={session.connectionError} />;
  }

  if (!session.user.emailVerified) {
    return (
      <EmailVerificationView
        user={session.user}
        onRefreshStatus={session.refreshSession}
      />
    );
  }

  if (session.membershipError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md space-y-4">
          <ErrorBanner
            message={session.membershipError}
            onRetry={session.refreshSession}
          />
          <button
            type="button"
            onClick={() => signOutUser()}
            className="w-full rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  if (isPlatformOwner && session.user) {
    return (
      <PlatformOwnerConsole
        user={session.user}
        onSignOut={() => signOutUser()}
      />
    );
  }

  if (!session.activeCompanyId || !currentMember) {
    return (
      <CompanyOnboardingView
        user={session.user}
        onCompleted={session.refreshSession}
      />
    );
  }

  const companyId = session.activeCompanyId;
  const activeCompanyName =
    crm.settings.workspaceName ||
    session.membership?.company?.name ||
    'SmartSales AI';

  // -------------------------------------------------------------------------
  // Firestore Action Handlers
  // -------------------------------------------------------------------------
  const handleOpenAddLead = (initialStatus: LeadStatus = 'New') => {
    setEditingLead(null);
    setDefaultModalStatus(initialStatus);
    setLeadModalOpen(true);
  };

  const handleOpenEditLead = (lead: Lead) => {
    setEditingLead(lead);
    setDefaultModalStatus(lead.status);
    setLeadModalOpen(true);
  };

  const handleSaveLead = async (input: CreateLeadInput, existingId?: string) => {
    setActionError(null);
    try {
      if (existingId) {
        const previousLead =
          editingLead ?? crm.leads.find((l) => l.id === existingId) ?? null;

        await updateLead({
          companyId,
          leadId: existingId,
          updates: input,
        });
        showToast(`Updated ${input.fullName}`);

        if (previousLead) {
          const nowIso = new Date().toISOString();
          const updatedLead: Lead = {
            ...previousLead,
            fullName: input.fullName.trim(),
            accountName: input.accountName.trim(),
            roleTitle: input.roleTitle.trim(),
            phone: input.phone.trim(),
            email: input.email.trim().toLowerCase(),
            source: input.source,
            status: input.status,
            assignedTo: input.assignedTo,
            notes: input.notes.trim(),
            interestedProduct: input.interestedProduct.trim(),
            budget: Math.max(0, Number(input.budget) || 0),
            priority: input.priority,
            updatedAt: nowIso,
          };
          try {
            if (previousLead.status !== input.status) {
              await automation.dispatchTrigger({
                trigger: 'lead_status_changed',
                lead: updatedLead,
                previousStatus: previousLead.status,
              });
              if (input.status === 'Won') {
                await automation.dispatchTrigger({
                  trigger: 'lead_won',
                  lead: updatedLead,
                  previousStatus: previousLead.status,
                });
              } else if (input.status === 'Lost') {
                await automation.dispatchTrigger({
                  trigger: 'lead_lost',
                  lead: updatedLead,
                  previousStatus: previousLead.status,
                });
              }
            }
            if (previousLead.priority !== input.priority) {
              await automation.dispatchTrigger({
                trigger: 'lead_priority_changed',
                lead: updatedLead,
                previousPriority: previousLead.priority,
              });
            }
            if (previousLead.assignedTo !== input.assignedTo) {
              await automation.dispatchTrigger({
                trigger: 'lead_assigned',
                lead: updatedLead,
                previousAssignedTo: previousLead.assignedTo,
              });
            }
          } catch {
            // Workflow automation errors are logged inside execution history
          }
        }
      } else {
        const createdId = await createLead({
          companyId,
          actorUid: currentMember.uid,
          actorName: currentMember.fullName,
          input,
        });
        showToast(`Created lead ${input.fullName}`);

        const nowIso = new Date().toISOString();
        const createdLead: Lead = {
          id: createdId,
          companyId,
          fullName: input.fullName.trim(),
          accountName: input.accountName.trim(),
          roleTitle: input.roleTitle.trim(),
          phone: input.phone.trim(),
          email: input.email.trim().toLowerCase(),
          source: input.source,
          status: input.status,
          assignedTo: input.assignedTo,
          notes: input.notes.trim(),
          interestedProduct: input.interestedProduct.trim(),
          budget: Math.max(0, Number(input.budget) || 0),
          priority: input.priority,
          createdBy: currentMember.uid,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastContactAt: null,
          nextFollowUpAt: null,
        };
        try {
          await automation.dispatchTrigger({
            trigger: 'lead_created',
            lead: createdLead,
          });
          if (createdLead.assignedTo) {
            await automation.dispatchTrigger({
              trigger: 'lead_assigned',
              lead: createdLead,
              previousAssignedTo: '',
            });
          }
        } catch {
          // Workflow automation errors are logged inside execution history
        }
      }
    } catch (err) {
      const msg = formatFirebaseError(err);
      setActionError(msg);
      throw new Error(msg);
    }
  };

  const handleDeleteLead = async (leadId: string) => {
    setActionError(null);
    const target = crm.leads.find((l) => l.id === leadId);
    try {
      await deleteLead(companyId, leadId);
      if (selectedLeadId === leadId) setSelectedLeadId(null);
      if (target) showToast(`Deleted ${target.fullName}`);
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleMoveLeadStage = async (lead: Lead, newStage: LeadStatus) => {
    setActionError(null);
    try {
      await changeLeadStatus({
        companyId,
        lead,
        newStatus: newStage,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
      });
      showToast(`${lead.accountName || lead.fullName} moved to ${newStage}`);

      if (lead.status !== newStage) {
        const updatedLead: Lead = {
          ...lead,
          status: newStage,
          updatedAt: new Date().toISOString(),
        };
        try {
          await automation.dispatchTrigger({
            trigger: 'lead_status_changed',
            lead: updatedLead,
            previousStatus: lead.status,
          });
          if (newStage === 'Won') {
            await automation.dispatchTrigger({
              trigger: 'lead_won',
              lead: updatedLead,
              previousStatus: lead.status,
            });
          } else if (newStage === 'Lost') {
            await automation.dispatchTrigger({
              trigger: 'lead_lost',
              lead: updatedLead,
              previousStatus: lead.status,
            });
          }
        } catch {
          // Workflow automation errors are logged inside execution history
        }
      }
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleAssignLead = async (lead: Lead, assigneeUid: string) => {
    setActionError(null);
    const assigneeName =
      crm.teamMembers.find((m) => m.uid === assigneeUid)?.fullName ?? 'Team Member';
    try {
      await assignLead({
        companyId,
        lead,
        newAssigneeUid: assigneeUid,
        newAssigneeName: assigneeName,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
      });
      showToast(`Assigned ${lead.fullName} to ${assigneeName}`);

      const updatedLead: Lead = {
        ...lead,
        assignedTo: assigneeUid,
        updatedAt: new Date().toISOString(),
      };
      try {
        await automation.dispatchTrigger({
          trigger: 'lead_assigned',
          lead: updatedLead,
          previousAssignedTo: lead.assignedTo,
        });
      } catch {
        // Workflow automation errors are logged inside execution history
      }
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleRecordActivity = async (
    lead: Lead,
    type: Extract<ActivityType, 'call' | 'meeting' | 'note'>,
    summary: string
  ) => {
    setActionError(null);
    try {
      await recordActivity({
        companyId,
        lead,
        type,
        summary,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
      });
      showToast('Activity recorded');

      const nowIso = new Date().toISOString();
      const recordedActivity: ActivityEvent = {
        id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        companyId,
        leadId: lead.id,
        leadName: lead.fullName,
        type,
        summary: summary.trim(),
        previousStatus: lead.status,
        newStatus: lead.status,
        leadAssignedTo: lead.assignedTo,
        createdBy: currentMember.uid,
        createdByName: currentMember.fullName,
        createdAt: nowIso,
      };
      try {
        await automation.dispatchTrigger({
          trigger: 'activity_created',
          lead,
          activity: recordedActivity,
        });
      } catch {
        // Workflow automation errors are logged inside execution history
      }
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleToggleFollowUp = async (followUp: FollowUp) => {
    setActionError(null);
    try {
      await toggleFollowUpCompletion({ companyId, followUp });
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleCreateFollowUp = async (params: {
    lead: Lead;
    assignedTo: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    title: string;
    dueDate: string;
    dueTime: string;
  }) => {
    setActionError(null);
    try {
      const followUpId = await scheduleFollowUp({
        companyId,
        ...params,
        actorUid: currentMember.uid,
        actorName: currentMember.fullName,
      });
      showToast(`Scheduled ${params.type} for ${params.lead.fullName}`);

      const nowIso = new Date().toISOString();
      const createdFollowUp: FollowUp = {
        id: followUpId,
        companyId,
        leadId: params.lead.id,
        leadName: params.lead.fullName,
        leadAccount: params.lead.accountName,
        assignedTo: params.assignedTo,
        type: params.type,
        priority: params.priority,
        title: params.title.trim(),
        dueDate: params.dueDate,
        dueTime: params.dueTime.trim() || '10:00 AM',
        dueAt: `${params.dueDate}T09:00:00.000Z`,
        completed: false,
        completedAt: null,
        createdBy: currentMember.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      try {
        await automation.dispatchTrigger({
          trigger: 'follow_up_created',
          lead: params.lead,
          followUp: createdFollowUp,
        });
      } catch {
        // Workflow automation errors are logged inside execution history
      }
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleCreateInvite = async (params: {
    email: string;
    fullName: string;
    role: 'sales_manager' | 'sales_rep';
    region: string;
  }) => {
    setActionError(null);
    await createTeamInvite({
      companyId,
      invitedBy: currentMember.uid,
      ...params,
    });
    showToast(`Invitation created for ${params.email}`);
  };

  const handleUpdateMemberRole = async (
    targetUid: string,
    role: 'company_admin' | 'sales_manager' | 'sales_rep'
  ) => {
    setActionError(null);
    try {
      await updateTeamMember(companyId, targetUid, { role });
      showToast('Team member role updated');
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleSaveSettings = async (updates: Partial<WorkspaceSettings>) => {
    setActionError(null);
    try {
      await updateCompanySettings(companyId, updates);
      showToast('Company preferences updated in Firestore');
    } catch (err) {
      setActionError(formatFirebaseError(err));
    }
  };

  const handleMarkAllNotificationsRead = () => {
    setReadNotificationIds(new Set(combinedNotifications.map((n) => n.id)));
  };

  const handleSelectNotification = (notif: NotificationItem) => {
    setReadNotificationIds((prev) => new Set([...prev, notif.id]));
    setActiveRoute(notif.targetRoute);
  };

  const handleOpenLeadDrawer = (
    leadId: string,
    intent: DrawerActionIntent = null
  ) => {
    setDrawerActionIntent(intent);
    setSelectedLeadId(leadId);
  };

  const handleTriggerRecommendedAction = (
    lead: Lead,
    actionType: RecommendedActionType
  ) => {
    if (actionType === 'edit_lead') {
      handleOpenEditLead(lead);
      return;
    }
    if (actionType === 'open_details') {
      handleOpenLeadDrawer(lead.id, null);
      return;
    }
    handleOpenLeadDrawer(lead.id, actionType);
  };

  const handleInspectLeadsFilter = (options: {
    temperature?: LeadTemperature | 'All';
    interventionOnly?: boolean;
  }) => {
    setLeadsTempFilter(options.temperature ?? 'All');
    setLeadsInterventionOnly(Boolean(options.interventionOnly));
    setActiveRoute('leads');
  };

  const pendingFollowUpCount = crm.followUps.filter((f) => !f.completed).length;

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <Sidebar
        activeRoute={activeRoute}
        onSelectRoute={setActiveRoute}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        leadCount={crm.leads.length}
        pendingFollowUpCount={pendingFollowUpCount}
        companyName={activeCompanyName}
        userRole={currentMember.role}
      />

      <div className="flex flex-1 flex-col min-w-0">
        <Topbar
          pageTitle={PAGE_TITLES[activeRoute]}
          breadcrumbParent={activeCompanyName}
          breadcrumbSubItem={selectedLead ? selectedLead.fullName : undefined}
          searchQuery={globalSearch}
          onSearchChange={setGlobalSearch}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          notifications={combinedNotifications}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          onSelectNotification={handleSelectNotification}
          onNavigate={setActiveRoute}
          currentUser={currentMember}
          onSignOut={() => signOutUser()}
        />

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8 max-w-[1600px] w-full mx-auto">
          {(crm.error || actionError) && (
            <div className="mb-6">
              <ErrorBanner
                message={actionError || crm.error || 'Database error'}
                onRetry={() => setActionError(null)}
              />
            </div>
          )}

          {activeRoute === 'overview' && (
            <OverviewPage
              leads={crm.leads}
              followUps={crm.followUps}
              teamMembers={crm.teamMembers}
              activities={crm.activities}
              monthlyData={monthlyData}
              currency={crm.settings.currency}
              intelligenceMap={intelligenceMap}
              intelligenceSummary={intelligenceSummary}
              performanceReport={performanceReport}
              predictiveReport={predictiveReport}
              loading={crm.loading}
              onNavigate={setActiveRoute}
              onInspectLeadsFilter={handleInspectLeadsFilter}
              onSelectLead={(lead) => handleOpenLeadDrawer(lead.id)}
              onAddLead={() => handleOpenAddLead('New')}
              onToggleFollowUp={handleToggleFollowUp}
              dashboardExtensionItems={marketplace.getExtensionsForSlot(
                'dashboard_widget'
              )}
              buildExtensionSdkContext={marketplace.buildSdkContextForExtension}
              onReportExtensionError={marketplace.reportExtensionError}
            />
          )}

          {activeRoute === 'leads' && (
            <LeadsPage
              leads={crm.leads}
              intelligenceMap={intelligenceMap}
              conversionPredictionsMap={predictiveReport.conversionPredictionsMap}
              riskPredictionsMap={predictiveReport.riskPredictionsMap}
              provenanceMap={integrations.provenanceMap}
              teamMembers={crm.teamMembers}
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              currency={crm.settings.currency}
              globalSearch={globalSearch}
              loading={crm.loading}
              initialTemperatureFilter={leadsTempFilter}
              initialInterventionOnly={leadsInterventionOnly}
              onAddLead={() => handleOpenAddLead('New')}
              onEditLead={handleOpenEditLead}
              onViewLead={(lead) => handleOpenLeadDrawer(lead.id)}
              onDeleteLead={handleDeleteLead}
              onTriggerRecommendedAction={handleTriggerRecommendedAction}
            />
          )}

          {activeRoute === 'pipeline' && (
            <PipelinePage
              leads={crm.leads}
              teamMembers={crm.teamMembers}
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              currency={crm.settings.currency}
              globalSearch={globalSearch}
              onMoveLeadStage={handleMoveLeadStage}
              onSelectLead={(lead) => setSelectedLeadId(lead.id)}
              onAddLeadInStage={(stage) => handleOpenAddLead(stage)}
            />
          )}

          {activeRoute === 'follow-ups' && (
            <FollowUpsPage
              followUps={crm.followUps}
              leads={crm.leads}
              teamMembers={crm.teamMembers}
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              globalSearch={globalSearch}
              onToggleFollowUp={handleToggleFollowUp}
              onCreateFollowUp={handleCreateFollowUp}
              onSelectLeadById={(id) => setSelectedLeadId(id)}
              onAddLead={() => handleOpenAddLead('New')}
            />
          )}

          {activeRoute === 'automations' && (
            <AutomationsPage
              companyId={companyId}
              currentUserUid={currentMember.uid}
              currentUserName={currentMember.fullName}
              currentUserRole={currentMember.role}
              teamMembers={crm.teamMembers}
              leads={crm.leads}
              followUps={crm.followUps}
              workflows={automation.workflows}
              executions={automation.executions}
              dashboardMetrics={automation.dashboardMetrics}
              onSaveWorkflow={(rule) => {
                automation.saveWorkflow(rule);
                showToast(`Saved workflow "${rule.name}"`);
              }}
              onToggleWorkflow={(workflowId, enabled) => {
                automation.toggleWorkflow(workflowId, enabled);
                showToast(enabled ? 'Workflow enabled' : 'Workflow disabled');
              }}
              onDeleteWorkflow={(workflowId) => {
                automation.removeWorkflow(workflowId);
                showToast('Workflow deleted');
              }}
              onDryRunWorkflow={automation.runDryTest}
            />
          )}

          {activeRoute === 'integrations' && (
            <IntegrationsPage
              companyId={companyId}
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              currency={crm.settings.currency}
              leads={crm.leads}
              teamMembers={crm.teamMembers}
              definitions={integrations.definitions}
              connectionsMap={integrations.connectionsMap}
              syncHistory={integrations.syncHistory}
              activityLogs={integrations.activityLogs}
              provenanceMap={integrations.provenanceMap}
              healthSummary={integrations.healthSummary}
              syncingProviderId={integrations.syncingProviderId}
              hasLiveGoogleToken={integrations.hasLiveGoogleToken}
              onConnectGoogleSheets={integrations.connectGoogleSheets}
              onDisconnectProvider={integrations.disconnectProvider}
              onUpdateSettings={integrations.updateProviderSettings}
              onUpdateMappings={integrations.updateProviderMappings}
              onInspectResource={integrations.inspectProviderResource}
              onExecuteSync={integrations.executeSync}
            />
          )}

          {activeRoute === 'marketplace' && (
            <MarketplacePage
              companyId={companyId}
              companyName={activeCompanyName}
              currentUserRole={currentMember.role}
              catalogExtensions={marketplace.catalogExtensions}
              companyAuditLogs={marketplace.companyAuditLogs}
              platformAuditLogs={marketplace.platformAuditLogs}
              onInstallExtension={marketplace.installExtension}
              onToggleExtensionEnabled={marketplace.toggleExtensionEnabled}
              onSaveExtensionConfig={marketplace.saveExtensionConfig}
              onSaveExtensionPermissions={marketplace.saveExtensionPermissions}
              onUpgradeExtensionVersion={marketplace.upgradeExtensionVersion}
              onUninstallExtension={marketplace.uninstallExtension}
              onUpdatePlatformGovernance={marketplace.updatePlatformGovernance}
            />
          )}

          {activeRoute === 'team' && (
            <TeamPage
              companyId={companyId}
              teamMembers={crm.teamMembers}
              invites={crm.invites}
              leads={crm.leads}
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              currency={crm.settings.currency}
              globalSearch={globalSearch}
              onSelectLead={(lead) => setSelectedLeadId(lead.id)}
              onCreateInvite={handleCreateInvite}
              onUpdateMemberRole={handleUpdateMemberRole}
            />
          )}

          {activeRoute === 'analytics' && (
            <AnalyticsPage
              leads={crm.leads}
              monthlyData={monthlyData}
              currency={crm.settings.currency}
              analyticsExtensionItems={marketplace.getExtensionsForSlot(
                'analytics_module'
              )}
              buildExtensionSdkContext={marketplace.buildSdkContextForExtension}
              onReportExtensionError={marketplace.reportExtensionError}
              onNavigate={setActiveRoute}
            />
          )}

          {activeRoute === 'ai-assistant' && (
            <AiAssistantPage
              companyId={companyId}
              companyName={activeCompanyName}
              currentUserUid={currentMember.uid}
              currentUserName={currentMember.fullName}
              currentUserRole={currentMember.role}
              leads={crm.leads}
              activities={crm.activities}
              followUps={crm.followUps}
              teamMembers={crm.teamMembers}
              currency={crm.settings.currency}
              intelligenceMap={intelligenceMap}
              performanceReport={performanceReport}
              automationMetrics={automation.dashboardMetrics}
              loading={crm.loading}
              onAddLead={() => handleOpenAddLead('New')}
              onNavigate={setActiveRoute}
              onInspectLeadsFilter={handleInspectLeadsFilter}
              onTriggerRecommendedAction={handleTriggerRecommendedAction}
            />
          )}

          {activeRoute === 'agents' && (
            <AgentsPage
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              leads={crm.leads}
              store={agents.store}
              metrics={agents.metrics}
              visibleMemory={agents.visibleMemory}
              geminiHealth={agents.geminiHealth}
              healthReport={agents.healthReport}
              serverAuditLogs={agents.serverAuditLogs}
              policyHistory={agents.policyHistory}
              mergedTasks={agents.mergedTasks}
              taskFilters={agents.taskFilters}
              taskLoading={agents.taskLoading}
              taskNextCursor={agents.taskNextCursor}
              taskTotalMatched={agents.taskTotalMatched}
              onApplyTaskFilters={agents.applyTaskFilters}
              onLoadMoreTasks={agents.loadMoreTasks}
              running={agents.running}
              error={agents.error}
              onClearError={agents.clearError}
              onLaunchTask={agents.launchTask}
              onReviewApproval={agents.reviewApproval}
              onRevokeApproval={agents.revokeApproval}
              onCancelTask={agents.cancelTask}
              onUpdateConfig={agents.updateConfig}
              onToggleEmergencyStop={agents.toggleEmergencyStop}
              onDeleteMemory={agents.deleteMemory}
              onPurgeMemory={agents.purgeMemory}
              onSelectLead={(lead) => handleOpenLeadDrawer(lead.id)}
            />
          )}

          {activeRoute === 'settings' && (
            <SettingsPage
              companyId={companyId}
              settings={crm.settings}
              currentUserRole={currentMember.role}
              onSaveSettings={handleSaveSettings}
            />
          )}
        </main>
      </div>

      {/* Add / Edit Lead Modal */}
      <LeadFormModal
        open={leadModalOpen}
        onClose={() => setLeadModalOpen(false)}
        onSubmit={handleSaveLead}
        teamMembers={crm.teamMembers.length > 0 ? crm.teamMembers : [currentMember]}
        currentUserUid={currentMember.uid}
        currentUserRole={currentMember.role}
        initialLead={editingLead}
        defaultStatus={defaultModalStatus}
      />

      {/* Lead Detail Slide-Over */}
      <LeadDetailDrawer
        lead={selectedLead}
        intelligence={selectedLeadIntelligence}
        conversionPrediction={selectedLeadConversionPrediction}
        riskPrediction={selectedLeadRiskPrediction}
        provenance={
          selectedLead ? integrations.provenanceMap.get(selectedLead.id) ?? null : null
        }
        activities={crm.activities}
        teamMembers={crm.teamMembers}
        currentUserUid={currentMember.uid}
        currentUserRole={currentMember.role}
        currency={crm.settings.currency}
        initialActionIntent={drawerActionIntent}
        onClose={() => {
          setSelectedLeadId(null);
          setDrawerActionIntent(null);
        }}
        onEdit={(lead) => {
          setSelectedLeadId(null);
          setDrawerActionIntent(null);
          handleOpenEditLead(lead);
        }}
        onDelete={handleDeleteLead}
        onStatusChange={handleMoveLeadStage}
        onAssignChange={handleAssignLead}
        onRecordActivity={handleRecordActivity}
        onCreateFollowUp={handleCreateFollowUp}
        leadExtensionItems={marketplace.getExtensionsForSlot('lead_panel')}
        buildExtensionSdkContext={marketplace.buildSdkContextForExtension}
        onReportExtensionError={marketplace.reportExtensionError}
      />

      {/* Subtle Action Toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 rounded-lg border border-slate-800 bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
