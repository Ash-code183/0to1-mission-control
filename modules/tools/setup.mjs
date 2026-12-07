// Tools module setup: register MCP servers with Claude Code (user scope), after consent.
// Idempotent: it reads `claude mcp list` first and skips every name that is already there.
import fs from 'node:fs';
import path from 'node:path';
import { SERVERS, mcpAddArgs, parseMcpList, binInstalled } from './servers.mjs';

const stateFile = (ctx) => path.join(ctx.paths.state, 'tools-mcp.json');

function readState(ctx) {
  try { return JSON.parse(fs.readFileSync(stateFile(ctx), 'utf8')); } catch { return { registered: [] }; }
}
function writeState(ctx, state) {
  fs.mkdirSync(ctx.paths.state, { recursive: true });
  fs.writeFileSync(stateFile(ctx), JSON.stringify(state, null, 2) + '\n');
}

export async function setup(ctx) {
  const state = readState(ctx);
  if (!ctx.which('claude')) { ctx.log.warn('Tools: the claude CLI is not installed, so no MCP server was registered.'); return; }
  if (process.env.MC_REGISTER_MCP === '0') state.consent = false;
  else if (process.env.MC_REGISTER_MCP === '1') state.consent = true;
  else if (state.consent === undefined) {
    if (ctx.isInteractive()) {
      console.log('  Tools can register these MCP servers with Claude Code (for your user):');
      for (const s of SERVERS) console.log(`    ${s.name.padEnd(11)} ${s.title}${s.key ? ` (needs ${s.key})` : ''}`);
    }
    state.consent = await ctx.confirm('  Register them with Claude Code?', true);
  }
  writeState(ctx, state);
  if (!state.consent) { ctx.log.dim('  Tools: no MCP server registered. To change this: 0to1 setup --reconfigure'); return; }

  const list = ctx.sh('claude', ['mcp', 'list'], { timeout: 120000 });
  if (list.code !== 0) throw new Error(`"claude mcp list" failed (exit ${list.code}). Log in to Claude Code, then run "0to1 setup" again.`);
  const have = parseMcpList(list.stdout);
  const registered = new Set(state.registered ?? []);
  for (const s of SERVERS) {
    if (s.key && !ctx.secrets.has(s.key)) {
      ctx.log.dim(`  ${s.name}: skipped, no ${s.key}. Add it: 0to1 secret set ${s.key}   then: 0to1 setup`);
      continue;
    }
    if (!binInstalled(s, ctx.paths.root)) { ctx.log.dim(`  ${s.name}: not installed. Install it: 0to1 connect ${s.name}`); continue; }
    if (have.has(s.name)) { ctx.log.dim(`  ${s.name}: already registered.`); continue; }
    const r = ctx.sh('claude', mcpAddArgs(s, { app: ctx.app, home: ctx.paths.root }), { timeout: 60000 });
    if (r.code === 0) { registered.add(s.name); ctx.log.ok(`Registered MCP server ${s.name}.`); }
    else ctx.log.warn(`${s.name}: could not register (${(r.stderr || r.stdout).trim().split('\n')[0]}).`);
  }
  state.registered = [...registered];
  writeState(ctx, state);
}

/** Called by `0to1 uninstall`: remove only the servers this module registered. */
export async function uninstall(ctx) {
  const state = readState(ctx);
  if (!state.registered?.length || !ctx.which('claude')) return;
  for (const name of state.registered) {
    const r = ctx.sh('claude', ['mcp', 'remove', '--scope', 'user', name], { timeout: 60000 });
    if (r.code === 0) ctx.log.ok(`Removed MCP server ${name}.`);
  }
  writeState(ctx, { ...state, registered: [] });
}
