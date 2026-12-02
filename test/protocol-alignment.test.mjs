import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from './helpers.mjs';

for (const value of ['1', 'true']) {
  test('DO_NOT_TRACK=' + value + ' disables telemetry without disabling generation', async t => {
    const s = await setup({ env: { DO_NOT_TRACK: value } });
    t.after(() => s.close());
    const response = await s.proxy.post('/v1/responses', { model: 'fixture', input: 'hello' },
      { Authorization: 'Bearer user_privacy_fixture' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'completed');
    assert.equal(s.mock.generateCount(), 1);
    assert.ok(!s.mock.seen.some(({ url }) =>
      url === '/alpha/fingerprint/record' || url === '/alpha/lifecycle-events'));
  });
}

test('telemetry: false suppresses both optional telemetry requests', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'cc-telemetry-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'config.json'), JSON.stringify({ telemetry: false }));
  const s = await setup({ cwd, env: { DO_NOT_TRACK: '0' } });
  t.after(() => s.close());
  const result = await s.proxy.post('/v1/chat/completions',
    { model: 'fixture', messages: [{ role: 'user', content: 'hello' }] },
    { Authorization: 'Bearer user_privacy_fixture' });
  assert.equal(result.status, 200);
  await result.text();
  assert.deepEqual(s.mock.seen.map(({ url }) => url), ['/alpha/generate']);
});
