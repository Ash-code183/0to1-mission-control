// Used by the private-mode launcher: the user's own MCP servers that were chosen with
// `0to1 import --private`, in the shape the launcher's server list takes.
// Secret values never go into the private config: a server that needs a key starts through
// `0to1 with-tools`, which loads the key from the Mission Control secret store.
import os from 'node:os';
import { claudeJson, rawMcp, looksSecret, argsHaveSecret, cleanUrl, SAFE_NAME } from './inventory.mjs';

/** Why a server cannot run in a private session, or '' when it can. */
export function privateBlock(s) {
  if (!s || typeof s !== 'object') return 'not found in your Claude Code config';
  if (s.url) {
    if (Object.keys(s.headers ?? {}).length) return 'it needs a header (a key) that Mission Control does not store';
    return cleanUrl(s.url) ? '' : 'its address holds a login or a query string';
  }
  if (!s.command) return 'it has no command';
  if (argsHaveSecret(s.args)) return 'a secret is in its arguments';
  return '';
}

/**
 * → { <name>: {command, args, env, withTools: true} | {type, url} } for the chosen names.
 * Env values that look like secrets are left out. Servers that cannot run privately are left out.
 */
export function privateMcp(names, { home = os.homedir(), servers = rawMcp(claudeJson(home)) } = {}) {
  const out = {};
  for (const name of names ?? []) {
    const s = servers[name];
    if (typeof name !== 'string' || !SAFE_NAME.test(name) || privateBlock(s)) continue;
    if (s.url) { out[name] = { type: typeof s.type === 'string' ? s.type : 'http', url: s.url }; continue; }
    const env = Object.fromEntries(Object.entries(s.env && typeof s.env === 'object' ? s.env : {}).filter(([k, v]) => typeof v === 'string' && !looksSecret(k, v)));
    out[name] = { command: String(s.command), args: (Array.isArray(s.args) ? s.args : []).map(String), env, withTools: true };
  }
  return out;
}
