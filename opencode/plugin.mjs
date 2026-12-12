import { KEY_VARIABLES, resolveCredential } from './credentials.mjs';
import { startBrowserLogin } from './login.mjs';
import { createProxyManager, proxyURL } from './proxy-process.mjs';
import { createUsageService } from './usage.mjs';
import { discoverModels, registerProvider } from './models.mjs';
import { INTEGRATION_ID, PROVIDER_ID, RPC } from './protocol.mjs';

const cliImport = 'Imported from Command Code CLI';
const idleLogin = { state: 'idle', message: 'Start a new Command Code sign-in.' };

function checkInput(input, keys = []) {
  if (input === undefined) return;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !keys.includes(key)) ||
      (input.force !== undefined && typeof input.force !== 'boolean')) {
    throw new Error('Unexpected RPC argument.');
  }
}

export function createPlugin({
  proxyManager = createProxyManager, resolveCredential: resolve = resolveCredential,
  startBrowserLogin: startLogin = startBrowserLogin, usageService = createUsageService,
  discoverModels: discover = discoverModels,
} = {}) {
  return {
    id: 'commandcode.proxy',
    async setup(ctx) {
      const options = ctx.options ?? {};
      // Catalog reads do not need the local Responses translator.
      const catalogBase = options.proxyURL ? proxyURL(options.proxyURL)
        : proxyURL(options.upstreamURL || 'https://api.commandcode.ai') + '/provider';
      const manager = proxyManager({
        externalURL: options.proxyURL, upstreamURL: options.upstreamURL, nodePath: options.nodePath,
      });
      let login;
      let startingLogin;
      let catalogRefresh;
      const lifetime = new AbortController();
      let closed = false;

      const activeConnection = () => ctx.integration.connection.active(INTEGRATION_ID);
      const hostCredential = async connection => {
        if (!connection) return;
        const value = await ctx.integration.connection.resolve(connection);
        const key = value?.type === 'key' ? value.key : value?.type === 'oauth' ? value.access : undefined;
        const source = connection.label === cliImport ? cliImport
          : connection.type === 'env' && KEY_VARIABLES.includes(connection.name) ? connection.name : 'OpenCode';
        return { key, source };
      };
      const account = async () => {
        const connection = await activeConnection();
        const credential = await resolve({ hostCredential: () => hostCredential(connection) });
        return { connection, credential };
      };
      const getCredential = async () => (await account()).credential;
      const usage = usageService({ getCredential, baseURL: options.usageBaseURL ?? options.upstreamURL });
      const close = async () => {
        if (closed) return;
        closed = true;
        lifetime.abort();
        catalogRefresh?.abort();
        usage.close();
        await startingLogin?.catch(() => {});
        await login?.cancel();
        await manager.close();
      };
      const connectKey = (key, label) =>
        ctx.integration.connect.key({ integrationID: INTEGRATION_ID, key, ...(label ? { label } : {}) });

      try {
        await ctx.integration.transform(editor => {
          editor.update(INTEGRATION_ID, integration => {
            if (integration.name === INTEGRATION_ID) integration.name = 'Command Code';
          });
          editor.method.update({ integrationID: INTEGRATION_ID, method: { type: 'env', names: KEY_VARIABLES } });
          editor.method.update({ integrationID: INTEGRATION_ID, method: { type: 'key', label: 'Command Code API key' } });
        });
        let initial = await account();
        if (initial.credential?.source === 'Command Code CLI' && !initial.connection) {
          // The CLI login remains usable for this run if the host cannot import it.
          await connectKey(initial.credential.key, cliImport).catch(() => {});
          initial = await account();
        }

        let catalog = {
          connection: initial.connection,
          models: await discover(catalogBase, initial.credential, lifetime.signal),
        };
        async function refreshCatalog() {
          catalogRefresh?.abort();
          const refresh = new AbortController();
          catalogRefresh = refresh;
          const current = await account();
          if (refresh.signal.aborted || closed) return;
          const models = await discover(catalogBase, current.credential, refresh.signal);
          if (refresh.signal.aborted || closed) return;
          catalog = { connection: current.connection, models };
          await ctx.provider.reload();
        }
        await ctx.provider.transform(editor => registerProvider(editor, catalog.models, catalog.connection));
        if (ctx.event) {
          void (async () => {
            const events = ctx.event.subscribe({
              types: ['credential.updated', 'credential.switched'],
              signal: lifetime.signal,
            });
            for await (const event of events) {
              if (event.data.integrationID === INTEGRATION_ID) void refreshCatalog().catch(() => {});
            }
          })().catch(() => {});
        }
        const filter = { providerID: PROVIDER_ID };
        await ctx.session.hook('model.request', async event => {
          event.baseURL = await manager.ensureStarted() + '/v1';
        }, filter);
        await ctx.session.hook('http.request', async event => {
          const allowed = await manager.ensureStarted() + '/v1/responses';
          if (event.request.url !== allowed) throw new Error('Unexpected Command Code request destination.');
          const current = await getCredential();
          if (!current) throw new Error('Connect Command Code with /connect before sending a request.');
          const session = event.kind === 'primary' ? event.sessionID : event.sessionID + ':' + event.kind;
          event.request.headers.delete('x-api-key');
          event.request.headers.set('authorization', 'Bearer ' + current.key);
          event.request.headers.set('x-session-id', session);
        }, filter);

        await ctx.rpc.register(RPC, {
          usage: async (input, context) => {
            checkInput(input, ['force']);
            return usage.load({ force: input?.force, signal: context?.signal });
          },
          loginStart: async input => {
            checkInput(input);
            if (closed) return { state: 'cancelled', message: 'The plugin is closed.' };
            if (login?.status().state !== 'pending') {
              startingLogin ??= startLogin({
                connectKey: key => connectKey(key),
                port: options.loginPort,
              }).then(value => { login = value; }).finally(() => { startingLogin = undefined; });
              try {
                await startingLogin;
              } catch {
                return { state: 'failed', message: 'Could not open the sign-in listener. Try /connect.' };
              }
            }
            return { ...login.status(), url: login.url };
          },
          loginStatus: async input => {
            checkInput(input);
            return login?.status() ?? idleLogin;
          },
          loginCancel: async input => {
            checkInput(input);
            await startingLogin?.catch(() => {});
            await login?.cancel();
            return login?.status() ?? idleLogin;
          },
        });
        return close;
      } catch (error) {
        await close();
        throw error;
      }
    },
  };
}
