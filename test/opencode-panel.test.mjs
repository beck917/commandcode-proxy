import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usageRows, sessionCache } from '../opencode/presentation.mjs';

const now = Date.parse('2026-12-02T00:00:00Z');
const field = (value, stale = false) => ({ value, updatedAt: now, stale });

test('sidebar renders independent quota windows, source, stale data and session-cache labels', () => {
  const snapshot = {
    state: 'partial', source: 'OpenCode', checkedAt: now,
    fields: {
      plan: field('go'),
      fiveHour: field({ used: 1, cap: 3, resetAt: now + 3600_000 }),
      weekly: field({ used: 4, cap: 6 }, true),
      monthly: field({ used: 12, cap: 20 }),
      extra: field(2.5),
      totals: field({ requests: 5, input: 900, output: 100, cost: 3 }),
    },
    period: { end: now + 24 * 3600_000 },
  };
  const cache = { input: 100, output: 20, reasoning: 5, read: 800, write: 100, hitRate: 0.8, count: 2 };
  const rows = usageRows(snapshot, cache, now).map(row => row.text);
  for (const expected of ['OpenCode', 'go', '5-hour', '1h', 'Weekly', 'stale', 'Monthly', '$20.00',
    'Extra', '$2.50', '5 requests', 'Cache (loaded session messages)', '80%', 'Read 800', 'Write 100',
    'Input 100', 'Output 20', 'Reasoning 5', 'Updated']) {
    assert.ok(rows.some(row => row.includes(expected)), expected);
  }
});

test('disconnected or missing measurements remain unavailable', () => {
  const emptyCache = sessionCache([], 'commandcode-proxy');
  const disconnected = usageRows({ state: 'disconnected', fields: {} }, emptyCache, now);
  assert.ok(disconnected.some(row => row.text.includes('/connect')));
  assert.ok(disconnected.some(row => row.text.includes('Hit rate unavailable')));
  const missing = usageRows({ state: 'ready', fields: { weekly: field({ used: 4 }) } }, emptyCache, now);
  assert.ok(missing.some(row => row.text.includes('$4.00 / unavailable')));
  assert.ok(missing.some(row => row.text.includes('Monthly: unavailable')));
  assert.ok(!missing.some(row => row.text.includes('0%')));
});
