import crypto from 'node:crypto';
import { assertValidFirestoreId } from './adminGovernancePersistence.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';

/**
 * Gemini call reduction layer.
 *
 * Every model call costs one unit of the project's Gemini quota, so the server
 * avoids calling the model twice for the same work on the same day:
 *
 * 1. `readCopilotCache` / `writeCopilotCache` store a copilot answer keyed by
 *    company + agent + normalised question + company-local date, valid for 24h.
 *    Entries also carry a CRM fingerprint: any lead/follow-up/meeting change
 *    (add, edit, stage move) changes the fingerprint, so a stale answer is
 *    never served even inside the TTL window.
 * 2. `readDailyAnalytics` / `writeDailyAnalytics` keep today's generated
 *    analytics (daily briefing narrative, parsed NL query filters) so a second
 *    visit in the same day reuses them instead of calling the model again.
 * 3. `invalidateCopilotResponseCache` drops a company's cached answers after a
 *    confirmed CRM action.
 */

export const AI_CHAT_CACHE_TTL_MS = 60 * 60 * 1000;
export const AI_DAILY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const COPILOT_CACHE_COLLECTION = 'aiResponseCache';
const DAILY_ANALYTICS_COLLECTION = 'aiDailyAnalytics';
const MAX_CACHE_DOCS_PER_COMPANY = 200;

export type DailyAnalyticsKind = 'briefing' | 'nl_query';

/** Shape of the saved daily briefing reused by the copilot prompt and dashboard. */
export interface SavedBriefingDigest {
  headline?: string;
  aiNarrative?: string;
  metrics?: Record<string, number>;
  warnings?: string[];
}

/** Company-local calendar day (YYYY-MM-DD) used as the cache date key. */
export function getDateKeyInTimezone(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EXTENDED_ARABIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * Canonical form of a question so that spacing, diacritics, alef/yaa/taa-marbuta
 * spelling variants, Arabic-Indic digits and punctuation cannot defeat the
 * cache lookup. Two questions that read the same map to the same key.
 */
export function normalizeCacheQuestion(text: string): string {
  const raw = String(text ?? '');
  let out = raw.normalize('NFKC').toLowerCase();
  out = out.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '');
  out = out.replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627');
  out = out.replace(/\u0649/g, '\u064A');
  out = out.replace(/\u0629/g, '\u0647');
  out = out.replace(/[\u0660-\u0669]/g, (d) => String(ARABIC_DIGITS.indexOf(d)));
  out = out.replace(/[\u06F0-\u06F9]/g, (d) => String(EXTENDED_ARABIC_DIGITS.indexOf(d)));
  out = out.replace(/[^\p{L}\p{N}]+/gu, ' ');
  return out.trim();
}

export function hashKey(parts: string[]): string {
  return crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40);
}

export interface CrmFingerprintInput {
  scopeKey: string;
  leads: Array<{ id: string; status?: string; updatedAt?: string; lastContactAt?: string | null }>;
  followUps: Array<{ id: string; completed?: boolean; updatedAt?: string }>;
  meetings: Array<{ id: string; status?: string; updatedAt?: string; startAtIso?: string }>;
}

/**
 * Cheap deterministic digest of the CRM state that a copilot answer depends on.
 * A lead being added, edited, moved between stages, a follow-up completed or a
 * meeting cancelled all change the digest, which forces a fresh model call.
 */
export function buildCrmFingerprint(input: CrmFingerprintInput): string {
  const leads = input.leads
    .map((l) => `${l.id}:${l.status ?? ''}:${l.updatedAt ?? ''}:${l.lastContactAt ?? ''}`)
    .sort();
  const followUps = input.followUps
    .map((f) => `${f.id}:${f.completed ? 1 : 0}:${f.updatedAt ?? ''}`)
    .sort();
  const meetings = input.meetings
    .map((m) => `${m.id}:${m.status ?? ''}:${m.updatedAt ?? ''}:${m.startAtIso ?? ''}`)
    .sort();
  return hashKey([
    'crm-v1',
    input.scopeKey,
    `leads:${leads.length}:${leads.join('|')}`,
    `followUps:${followUps.length}:${followUps.join('|')}`,
    `meetings:${meetings.length}:${meetings.join('|')}`,
  ]);
}

/** Scope of an answer: company-wide for managers/admins, per-rep for a rep. */
export function buildCacheScopeKey(params: {
  actorUid: string;
  actorRole: string;
}): string {
  return params.actorRole === 'sales_rep' ? `rep:${params.actorUid}` : 'company';
}

export interface CopilotCachedAnswer {
  text: string;
  toolsUsed: string[];
  createdAt: string;
}

interface CopilotCacheDoc extends CopilotCachedAnswer {
  companyId: string;
  agentId: string;
  dateKey: string;
  scopeKey: string;
  normalizedQuestion: string;
  fingerprint: string;
  expiresAt: string;
}

export function buildCopilotCacheKey(params: {
  companyId: string;
  agentId: string;
  normalizedQuestion: string;
  dateKey: string;
  scopeKey: string;
}): string {
  return hashKey([
    'copilot',
    params.companyId,
    params.agentId,
    params.normalizedQuestion,
    params.dateKey,
    params.scopeKey,
  ]);
}

export async function readCopilotCache(params: {
  db: AdminFirestoreLike;
  companyId: string;
  agentId: string;
  normalizedQuestion: string;
  dateKey: string;
  scopeKey: string;
  fingerprint: string;
  nowIso?: string;
}): Promise<CopilotCachedAnswer | null> {
  if (!params.normalizedQuestion) return null;
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const key = buildCopilotCacheKey({ ...params, companyId: safeCompanyId });
  const nowIso = params.nowIso ?? new Date().toISOString();
  try {
    const snap = await params.db
      .doc(`companies/${safeCompanyId}/${COPILOT_CACHE_COLLECTION}/${key}`)
      .get();
    if (!snap.exists) return null;
    const doc = snap.data() as unknown as CopilotCacheDoc | undefined;
    if (!doc || typeof doc.text !== 'string' || !doc.text.trim()) return null;
    if (doc.expiresAt && doc.expiresAt <= nowIso) return null;
    if (doc.dateKey !== params.dateKey) return null;
    if (doc.scopeKey !== params.scopeKey) return null;
    if (doc.fingerprint !== params.fingerprint) return null;
    if (!Array.isArray(doc.toolsUsed)) return null;
    return {
      text: doc.text,
      toolsUsed: doc.toolsUsed.map((t) => String(t)),
      createdAt: String(doc.createdAt ?? nowIso),
    };
  } catch {
    // Cache is an optimisation: a read failure must never break the turn.
    return null;
  }
}

export async function writeCopilotCache(params: {
  db: AdminFirestoreLike;
  companyId: string;
  agentId: string;
  normalizedQuestion: string;
  dateKey: string;
  scopeKey: string;
  fingerprint: string;
  text: string;
  toolsUsed: string[];
  nowMs?: number;
}): Promise<void> {
  if (!params.normalizedQuestion || !params.text.trim()) return;
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const key = buildCopilotCacheKey({ ...params, companyId: safeCompanyId });
  const nowMs = params.nowMs ?? Date.now();
  const doc: CopilotCacheDoc = {
    companyId: safeCompanyId,
    agentId: params.agentId,
    dateKey: params.dateKey,
    scopeKey: params.scopeKey,
    normalizedQuestion: params.normalizedQuestion,
    fingerprint: params.fingerprint,
    text: params.text,
    toolsUsed: params.toolsUsed,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + AI_CHAT_CACHE_TTL_MS).toISOString(),
  };
  try {
    await params.db
      .doc(`companies/${safeCompanyId}/${COPILOT_CACHE_COLLECTION}/${key}`)
      .set(doc as unknown as Record<string, unknown>);
  } catch {
    // Non-fatal: the answer was already produced.
  }
}

/**
 * Drops every cached copilot answer for a company. Called after a confirmed CRM
 * action so the next question is answered from the new state.
 */
export async function invalidateCopilotResponseCache(
  db: AdminFirestoreLike,
  companyId: string
): Promise<number> {
  const safeCompanyId = assertValidFirestoreId(companyId, 'companyId');
  try {
    const snap = await db
      .collection(`companies/${safeCompanyId}/${COPILOT_CACHE_COLLECTION}`)
      .limit(MAX_CACHE_DOCS_PER_COMPANY)
      .get();
    if (snap.docs.length === 0) return 0;
    const refs = snap.docs.map((d) =>
      db.doc(`companies/${safeCompanyId}/${COPILOT_CACHE_COLLECTION}/${d.id}`)
    );
    const batch = db.batch();
    if (typeof batch.delete === 'function') {
      for (const ref of refs) batch.delete(ref);
      await batch.commit();
    } else {
      await Promise.all(
        refs.map(async (ref) => {
          if (typeof ref.delete === 'function') await ref.delete();
        })
      );
    }
    return refs.length;
  } catch {
    return 0;
  }
}

interface DailyAnalyticsDoc<T> {
  kind: DailyAnalyticsKind;
  dateKey: string;
  scopeKey: string;
  payload: T;
  createdAt: string;
  expiresAt: string;
}

function dailyAnalyticsDocId(
  kind: DailyAnalyticsKind,
  dateKey: string,
  scopeKey: string,
  variant: string
): string {
  return `${kind}_${dateKey}_${hashKey([kind, dateKey, scopeKey, variant]).slice(0, 12)}`;
}

/** Today's saved analytics for this company/scope, or null. */
export async function readDailyAnalytics<T>(params: {
  db: AdminFirestoreLike;
  companyId: string;
  kind: DailyAnalyticsKind;
  dateKey: string;
  scopeKey: string;
  /** Optional discriminator, e.g. the hash of a query text. */
  variant?: string;
  nowIso?: string;
}): Promise<T | null> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const nowIso = params.nowIso ?? new Date().toISOString();
  const docId = dailyAnalyticsDocId(
    params.kind,
    params.dateKey,
    params.scopeKey,
    params.variant ?? ''
  );
  try {
    const snap = await params.db
      .doc(`companies/${safeCompanyId}/${DAILY_ANALYTICS_COLLECTION}/${docId}`)
      .get();
    if (!snap.exists) return null;
    const doc = snap.data() as unknown as DailyAnalyticsDoc<T> | undefined;
    if (!doc || doc.dateKey !== params.dateKey || doc.scopeKey !== params.scopeKey) {
      return null;
    }
    if (doc.expiresAt && doc.expiresAt <= nowIso) return null;
    return (doc.payload ?? null) as T | null;
  } catch {
    return null;
  }
}

export async function writeDailyAnalytics<T>(params: {
  db: AdminFirestoreLike;
  companyId: string;
  kind: DailyAnalyticsKind;
  dateKey: string;
  scopeKey: string;
  payload: T;
  variant?: string;
  nowMs?: number;
}): Promise<void> {
  const safeCompanyId = assertValidFirestoreId(params.companyId, 'companyId');
  const nowMs = params.nowMs ?? Date.now();
  const docId = dailyAnalyticsDocId(
    params.kind,
    params.dateKey,
    params.scopeKey,
    params.variant ?? ''
  );
  const doc: DailyAnalyticsDoc<T> = {
    kind: params.kind,
    dateKey: params.dateKey,
    scopeKey: params.scopeKey,
    payload: params.payload,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + AI_DAILY_CACHE_TTL_MS).toISOString(),
  };
  try {
    await params.db
      .doc(`companies/${safeCompanyId}/${DAILY_ANALYTICS_COLLECTION}/${docId}`)
      .set(doc as unknown as Record<string, unknown>);
  } catch {
    // Non-fatal.
  }
}
