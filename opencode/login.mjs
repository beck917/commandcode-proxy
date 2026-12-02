import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { normalizeKey } from './credentials.mjs';

const studio = 'https://commandcode.ai';
const maxBody = 10_000;
const maxTimeout = 5 * 60_000;

export async function startBrowserLogin({ connectKey, timeoutMs = maxTimeout, port = 0 }) {
  const state = randomBytes(32).toString('base64url');
  const sockets = new Set();
  let result = { state: 'pending', message: 'Complete sign-in in your browser.' };
  let saving;
  let timer;

  function stopListening(except) {
    if (server.listening) server.close();
    for (const socket of sockets) {
      if (socket !== except) socket.destroy();
    }
  }

  function finish(next, message, response, status) {
    if (result.state !== 'pending') return;
    result = { state: next, message };
    clearTimeout(timer);
    stopListening(response?.socket);
    if (response && !response.destroyed) reply(response, status, { success: next === 'success' });
  }

  function reply(response, status, body) {
    response.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    response.end(body === undefined ? undefined : JSON.stringify(body));
  }

  async function receive(request, response) {
    if (request.url !== '/callback') return reply(response, 404);
    if (request.headers.origin !== studio) return reply(response, 403);
    response.setHeader('access-control-allow-origin', studio);
    response.setHeader('access-control-allow-methods', 'POST, OPTIONS');
    response.setHeader('access-control-allow-headers', 'Content-Type');
    response.setHeader('access-control-allow-private-network', 'true');
    response.setHeader('cache-control', 'no-store');
    if (request.method === 'OPTIONS') return reply(response, 204);
    if (request.method !== 'POST') return reply(response, 405);
    if (saving || result.state !== 'pending') return reply(response, 409);
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) return reply(response, 415);

    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > maxBody) {
        if (!saving) finish('failed', 'Sign-in response was too large.', response, 413);
        return;
      }
      chunks.push(chunk);
    });
    request.on('error', () => {});
    request.on('end', async () => {
      if (result.state !== 'pending') return;
      if (saving) return reply(response, 409);
      let callback;
      try {
        callback = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return finish('failed', 'Invalid sign-in response.', response, 400);
      }
      const key = normalizeKey(callback?.apiKey);
      if (callback?.state !== state || !key || callback.error) {
        return finish('failed', 'Sign-in was rejected. Try again or use /connect.', response, 400);
      }
      // OpenCode's local credential write has no cancellation API. Consume the
      // callback once and close the listener before starting the write.
      clearTimeout(timer);
      stopListening(response.socket);
      result = { state: 'pending', message: 'Saving the connection.' };
      saving = Promise.resolve().then(() => connectKey(key)).then(
        () => finish('success', 'Command Code connected.', response, 200),
        () => finish('failed', 'Could not save the connection. Try /connect.', response, 502),
      );
    });
  }

  const server = createServer((request, response) => {
    void receive(request, response);
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  timer = setTimeout(() => finish('failed', 'Sign-in timed out. Try again or use /connect.'),
    Math.min(timeoutMs, maxTimeout));
  const url = new URL('/studio/auth/cli', studio);
  url.searchParams.set('callback', 'http://127.0.0.1:' + server.address().port + '/callback');
  url.searchParams.set('state', state);
  return {
    url: url.href,
    status: () => ({ ...result }),
    cancel: () => saving ?? finish('cancelled', 'Sign-in cancelled.'),
  };
}
