import { test } from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../server.mjs';
import { PROVIDER_ID, INTEGRATION_ID, NATIVE_RESPONSES, RPC } from '../opencode/protocol.mjs';
import { createPlugin } from '../opencode/plugin.mjs';

const key = 'user_fixture';
const base = 'http://127.0.0.1:3001';

function host() {
  const callbacks = {};
  const methods = [];
  const listeners = new Map();
  const connections = [];
  const providers = new Map();
  const integration = { id: INTEGRATION_ID, name: INTEGRATION_ID };
  let current;
  let source = [];
  const ctx = {
    options: {},
    integration: {
      async transform(fn) {
        fn({ update(id, update) { assert.equal(id, INTEGRATION_ID); update(integration); },
          method: { update: value => methods.push(value) } });
      },
      connection: {
        active: async () => current,
        resolve: async connection => ({ type: 'key', key: connection.value }),
      },
      connect: { async key(input) {
        connections.push(input);
        current = { type: 'credential', value: input.key, label: input.label };
      } },
    },
    provider: {
      async transform(fn) {
        callbacks.provider = fn;
        fn({
          get: id => id === INTEGRATION_ID ? { models: new Map(source.map(model => [model.id, model])) } : undefined,
          update: (id, update) => {
            const draft = { id, name: id, package: '', activation: 'auto' };
            update(draft);
            providers.set(id, draft);
          },
          models: { update: (providerID, id, update) => update({ providerID, id, name: id }) },
        });
      },
      async reload() {},
    },
    session: { async hook(name, fn, filter) {
      assert.deepEqual(filter, { providerID: PROVIDER_ID });
      listeners.set(name, fn);
    } },
    rpc: { async register(definition, handlers) {
      assert.equal(definition, RPC);
      callbacks.rpc = handlers;
    } },
  };
  return { ctx, callbacks, listeners, methods, providers, connections,
    setConnection: value => { current = value; }, setModels: models => { source = models; } };
}

test('server exports a v2 entry point and registering the provider keeps secrets out of configuration', async t => {
  assert.equal(plugin.id, 'commandcode.proxy');
  assert.equal(typeof plugin.setup, 'function');

  const fixture = host();
  fixture.setConnection({ type: 'credential', value: key });
  let starts = 0;
  let closes = 0;
  let currentBase = base;
  const server = createPlugin({
    proxyManager: () => ({ ensureStarted: async () => { starts++; return currentBase; }, close: async () => { closes++; } }),
    resolveCredential: async ({ hostCredential }) => hostCredential(),
    discoverModels: async () => [{ id: 'fixture-model', name: 'Fixture' }],
    usageService: ({ getCredential }) => ({ load: async () => ({ state: 'ready', source: (await getCredential()).source }),
      close() {} }),
  });
  assert.equal(starts, 0);
  const cleanup = await server.setup(fixture.ctx);
  t.after(cleanup);
  assert.equal(starts, 1);
  const provider = fixture.providers.get(PROVIDER_ID);
  assert.equal(provider.package, NATIVE_RESPONSES);
  assert.equal(provider.settings.baseURL, base + '/v1');
  assert.equal(provider.integrationID, INTEGRATION_ID);
  assert.equal(provider.settings.apiKey, undefined);
  assert.ok(!JSON.stringify(provider).includes(key));
  assert.deepEqual(fixture.methods.map(registration => registration.method.type).sort(), ['env', 'key']);

  const event = { sessionID: 'session_fixture', kind: 'primary', model: { providerID: PROVIDER_ID }, headers: {} };
  currentBase = 'http://127.0.0.1:3002';
  await fixture.listeners.get('model.request')(event);
  assert.equal(event.baseURL, currentBase + '/v1');
  for (const kind of ['primary', 'title']) {
    const request = new Request(currentBase + '/v1/responses', { method: 'POST', body: '{}' });
    await fixture.listeners.get('http.request')({ ...event, kind, request });
    assert.equal(request.headers.get('authorization'), 'Bearer ' + key);
    assert.equal(request.headers.get('x-session-id'), kind === 'primary' ? event.sessionID : event.sessionID + ':title');
  }
  await assert.rejects(fixture.listeners.get('http.request')({ ...event,
    request: new Request('https://other.example/v1/responses', { method: 'POST' }) }), /destination/);
  fixture.setConnection({ type: 'credential', value: 'user_replaced' });
  const request = new Request(currentBase + '/v1/responses', { method: 'POST' });
  await fixture.listeners.get('http.request')({ ...event, request });
  assert.equal(request.headers.get('authorization'), 'Bearer user_replaced');
  assert.equal((await fixture.callbacks.rpc.usage({})).source, 'OpenCode');
  await assert.rejects(fixture.callbacks.rpc.usage({ unexpected: true }), /argument/);
  await cleanup();
  assert.equal(closes, 1);
});

test('only missing host connections import the CLI key and browser login state is narrow', async t => {
  const fixture = host();
  let cancelled = 0;
  let browserConnect;
  const server = createPlugin({
    proxyManager: () => ({ ensureStarted: async () => base, close: async () => {} }),
    discoverModels: async () => [],
    resolveCredential: async ({ hostCredential }) => await hostCredential() ?? { source: 'Command Code CLI', key },
    startBrowserLogin: async ({ connectKey }) => {
      browserConnect = connectKey;
      return { url: 'https://commandcode.ai/studio/auth/cli?state=fake',
        status: () => ({ state: 'pending', message: 'Continue' }), cancel: () => { cancelled++; } };
    },
  });
  const cleanup = await server.setup(fixture.ctx);
  t.after(cleanup);
  assert.deepEqual(fixture.connections, [{ integrationID: INTEGRATION_ID, key, label: 'Imported from Command Code CLI' }]);
  const started = await fixture.callbacks.rpc.loginStart({});
  assert.equal(started.state, 'pending');
  assert.equal(started.url, 'https://commandcode.ai/studio/auth/cli?state=fake');
  await browserConnect('user_browser');
  assert.equal(fixture.connections.at(-1).key, 'user_browser');
  for (const result of [started, await fixture.callbacks.rpc.loginStatus({}), await fixture.callbacks.rpc.loginCancel({})]) {
    assert.ok(!JSON.stringify(result).includes('user_'));
  }
  assert.equal(cancelled, 1);
});
