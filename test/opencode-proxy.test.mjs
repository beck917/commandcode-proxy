import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProxyManager } from '../opencode/proxy-process.mjs';
import { startMockUpstream } from './helpers.mjs';

const source = fileURLToPath(new URL('../proxy.mjs', import.meta.url));
const events = [
  { type: 'tool-call', toolCallId: 'call_fixture', toolName: 'lookup', input: { query: 'fixture' } },
  { type: 'finish', finishReason: 'tool-calls', totalUsage: {
    inputTokens: 1000, outputTokens: 17, cachedInputTokens: 800,
    inputTokenDetails: { cacheWriteTokens: 100 },
  } },
].map(event => JSON.stringify(event));

test('private loopback proxy coalesces startup and translates Responses to generate', async t => {
  const upstream = await startMockUpstream({ ndjson: events });
  const manager = createProxyManager({ upstreamURL: 'http://127.0.0.1:' + upstream.port });
  t.after(async () => { await manager.close(); await upstream.close(); });
  const [base, duplicate] = await Promise.all([manager.ensureStarted(), manager.ensureStarted()]);
  assert.equal(base, duplicate);
  assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9][0-9]+$/);
  for (const input of ['hello', 'followup']) {
    const response = await fetch(base + '/v1/responses', {
      method: 'POST', headers: { authorization: 'Bearer user_fixture', 'content-type': 'application/json',
        'x-session-id': 'opencode-session-fixture' },
      body: JSON.stringify({ input, model: 'fixture', stream: true }),
    });
    assert.equal(response.status, 200);
    const data = (await response.text()).split('\n').filter(line => line.startsWith('data: {'))
      .map(line => JSON.parse(line.slice(6)));
    const final = data.find(event => event.type === 'response.completed')?.response;
    assert.ok(final);
    assert.deepEqual(final.usage.input_tokens_details, { cached_tokens: 800, cache_write_tokens: 100 });
    assert.ok(final.output.some(item => item.type === 'function_call' && item.name === 'lookup'));
    assert.equal(upstream.lastGenerate().headers['x-session-id'], 'opencode-session-fixture');
  }
  assert.deepEqual(upstream.seen.map(item => item.url), ['/alpha/generate', '/alpha/generate']);
  await manager.close();
  await assert.rejects(fetch(base + '/health'));
});

test('managed child ignores adjacent config and exits on parent disconnect', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'cc-plugin-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const script = join(folder, 'proxy.mjs');
  const log = join(folder, 'unexpected.log');
  await writeFile(script, await readFile(source));
  await writeFile(join(folder, 'config.json'), JSON.stringify({
    host: 'invalid.invalid', port: 65534, apiKey: 'user_config_fixture', logFile: log,
  }));
  const child = fork(script, { execPath: process.execPath, env: {
    CC_MANAGED_PLUGIN: '1', CC_API_BASE: 'http://127.0.0.1:9', HOST: 'invalid.invalid',
  }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const ready = await Promise.race([
    once(child, 'message').then(([message]) => message),
    once(child, 'exit').then(() => { throw new Error('child exited before readiness'); }),
  ]);
  assert.deepEqual(Object.keys(ready).sort(), ['port', 'type']);
  assert.equal(ready.type, 'commandcode-proxy-ready');
  assert.notEqual(ready.port, 65534);
  const base = 'http://127.0.0.1:' + ready.port;
  const response = await fetch(base + '/v1/responses', {
    method: 'POST', body: JSON.stringify({ input: 'hello' }),
  });
  assert.equal(response.status, 401);
  await response.text();
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  const done = once(child, 'exit');
  child.disconnect();
  assert.deepEqual(await done, [0, null]);
  await assert.rejects(fetch(base + '/health'));
});

test('early exit and startup timeout reject, foreign HTTP is refused and external proxy survives close', async t => {
  const missing = createProxyManager({ nodePath: '/nonexistent/node' });
  t.after(() => missing.close());
  await assert.rejects(missing.ensureStarted(), /start/);

  const pending = createProxyManager({ nodePath: process.execPath, proxyPath: 'test/fixtures/idle-proxy.mjs',
    startupTimeoutMs: 100 });
  t.after(() => pending.close());
  await assert.rejects(pending.ensureStarted(), /timed out/);
  assert.throws(() => createProxyManager({ externalURL: 'http://example.org' }), /loopback/);
  assert.throws(() => createProxyManager({ externalURL: 'https://user:secret@example.org' }), /credentials/);
  const actual = createProxyManager();
  t.after(() => actual.close());
  const url = await actual.ensureStarted();
  const external = createProxyManager({ externalURL: url });
  assert.equal(await external.ensureStarted(), url);
  await external.close();
  assert.equal(await (await fetch(url + '/health')).text(), 'OK');
});
