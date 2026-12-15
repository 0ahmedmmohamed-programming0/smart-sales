import crypto from 'node:crypto';
import type {
  EmailQueueRecord,
  GmailIntegrationStatus,
  MeetingRecord,
} from '../types/enterprise.ts';
import { assertValidFirestoreId } from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';
import {
  decryptOAuthToken,
  encryptOAuthToken,
  getGmailRedirectUri,
} from './oauthCrypto.ts';

export const GMAIL_SEND_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

export interface GmailOAuthConfig {
  clientId: string;
  clientSecret: string;
  encryptionKey?: string;
}

export function resolveGmailOAuthConfig(
  override?: Partial<GmailOAuthConfig>,
  opts?: { appUrlOverride?: string; isProduction?: boolean }
): {
  configured: boolean;
  config: GmailOAuthConfig | null;
  missingEnvVars: string[];
  redirectUri: string;
} {
  const clientId = (
    override?.clientId ??
    process.env['GOOGLE_OAUTH_CLIENT_ID'] ??
    ''
  ).trim();
  const clientSecret = (
    override?.clientSecret ??
    process.env['GOOGLE_OAUTH_CLIENT_SECRET'] ??
    ''
  ).trim();
  const encSecret = (
    override?.encryptionKey ??
    process.env['OAUTH_TOKEN_ENCRYPTION_KEY'] ??
    process.env['AGENT_GOVERNANCE_SECRET'] ??
    ''
  ).trim();

  const missing: string[] = [];
  if (!clientId) missing.push('GOOGLE_OAUTH_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_OAUTH_CLIENT_SECRET');
  if (!encSecret || encSecret.length < 16) {
    missing.push('OAUTH_TOKEN_ENCRYPTION_KEY (or AGENT_GOVERNANCE_SECRET)');
  }

  let redirectUri = '';
  try {
    redirectUri = getGmailRedirectUri(opts?.appUrlOverride, {
      isProduction: opts?.isProduction,
    });
  } catch {
    missing.push('APP_URL');
  }

  if (missing.length > 0) {
    return { configured: false, config: null, missingEnvVars: missing, redirectUri };
  }
  return {
    configured: true,
    config: {
      clientId,
      clientSecret,
      encryptionKey: encSecret,
    },
    missingEnvVars: [],
    redirectUri,
  };
}

export function buildGmailAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    scope: GMAIL_SEND_SCOPES.join(' '),
    state: params.state,
  });
  return `${GOOGLE_AUTHORIZE_URL}?${query.toString()}`;
}

export async function getCompanyGmailStatus(params: {
  db: AdminFirestoreLike;
  companyId: string;
  appUrlOverride?: string;
  isProduction?: boolean;
  oauthConfigOverride?: Partial<GmailOAuthConfig>;
}): Promise<GmailIntegrationStatus> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const resolved = resolveGmailOAuthConfig(params.oauthConfigOverride, {
    appUrlOverride: params.appUrlOverride,
    isProduction: params.isProduction,
  });
  const redirectUri = resolved.redirectUri;

  const snap = await params.db
    .doc(`companies/${safeCompanyId}/gmailIntegrations/default`)
    .get();

  if (!snap.exists) {
    return {
      oauthConfigured: resolved.configured,
      connected: false,
      status: resolved.configured ? 'disconnected' : 'not_configured',
      connectedEmail: null,
      emailVerified: false,
      scopes: [...GMAIL_SEND_SCOPES],
      connectedByName: null,
      connectedAt: null,
      lastRefreshAt: null,
      lastError: null,
      missingEnvVars: resolved.missingEnvVars,
      redirectUri,
    };
  }

  const data = snap.data() ?? {};
  const rawStatus = String(data.status ?? 'disconnected');
  const isConnected = rawStatus === 'connected' && Boolean(data.encryptedRefreshToken);

  return {
    oauthConfigured: resolved.configured,
    connected: isConnected,
    status: !resolved.configured
      ? 'not_configured'
      : rawStatus === 'reconnect_required'
        ? 'reconnect_required'
        : rawStatus === 'error'
          ? 'error'
          : isConnected
            ? 'connected'
            : 'disconnected',
    connectedEmail: typeof data.connectedEmail === 'string' ? data.connectedEmail : null,
    emailVerified: Boolean(data.emailVerified),
    scopes: Array.isArray(data.scopes)
      ? (data.scopes as string[])
      : [...GMAIL_SEND_SCOPES],
    connectedByName:
      typeof data.connectedByName === 'string' ? data.connectedByName : null,
    connectedAt: typeof data.connectedAt === 'string' ? data.connectedAt : null,
    lastRefreshAt: typeof data.lastRefreshAt === 'string' ? data.lastRefreshAt : null,
    lastError: typeof data.lastError === 'string' && data.lastError ? data.lastError : null,
    missingEnvVars: resolved.missingEnvVars,
    redirectUri,
  };
}

export async function completeGmailOAuthCallback(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorName: string;
  code: string;
  appUrlOverride?: string;
  isProduction?: boolean;
  oauthConfigOverride?: Partial<GmailOAuthConfig>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}): Promise<{ connectedEmail: string }> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const resolved = resolveGmailOAuthConfig(params.oauthConfigOverride, {
    appUrlOverride: params.appUrlOverride,
    isProduction: params.isProduction,
  });
  if (!resolved.configured || !resolved.config) {
    throw new Error(
      `GMAIL_OAUTH_NOT_CONFIGURED: Missing ${resolved.missingEnvVars.join(', ')}.`
    );
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const redirectUri = resolved.redirectUri;
  const nowIso = new Date((params.nowMs ?? Date.now)()).toISOString();

  const tokenRes = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: resolved.config.clientId,
      client_secret: resolved.config.clientSecret,
      code: params.code,
      redirect_uri: redirectUri,
    }),
  });

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description ||
        tokenData.error ||
        'Google OAuth token exchange failed.'
    );
  }

  const userRes = await fetchImpl(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const userData = (await userRes.json()) as {
    email?: string;
    verified_email?: boolean;
  };

  if (!userRes.ok || !userData.email || !userData.verified_email) {
    throw new Error(
      'Verified Google Workspace/Gmail email address is required for sender verification.'
    );
  }

  const docRef = params.db.doc(`companies/${safeCompanyId}/gmailIntegrations/default`);
  const existingSnap = await docRef.get();
  const existingRefresh =
    existingSnap.exists && typeof existingSnap.data()?.encryptedRefreshToken === 'string'
      ? String(existingSnap.data()?.encryptedRefreshToken)
      : '';

  const encryptedRefreshToken = tokenData.refresh_token
    ? encryptOAuthToken(tokenData.refresh_token, resolved.config.encryptionKey)
    : existingRefresh;

  if (!encryptedRefreshToken) {
    throw new Error(
      'Google did not return an offline refresh token. Remove prior app access in Google Account permissions and reconnect with consent.'
    );
  }

  const encryptedAccessToken = encryptOAuthToken(
    tokenData.access_token,
    resolved.config.encryptionKey
  );
  const expiresAtIso = new Date(
    (params.nowMs ?? Date.now)() + Math.max(60, Number(tokenData.expires_in ?? 3500)) * 1000
  ).toISOString();

  await docRef.set(
    {
      id: 'default',
      companyId: safeCompanyId,
      status: 'connected',
      connectedEmail: userData.email.toLowerCase(),
      emailVerified: true,
      scopes: tokenData.scope ? tokenData.scope.split(' ') : [...GMAIL_SEND_SCOPES],
      encryptedRefreshToken,
      encryptedAccessToken,
      accessTokenExpiresAt: expiresAtIso,
      connectedByUid: params.actorUid,
      connectedByName: params.actorName,
      connectedAt: nowIso,
      lastRefreshAt: nowIso,
      lastError: '',
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return { connectedEmail: userData.email.toLowerCase() };
}

export async function disconnectCompanyGmail(params: {
  db: AdminFirestoreLike;
  companyId: string;
  actorUid: string;
  actorName: string;
  nowMs?: () => number;
}): Promise<void> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const nowIso = new Date((params.nowMs ?? Date.now)()).toISOString();
  await params.db
    .doc(`companies/${safeCompanyId}/gmailIntegrations/default`)
    .set(
      {
        id: 'default',
        companyId: safeCompanyId,
        status: 'disconnected',
        encryptedRefreshToken: '',
        encryptedAccessToken: '',
        accessTokenExpiresAt: '',
        disconnectedByUid: params.actorUid,
        disconnectedByName: params.actorName,
        lastError: '',
        updatedAt: nowIso,
      },
      { merge: true }
    );
}

async function getValidGmailAccessToken(params: {
  db: AdminFirestoreLike;
  companyId: string;
  oauthConfigOverride?: Partial<GmailOAuthConfig>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}): Promise<{ accessToken: string; senderEmail: string }> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const resolved = resolveGmailOAuthConfig(params.oauthConfigOverride);
  if (!resolved.configured || !resolved.config) {
    throw new Error(
      `GMAIL_OAUTH_NOT_CONFIGURED: Missing ${resolved.missingEnvVars.join(', ')}.`
    );
  }

  const docRef = params.db.doc(`companies/${safeCompanyId}/gmailIntegrations/default`);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new Error('GMAIL_NOT_CONNECTED: Connect a Gmail account in Settings first.');
  }
  const data = snap.data() ?? {};
  if (data.status !== 'connected' || !data.encryptedRefreshToken) {
    throw new Error(
      'GMAIL_RECONNECT_REQUIRED: Gmail connection is inactive or revoked. Reconnect in Settings.'
    );
  }

  const senderEmail = String(data.connectedEmail ?? '');
  const now = (params.nowMs ?? Date.now)();
  const expMs =
    typeof data.accessTokenExpiresAt === 'string'
      ? new Date(data.accessTokenExpiresAt).getTime()
      : 0;

  if (
    typeof data.encryptedAccessToken === 'string' &&
    data.encryptedAccessToken &&
    expMs > now + 90_000
  ) {
    return {
      accessToken: decryptOAuthToken(
        data.encryptedAccessToken,
        resolved.config.encryptionKey
      ),
      senderEmail,
    };
  }

  const refreshToken = decryptOAuthToken(
    String(data.encryptedRefreshToken),
    resolved.config.encryptionKey
  );
  const fetchImpl = params.fetchFn ?? fetch;
  const refreshRes = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: resolved.config.clientId,
      client_secret: resolved.config.clientSecret,
      refresh_token: refreshToken,
    }),
  });

  const refreshData = (await refreshRes.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!refreshRes.ok || !refreshData.access_token) {
    const isRevoked =
      refreshData.error === 'invalid_grant' ||
      refreshData.error === 'unauthorized_client';
    const errMsg =
      refreshData.error_description ||
      refreshData.error ||
      'Unable to refresh Gmail access token.';
    await docRef.set(
      {
        status: isRevoked ? 'reconnect_required' : 'error',
        lastError: errMsg,
        updatedAt: new Date(now).toISOString(),
      },
      { merge: true }
    );
    throw new Error(
      isRevoked ? `GMAIL_RECONNECT_REQUIRED: ${errMsg}` : `GMAIL_TOKEN_ERROR: ${errMsg}`
    );
  }

  const nowIso = new Date(now).toISOString();
  const nextExpIso = new Date(
    now + Math.max(60, Number(refreshData.expires_in ?? 3500)) * 1000
  ).toISOString();
  await docRef.set(
    {
      encryptedAccessToken: encryptOAuthToken(
        refreshData.access_token,
        resolved.config.encryptionKey
      ),
      accessTokenExpiresAt: nextExpIso,
      lastRefreshAt: nowIso,
      lastError: '',
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return {
    accessToken: refreshData.access_token,
    senderEmail,
  };
}

function formatIcsUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function buildMeetingIcsContent(params: {
  meeting: MeetingRecord;
  method: 'REQUEST' | 'CANCEL';
  organizerEmail: string;
}): string {
  const { meeting, method, organizerEmail } = params;
  const nowUtc = formatIcsUtc(new Date().toISOString());
  const startUtc = formatIcsUtc(meeting.startAtIso);
  const endUtc = formatIcsUtc(meeting.endAtIso);

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SmartSales AI//Enterprise Meeting Coordinator//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    `X-WR-TIMEZONE:${meeting.timezone || 'Africa/Cairo'}`,
    'BEGIN:VEVENT',
    `UID:${meeting.icsUid}`,
    `DTSTAMP:${nowUtc}`,
    `DTSTART:${startUtc}`,
    `DTEND:${endUtc}`,
    `SEQUENCE:${meeting.sequence}`,
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    `ORGANIZER;CN=${escapeIcsText(meeting.organizerName)}:mailto:${organizerEmail}`,
  ];

  for (const p of meeting.participants) {
    if (!p.email) continue;
    lines.push(
      `ATTENDEE;CN=${escapeIcsText(p.name)};RSVP=TRUE:mailto:${p.email}`
    );
  }

  lines.push(
    `SUMMARY:${escapeIcsText(meeting.title)}`,
    `DESCRIPTION:${escapeIcsText(meeting.description || 'Scheduled via SmartSales AI Meeting Coordinator')}`,
    `LOCATION:${escapeIcsText(meeting.locationOrLink || 'Online / TBD')}`,
    'END:VEVENT',
    'END:VCALENDAR'
  );

  return lines.join('\r\n');
}

function encodeRfc2047(text: string): string {
  if (/^[\x20-\x7E]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

export function buildMimeEmailWithIcs(params: {
  fromEmail: string;
  fromName: string;
  toEmails: string[];
  subject: string;
  textBody: string;
  icsContent: string;
  icsMethod: 'REQUEST' | 'CANCEL';
}): string {
  const boundaryMixed = `smartsales_mix_${crypto.randomBytes(8).toString('hex')}`;
  const boundaryAlt = `smartsales_alt_${crypto.randomBytes(8).toString('hex')}`;
  const toHeader = params.toEmails.join(', ');

  const headers = [
    `From: ${encodeRfc2047(params.fromName)} <${params.fromEmail}>`,
    `To: ${toHeader}`,
    `Subject: ${encodeRfc2047(params.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundaryMixed}"`,
  ];

  const htmlBody = `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0f172a;line-height:1.6;">${params.textBody
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/\n/g, '<br/>')}</div>`;

  const bodyParts = [
    `--${boundaryMixed}`,
    `Content-Type: multipart/alternative; boundary="${boundaryAlt}"`,
    '',
    `--${boundaryAlt}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.textBody, 'utf8').toString('base64'),
    '',
    `--${boundaryAlt}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(htmlBody, 'utf8').toString('base64'),
    '',
    `--${boundaryAlt}`,
    `Content-Type: text/calendar; charset="UTF-8"; method=${params.icsMethod}`,
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.icsContent, 'utf8').toString('base64'),
    '',
    `--${boundaryAlt}--`,
    '',
    `--${boundaryMixed}`,
    `Content-Type: application/ics; name="invite.ics"`,
    'Content-Disposition: attachment; filename="invite.ics"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.icsContent, 'utf8').toString('base64'),
    '',
    `--${boundaryMixed}--`,
  ];

  const raw = [...headers, '', ...bodyParts].join('\r\n');
  return Buffer.from(raw, 'utf8').toString('base64url');
}

function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function enqueueAndSendMeetingEmail(params: {
  db: AdminFirestoreLike;
  companyId: string;
  meeting: MeetingRecord;
  eventType: EmailQueueRecord['eventType'];
  actorUid: string;
  oauthConfigOverride?: Partial<GmailOAuthConfig>;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}): Promise<EmailQueueRecord> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const nowFn = params.nowMs ?? (() => Date.now());
  const idempotencyKey = `${safeCompanyId}_${params.meeting.id}_${params.eventType}_v${params.meeting.sequence}`;
  const queueDocId = assertValidFirestoreId(
    idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120),
    'queueId'
  );
  const queueRef = params.db.doc(
    `companies/${safeCompanyId}/emailQueue/${queueDocId}`
  );

  // Idempotency check: never send duplicate invite for identical key if already sent
  const existing = await queueRef.get();
  if (existing.exists) {
    const existingData = existing.data() as unknown as EmailQueueRecord;
    if (existingData?.status === 'sent') {
      return existingData;
    }
  }

  const toEmails = Array.from(
    new Set(
      params.meeting.participants
        .map((p) => p.email.trim().toLowerCase())
        .filter((e) => e.includes('@'))
    )
  );

  const verb =
    params.eventType === 'cancel'
      ? 'Cancelled'
      : params.eventType === 'update'
        ? 'Updated'
        : params.eventType === 'reminder'
          ? 'Reminder'
          : 'Invitation';
  const subject = `[${verb}] ${params.meeting.title}`;
  const startFormatted = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: params.meeting.timezone || 'Africa/Cairo',
  }).format(new Date(params.meeting.startAtIso));

  const createdIso = new Date(nowFn()).toISOString();
  const baseRecord: EmailQueueRecord = {
    id: queueDocId,
    idempotencyKey,
    companyId: safeCompanyId,
    meetingId: params.meeting.id,
    eventType: params.eventType,
    toEmails,
    subject,
    status: 'queued',
    attempts: 0,
    maxAttempts: 3,
    createdByUid: params.actorUid,
    createdAt: createdIso,
    updatedAt: createdIso,
  };

  if (toEmails.length === 0) {
    const skipped: EmailQueueRecord = {
      ...baseRecord,
      status: 'skipped_not_connected',
      lastError: 'No participant email addresses provided.',
    };
    await queueRef.set(skipped as unknown as Record<string, unknown>);
    return skipped;
  }

  await queueRef.set(baseRecord as unknown as Record<string, unknown>);

  let tokenInfo: { accessToken: string; senderEmail: string };
  try {
    tokenInfo = await getValidGmailAccessToken({
      db: params.db,
      companyId: safeCompanyId,
      oauthConfigOverride: params.oauthConfigOverride,
      fetchFn: params.fetchFn,
      nowMs: nowFn,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gmail not connected.';
    const isNotConnected =
      message.includes('GMAIL_NOT_CONNECTED') ||
      message.includes('GMAIL_OAUTH_NOT_CONFIGURED');
    const failedRecord: EmailQueueRecord = {
      ...baseRecord,
      status: isNotConnected ? 'skipped_not_connected' : 'failed',
      lastError: message,
      updatedAt: new Date(nowFn()).toISOString(),
    };
    await queueRef.set(failedRecord as unknown as Record<string, unknown>);
    return failedRecord;
  }

  const icsMethod = params.eventType === 'cancel' ? 'CANCEL' : 'REQUEST';
  const icsContent = buildMeetingIcsContent({
    meeting: params.meeting,
    method: icsMethod,
    organizerEmail: tokenInfo.senderEmail,
  });

  const textBody = [
    `${params.meeting.title}`,
    `When: ${startFormatted} (${params.meeting.timezone || 'Africa/Cairo'})`,
    `Duration: ${params.meeting.durationMinutes} minutes`,
    `Location / Link: ${params.meeting.locationOrLink || 'TBD'}`,
    `Assigned Owner: ${params.meeting.assignedEmployeeName}`,
    params.meeting.leadName ? `Lead / Account: ${params.meeting.leadName}` : '',
    '',
    params.meeting.description || '',
  ]
    .filter(Boolean)
    .join('\n');

  const rawMime = buildMimeEmailWithIcs({
    fromEmail: tokenInfo.senderEmail,
    fromName: params.meeting.organizerName || 'SmartSales AI',
    toEmails,
    subject,
    textBody,
    icsContent,
    icsMethod,
  });

  const fetchImpl = params.fetchFn ?? fetch;
  let attempts = 0;
  let lastError = '';

  for (let i = 0; i < baseRecord.maxAttempts; i += 1) {
    attempts += 1;
    try {
      const sendRes = await fetchImpl(GMAIL_SEND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenInfo.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: rawMime }),
      });

      const sendData = (await sendRes.json()) as {
        id?: string;
        error?: { message?: string };
      };

      if (sendRes.ok && sendData.id) {
        const sentAt = new Date(nowFn()).toISOString();
        const sentRecord: EmailQueueRecord = {
          ...baseRecord,
          status: 'sent',
          attempts,
          gmailMessageId: sendData.id,
          lastError: '',
          sentAt,
          updatedAt: sentAt,
        };
        await queueRef.set(sentRecord as unknown as Record<string, unknown>);
        return sentRecord;
      }

      lastError =
        sendData.error?.message || `Gmail send failed with HTTP ${sendRes.status}.`;
      if (!isTransientHttpStatus(sendRes.status)) {
        break;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error sending email.';
    }

    if (i < baseRecord.maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }

  const finalFailed: EmailQueueRecord = {
    ...baseRecord,
    status: 'failed',
    attempts,
    lastError,
    updatedAt: new Date(nowFn()).toISOString(),
  };
  await queueRef.set(finalFailed as unknown as Record<string, unknown>);
  return finalFailed;
}

export async function listCompanyEmailQueue(params: {
  db: AdminFirestoreLike;
  companyId: string;
  limitCount?: number;
}): Promise<EmailQueueRecord[]> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const snap = await params.db
    .collection(`companies/${safeCompanyId}/emailQueue`)
    .orderBy('createdAt', 'desc')
    .limit(params.limitCount ?? 40)
    .get();
  return snap.docs.map((d) => d.data() as unknown as EmailQueueRecord);
}
