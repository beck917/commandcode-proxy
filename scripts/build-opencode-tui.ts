import plugin from '@opentui/solid/bun-plugin';

const result = await Bun.build({
  entrypoints: ['./opencode/tui.tsx'],
  outdir: './dist',
  naming: 'tui.js',
  target: 'bun',
  format: 'esm',
  external: ['solid-js', 'solid-js/*', '@opentui/*'],
  plugins: [plugin],
});
if (!result.success) {
  for (const message of result.logs) console.error(message);
  process.exitCode = 1;
}
