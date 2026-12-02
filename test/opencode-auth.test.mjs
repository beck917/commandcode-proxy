import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveCredential } from '../opencode/credentials.mjs';
import { startBrowserLogin } from '../opencode/login.mjs';

const key = 'user_fixture';
const cliKey = 'user_cli_fixture';
const studio = 'https://commandcode.ai';
const noFile = { homeDir: '/fixture', readFile: async () => '{invalid json' };

test('credential resolution prefers the current host connection at each call', async () => {
  let host = { key: 'user_host_fixture', source: 'OpenCode' };
  const options = { ...noFile, hostCredential: async () => host,
    env: { COMMANDCODE_API_KEY: key, COMMAND_CODE_API_KEY: cliKey } };
  assert.deepEqual(await resolveCredential(options), host);
  host = { key: 'user_switched_fixture', source: 'OpenCode' };
  assert.deepEqual(await resolveCredential(options), host);
  host = { key: '   ', source: 'OpenCode' };
  assert.equal((await resolveCredential(options)).key, key);
  options.env.COMMANDCODE_API_KEY = '';
  assert.equal((await resolveCredential(options)).key, cliKey);
});

test('credential resolution handles supported CLI layouts and damaged files', async () => {
  for (const value of [{ apiKey: cliKey }, { commandcode: cliKey }, { commandcode: { key: cliKey } },
    { 'command-code': { access: cliKey } }]) {
    const reads = [];
    const result = await resolveCredential({
      env: {}, homeDir: '/fixture',
      readFile: async file => { reads.push(file); return JSON.stringify(value); },
    });
    assert.deepEqual(reads, ['/fixture/.commandcode/auth.json']);
    assert.deepEqual(result, { key: cliKey, source: 'Command Code CLI' });
  }
  assert.equal(await resolveCredential({ env: {}, ...noFile }), undefined);
  assert.equal(await resolveCredential({ env: {}, readFile: async () => 'null' }), undefined);
});

async function flow(t, options = {}) {
  const saved = [];
  const login = await startBrowserLogin({ connectKey: async key => { saved.push(key); }, ...options });
  t.after(() => login.cancel());
  const url = new URL(login.url);
  assert.equal(url.origin, studio);
  assert.equal(url.pathname, '/studio/auth/cli');
  const endpoint = url.searchParams.get('callback');
  assert.equal(new URL(endpoint).hostname, '127.0.0.1');
  const state = url.searchParams.get('state');
  return { login, saved, endpoint, state, post: (body, origin = studio) =>
    fetch(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body) }) };
}

test('official browser callback accepts one valid handshake and keeps the key private', async t => {
  const f = await flow(t);
  const preflight = await fetch(f.endpoint, { method: 'OPTIONS', headers: { origin: studio } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), studio);
  const response = await f.post({ apiKey: key, state: f.state });
  assert.equal(response.status, 200);
  assert.deepEqual(f.saved, [key]);
  assert.equal(f.login.status().state, 'success');
  assert.ok(!(await response.text()).includes(key));
  assert.ok(!JSON.stringify(f.login.status()).includes(key));
  await assert.rejects(f.post({ apiKey: key, state: f.state }));
});

test('browser callback rejects untrusted origins and invalid state', async t => {
  const f = await flow(t);
  assert.equal((await f.post({ apiKey: key, state: f.state }, 'https://other.example')).status, 403);
  assert.equal(f.login.status().state, 'pending');
  assert.equal((await f.post({ apiKey: key, state: 'wrong' })).status, 400);
  assert.equal(f.login.status().state, 'failed');
  await assert.rejects(f.post({ apiKey: key, state: f.state }));
  assert.deepEqual(f.saved, []);
});

test('oversized callback closes the login without persisting a key', async t => {
  const f = await flow(t);
  assert.equal((await f.post({ apiKey: key.repeat(5000), state: f.state })).status, 413);
  assert.equal(f.login.status().state, 'failed');
  await assert.rejects(fetch(f.endpoint));
  assert.deepEqual(f.saved, []);
});

test('callback timeout or cancellation releases the listener', async t => {
  const expired = await flow(t, { timeoutMs: 30 });
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(expired.login.status().state, 'failed');
  await assert.rejects(fetch(expired.endpoint));
  const cancelled = await flow(t);
  cancelled.login.cancel();
  assert.equal(cancelled.login.status().state, 'cancelled');
  await assert.rejects(fetch(cancelled.endpoint));
});

test('errors while saving credentials are reported without error details', async t => {
  const f = await flow(t, { connectKey: async () => { throw new Error(key); } });
  const response = await f.post({ apiKey: key, state: f.state });
  assert.equal(response.status, 502);
  assert.equal(f.login.status().state, 'failed');
  assert.ok(!JSON.stringify(f.login.status()).includes(key));
});

test('a host save that has already started cannot be reported as cancelled', async t => {
  let save;
  let accepted;
  const started = new Promise(resolve => { accepted = resolve; });
  const persistence = new Promise(resolve => { save = resolve; });
  const f = await flow(t, { connectKey: async () => {
    accepted();
    await persistence;
  } });
  const callback = f.post({ apiKey: key, state: f.state });
  t.after(() => { void callback.catch(() => {}); save(); });
  await started;
  const cancel = f.login.cancel();
  assert.equal(f.login.status().state, 'pending');
  save();
  await cancel;
  assert.equal((await callback).status, 200);
  assert.equal(f.login.status().state, 'success');
});
