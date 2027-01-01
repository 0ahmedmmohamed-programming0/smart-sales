import { MotionConfig } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AuthPortalView,
  CompanyOnboardingView,
  EmailVerificationView,
  FirebaseSetupRequiredView,
} from './components/auth/AuthScreens';
import { Sidebar } from './components/layout/Sidebar';
import { SilkBackground } from './components/ui/SilkBackground';
import { PageTransition } from './components/ui/motion';
import { AppBootSkeleton } from './components/layout/AppBootSkeleton';
import { setBootStage } from './components/ui/bootProgress';
import { Topbar } from './components/layout/Topbar';
import { LeadDetailDrawer } from './components/leads/LeadDetailDrawer';
import type { DrawerActionIntent } from './components/leads/LeadDetailDrawer';
import { LeadFormModal } from './components/leads/LeadFormModal';
import { PlatformOwnerConsole } from './components/platform/PlatformOwnerConsole';
import { ErrorBanner } from './components/ui/DataState';
import { useAgentPermissions } from './hooks/useAgentPermissions';
import { useAuthSession } from './hooks/useAuthSession';
import { useCompanyCrm } from './hooks/useCompanyCrm';
import { useIntegrations } from './hooks/useIntegrations';
import { useMarketplace } from './hooks/useMarketplace';
import { useWorkflowAutomation } from './hooks/useWorkflowAutomation';
import { AiWorkspacePage } from './pages/AiWorkspacePage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AutomationsPage } from './pages/AutomationsPage';
import { FollowUpsPage } from './pages/FollowUpsPage';
import { IntegrationsPage } from './pages/IntegrationsPage';
import { LeadsPage } from './pages/LeadsPage';
import { MarketplacePage } from './pages/MarketplacePage';
import { MeetingsPage } from './pages/MeetingsPage';
import { OverviewPage } from './pages/OverviewPage';
import { PipelinePage } from './pages/PipelinePage';
import { SettingsPage } from './pages/SettingsPage';
import type { SettingsTabId } from './pages/SettingsPage';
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
import {
  fetchDailyBriefing,
  fetchSmartAlerts,
  markAlertsAsRead,
} from './services/enterpriseApi';
import { formatFirebaseError } from './services/firestoreError';
import {
  assignLead,
  changeLeadStatus,
  createLead,
  deleteLead,
  updateLead,
} from './services/leadsService';
import type { CreateLeadInput } from './services/leadsService';
import type {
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
import type { DailySalesBriefing, SmartAlert } from './types/enterprise';
import {
  computeDashboardIntelligenceSummary,
  evaluateLeadsMap,
} from './services/leadIntelligence';
import { evaluatePerformanceIntelligence } from './services/salesPerformanceIntelligence';
import { evaluatePredictiveIntelligence } from './services/predictiveIntelligence';
import type { LeadTemperature, RecommendedActionType } from './types/intelligence';
import { computeMonthlyPerformance } from './utils/analytics';
import { formatRelativeTime } from './utils/formatters';
import { useI18n } from './i18n';

const PAGE_TITLES: Record<NavRoute, string> = {
  overview: 'nav.dashboard',
  leads: 'nav.leads',
  pipeline: 'nav.leads',
  'follow-ups': 'nav.leads',
  meetings: 'nav.meetings',
  automations: 'nav.settings',
  integrations: 'nav.settings',
  marketplace: 'nav.settings',
  team: 'nav.team',
  analytics: 'nav.reports',
  'ai-assistant': 'nav.aiWorkspace',
  settings: 'nav.settings',
};

function resolveSettingsInitialTab(route: NavRoute): SettingsTabId {
  if (route === 'automations') return 'automations';
  if (route === 'integrations') return 'integrations';
  if (route === 'marketplace') return 'marketplace';
  return 'workspace';
}

/**
 * Deterministic briefing built from the datasets the browser already holds.
 *
 * Used when the server briefing endpoint is unreachable (no Admin SDK on the
 * runtime, model key missing, network). Same numbers, same shape, plain Arabic
 * sentences - never a placeholder.
 */
function buildLocalBriefing(
  snapshot: {
    leads?: any[];
    activities?: any[];
    followUps?: any[];
    teamMembers?: any[];
    settings?: { timezone?: string } | null;
  },
  companyId: string
): DailySalesBriefing {
  const now = Date.now();
  const timezone = snapshot.settings?.timezone || 'Africa/Cairo';
  const dateKeyOf = (value: unknown): string => {
    if (!value) return '';
    const d = new Date(value as string | number);
    if (Number.isNaN(d.getTime())) return '';
    try {
      return d.toLocaleDateString('en-CA', { timeZone: timezone });
    } catch {
      return d.toISOString().slice(0, 10);
    }
  };
  const dateKey = dateKeyOf(now);
  const leads = snapshot.leads ?? [];
  const activities = snapshot.activities ?? [];
  const followUps = snapshot.followUps ?? [];

  const newLeadsToday = leads.filter((l) => dateKeyOf(l?.createdAt) === dateKey).length;
  const activitiesToday = activities.filter((a) => dateKeyOf(a?.createdAt) === dateKey).length;
  const pending = followUps.filter((f) => !f?.completed);
  const overdue = pending.filter((f) => f?.dueAt && new Date(f.dueAt).getTime() < now);
  const uncontacted = leads.filter(
    (l) => l?.priority === 'High' && l?.status === 'New' && !l?.lastContactAt
  );
  const qualified = leads.filter(
    (l) => l?.status === 'Qualified' || l?.status === 'Negotiation'
  );

  const warnings: string[] = [];
  if (overdue.length > 0) warnings.push(`${overdue.length} متابعة متأخرة محتاجة إغلاق أو إعادة جدولة.`);
  if (uncontacted.length > 0) warnings.push(`${uncontacted.length} عميل أولوية عالية من غير أي تواصل مسجل.`);

  const opportunities: string[] = [];
  if (qualified.length > 0) {
    const top = [...qualified].sort((x, y) => (y?.budget ?? 0) - (x?.budget ?? 0))[0];
    opportunities.push(
      `${qualified.length} فرصة في مرحلة التأهيل/التفاوض${top?.fullName ? ` بيقودها ${top.fullName}` : ''}.`
    );
  }
  if (opportunities.length === 0) opportunities.push('سجّل عملاء جداد عشان الفرص القريبة تبان.');

  const nextActions: string[] = [];
  if (uncontacted.length > 0) nextActions.push(`ابدأ تواصل استكشافي مع ${uncontacted[0]?.fullName ?? 'أهم عميل جديد'}.`);
  if (overdue.length > 0) nextActions.push(`اقفل أهم مهمة متأخرة: «${overdue[0]?.title ?? 'متابعة'}».`);
  if (nextActions.length === 0) nextActions.push('راجع وتيرة تحويل الصفقات في التقارير.');

  return {
    companyId,
    dateKey,
    timezone,
    generatedAt: new Date(now).toISOString(),
    headline: `${newLeadsToday} عميل جديد النهاردة · ${activitiesToday} نشاط · ${pending.length} متابعة مفتوحة.`,
    metrics: {
      newLeadsToday,
      activitiesToday,
      pendingFollowUps: pending.length,
      overdueFollowUps: overdue.length,
      upcomingMeetingsCount: 0,
      uncontactedHighPriorityCount: uncontacted.length,
    },
    upcomingMeetings: [],
    employeeHighlights: [],
    opportunities,
    warnings,
    nextActions,
    headlineItem: {
      key: 'brief.headline.summary',
      params: { leads: newLeadsToday, meetings: 0, followUps: pending.length },
    },
    warningItems: [
      ...(overdue.length > 0
        ? [{ key: 'brief.warn.overdue', params: { count: overdue.length } }]
        : []),
      ...(uncontacted.length > 0
        ? [{ key: 'brief.warn.uncontacted', params: { count: uncontacted.length } }]
        : []),
    ],
    nextActionItems: [
      ...(uncontacted.length > 0
        ? [{ key: 'brief.next.outreach', params: { name: uncontacted[0]?.fullName ?? '' } }]
        : []),
      ...(overdue.length > 0
        ? [
            {
              key: 'brief.next.overdue',
              params: { title: overdue[0]?.title ?? '', lead: overdue[0]?.leadName ?? '' },
            },
          ]
        : []),
      ...(uncontacted.length === 0 && overdue.length === 0
        ? [{ key: 'brief.next.pacing' }]
        : []),
    ],
    opportunityItems:
      qualified.length > 0
        ? [
            {
              key: 'brief.opp.negotiation',
              params: {
                count: qualified.length,
                name: qualified[0]?.fullName ?? '',
                account: qualified[0]?.accountName ? ` (${qualified[0].accountName})` : '',
              },
            },
          ]
        : [{ key: 'brief.opp.default' }],
  } as DailySalesBriefing;
}

export default function App() {
  const { t } = useI18n();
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
  const [dailyBriefing, setDailyBriefing] = useState<DailySalesBriefing | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [smartAlerts, setSmartAlerts] = useState<SmartAlert[]>([]);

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

  // Latest CRM snapshot, read by the briefing loader without widening its deps.
  const crmRef = useRef(crm);
  crmRef.current = crm;

  // Drive the welcome terminal from the app's real boot state, so every line
  // it prints is something that actually happened.
  useEffect(() => {
    if (!session.authReady) return;
    if (!session.user) {
      setBootStage('granted');
      setBootStage('rendering');
      const timer = window.setTimeout(() => setBootStage('ready'), 400);
      return () => window.clearTimeout(timer);
    }
    if (session.membershipError) {
      setBootStage('error');
      return;
    }
    if (session.membershipLoading) {
      setBootStage('jwt');
      return;
    }
    if (session.membership) setBootStage('granted');
  }, [session.authReady, session.user, session.membershipLoading, session.membershipError, session.membership]);

  useEffect(() => {
    if (!session.user || crm.loading) return;
    setBootStage('rendering');
    const timer = window.setTimeout(() => setBootStage('ready'), 500);
    return () => window.clearTimeout(timer);
  }, [session.user, crm.loading]);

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

  const loadSmartAlerts = useCallback(async () => {
    if (!tenantCompanyId || !session.user?.emailVerified || isPlatformOwner) {
      setSmartAlerts([]);
      return;
    }
    try {
      const alerts = await fetchSmartAlerts();
      setSmartAlerts(Array.isArray(alerts) ? alerts : []);
    } catch {
      // Non-fatal fallback to local CRM notifications
    }
  }, [tenantCompanyId, session.user?.emailVerified, isPlatformOwner]);

  useEffect(() => {
    void loadSmartAlerts();
  }, [loadSmartAlerts]);

  const notifications: NotificationItem[] = useMemo(() => {
    const safeAlerts = Array.isArray(smartAlerts) ? smartAlerts : [];
    if (safeAlerts.length > 0) {
      return safeAlerts.slice(0, 10).map((alert) => ({
        id: alert.id,
        title: alert.title,
        detail: alert.detail,
        timeAgo: formatRelativeTime(alert.updatedAt || alert.createdAt),
        read: alert.read || readNotificationIds.has(alert.id),
        targetRoute: alert.targetRoute,
        severity: alert.severity,
      }));
    }

    const items: NotificationItem[] = [];

    (crm.followUps ?? [])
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
          severity: 'info',
        });
      });

    (crm.activities ?? []).slice(0, 3).forEach((act) => {
      const id = `notif-act-${act.id}`;
      items.push({
        id,
        title: `${act.createdByName} · ${act.leadName}`,
        detail: act.summary,
        timeAgo: formatRelativeTime(act.createdAt),
        read: readNotificationIds.has(id),
        targetRoute: 'leads',
        severity: 'info',
      });
    });

    return items;
  }, [smartAlerts, crm.followUps, crm.activities, readNotificationIds]);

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

  const agents = useAgentPermissions({
    companyId: tenantCompanyId,
    currentMember,
    onNotify: showToast,
  });

  const canAccessMeetings =
    effectiveRole === 'company_admin' ||
    effectiveRole === 'sales_manager' ||
    Boolean(agents.effectivePermissions?.allowedAgents.meeting_coordinator);

  const canAccessAiWorkspace =
    effectiveRole === 'company_admin' ||
    effectiveRole === 'sales_manager' ||
    Boolean(
      agents.effectivePermissions?.allowedAgents.sales_marketing_copilot ||
        agents.effectivePermissions?.allowedAgents.sales_intelligence ||
        agents.effectivePermissions?.allowedAgents.meeting_coordinator
    );

  const canAccessIntelligence =
    effectiveRole === 'company_admin' ||
    effectiveRole === 'sales_manager' ||
    Boolean(agents.effectivePermissions?.allowedAgents.sales_intelligence);

  const loadDailyBriefing = useCallback(async () => {
    if (
      !tenantCompanyId ||
      !session.user?.emailVerified ||
      !canAccessIntelligence
    ) {
      setDailyBriefing(null);
      return;
    }
    const snapshot = crmRef.current;
    // Wait for the CRM snapshot: asking before the leads arrive would produce a
    // briefing full of zeros that contradicts the dashboard.
    if (snapshot.loading || snapshot.leads.length === 0) {
      return;
    }
    setBriefingLoading(true);
    try {
      const data = await fetchDailyBriefing({
        companyId: tenantCompanyId,
        actorRole: currentMember?.role ?? 'company_admin',
        timezone: snapshot.settings?.timezone,
        datasets: {
          leads: snapshot.leads ?? [],
          activities: snapshot.activities ?? [],
          followUps: snapshot.followUps ?? [],
          teamMembers: snapshot.teamMembers ?? [],
          meetings: [],
        },
      });
      if (data && data.metrics) {
        setDailyBriefing(data);
      } else {
        setDailyBriefing(buildLocalBriefing(snapshot, tenantCompanyId));
      }
    } catch {
      // The server may be unreachable (or its model key missing). Build the
      // same numbers locally so the panel never shows a bare placeholder.
      setDailyBriefing(buildLocalBriefing(snapshot, tenantCompanyId));
    } finally {
      setBriefingLoading(false);
    }
  }, [
    tenantCompanyId,
    session.user?.emailVerified,
    canAccessIntelligence,
    crm.loading,
    crm.leads.length,
    crm.followUps.length,
  ]);

  useEffect(() => {
    void loadDailyBriefing();
  }, [loadDailyBriefing]);

  useEffect(() => {
    if (currentMember?.role === 'sales_rep') {
      if (activeRoute === 'meetings' && !canAccessMeetings) {
        setActiveRoute('overview');
      } else if (activeRoute === 'ai-assistant' && !canAccessAiWorkspace) {
        setActiveRoute('overview');
      }
    }
  }, [currentMember?.role, activeRoute, canAccessMeetings, canAccessAiWorkspace]);

  const handleNavigate = useCallback(
    (route: NavRoute) => {
      if (currentMember?.role === 'sales_rep') {
        if (route === 'meetings' && !canAccessMeetings) {
          setActiveRoute('overview');
          return;
        }
        if (route === 'ai-assistant' && !canAccessAiWorkspace) {
          setActiveRoute('overview');
          return;
        }
      }
      setActiveRoute(route);
    },
    [currentMember?.role, canAccessMeetings, canAccessAiWorkspace]
  );

  const combinedNotifications: NotificationItem[] = useMemo(() => {
    const autoList = Array.isArray(automation.automationNotifications)
      ? automation.automationNotifications
      : [];
    const autoItems: NotificationItem[] = autoList
      .slice(0, 6)
      .map((an) => ({
        id: an.id,
        title: an.title,
        detail: an.detail,
        timeAgo: formatRelativeTime(an.createdAt),
        read: readNotificationIds.has(an.id),
        targetRoute: an.targetRoute,
      }));
    return [...autoItems, ...(Array.isArray(notifications) ? notifications : [])].slice(0, 12);
  }, [automation.automationNotifications, notifications, readNotificationIds]);

  // -------------------------------------------------------------------------
  // Auth & Tenant Gate Rendering
  // -------------------------------------------------------------------------
  if (!session.configured) {
    return <FirebaseSetupRequiredView />;
  }

  if (!session.authReady || session.membershipLoading) {
    // The shell paints immediately: the person sees the product's shape and
    // layout from the first frame instead of a spinner on an empty screen,
    // and nothing shifts when the session and tenant resolve.
    return <AppBootSkeleton />;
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
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <div className="w-full max-w-md space-y-4">
          <ErrorBanner
            message={session.membershipError}
            onRetry={session.refreshSession}
          />
          <button
            type="button"
            onClick={() => session.refreshSession()}
            className="w-full rounded-lg border border-brand-400/40 bg-brand-400/10 px-4 py-2.5 text-sm font-semibold text-brand-200 transition-colors hover:bg-brand-400/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/60"
          >
            {t('common.retry')}
          </button>
          <button
            type="button"
            onClick={() => signOutUser()}
            className="w-full rounded-lg border border-hairline bg-surface px-4 py-2 text-xs font-medium text-fg-muted transition-colors hover:bg-canvas"
          >
            تسجيل الخروج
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
    const safeAlerts = Array.isArray(smartAlerts) ? smartAlerts : [];
    setReadNotificationIds(new Set(combinedNotifications.map((n) => n.id)));
    if (safeAlerts.length > 0) {
      setSmartAlerts((prev) =>
        (Array.isArray(prev) ? prev : []).map((a) => ({ ...a, read: true }))
      );
      void markAlertsAsRead({ markAll: true }).catch(() => {});
    }
  };

  const handleSelectNotification = (notif: NotificationItem) => {
    const safeAlerts = Array.isArray(smartAlerts) ? smartAlerts : [];
    setReadNotificationIds((prev) => new Set([...prev, notif.id]));
    if (safeAlerts.some((a) => a.id === notif.id)) {
      setSmartAlerts((prev) =>
        (Array.isArray(prev) ? prev : []).map((a) =>
          a.id === notif.id ? { ...a, read: true } : a
        )
      );
      void markAlertsAsRead({ alertIds: [notif.id] }).catch(() => {});
    }
    handleNavigate(notif.targetRoute);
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
    handleNavigate('leads');
  };

  const pendingFollowUpCount = crm.followUps.filter((f) => !f.completed).length;
  const isLeadsWorkspaceRoute =
    activeRoute === 'leads' ||
    activeRoute === 'pipeline' ||
    activeRoute === 'follow-ups';
  const isSettingsWorkspaceRoute =
    activeRoute === 'settings' ||
    activeRoute === 'automations' ||
    activeRoute === 'integrations' ||
    activeRoute === 'marketplace';

  return (
    <MotionConfig reducedMotion="user">
    <div className="relative flex min-h-screen bg-transparent text-fg">
      <SilkBackground />
      <Sidebar
        activeRoute={activeRoute}
        onSelectRoute={handleNavigate}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        leadCount={crm.leads.length}
        pendingFollowUpCount={pendingFollowUpCount}
        upcomingMeetingsCount={dailyBriefing?.metrics.upcomingMeetingsCount ?? 0}
        companyName={activeCompanyName}
        userRole={currentMember.role}
        effectivePermissions={agents.effectivePermissions}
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
          onNavigate={handleNavigate}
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

          <PageTransition routeKey={activeRoute}>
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
              userRole={currentMember.role}
              dailyBriefing={dailyBriefing}
              briefingLoading={briefingLoading}
              onRefreshBriefing={() => void loadDailyBriefing()}
              onNavigate={handleNavigate}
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

          {isLeadsWorkspaceRoute && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-1 rounded-full border border-[#c9a961]/25 bg-ink-900/70 p-1.5 w-fit backdrop-blur-sm">
                {(
                  [
                    { id: 'leads', label: t('leads.tabAll', { count: crm.leads.length }) },
                    { id: 'pipeline', label: t('leads.tabPipeline') },
                    {
                      id: 'follow-ups',
                      label: t('leads.tabFollowUps', { count: pendingFollowUpCount }),
                    },
                  ] as const
                ).map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => handleNavigate(sub.id)}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-all whitespace-nowrap ${
                      activeRoute === sub.id
                        ? 'bg-gradient-to-b from-[#e3c877] to-[#c9a961] text-[#1a1408] shadow-[0_2px_12px_rgba(201,169,97,0.35)]'
                        : 'text-fg-muted hover:bg-ink-50/[0.06] hover:text-fg'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>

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
            </div>
          )}

          {activeRoute === 'meetings' && (
            <MeetingsPage
              currentUserUid={currentMember.uid}
              currentUserRole={currentMember.role}
              leads={crm.leads}
              effectivePermissions={agents.effectivePermissions}
              onNavigate={handleNavigate}
              onNotify={(msg) => {
                showToast(msg);
                void loadDailyBriefing();
                void loadSmartAlerts();
              }}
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
              companyName={activeCompanyName}
              currentUserRole={currentMember.role}
              effectivePermissions={agents.effectivePermissions}
              leads={crm.leads}
              monthlyData={monthlyData}
              currency={crm.settings.currency}
              analyticsExtensionItems={marketplace.getExtensionsForSlot(
                'analytics_module'
              )}
              buildExtensionSdkContext={marketplace.buildSdkContextForExtension}
              onReportExtensionError={marketplace.reportExtensionError}
              onNavigate={handleNavigate}
            />
          )}

          {activeRoute === 'ai-assistant' && (
            <AiWorkspacePage
              currentUserRole={currentMember.role}
              companyName={activeCompanyName}
              effectivePermissions={agents.effectivePermissions}
              onNavigate={handleNavigate}
              onNotify={(msg) => {
                showToast(msg);
                void loadDailyBriefing();
              }}
            />
          )}

          {isSettingsWorkspaceRoute && (
            <SettingsPage
              companyId={companyId}
              settings={crm.settings}
              currentUserRole={currentMember.role}
              teamMembers={crm.teamMembers}
              permissionPolicy={agents.permissionPolicy}
              savingAgentPermissions={agents.savingPermissions}
              onUpdateAgentPermissionPolicy={agents.updateAgentPermissionPolicy}
              initialTab={resolveSettingsInitialTab(activeRoute)}
              onSaveSettings={handleSaveSettings}
              onNotify={showToast}
              automationsSlot={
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
              }
              integrationsSlot={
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
              }
              marketplaceSlot={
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
              }
            />
          )}
          </PageTransition>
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
          className="fixed bottom-5 right-5 z-50 rounded-lg border border-white/8 bg-ink-800 px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          {toastMessage}
        </div>
      )}
    </div>
    </MotionConfig>
  );
}
