import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { allocPort, startMockUpstream } from '../test/helpers.mjs';
import { sessionCache } from '../opencode/presentation.mjs';
import { INTEGRATION_ID, NATIVE_RESPONSES, PROVIDER_ID } from '../opencode/protocol.mjs';

const root = process.env.OPENCODE_PLUGIN_DIR ?? fileURLToPath(new URL('..', import.meta.url));
const host = process.env.OPENCODE_BIN ?? 'opencode';
const key = 'user_opencode_mock_only';
const alternateKey = 'user_opencode_alternate_mock';
const password = randomBytes(24).toString('base64url');
const fixtureModel = 'commandcode-fixture-model';
const fixtureOutput = 'Command Code proxy fixture completed';
const directory = await mkdtemp(join(tmpdir(), 'opencode-commandcode-'));
const project = join(directory, 'project');
const fixtureFile = join(project, 'greeting.txt');
const children = new Set();
const logPath = process.env.OPENCODE_TEST_LOG;
const log = [];
const redact = text => text.replaceAll(key, '[mock key]').replaceAll(alternateKey, '[mock key]').replaceAll(password, '[test password]');
const now = Date.now();
const periodStart = new Date(now - 86400_000).toISOString();
const periodEnd = new Date(now + 28 * 86400_000).toISOString();
let generationCount = 0;
let creditReads = 0;
let toolReturned = false;
let upstream;

function processFor(executable, command, env = {}) {
  const output = [];
  const child = spawn(executable, command, { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => output.push(String(chunk)));
  }
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => {
      children.delete(child);
      log.push(redact(output.join('')));
      resolve({ code, text: output.join('') });
    });
  });
  // The parent has its own deadline even if the child ignores a subprocess signal.
  void done.catch(() => {});
  return { child, done };
}

async function expectExit(task, timeout = 30_000) {
  const timer = setTimeout(() => task.child.kill('SIGKILL'), timeout);
  try {
    const result = await task.done;
    assert.equal(result.code, 0, redact(result.text).slice(-6_000));
    return result.text;
  } finally {
    clearTimeout(timer);
  }
}

async function expectEventually(check, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let failure;
  do {
    try {
      const found = await check();
      if (found) return found;
    } catch (error) {
      failure = error;
    }
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error(label + ' timed out' + (failure ? ': ' + failure.message : ''));
}

function fixtureResponse(req, res, entry) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const json = (data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
    return true;
  };
  const alternate = entry.headers.authorization === 'Bearer ' + alternateKey;
  if (!alternate && entry.headers.authorization !== 'Bearer ' + key) return json({}, 401);
  if (url.pathname === '/provider/v1/models') return json({ data: [{ id: alternate ? 'alternate-model' : fixtureModel }] });
  if (url.pathname === '/alpha/whoami') return json({ org: { id: 'fixture-org' } });
  if (url.searchParams.get('orgId') === 'fixture-org') {
    if (url.pathname === '/alpha/billing/subscriptions') return json({ data: { planId: alternate ? 'go-alternate' : 'go', status: 'active',
      currentPeriodStart: periodStart, currentPeriodEnd: periodEnd } });
    if (url.pathname === '/alpha/billing/credits') {
      creditReads++;
      return json({ credits: { monthlyCredits: 8, purchasedCredits: 2 },
        windowLimits: { fiveHour: { used: creditReads < 4 ? 1 : 2, cap: 3 }, weekly: { used: 4, cap: 6 } } });
    }
    if (url.pathname === '/alpha/usage/summary' && url.searchParams.get('since') === periodStart) return json({
      totalMonthlyCredits: 12, totalCount: 5, totalTokensIn: 1000, totalTokensOut: 50, totalCost: 2,
    });
  }
  if (url.pathname !== '/alpha/generate') return json({}, 404);

  const data = JSON.parse(entry.raw);
  const auxiliary = /:(?:title|compaction|generate)$/.test(entry.headers['x-session-id'] ?? '');
  const totalUsage = { inputTokens: 1000, outputTokens: 20,
    inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 100 } };
  const text = auxiliary ? 'Fixture title' : fixtureOutput;
  const hasTool = data.params.tools?.some(tool => tool.name === 'read');
  let events;
  if (!auxiliary && generationCount++ === 0 && hasTool) {
    events = [
      { type: 'tool-call', toolCallId: 'call_fixture', toolName: 'read', input: { path: fixtureFile } },
      { type: 'finish', finishReason: 'tool-calls', totalUsage },
    ];
  } else {
    toolReturned ||= data.params.messages.some(message => message.role === 'tool' &&
      message.content.some(block => JSON.stringify(block).includes('fixture-greeting-ok')));
    events = [
      { type: 'text-start' },
      { type: 'text-delta', text },
      { type: 'text-end' },
      { type: 'finish', finishReason: 'stop', totalUsage },
    ];
  }
  res.writeHead(200, { 'content-type': 'application/x-ndjson' });
  res.end(events.map(event => JSON.stringify(event) + '\n').join(''));
  return true;
}

try {
  await mkdir(project);
  await readFile(join(root, 'dist', 'tui.js'));
  const env = {
    PATH: process.env.PATH,
    TERM: 'xterm-256color',
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    COMMANDCODE_API_KEY: key,
    ...Object.fromEntries(['DATA', 'STATE', 'CACHE', 'CONFIG'].map(name =>
      ['XDG_' + name + '_HOME', join(directory, name.toLowerCase())])),
  };
  const version = await expectExit(processFor(host, ['--version'], env), 10_000);
  assert.match(version.trim(), /^opencode v2\.4\.1$/);
  upstream = await startMockUpstream({ onRequest: fixtureResponse });
  await writeFile(fixtureFile, 'fixture-greeting-ok\n');
  // The live port now belongs to each model request, not the provider snapshot.
  // Track the managed process directly in this Linux host fixture.
  const nodePath = join(directory, 'proxy-node');
  await symlink(process.execPath, nodePath + '.bin');
  await writeFile(nodePath, '#!/bin/sh\necho "$$" > "$0.pid"\nexec "$0.bin" "$@"\n', { mode: 0o700 });
  await writeFile(join(project, 'opencode.json'), JSON.stringify({
    plugins: [{ package: root, options: {
      upstreamURL: 'http://127.0.0.1:' + upstream.port, nodePath,
    } }],
  }));
  const port = await allocPort();
  const base = 'http://127.0.0.1:' + port;
  const credentials = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
  const service = processFor(host, ['serve', '--hostname', '127.0.0.1', '--port', String(port), '--print-logs'], env);
  let exited = false;
  void service.done.then(() => { exited = true; }, () => { exited = true; });

  async function api(path, body, addLocation = true) {
    assert.ok(!exited, 'OpenCode server exited');
    const url = new URL(path, base);
    if (addLocation) url.searchParams.set('location[directory]', project);
    const response = await fetch(url, {
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      headers: { authorization: credentials, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(4_000),
    });
    if (response.status === 204) return true;
    const result = await response.json();
    assert.ok(response.ok, redact(path + ' → ' + response.status + ' ' + JSON.stringify(result)).slice(0, 800));
    return result.data ?? result;
  }
  await expectEventually(() => api('/api/location'), 'OpenCode location');
  const plugin = await expectEventually(async () => (await api('/api/plugin')).find(item => item.id === 'commandcode.proxy'),
    'OpenCode plugin activation');
  assert.equal(plugin.state.status, 'active', redact(JSON.stringify(plugin)));
  assert.equal(plugin.features.tui, true);
  const provider = (await api('/api/provider')).find(item => item.id === PROVIDER_ID);
  assert.equal(provider?.package, NATIVE_RESPONSES);
  assert.equal(provider.integrationID, INTEGRATION_ID);
  assert.ok(!JSON.stringify(provider).includes(key));
  const model = (await api('/api/model')).find(item => item.providerID === PROVIDER_ID && item.id === fixtureModel);
  assert.ok(model, 'OpenCode lists the dynamic fixture model');
  const integration = await api('/api/integration/' + INTEGRATION_ID);
  assert.ok(integration.methods.some(method => method.type === 'key'));
  assert.ok(integration.methods.some(method => method.type === 'env' && method.names.includes('COMMANDCODE_API_KEY')));
  const rpc = async (name, input = {}) => (await api('/api/rpc/' + PROVIDER_ID + '/' + name, { input })).output;
  const usage = await rpc('usage');
  assert.equal(usage.fields.plan.value, 'go');
  assert.deepEqual(usage.fields.monthly.value, { used: 12, cap: 20 });
  assert.ok(!JSON.stringify(usage).includes(key));
  assert.equal((await rpc('loginStatus')).state, 'idle');
  async function browserLogin(fixtureKey) {
    const login = await rpc('loginStart');
    const signIn = new URL(login.url);
    assert.equal(signIn.origin, 'https://commandcode.ai');
    const callback = await fetch(signIn.searchParams.get('callback'), {
      method: 'POST',
      headers: { origin: signIn.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: fixtureKey, state: signIn.searchParams.get('state') }),
      signal: AbortSignal.timeout(4_000),
    });
    await callback.text();
    assert.equal(callback.status, 200);
    assert.equal((await rpc('loginStatus')).state, 'success');
  }
  const models = async () => (await api('/api/model')).filter(item => item.providerID === PROVIDER_ID).map(item => item.id);
  await browserLogin(alternateKey);
  await expectEventually(async () => {
    const inventory = await models();
    return inventory.includes('alternate-model') && !inventory.includes(fixtureModel);
  }, 'OpenCode alternate account inventory', 8_000);
  await browserLogin(key);
  await expectEventually(async () => {
    const inventory = await models();
    return inventory.includes(fixtureModel) && !inventory.includes('alternate-model');
  }, 'OpenCode original account inventory', 8_000);
  assert.equal((await rpc('usage', { force: true })).source, 'OpenCode');
  console.log('OpenCode 2.4.1 loaded the provider, model, integration and quota RPC.');

  const run = await expectExit(processFor(host, ['run', '--server', base, '--auto', '--format', 'json',
    '--title', 'Proxy fixture', '--model', PROVIDER_ID + '/' + fixtureModel, 'Use the fixture greeting tool.'], env));
  assert.ok(run.includes(fixtureOutput), redact(run).slice(-5_000));
  const generated = upstream.seen.filter(row => row.url === '/alpha/generate' &&
    !/:(?:title|compaction|generate)$/.test(row.headers['x-session-id'] ?? ''));
  assert.ok(generated.length >= 2, 'at least two primary generations must include the tool round trip. Offered: ' +
    generated.flatMap(row => JSON.parse(row.raw).params.tools.map(tool => tool.name)).join(', '));
  assert.ok(toolReturned, 'mock upstream received the real host tool result');
  const session = generated[0].headers['x-session-id'];
  assert.ok(session && generated.every(row => row.headers['x-session-id'] === session));
  const messages = await api('/api/session/' + encodeURIComponent(session) + '/message', undefined, false);
  const cache = sessionCache(messages, PROVIDER_ID);
  assert.ok(cache.count >= 1);
  assert.equal(cache.read, generated.length * 800);
  assert.equal(cache.write, generated.length * 100);
  assert.equal(cache.input, generated.length * 100);
  assert.equal(cache.hitRate, 0.8);
  console.log('Completed a real OpenCode streaming turn, tool round trip and persisted 80% cache read rate.');

  if (process.argv.includes('--tui')) {
    const tui = fileURLToPath(new URL('./test-opencode-tui.py', import.meta.url));
    const terminal = processFor('python3', [tui, host, base, session], env);
    let switchedWhileMounted;
    terminal.child.stdout.on('data', chunk => {
      if (!switchedWhileMounted && String(chunk).includes('sidebar-ready')) {
        switchedWhileMounted = browserLogin(alternateKey);
        void switchedWhileMounted.catch(() => {});
      }
    });
    await expectExit(terminal, 25_000);
    await switchedWhileMounted;
    assert.ok(creditReads >= 4, 'account switch and manual refresh reached the usage API');
    console.log('OpenCode TUI rendered, switched account quota and refreshed it in a PTY.');
  }

  const proxyPID = Number(await readFile(nodePath + '.pid', 'utf8'));
  assert.equal(process.kill(proxyPID, 0), true);
  await writeFile(join(project, 'opencode.json'), '{"plugins":[]}');
  await api('/api/location/reload', {});
  await expectEventually(async () => {
    if ((await api('/api/plugin')).some(item => item.id === 'commandcode.proxy')) return false;
    try {
      process.kill(proxyPID, 0);
      return false;
    } catch (error) {
      return error.code === 'ESRCH';
    }
  }, 'OpenCode plugin unload');
  console.log('OpenCode unloaded the plugin and stopped its managed proxy.');
} catch (error) {
  console.error(redact(error.stack ?? String(error)));
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill();
  const deadline = Date.now() + 2_000;
  while (children.size && Date.now() < deadline) await sleep(30);
  for (const child of children) child.kill('SIGKILL');
  await upstream?.close();
  await rm(directory, { recursive: true, force: true });
  if (logPath) await writeFile(logPath, log.join('\n'));
  if (process.exitCode && log.length) console.error(log.at(-1).split('\n').slice(-14).join('\n'));
}
