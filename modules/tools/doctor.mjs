// Tools module checks. It does not call `claude mcp list` (slow: that starts every server).
import fs from 'node:fs';
import path from 'node:path';
import { SERVERS, eligible } from './servers.mjs';

export async function doctor(ctx) {
  let state = {};
  try { state = JSON.parse(fs.readFileSync(path.join(ctx.paths.state, 'tools-mcp.json'), 'utf8')); } catch { /* setup has not run */ }
  const out = [];
  if (state.consent === false) {
    out.push({ name: 'MCP servers', ok: true, detail: 'not registered (your choice)' });
    return out;
  }
  const can = eligible((k) => ctx.secrets.has(k)).map((s) => s.name);
  const noKey = SERVERS.filter((s) => !can.includes(s.name));
  out.push({
    name: 'MCP servers',
    ok: true,
    warn: state.consent === undefined,
    detail: state.consent === undefined ? 'setup has not registered them yet' : `ready: ${can.join(', ')}${noKey.length ? `; no key: ${noKey.map((s) => s.name).join(', ')}` : ''}`,
    fix: state.consent === undefined ? '0to1 setup' : undefined,
  });
  return out;
}
