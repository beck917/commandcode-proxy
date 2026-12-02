import { readFile as readText } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const KEY_VARIABLES = ['COMMANDCODE_API_KEY', 'COMMAND_CODE_API_KEY'];

export function normalizeKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^user_[a-zA-Z0-9_-]+$/.test(key) ? key : undefined;
}

function cliValue(value) {
  return typeof value === 'string' ? value : (normalizeKey(value?.key) ?? value?.access);
}

export async function resolveCredential({
  hostCredential, env = process.env, homeDir = homedir(), readFile = readText,
} = {}) {
  const host = await hostCredential?.();
  const hostKey = normalizeKey(host?.key);
  if (hostKey) return { key: hostKey, source: host.source ?? 'OpenCode' };

  for (const variable of KEY_VARIABLES) {
    const key = normalizeKey(env[variable]);
    if (key) return { key, source: variable };
  }

  try {
    const auth = JSON.parse(await readFile(join(homeDir, '.commandcode', 'auth.json'), 'utf8'));
    for (const value of [auth?.apiKey, cliValue(auth?.commandcode), cliValue(auth?.['command-code'])]) {
      const key = normalizeKey(value);
      if (key) return { key, source: 'Command Code CLI' };
    }
  } catch {
    // Missing, unreadable and malformed local records all mean no usable CLI credential.
  }
}
