import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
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
    inputTokens: 1000, outputTokens: 17,
    inputTokenDetails: { cacheReadTokens: 800, cacheWriteTokens: 100 },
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
  assert.notEqual(await external.ensureStarted(), url);
  await external.close();
  assert.equal(await (await fetch(url + '/health')).text(), 'OK');
});


test('aborting a streaming Responses request closes an upstream generation awaiting headers', async t => {
  let arrived;
  let disconnected;
  const started = new Promise(resolve => { arrived = resolve; });
  const ended = new Promise(resolve => { disconnected = resolve; });
  const upstream = await startMockUpstream({ onRequest(req, res) {
    if (req.url !== '/alpha/generate') return;
    res.once('close', disconnected);
    arrived();
    return true;
  } });
  const manager = createProxyManager({ upstreamURL: 'http://127.0.0.1:' + upstream.port });
  t.after(async () => { await manager.close(); await upstream.close(); });
  const base = await manager.ensureStarted();
  const controller = new AbortController();
  const response = fetch(base + '/v1/responses', {
    method: 'POST',
    headers: { authorization: 'Bearer user_fixture', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'fixture', input: 'wait', stream: true }),
    signal: controller.signal,
  });
  const rejected = assert.rejects(response, { name: 'AbortError' });
  await Promise.race([started, sleep(2_000, null, { ref: false }).then(() => { throw Error('generation did not start'); })]);
  controller.abort();
  await rejected;
  await Promise.race([ended, sleep(2_000, null, { ref: false }).then(() => { throw Error('upstream remained open'); })]);
});

test('managed model discovery does not reuse an inventory from another account', async t => {
  const upstream = await startMockUpstream({ onRequest(req, res) {
    if (req.url !== '/provider/v1/models') return;
    const model = req.headers.authorization === 'Bearer user_first' ? 'first-model' : 'second-model';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: model }] }));
    return true;
  } });
  const manager = createProxyManager({ upstreamURL: 'http://127.0.0.1:' + upstream.port });
  t.after(async () => { await manager.close(); await upstream.close(); });
  const base = await manager.ensureStarted();
  for (const [key, model] of [['user_first', 'first-model'], ['user_second', 'second-model']]) {
    const response = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + key } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.map(item => item.id), [model]);
  }
});

test('managed generation does not follow an upstream redirect', async t => {
  const unexpected = await startMockUpstream();
  const upstream = await startMockUpstream({ onRequest(req, res) {
    if (req.url !== '/alpha/generate') return;
    res.writeHead(307, { location: 'http://127.0.0.1:' + unexpected.port + '/elsewhere' });
    res.end();
    return true;
  } });
  const manager = createProxyManager({ upstreamURL: 'http://127.0.0.1:' + upstream.port });
  t.after(async () => { await manager.close(); await upstream.close(); await unexpected.close(); });
  const base = await manager.ensureStarted();
  const response = await fetch(base + '/v1/responses', {
    method: 'POST', headers: { authorization: 'Bearer user_fixture', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'fixture', input: 'private prompt' }),
  });
  await response.text();
  assert.equal(unexpected.seen.length, 0);
  assert.equal(response.status, 502);
});

test('managed Responses removes the account key from HTTP, JSON and SSE errors', async t => {
  const key = 'user_echo_fixture';
  let results = 0;
  const upstream = await startMockUpstream({ onRequest(req, res) {
    if (req.url !== '/alpha/generate') return;
    const error = { type: 'error', error: { message: 'Denied ' + key + ' again ' + key, statusCode: 400 } };
    if (results++ === 0) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify(error));
    } else {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end([
        { type: 'text-start' }, { type: 'text-delta', text: 'partial' }, error,
      ].map(event => JSON.stringify(event) + '\n').join(''));
    }
    return true;
  } });
  const manager = createProxyManager({ upstreamURL: 'http://127.0.0.1:' + upstream.port });
  t.after(async () => { await manager.close(); await upstream.close(); });
  const base = await manager.ensureStarted();
  for (const stream of [false, false, true]) {
    const response = await fetch(base + '/v1/responses', {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fixture', input: 'hello', stream }),
    });
    const text = await response.text();
    assert.match(text, /Denied \[redacted\] again \[redacted\]/);
    assert.ok(!text.includes(key));
  }
});

test('external proxy routing rejects redirects before forwarding a prompt elsewhere', async t => {
  const unexpected = await startMockUpstream();
  const external = await startMockUpstream({ onRequest(req, res) {
    if (req.url === '/health') {
      res.end('OK');
      return true;
    }
    if (req.url === '/v1/responses') {
      res.writeHead(307, { location: 'http://127.0.0.1:' + unexpected.port + '/other' });
      res.end();
      return true;
    }
  } });
  const manager = createProxyManager({ externalURL: 'http://127.0.0.1:' + external.port });
  t.after(async () => { await manager.close(); await external.close(); await unexpected.close(); });
  const base = await manager.ensureStarted();
  const response = await fetch(base + '/v1/responses', {
    method: 'POST', headers: { authorization: 'Bearer user_fixture', 'x-session-id': 'fixture-session',
      'content-type': 'application/json' },
    body: JSON.stringify({ model: 'fixture', input: 'private prompt' }),
  });
  await response.text();
  assert.equal(external.seen.filter(row => row.url === '/v1/responses').length, 1);
  assert.equal(unexpected.seen.length, 0);
  assert.equal(response.status, 502);
});
