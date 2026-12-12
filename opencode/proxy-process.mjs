import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bundledProxy = fileURLToPath(new URL('../proxy.mjs', import.meta.url));

// OpenCode can import a fresh copy of the plugin for each location.
// Share only the process, never the account, model inventory or session hooks.
const poolKey = Symbol.for('commandcode.proxy.managed-processes.v1');
const pool = globalThis[poolKey] ??= new Map();

export function proxyURL(value) {
  const url = new URL(value);
  if (url.username || url.password) throw new Error('Proxy URL cannot contain credentials.');
  if (url.search || url.hash) throw new Error('Proxy URL cannot contain a query or fragment.');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Proxy URL must use HTTPS or loopback HTTP.');
  }
  return url.href.replace(/\/+$/, '');
}

async function checkHealth(url, signal) {
  const response = await fetch(url + '/health', { signal, redirect: 'error' });
  if (!response.ok || await response.text() !== 'OK') throw new Error('Proxy health check failed.');
  return url;
}

function terminate(child, exited) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return exited;
  child.kill();
  const timer = setTimeout(() => child.kill('SIGKILL'), 1_000);
  return exited.finally(() => clearTimeout(timer));
}

export function createProxyManager({
  externalURL, upstreamURL, nodePath = 'node', proxyPath = bundledProxy, startupTimeoutMs = 5_000,
} = {}) {
  const external = externalURL ? proxyURL(externalURL) : undefined;
  const upstream = upstreamURL ? proxyURL(upstreamURL) : undefined;
  const key = JSON.stringify([proxyPath, nodePath, external, upstream, startupTimeoutMs]);
  let shared;
  let closed = false;

  return {
    async ensureStarted() {
      if (closed) throw new Error('Proxy manager is closed.');
      if (!shared) {
        shared = pool.get(key);
        if (!shared) {
          shared = createWorker({ external, upstream, nodePath, proxyPath, startupTimeoutMs });
          pool.set(key, shared);
        }
        shared.users++;
      }
      return shared.ensureStarted();
    },
    async close() {
      if (closed) return;
      closed = true;
      if (!shared || --shared.users > 0) return;
      pool.delete(key);
      await shared.close();
    },
  };
}

function createWorker({ external, upstream, nodePath, proxyPath, startupTimeoutMs }) {
  let instance;

  function launch() {
    const controller = new AbortController();
    const active = { controller };
    active.child = fork(proxyPath, [], {
      windowsHide: true,
      execPath: nodePath, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: {
        CC_MANAGED_PLUGIN: '1',
        ...(external ? { CC_MANAGED_EXTERNAL_PROXY: external } : {}),
        ...(upstream ? { CC_API_BASE: upstream } : {}),
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
    });
    active.exited = new Promise(resolve => {
      active.child.once('exit', resolve);
      active.child.once('error', () => { if (!active.child.pid) resolve(); });
    });
    void active.exited.then(() => {
      if (instance === active) instance = undefined;
    });

    const timer = setTimeout(() => controller.abort(new Error('Proxy startup timed out.')), startupTimeoutMs);
    const ready = new Promise((resolve, reject) => {
      active.child.once('error', () => reject(new Error('Could not start the Node proxy process.')));
      active.child.once('exit', () => reject(new Error('Node proxy exited before it was ready.')));
      active.child.once('message', message => {
        if (message?.type !== 'commandcode-proxy-ready' ||
            !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) {
          reject(new Error('Invalid proxy readiness response.'));
        } else {
          resolve('http://127.0.0.1:' + message.port);
        }
      });
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    active.ready = ready.then(async url => {
      if (external) await checkHealth(external, controller.signal);
      return checkHealth(url, controller.signal);
    }).catch(async error => {
      await terminate(active.child, active.exited);
      if (instance === active) instance = undefined;
      if (controller.signal.aborted) throw controller.signal.reason;
      throw error;
    }).finally(() => clearTimeout(timer));
    return active;
  }

  return {
    users: 0,
    async ensureStarted() {
      instance ??= launch();
      return instance.ready;
    },
    async close() {
      const active = instance;
      if (!active) return;
      active.controller.abort(new Error('Proxy manager is closed.'));
      await terminate(active.child, active.exited);
      await active.ready.catch(() => {});
    },
  };
}
