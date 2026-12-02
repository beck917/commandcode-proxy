import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { Plugin } from '@opencode/plugin/tui';
import { PROVIDER_ID, RPC } from './protocol.mjs';
import { sessionCache, usageRows } from './presentation.mjs';

const refreshInterval = 60_000;

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

function Panel({ context, sessionID, listeners }: {
  context: Plugin.Context;
  sessionID: string;
  listeners: Set<() => Promise<void>>;
}) {
  const rpc = context.client.rpc(RPC);
  const lifetime = new AbortController();
  const [snapshot, setSnapshot] = createSignal<any>();
  const [clock, setClock] = createSignal(Date.now());
  const cache = createMemo(() => sessionCache(context.data.session.message.list(sessionID), PROVIDER_ID));
  const rows = createMemo(() => usageRows(snapshot(), cache(), clock()));
  let refresh: Promise<void> | undefined;

  const load = (force = false) => {
    if (!refresh) {
      refresh = rpc.usage({ force }, { signal: lifetime.signal }).then(value => {
        if (!lifetime.signal.aborted) setSnapshot(value);
      }).catch(() => {
        if (!lifetime.signal.aborted) setSnapshot({ state: 'unavailable', fields: {} });
      }).finally(() => {
        refresh = undefined;
        setClock(Date.now());
      });
    }
    return refresh;
  };

  const manual = () => load(true);
  onMount(() => {
    listeners.add(manual);
    void load();
    const timer = setInterval(() => void load(), refreshInterval);
    onCleanup(() => {
      clearInterval(timer);
      lifetime.abort();
      listeners.delete(manual);
    });
  });
  createEffect(previous => {
    const status = context.data.session.status(sessionID);
    if (previous === 'running' && status === 'idle') void load();
    return status;
  });

  const colors = {
    normal: context.theme.text.base,
    heading: context.theme.text.base,
    muted: context.theme.text.muted,
    warning: context.theme.text.feedback.error.base,
  };
  return (
    <box paddingTop={1}>
      <For each={rows()}>{row => (
        <text fg={colors[row.tone as keyof typeof colors]}>
          {row.tone === 'heading' ? <b>{row.text}</b> : row.text}
        </text>
      )}</For>
    </box>
  );
}

const plugin: Plugin.Plugin = {
  id: 'commandcode.proxy',
  setup(context) {
    const rpc = context.client.rpc(RPC);
    const listeners = new Set<() => Promise<void>>();
    const sidebar = context.ui.slot({
      append: 'sidebar.content',
      render: ({ sessionID }) => (
        <Show when={(context.data.session.get(sessionID)?.model ?? context.ui.model.current())?.providerID === PROVIDER_ID}>
          <Panel context={context} sessionID={sessionID} listeners={listeners} />
        </Show>
      ),
    });
    const commands = context.ui.slot({
      append: 'app',
      render: () => {
        const lifetime = new AbortController();
        const signal = lifetime.signal;
        let loginRunning = false;
        onCleanup(() => lifetime.abort());
        context.keymap.layer(() => ({
          mode: 'global',
          commands: [
            {
              id: 'commandcode.proxy.usage',
              title: 'Refresh Command Code usage',
              slash: { name: 'commandcode-usage' },
              palette: true,
              run: async () => {
                try {
                  if (listeners.size) {
                    await Promise.all([...listeners].map(refresh => refresh()));
                  } else {
                    const data = await rpc.usage({ force: true }, { signal });
                    const message = usageRows(data, undefined).slice(1).map(row => row.text).join('\n');
                    if (!signal.aborted) await context.ui.dialog.alert({ title: 'Command Code usage', message });
                  }
                } catch {
                  if (!signal.aborted) context.ui.toast.show({ message: 'Command Code usage unavailable.' });
                }
              },
            },
            {
              id: 'commandcode.proxy.login',
              title: 'Sign in to Command Code',
              slash: { name: 'commandcode-login' },
              palette: true,
              run: async () => {
                if (loginRunning) return;
                loginRunning = true;
                try {
                  const login = await rpc.loginStart({}, { signal }) as { url?: string; state: string; message: string };
                  if (signal.aborted) return;
                  if (!login.url) {
                    context.ui.toast.show({ message: login.message });
                    return;
                  }
                  void context.ui.dialog.alert({
                    title: 'Command Code sign-in',
                    message: 'Open this URL in your browser. Remote sessions need callback port forwarding, or use /connect.\n\n' + login.url,
                  });
                  while (!signal.aborted) {
                    await wait(1_500, signal);
                    if (signal.aborted) break;
                    const status = await rpc.loginStatus({}, { signal }) as { state: string; message: string };
                    if (status.state === 'pending') continue;
                    if (!signal.aborted) {
                      context.ui.toast.show({ message: status.message });
                      if (status.state === 'success') await Promise.all([...listeners].map(refresh => refresh()));
                    }
                    break;
                  }
                } catch {
                  if (!signal.aborted) context.ui.toast.show({ message: 'Sign-in unavailable. Try the API key option in /connect.' });
                } finally {
                  loginRunning = false;
                }
              },
            },
          ],
        }));
        return null;
      },
    });
    return () => { commands(); sidebar(); };
  },
};

export default plugin;
