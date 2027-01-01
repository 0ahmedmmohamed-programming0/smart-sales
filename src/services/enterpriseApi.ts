import { auth } from './firebaseConfig.ts';
import type {
  CopilotConversation,
  CopilotMessage,
  DailySalesBriefing,
  EmailQueueRecord,
  EnterpriseAgentId,
  EnterpriseAuditEntry,
  EnterpriseIntelligenceReport,
  EnterpriseWorkspaceConfig,
  GmailIntegrationStatus,
  MeetingConflictInfo,
  MeetingOutcome,
  MeetingParticipant,
  MeetingRecord,
  MeetingType,
  NlCrmQueryResponse,
  ParsedMeetingDraft,
  ReportingPeriodPreset,
  SmartAlert,
} from '../types/enterprise.ts';
import type { UserRole } from '../types/crm.ts';
import type {
  CompanyAgentPermissionPolicy,
  EffectiveAgentPermissions,
  RepAgentPermissionOverride,
  UnifiedAgentId,
} from './agents/agentAuthorization.ts';

export class EnterpriseApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function getBearerHeaders(): Promise<Record<string, string>> {
  const user = auth?.currentUser;
  if (!user) {
    throw new EnterpriseApiError(
      401,
      'UNAUTHORIZED',
      'Sign in with a verified account first.'
    );
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function apiRequest<T>(
  url: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = await getBearerHeaders();
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...headers,
      ...(init.headers ?? {}),
    },
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new EnterpriseApiError(
      res.status,
      'INVALID_JSON_RESPONSE',
      `Expected JSON from ${url} (HTTP ${res.status}).`
    );
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    code?: string;
    error?: string;
  } & T;

  if (!res.ok || data.ok !== true) {
    throw new EnterpriseApiError(
      res.status,
      data.code || 'REQUEST_FAILED',
      data.error || `Request failed with HTTP ${res.status}`
    );
  }
  return data;
}

// ============================================================================
// Workspace Enterprise Settings (Timezone & Smart Alert Preferences)
// ============================================================================
export async function fetchEnterpriseSettings(): Promise<EnterpriseWorkspaceConfig> {
  const res = await apiRequest<{ config: EnterpriseWorkspaceConfig }>(
    '/api/enterprise/settings'
  );
  return res.config;
}

export async function updateEnterpriseSettings(updates: {
  timezone?: string;
  alertPreferences?: Partial<EnterpriseWorkspaceConfig['alertPreferences']>;
}): Promise<EnterpriseWorkspaceConfig> {
  const res = await apiRequest<{ config: EnterpriseWorkspaceConfig }>(
    '/api/enterprise/settings',
    {
      method: 'PUT',
      body: JSON.stringify(updates),
    }
  );
  return res.config;
}

// ============================================================================
// Gmail OAuth 2.0 Integration
// ============================================================================
export async function fetchGmailIntegrationStatus(): Promise<GmailIntegrationStatus> {
  const res = await apiRequest<{ status: GmailIntegrationStatus }>(
    '/api/integrations/gmail/status'
  );
  return res.status;
}

export async function createGmailOAuthAuthorizeUrl(): Promise<{
  url: string;
  redirectUri: string;
}> {
  return apiRequest<{ url: string; redirectUri: string }>(
    '/api/integrations/gmail/oauth/url',
    { method: 'POST', body: '{}' }
  );
}

export async function disconnectGmailIntegration(): Promise<void> {
  await apiRequest('/api/integrations/gmail/disconnect', {
    method: 'POST',
    body: '{}',
  });
}

export async function fetchGmailEmailQueue(): Promise<EmailQueueRecord[]> {
  const res = await apiRequest<{ queue?: EmailQueueRecord[] }>(
    '/api/integrations/gmail/queue'
  );
  return Array.isArray(res.queue) ? res.queue : [];
}

export async function retryGmailQueueItem(
  queueId: string
): Promise<EmailQueueRecord> {
  const res = await apiRequest<{ emailQueue: EmailQueueRecord }>(
    `/api/integrations/gmail/queue/${encodeURIComponent(queueId)}/retry`,
    { method: 'POST', body: '{}' }
  );
  return res.emailQueue;
}

// ============================================================================
// Agent 1 — Meeting Coordinator
// ============================================================================
export interface MeetingTeamMemberSummary {
  uid: string;
  fullName: string;
  email: string;
  role: UserRole;
  region: string;
}

export async function fetchCompanyMeetingsWorkspace(): Promise<{
  meetings: MeetingRecord[];
  teamMembers: MeetingTeamMemberSummary[];
  gmailStatus: GmailIntegrationStatus;
  timezone: string;
}> {
  return apiRequest('/api/enterprise/meetings');
}

export async function parseMeetingPrompt(params: {
  prompt: string;
  timezone?: string;
}): Promise<ParsedMeetingDraft> {
  const res = await apiRequest<{ draft: ParsedMeetingDraft }>(
    '/api/enterprise/meetings/parse',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );
  return res.draft;
}

export async function checkMeetingAvailability(params: {
  startAtIso: string;
  durationMinutes: number;
  participantEmails: string[];
  assignedEmployeeUid?: string;
  excludeMeetingId?: string;
  timezone?: string;
}): Promise<MeetingConflictInfo> {
  const res = await apiRequest<{ conflictInfo: MeetingConflictInfo }>(
    '/api/enterprise/meetings/check-conflicts',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );
  return res.conflictInfo;
}

export async function scheduleOrUpdateMeeting(params: {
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
}): Promise<{
  ok: boolean;
  meeting: MeetingRecord;
  conflictInfo: MeetingConflictInfo;
  emailQueue?: EmailQueueRecord;
  blockedByConflict: boolean;
}> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/enterprise/meetings', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (res.status === 409 && data.blockedByConflict) {
    return data;
  }
  if (!res.ok || data.ok === false) {
    throw new EnterpriseApiError(
      res.status,
      data.code || 'MEETING_SAVE_FAILED',
      data.error || 'Unable to schedule meeting.'
    );
  }
  return data;
}

export async function cancelMeeting(params: {
  meetingId: string;
  sendCancelEmail?: boolean;
  reason?: string;
}): Promise<{ meeting: MeetingRecord; emailQueue?: EmailQueueRecord }> {
  return apiRequest(`/api/enterprise/meetings/${encodeURIComponent(params.meetingId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({
      sendCancelEmail: params.sendCancelEmail,
      reason: params.reason,
    }),
  });
}

export async function submitMeetingOutcome(params: {
  meetingId: string;
  attendance: MeetingOutcome['attendance'];
  summary: string;
  keyDecisions?: string[];
  nextSteps?: string[];
  createFollowUpTask?: boolean;
  followUpTitle?: string;
  followUpDueDate?: string;
}): Promise<{ meeting: MeetingRecord; followUpId?: string }> {
  return apiRequest(
    `/api/enterprise/meetings/${encodeURIComponent(params.meetingId)}/outcome`,
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );
}

// ============================================================================
// Agent 2 & Unified AI Workspace
// ============================================================================
export async function fetchCopilotConversations(
  agentId?: EnterpriseAgentId
): Promise<CopilotConversation[]> {
  const qs = agentId ? `?agentId=${encodeURIComponent(agentId)}` : '';
  const res = await apiRequest<{ conversations?: CopilotConversation[] }>(
    `/api/enterprise/copilot/conversations${qs}`
  );
  return Array.isArray(res.conversations) ? res.conversations : [];
}

export async function fetchCopilotMessages(
  conversationId: string
): Promise<CopilotMessage[]> {
  const res = await apiRequest<{ messages?: CopilotMessage[] }>(
    `/api/enterprise/copilot/conversations/${encodeURIComponent(conversationId)}/messages`
  );
  return Array.isArray(res.messages) ? res.messages : [];
}

export async function sendCopilotChat(params: {
  agentId: EnterpriseAgentId;
  conversationId?: string;
  message: string;
}): Promise<{
  conversation: CopilotConversation;
  userMessage: CopilotMessage;
  assistantMessage: CopilotMessage;
}> {
  return apiRequest('/api/enterprise/copilot/chat', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function confirmCopilotAction(params: {
  conversationId: string;
  messageId: string;
  actionId: string;
}): Promise<{ ok: boolean; executionResult: string; createdId?: string }> {
  return apiRequest('/api/enterprise/copilot/confirm-action', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

// ============================================================================
// Agent 3, Daily Briefing, Smart Alerts & NL Query
// ============================================================================
export async function fetchIntelligenceReport(params: {
  period: ReportingPeriodPreset;
  startDate?: string;
  endDate?: string;
}): Promise<EnterpriseIntelligenceReport> {
  const query = new URLSearchParams({ period: params.period });
  if (params.startDate) query.set('startDate', params.startDate);
  if (params.endDate) query.set('endDate', params.endDate);
  const res = await apiRequest<{ report: EnterpriseIntelligenceReport }>(
    `/api/enterprise/intelligence/report?${query.toString()}`
  );
  return res.report;
}

export interface DailyBriefingPayload {
  companyId: string;
  actorRole?: string;
  timezone?: string;
  datasets: {
    leads: unknown[];
    activities: unknown[];
    followUps: unknown[];
    teamMembers: unknown[];
    meetings: unknown[];
  };
}

export async function fetchDailyBriefing(
  payload?: DailyBriefingPayload
): Promise<DailySalesBriefing> {
  // When the caller already holds the datasets, send them: the server builds the
  // same briefing without touching Firestore through the Admin SDK.
  const res = await apiRequest<{ briefing: DailySalesBriefing }>(
    '/api/enterprise/briefings/daily',
    payload
      ? { method: 'POST', body: JSON.stringify(payload) }
      : undefined
  );
  return res.briefing;
}

export async function runNaturalLanguageCrmQuery(params: {
  queryText: string;
  offset?: number;
  limit?: number;
}): Promise<NlCrmQueryResponse> {
  const res = await apiRequest<{ result: NlCrmQueryResponse }>(
    '/api/enterprise/nl-query',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );
  return res.result;
}

export async function fetchSmartAlerts(): Promise<SmartAlert[]> {
  const res = await apiRequest<{ alerts?: SmartAlert[] }>(
    '/api/enterprise/alerts'
  );
  return Array.isArray(res.alerts) ? res.alerts : [];
}

export async function markAlertsAsRead(params: {
  alertIds?: string[];
  markAll?: boolean;
}): Promise<number> {
  const res = await apiRequest<{ updated?: number }>(
    '/api/enterprise/alerts/read',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );
  return typeof res.updated === 'number' ? res.updated : 0;
}

export async function fetchEnterpriseAuditLog(): Promise<EnterpriseAuditEntry[]> {
  const res = await apiRequest<{ entries?: EnterpriseAuditEntry[] }>(
    '/api/enterprise/audit'
  );
  return Array.isArray(res.entries) ? res.entries : [];
}

export async function fetchCompanyAgentPermissions(companyId: string): Promise<{
  agentPermissions: CompanyAgentPermissionPolicy;
  effectivePermissions: EffectiveAgentPermissions;
}> {
  return apiRequest<{
    agentPermissions: CompanyAgentPermissionPolicy;
    effectivePermissions: EffectiveAgentPermissions;
  }>(`/api/agents/permissions?companyId=${encodeURIComponent(companyId)}`);
}

export async function updateCompanyAgentPermissions(params: {
  companyId: string;
  salesRepEnabledAgents?: UnifiedAgentId[];
  repOverrides?: Record<string, RepAgentPermissionOverride>;
}): Promise<{
  agentPermissions: CompanyAgentPermissionPolicy;
  effectivePermissions: EffectiveAgentPermissions;
}> {
  return apiRequest<{
    agentPermissions: CompanyAgentPermissionPolicy;
    effectivePermissions: EffectiveAgentPermissions;
  }>('/api/agents/permissions', {
    method: 'PUT',
    body: JSON.stringify(params),
  });
}
