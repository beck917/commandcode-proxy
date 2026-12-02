import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createUsageService } from '../opencode/usage.mjs';
import { sessionCache } from '../opencode/presentation.mjs';

const first = '2026-12-01T00:00:00.000Z';
const next = '2027-01-01T00:00:00.000Z';

function fixture(options) {
  let time = Date.parse('2026-12-02T00:00:00Z');
  let credential = { key: 'user_fixture', source: 'OpenCode' };
  const state = { org: 'team id', start: first, end: next, status: 'active', creditsStatus: 200,
    summaryStatus: 200, whoStatus: 200, calls: [] };
  const service = createUsageService({
    getCredential: async () => credential,
    now: () => time, timeoutMs: 50, ...options,
    fetch: async (url, init) => {
      const path = new URL(url);
      state.calls.push({ path: path.pathname, query: Object.fromEntries(path.searchParams), auth: init.headers.authorization });
      const response = (payload, status = 200) => new Response(JSON.stringify(payload), { status });
      switch (path.pathname) {
        case '/alpha/whoami': return response(state.whoPayload ?? { org: { id: state.org } }, state.whoStatus);
        case '/alpha/billing/subscriptions': return response({ data: { status: state.status, planId: state.planId ?? 'go',
          currentPeriodStart: state.start, currentPeriodEnd: state.end } });
        case '/alpha/billing/credits': {
          if (state.hang) await sleep(10_000, undefined, { signal: init.signal });
          return response({
            windowLimits: { fiveHour: { used: 1, cap: 3, resetAt: state.resetAt ?? '2026-12-02T05:00:00Z' },
              weekly: { used: 4, cap: state.missing ? 'bad' : 6 } },
            credits: { monthlyCredits: 8, purchasedCredits: 2.5 },
          }, state.creditsStatus);
        }
        case '/alpha/usage/summary': return response({
          totalMonthlyCredits: 12, totalCount: 5, totalTokensIn: 900, totalTokensOut: 100,
          totalCost: 3, junk: 'user_fixture',
        }, state.summaryStatus);
        default: throw new Error('Unexpected billing path');
      }
    },
  });
  return { service, state, setCredential: value => { credential = value; }, advance: ms => { time += ms; } };
}

test('billing reads organization-scoped Go quotas and a period-scoped summary', async t => {
  const f = fixture();
  t.after(() => f.service.close());
  const result = await f.service.load({});
  assert.equal(result.state, 'ready');
  assert.deepEqual(f.state.calls.map(row => row.query), [
    { limits: '1' }, { orgId: 'team id' }, { orgId: 'team id' }, { orgId: 'team id', since: first },
  ]);
  assert.equal(result.fields.plan.value, 'go');
  assert.deepEqual(result.fields.fiveHour.value, { used: 1, cap: 3, resetAt: Date.parse('2026-12-02T05:00:00Z') });
  assert.deepEqual(result.fields.weekly.value, { used: 4, cap: 6 });
  assert.deepEqual(result.fields.monthly.value, { used: 12, cap: 20 });
  assert.equal(result.fields.extra.value, 2.5);
  assert.deepEqual(result.fields.totals.value, { requests: 5, input: 900, output: 100, total: 1000, cost: 3 });
  assert.ok(!JSON.stringify(result).includes('user_fixture'));
});

test('partial timeout retains same-scope values with freshness, but never crosses account, org, or period', async t => {
  const f = fixture({ failureBackoffMs: 1 });
  t.after(() => f.service.close());
  const initial = await f.service.load();
  f.state.hang = true;
  const stale = await f.service.load({ force: true });
  assert.equal(stale.fields.fiveHour.stale, true);
  assert.equal(stale.fields.fiveHour.updatedAt, initial.fields.fiveHour.updatedAt);
  assert.equal(stale.fields.totals.stale, false);
  assert.equal(stale.fields.monthly.stale, true);

  f.advance(1);
  f.state.org = 'other-org';
  const changedOrg = await f.service.load({ force: true });
  assert.equal(changedOrg.fields.monthly, undefined);
  assert.equal(changedOrg.fields.fiveHour, undefined);

  f.advance(1);
  f.state.hang = false;
  await f.service.load({ force: true });
  f.state.summaryStatus = 503;
  f.state.start = next;
  f.state.end = '2027-02-01T00:00:00Z';
  f.advance(31 * 86400_000);
  const changedCycle = await f.service.load({ force: true });
  assert.equal(changedCycle.fields.monthly, undefined);
  assert.equal(changedCycle.fields.totals, undefined);

  f.setCredential({ key: 'user_other_fixture', source: 'COMMAND_CODE_API_KEY' });
  f.state.creditsStatus = 503;
  const changedAccount = await f.service.load({ force: true });
  assert.equal(changedAccount.fields.fiveHour, undefined);
  assert.equal(changedAccount.source, 'COMMAND_CODE_API_KEY');
  assert.ok(f.state.calls.some(row => row.auth === 'Bearer user_other_fixture'));
});

test('an inactive plan and malformed fields are cleared; whoami failure blocks billing', async t => {
  const f = fixture({ failureBackoffMs: 0 });
  t.after(() => f.service.close());
  await f.service.load();
  f.state.status = 'cancelled';
  f.state.missing = true;
  const cancelled = await f.service.load({ force: true });
  assert.equal(cancelled.fields.plan, undefined);
  assert.equal(cancelled.fields.monthly, undefined);
  assert.deepEqual(cancelled.fields.weekly.value, { used: 4 });
  f.state.calls.length = 0;
  f.state.whoStatus = 401;
  const denied = await f.service.load({ force: true });
  assert.equal(denied.state, 'unavailable');
  assert.deepEqual(denied.fields, {});
  assert.deepEqual(f.state.calls.map(row => row.path), ['/alpha/whoami']);
  f.setCredential(undefined);
  assert.equal((await f.service.load()).state, 'disconnected');
});

test('simultaneous callers coalesce and cancelling one does not cancel other callers', async t => {
  const f = fixture();
  t.after(() => f.service.close());
  f.state.hang = true;
  const controller = new AbortController();
  const first = f.service.load({ signal: controller.signal });
  const second = f.service.load();
  await sleep(5);
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal((await second).state, 'partial');
  assert.equal(f.state.calls.filter(row => row.path === '/alpha/whoami').length, 1);
});

test('session cache counts read and write separately and replaces duplicate IDs', () => {
  const model = { providerID: 'commandcode-proxy', id: 'm' };
  const initial = { id: 'assistant', type: 'assistant', model,
    tokens: { input: 150, output: 12, reasoning: 5, cache: { read: 600, write: 100 } } };
  const updated = { ...initial, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 800, write: 100 } } };
  const mixed = { ...updated, id: 'foreign', model: { ...model, providerID: 'other' } };
  assert.deepEqual(sessionCache([initial, mixed, updated], model.providerID), {
    input: 100, output: 20, reasoning: 5, read: 800, write: 100, hitRate: 0.8, count: 1,
  });
  const compact = { id: 'compact', type: 'compaction', model, tokens: {
    input: -12, output: NaN, reasoning: 3, cache: { read: 0, write: Infinity },
  } };
  assert.deepEqual(sessionCache([compact], model.providerID),
    { input: 0, output: 0, reasoning: 3, read: 0, write: 0, hitRate: undefined, count: 1 });
});

test('the default billing deadline accommodates a seven-second upstream lookup', { timeout: 12_000 }, async t => {
  const service = createUsageService({
    getCredential: async () => ({ key: 'user_fixture', source: 'OpenCode' }),
    fetch: async (url, init) => {
      if (url.pathname.endsWith('/whoami')) {
        await sleep(7_000, null, { signal: init.signal });
        return Response.json({ success: true, user: { id: "fixture-user" }, org: null });
      }
      if (url.pathname.endsWith('/subscriptions')) return Response.json({ data: null });
      return Response.json({ windowLimits: { fiveHour: { used: 1, cap: 3 } } });
    },
  });
  t.after(() => service.close());
  assert.deepEqual((await service.load()).fields.fiveHour?.value, { used: 1, cap: 3 });
});


test('malformed whoami cannot select personal billing', async t => {
  const f = fixture();
  t.after(() => f.service.close());
  f.state.whoPayload = {};
  const result = await f.service.load();
  assert.equal(result.state, 'unavailable');
  assert.deepEqual(f.state.calls.map(row => row.path), ['/alpha/whoami']);
});

test('a cached rolling quota refreshes at its reset even within the cache TTL', async t => {
  const f = fixture();
  t.after(() => f.service.close());
  f.state.resetAt = '2026-12-02T00:00:01Z';
  assert.equal((await f.service.load()).fields.fiveHour.value.resetAt, Date.parse(f.state.resetAt));
  f.advance(1500);
  f.state.resetAt = '2026-12-02T05:00:00Z';
  const updated = await f.service.load();
  assert.equal(updated.fields.fiveHour.value.resetAt, Date.parse(f.state.resetAt));
  assert.equal(f.state.calls.filter(row => row.path === '/alpha/whoami').length, 2);
});

test('a plan ID echoed from the account credential is never displayed', async t => {
  const f = fixture();
  t.after(() => f.service.close());
  f.state.planId = 'user_fixture';
  const result = await f.service.load();
  assert.equal(result.fields.plan, undefined);
  assert.ok(!JSON.stringify(result).includes(f.state.planId));
});
