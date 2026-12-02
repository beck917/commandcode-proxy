import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';

const KEY = 'user_cache_fixture';
const UUID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const CACHE_KEY = 'cache-key-fixture';
const MARKER = { type: 'ephemeral', ttl: '1h' };
const upstreamUsage = {
  inputTokens: 997,
  outputTokens: 19,
  inputTokenDetails: { noCacheTokens: 843, cacheReadTokens: 113, cacheWriteTokens: 41 },
};
const upstreamEvents = [
  { type: 'text-start' },
  { type: 'text-delta', text: 'hello' },
  { type: 'text-end' },
  { type: 'finish', finishReason: 'stop', totalUsage: upstreamUsage },
].map(event => JSON.stringify(event));

const protocols = {
  chat: {
    path: '/v1/chat/completions',
    body: (messages, system) => ({ messages: [{ role: 'system', content: system }, ...messages] }),
  },
  responses: {
    path: '/v1/responses',
    body: (input, instructions) => ({ input, instructions }),
  },
  messages: {
    path: '/v1/messages',
    body: (messages, system) => ({ messages, system }),
  },
};

async function generate(s, protocol, { messages, system = 'system prefix', headers = {}, ...fields } = {}) {
  const format = protocols[protocol];
  const count = s.mock.generateCount();
  const result = await s.proxy.post(format.path, {
    model: 'cache-fixture',
    ...format.body(messages ?? [{ role: 'user', content: 'first turn' }], system),
    ...fields,
  }, { Authorization: 'Bearer ' + KEY, ...headers });
  const text = await result.text();
  assert.equal(result.status, 200, text);
  assert.equal(s.mock.generateCount(), count + 1);
  return { ...s.mock.lastGenerate(), text };
}

for (const protocol of Object.keys(protocols)) {
  test(protocol + ' preserves the explicit header over other session hints', async t => {
    const s = await setup({ ndjson: upstreamEvents });
    t.after(() => s.close());
    for (const headers of [
      { 'x-session-id': UUID, 'x-claude-code-session-id': 'claude-session', session_id: 'legacy-session' },
      { 'x-claude-code-session-id': UUID, session_id: 'legacy-session' },
      { session_id: UUID },
    ]) {
      const wire = await generate(s, protocol, { prompt_cache_key: CACHE_KEY, headers });
      assert.equal(wire.headers['x-session-id'], UUID);
      assert.equal(wire.body.threadId, UUID);
    }
  });

  test(protocol + ' uses the cache key and emits threadId only for UUIDs', async t => {
    const s = await setup({ ndjson: upstreamEvents });
    t.after(() => s.close());
    for (const key of [UUID, CACHE_KEY]) {
      const wire = await generate(s, protocol, { prompt_cache_key: key });
      assert.equal(wire.headers['x-session-id'], key);
      if (key === UUID) assert.equal(wire.body.threadId, key);
      else assert.ok(!Object.hasOwn(wire.body, 'threadId'));
      assert.deepEqual(wire.body.params.system, [
        { type: 'text', text: 'system prefix', cache_control: { type: 'ephemeral' } },
      ]);
    }
  });

  test(protocol + ' keeps the derived ID through later turns and separates accounts and prefixes', async t => {
    const s = await setup({ ndjson: upstreamEvents });
    t.after(() => s.close());
    const initial = await generate(s, protocol);
    const next = await generate(s, protocol, { messages: [
      { role: 'user', content: 'first turn' }, { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'followup' },
    ] });
    assert.equal(initial.body.threadId, initial.headers['x-session-id']);
    assert.equal(next.body.threadId, initial.body.threadId);
    const otherAccount = await generate(s, protocol, { headers: { Authorization: 'Bearer user_other_fixture' } });
    assert.notEqual(otherAccount.body.threadId, initial.body.threadId);
    const otherPrefix = await generate(s, protocol, { messages: [{ role: 'user', content: 'other turn' }] });
    assert.notEqual(otherPrefix.body.threadId, initial.body.threadId);
  });

  test(protocol + ' keeps cache breakpoints and prefers them over a synthetic system marker', async t => {
    const s = await setup({ ndjson: upstreamEvents });
    t.after(() => s.close());
    const userBlock = { type: protocol === 'responses' ? 'input_text' : 'text',
      text: 'cache this message', cache_control: MARKER };
    const wire = await generate(s, protocol, {
      messages: [{ role: 'user', content: [userBlock] }],
      prompt_cache_key: CACHE_KEY,
    });
    assert.deepEqual(wire.body.params.messages[0].content, [
      { type: 'text', text: 'cache this message', cache_control: MARKER },
    ]);
    assert.equal(wire.body.params.system[0].cache_control, undefined);
    const systemWire = await generate(s, protocol, {
      system: [{ type: 'text', text: 'system prefix', cache_control: MARKER }],
    });
    assert.deepEqual(systemWire.body.params.system[0].cache_control, MARKER);
  });

  test(protocol + ' reports upstream cache usage in JSON and SSE', async t => {
    const s = await setup({ ndjson: upstreamEvents });
    t.after(() => s.close());
    for (const stream of [false, true]) {
      const wire = await generate(s, protocol, { stream, prompt_cache_key: CACHE_KEY });
      const items = stream
        ? wire.text.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)))
        : [JSON.parse(wire.text)];
      if (protocol === 'chat') {
        const usage = items.find(item => item.usage?.prompt_tokens)?.usage;
        assert.equal(usage?.prompt_tokens, 997);
        assert.equal(usage.prompt_tokens_details.cached_tokens, 113);
      } else if (protocol === 'responses') {
        const usage = stream ? items.find(item => item.type === 'response.completed')?.response.usage : items[0].usage;
        assert.equal(usage?.input_tokens, 997);
        assert.deepEqual(usage.input_tokens_details, { cached_tokens: 113, cache_write_tokens: 41 });
      } else {
        const usage = stream ? items.find(item => item.type === 'message_delta')?.usage : items[0].usage;
        assert.equal(usage?.input_tokens, 843);
        assert.equal(usage.cache_read_input_tokens, 113);
        assert.equal(usage.cache_creation_input_tokens, 41);
      }
    }
  });
}

test('Messages preserves a system cache breakpoint even on a textless block', async t => {
  const s = await setup();
  t.after(() => s.close());
  const wire = await generate(s, 'messages', {
    system: [{ type: 'text', text: '', cache_control: MARKER }],
  });
  assert.deepEqual(wire.body.params.system, [{ type: 'text', text: '', cache_control: MARKER }]);
});

test('an invalid body cache key cannot break the upstream request header', async t => {
  const s = await setup();
  t.after(() => s.close());
  const wire = await generate(s, 'responses', { prompt_cache_key: 'session\r\ninvalid' });
  assert.equal(wire.headers['x-session-id'], wire.body.threadId);
  assert.match(wire.body.threadId, /^[0-9a-f-]{36}$/);
  assert.equal(wire.body.params.system[0].cache_control, undefined);
});

test('a long body cache key falls back without exceeding upstream header limits', async t => {
  const s = await setup();
  t.after(() => s.close());
  for (const protocol of ['responses', 'messages']) {
    const wire = await generate(s, protocol, { prompt_cache_key: 'a'.repeat(20_000) });
    assert.equal(wire.headers['x-session-id'], wire.body.threadId);
    assert.match(wire.body.threadId, /^[0-9a-f-]{36}$/);
  }
});

test('a UUID-shaped key with an invalid variant stays in the header only', async t => {
  const s = await setup();
  t.after(() => s.close());
  const invalid = '00000000-0000-4000-0000-000000000000';
  const wire = await generate(s, 'responses', { prompt_cache_key: invalid });
  assert.equal(wire.headers['x-session-id'], invalid);
  assert.ok(!Object.hasOwn(wire.body, 'threadId'));
});
