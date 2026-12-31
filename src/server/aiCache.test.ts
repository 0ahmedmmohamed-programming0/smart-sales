import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AI_CHAT_CACHE_TTL_MS,
  buildCrmFingerprint,
  buildCacheScopeKey,
  normalizeCacheQuestion,
  readCopilotCache,
  readDailyAnalytics,
  writeCopilotCache,
  writeDailyAnalytics,
} from './aiCache.ts';
import type { AdminFirestoreLike } from './adminGovernancePersistence.ts';

/**
 * Minimal in-memory Firestore stand-in: enough of the admin surface for the
 * cache layer (doc get/set, collection get with limit, batch delete).
 */
function createFakeDb() {
  const docs = new Map<string, Record<string, unknown>>();
  const counters = { reads: 0, writes: 0 };

  const ref = (path: string) => ({
    get: async () => {
      counters.reads += 1;
      const data = docs.get(path);
      return { exists: data !== undefined, data: () => data };
    },
    set: async (value: Record<string, unknown>) => {
      counters.writes += 1;
      docs.set(path, value);
    },
    delete: async () => {
      docs.delete(path);
    },
  });

  const db = {
    doc: (path: string) => ref(path),
    collection: (path: string) => {
      const query = {
        limit: () => query,
        get: async () => {
          counters.reads += 1;
          return {
            docs: [...docs.keys()]
              .filter((k) => k.startsWith(`${path}/`))
              .map((k) => ({ id: k.slice(path.length + 1) })),
          };
        },
      };
      return query;
    },
    collectionGroup: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
    runTransaction: async () => {
      throw new Error('not used in this test');
    },
    batch: () => {
      const pending: string[] = [];
      return {
        delete: (r: { get: unknown }) => {
          pending.push(String((r as unknown as { __path: string }).__path));
        },
        commit: async () => {
          for (const p of pending) docs.delete(p);
        },
      };
    },
  } as unknown as AdminFirestoreLike;

  return { db, docs, counters };
}

const baseLead = { id: 'lead-1', status: 'new', updatedAt: '2026-12-31T08:00:00.000Z' };

test('the same question written differently maps to one cache key', () => {
  const a = normalizeCacheQuestion('كام عميل عندنا؟');
  const b = normalizeCacheQuestion('كام   عميل عندنا ؟');
  const c = normalizeCacheQuestion('كام عميل عندنا'); // Arabic-Indic digits/taa-marbuta variants
  assert.equal(a, b);
  assert.equal(a, c);
});

test('a repeated question on unchanged CRM data costs no second model call', async () => {
  const { db, counters } = createFakeDb();
  const scopeKey = buildCacheScopeKey({ actorUid: 'u1', actorRole: 'company_admin' });
  const fingerprint = buildCrmFingerprint({
    scopeKey,
    leads: [baseLead],
    followUps: [],
    meetings: [],
  });
  const question = normalizeCacheQuestion('ايه أهم ٣ عملاء؟');

  // First turn: nothing cached, so the caller would call the model.
  const first = await readCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint,
  });
  assert.equal(first, null, 'cold cache must miss');

  await writeCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint,
    text: 'أهم ٣ عملاء: …',
    toolsUsed: ['get_company_pipeline_and_kpis'],
  });

  // Second turn, same question, same day, unchanged CRM: served from cache.
  const second = await readCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint,
  });
  assert.ok(second, 'warm cache must hit');
  assert.equal(second?.text, 'أهم ٣ عملاء: …');
  assert.equal(counters.writes, 1);
});

test('a changed lead invalidates the cached answer through the fingerprint', async () => {
  const { db } = createFakeDb();
  const scopeKey = buildCacheScopeKey({ actorUid: 'u1', actorRole: 'company_admin' });
  const question = normalizeCacheQuestion('ايه وضع البايبلاين؟');
  const before = buildCrmFingerprint({
    scopeKey,
    leads: [baseLead],
    followUps: [],
    meetings: [],
  });
  await writeCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint: before,
    text: 'البايبلاين كويس',
    toolsUsed: [],
  });

  const after = buildCrmFingerprint({
    scopeKey,
    leads: [{ ...baseLead, status: 'won' }],
    followUps: [],
    meetings: [],
  });
  assert.notEqual(before, after, 'a stage change must change the fingerprint');

  const hit = await readCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint: after,
  });
  assert.equal(hit, null, 'stale answer must not be served');
});

test('a cached answer expires after the chat TTL', async () => {
  const { db } = createFakeDb();
  const scopeKey = 'company';
  const question = 'ملخص اليوم';
  const fingerprint = buildCrmFingerprint({
    scopeKey,
    leads: [baseLead],
    followUps: [],
    meetings: [],
  });
  const writtenAt = Date.parse('2026-12-31T08:00:00.000Z');
  await writeCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint,
    text: 'ملخص',
    toolsUsed: [],
    nowMs: writtenAt,
  });

  const fresh = await readCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint,
    nowIso: new Date(writtenAt + AI_CHAT_CACHE_TTL_MS - 1000).toISOString(),
  });
  assert.ok(fresh, 'inside the TTL the answer is served');

  const expired = await readCopilotCache({
    db,
    companyId: 'comp_test',
    agentId: 'sales_copilot',
    normalizedQuestion: question,
    dateKey: '2026-12-31',
    scopeKey,
    fingerprint,
    nowIso: new Date(writtenAt + AI_CHAT_CACHE_TTL_MS + 1000).toISOString(),
  });
  assert.equal(expired, null, 'past the TTL the answer must not be served');
});

test("today's briefing is generated once per company per day", async () => {
  const { db } = createFakeDb();
  const params = {
    db,
    companyId: 'comp_test',
    kind: 'briefing' as const,
    dateKey: '2026-12-31',
    scopeKey: 'company',
  };
  assert.equal(await readDailyAnalytics(params), null);
  await writeDailyAnalytics({ ...params, payload: { headline: 'يوم هادي' } });
  const saved = await readDailyAnalytics<{ headline: string }>(params);
  assert.equal(saved?.headline, 'يوم هادي');
});
