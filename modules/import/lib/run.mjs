// The flows of `0to1 import`: the text, the questions and the order. The work is in actions.mjs.
//   runImport(ctx, o) → {status, detail}   the setup step and `0to1 connect import`
//   listFlow / laptopFlow / privateFlow / rolesFlow / memoryFlow / chatsFlow / undoFlow → exit code
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { table } from '../../../cli/commands/lib/args.mjs';
import { kindOf } from '../../../cli/commands/lib/home.mjs';
import { inventory, isEmpty, claudeDir, claudeJson, rawMcp, listPlugins, listChats, SESSION_ID } from './inventory.mjs';
import * as act from './actions.mjs';

export const PRIVATE_WARNING = 'A tool that a private session uses can see that private chat. Pick only tools you trust. The egress guard still blocks Anthropic hosts.';

const done = (detail = '') => ({ status: 'done', detail });
const skipped = (detail = '') => ({ status: 'skipped', detail });
const pending = (detail = '') => ({ status: 'pending', detail });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const short = (p, home = os.homedir()) => (p === home ? '~' : p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);
const mb = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const few = (names, max = 8) => (names.length > max ? `${names.slice(0, max).join(', ')} … (+${names.length - max})` : names.join(', '));

/** Folders whose conversations are the dashboard's own chats (they are in the dashboard already). */
const ownChatDirs = (ctx) => [ctx.paths.engineHome, ctx.paths.private];

export function localInventory(ctx, { chatLimit = 20 } = {}) {
  return inventory({ platform: ctx.platform, chatLimit, excludeCwd: ownChatDirs(ctx) });
}

// ---------- printing ----------
function mcpRows(list) {
  return list.map((m) => [
    `    ${m.name}`, m.type,
    m.type === 'stdio' ? `${path.basename(m.command) || '?'}${m.args ? ` (+${plural(m.args, 'argument')})` : ''}` : m.url,
    m.secretEnv.length ? `keys: ${m.secretEnv.join(', ')}` : m.headers ? 'has headers' : '',
  ]);
}

export function printInventory(ctx, inv) {
  const { log, color } = ctx;
  log.info(color.bold(`Your Claude Code setup (${short(inv.claudeDir)})`));
  if (!inv.found) { log.info('  This machine has no ~/.claude folder.'); }
  const line = (label, names) => log.info(`  ${label} (${names.length})${names.length ? `: ${few(names)}` : ''}`);
  line('Skills', inv.skills.map((s) => s.name));
  line('Agents', inv.agents.map((a) => a.name));
  line('Rules', inv.rules.map((r) => r.replace(/\.md$/, '')));
  log.info(`  CLAUDE.md: ${inv.claudeMd ? 'yes' : 'no'}`);
  line('Plugins', inv.plugins.map((p) => p.id));
  log.info(`  MCP servers (${inv.mcp.length})`);
  if (inv.mcp.length) console.log(table(mcpRows(inv.mcp)));
  log.info(`  Claude Desktop app MCP servers (${inv.desktopMcp.length})`);
  if (inv.desktopMcp.length) console.log(table(mcpRows(inv.desktopMcp)));
  const facts = inv.memory.reduce((n, m) => n + m.facts, 0);
  log.info(`  Project memories: ${plural(inv.memory.length, 'folder')}, ${plural(facts, 'fact file')}`);
  log.info(`  Past conversations: ${inv.chatsTotal}${inv.chats.length ? ` (the newest ${inv.chats.length} below)` : ''}`);
  if (inv.chats.length) console.log(table(chatRows(inv.chats)));
  for (const p of inv.problems) log.warn(`Could not read ${short(p.file)}: ${p.problem}.`);
}

function chatRows(chats, numbered = false) {
  return chats.map((c, i) => [
    numbered ? `  ${String(i + 1).padStart(2)}` : '   ',
    c.lastActivity.slice(0, 10), mb(c.bytes), short(c.cwd || '(folder unknown)'), c.prompt || '(no prompt found)', c.sessionId,
  ]);
}

// ---------- choosing ----------
/**
 * Turn an answer into names. "all", "none", numbers ("1 3 5-7") or names, split by spaces or commas.
 * → { names, unknown }
 */
export function parsePick(answer, names) {
  const a = String(answer ?? '').trim();
  if (!a || a.toLowerCase() === 'none') return { names: [], unknown: [] };
  if (a.toLowerCase() === 'all') return { names: [...names], unknown: [] };
  const out = new Set();
  const unknown = [];
  for (const tok of a.split(/[\s,]+/).filter(Boolean)) {
    const range = /^(\d+)-(\d+)$/.exec(tok);
    if (range) {
      for (let i = Number(range[1]); i <= Number(range[2]) && i <= names.length; i++) if (i >= 1) out.add(names[i - 1]);
    } else if (/^\d+$/.test(tok) && Number(tok) >= 1 && Number(tok) <= names.length) out.add(names[Number(tok) - 1]);
    else if (names.includes(tok)) out.add(tok);
    else unknown.push(tok);
  }
  return { names: names.filter((n) => out.has(n)), unknown };
}

/** Show a numbered list and ask which ones. `current` = Enter keeps it. Without a terminal: `current`. */
async function pickMany(ctx, title, items, current = []) {
  if (!ctx.isInteractive()) return current;
  const names = items.map((i) => i.name);
  console.log(`  ${title}`);
  console.log(table(items.map((it, i) => [`  ${String(i + 1).padStart(3)}`, `${current.includes(it.name) ? '*' : ' '} ${it.name}`, it.note ?? ''])));
  for (;;) {
    const ans = await ctx.ask(`  Numbers or names (for example "1 3 5-7"), "all" or "none"${current.length ? ' [Enter keeps the ones marked *]' : ' [Enter = none]'}`);
    if (!ans) return current;
    const r = parsePick(ans, names);
    if (!r.unknown.length) return r.names;
    console.log(`  not in the list: ${r.unknown.join(', ')}`);
  }
}

const csv = (v) => String(v).split(',').map((x) => x.trim()).filter(Boolean);

// ---------- flows ----------
export async function listFlow(ctx, { json = false, limit = 20 } = {}) {
  const inv = localInventory(ctx, { chatLimit: limit });
  if (json) { console.log(JSON.stringify(inv, null, 2)); return 0; }
  printInventory(ctx, inv);
  ctx.log.dim('Dashboard agents on this machine already use all of this, except the Claude Desktop app servers.');
  ctx.log.dim('Next: 0to1 import --private | --roles | --memory | --chats | --from laptop');
  return 0;
}

/** Private mode: choose the skills and MCP servers that private sessions may use. */
export async function privateFlow(ctx, { skills, mcp } = {}) {
  const c = act.privateChoices();
  const { log } = ctx;
  log.warn(PRIVATE_WARNING);
  let wantSkills = skills !== undefined ? csv(skills) : undefined;
  let wantMcp = mcp !== undefined ? csv(mcp) : undefined;
  if (wantSkills === undefined && wantMcp === undefined) {
    if (!ctx.isInteractive()) { log.err('Name what to add: 0to1 import --private --skills a,b --mcp c,d   (use "" to clear a list)'); return 2; }
    if (c.skills.length) wantSkills = await pickMany(ctx, 'Skills for private sessions:', c.skills.map((s) => ({ name: s.name, note: s.description })), ctx.get('private.importedSkills') ?? []);
    else log.dim('  No skills in ~/.claude/skills.');
    const ok = c.mcp.filter((m) => !m.blocked);
    for (const m of c.mcp.filter((x) => x.blocked)) log.dim(`  ${m.name}: cannot run in a private session (${m.blocked}).`);
    if (ok.length) wantMcp = await pickMany(ctx, 'MCP servers for private sessions:', ok.map((m) => ({ name: m.name, note: m.secrets.length ? `needs ${m.secrets.join(', ')}` : '' })), ctx.get('private.importedMcp') ?? []);
    else log.dim('  No MCP servers that can run in a private session.');
  }
  const res = act.setPrivate(ctx, { skills: wantSkills, mcp: wantMcp });
  for (const n of res.dropped) log.warn(`"${n}" was left out: it is not in your setup, or it cannot run in a private session.`);
  // keys of the chosen servers: into the secret store, never into the private config
  const need = [...new Set(c.mcp.filter((m) => res.mcp?.includes(m.name)).flatMap((m) => m.secrets))];
  if (need.length) {
    const offer = async (name) => {
      const v = act.localMcpSecret(name);
      if (!v || !ctx.isInteractive()) return '';
      return (await ctx.confirm(`  Copy ${name} from your Claude Code config into the Mission Control secret store?`, true)) ? v : '';
    };
    const sec = await act.collectSecrets(ctx, need, { offer });
    if (sec.stored.length) log.ok(`Stored ${sec.stored.join(', ')} (tools secret).`);
    for (const n of sec.missing) log.warn(`${n} is not stored yet. Add it: 0to1 secret set ${n} tools`);
  }
  if (res.skills) log.ok(`Private sessions get ${res.skills.length} of your skills${res.skills.length ? `: ${few(res.skills)}` : ''}.`);
  if (res.mcp) log.ok(`Private sessions get ${res.mcp.length} of your MCP servers${res.mcp.length ? `: ${few(res.mcp)}` : ''}.`);
  log.dim('  It applies to the next private session you start.');
  return 0;
}

/** Role menu: choose which of the user's agents the dashboard offers as roles. */
export async function rolesFlow(ctx, { agents } = {}) {
  const { log } = ctx;
  const have = localInventory(ctx, { chatLimit: 0 }).agents;
  let want = agents !== undefined ? csv(agents) : undefined;
  if (want === undefined) {
    if (!ctx.isInteractive()) { log.err('Name the agents: 0to1 import --roles --agents a,b   (use "" to clear the list)'); return 2; }
    if (!have.length) { log.info('No agents in ~/.claude/agents.'); return 0; }
    want = await pickMany(ctx, 'Agents for the dashboard role menu:', have.map((a) => ({ name: a.name, note: a.description })), ctx.get('roles.userAgents') ?? []);
  }
  const res = act.setRoles(ctx, want);
  for (const n of res.dropped) log.warn(`"${n}" was left out: there is no ~/.claude/agents/${n}.md.`);
  for (const s of res.links.skipped) if (/a role with this name exists/.test(s.reason)) log.warn(`${path.basename(s.link, '.md')}: the dashboard already has a role with this name. It stays as it is.`);
  log.ok(`The role menu gets ${res.agents.length} of your agents${res.agents.length ? `: ${few(res.agents)}` : ''}.`);
  log.dim('  A running dashboard shows them after: 0to1 restart');
  return 0;
}

/** Memory: fold per-project memories into shared memory. */
export async function memoryFlow(ctx, { dryRun = false } = {}) {
  const { log } = ctx;
  const r = await act.importMemory(ctx, { dryRun });
  if (!r.ok) { log.warn(`Memory was not imported: ${r.reason}.`); return 1; }
  if (!r.dirs.length) log.info('No project memory folders with facts in ~/.claude/projects.');
  else if (dryRun) for (const d of r.dirs) log.info(`  would read ${short(d)}`);
  else log.ok(`Copied ${plural(r.copied, 'fact')} from ${plural(r.dirs.length, 'project memory folder')} into shared memory. Skipped ${r.skipped} (same name). Your folders were not changed.`);
  log.dim('  Chat summaries of past conversations: skipped. "0to1 memory summarize" reads dashboard chats only. A conversation you continue with "0to1 import --chats" gets a summary like any other chat.');
  return 0;
}

/** Past conversations: list them, then continue the chosen ones as dashboard chats. */
export async function chatsFlow(ctx, { session, limit = 20, json = false, cwd, model = null, deps = {} } = {}) {
  const { log } = ctx;
  const { total, chats } = listChats(claudeDir(), { limit: session ? 100000 : limit, excludeCwd: ownChatDirs(ctx) });
  // --json alone lists; --json with --session continues them and prints the result as JSON.
  if (json && session === undefined) { console.log(JSON.stringify({ total, chats }, null, 2)); return 0; }
  let chosen;
  if (session !== undefined) {
    const ids = csv(session).map((x) => x.toLowerCase());
    const bad = ids.filter((id) => !SESSION_ID.test(id) || !chats.some((c) => c.sessionId.toLowerCase() === id));
    if (bad.length || !ids.length) { log.err(`No conversation with this id: ${bad.join(', ') || '(none given)'}. List them: 0to1 import --chats`); return 2; }
    chosen = chats.filter((c) => ids.includes(c.sessionId.toLowerCase()));
  } else {
    if (!chats.length) { log.info('No past conversations in ~/.claude/projects.'); return 0; }
    log.info(`Past conversations (${chats.length} of ${total}, newest first):`);
    console.log(table(chatRows(chats, true)));
    if (!ctx.isInteractive()) { log.dim('Continue one in the dashboard: 0to1 import --chats --session <id>'); return 0; }
    const names = chats.map((c) => c.sessionId);
    const ans = await ctx.ask('  Which ones to continue in the dashboard? Numbers (for example "1 3"), or Enter for none');
    chosen = chats.filter((c) => parsePick(ans, names).names.includes(c.sessionId));
    if (!chosen.length) return 0;
  }
  let failed = 0;
  const continued = [];
  for (const chat of chosen) {
    let dir = cwd || chat.cwd;
    if (!dir || !fs.existsSync(dir)) {
      log.warn(`${chat.sessionId}: its folder ${chat.cwd ? short(chat.cwd) : '(unknown)'} is not on this machine.`);
      if (!cwd && ctx.isInteractive()) dir = (await ctx.ask('  Folder to continue it in (must exist; Enter to skip)')).trim();
      if (!dir || !path.isAbsolute(dir) || !fs.existsSync(dir)) { log.warn('  Skipped. Name a folder that exists: 0to1 import --chats --session <id> --cwd <folder>'); failed++; continue; }
    }
    dir = fs.realpathSync(dir);
    if (dir !== chat.cwd) act.copyTranscriptFor(chat, dir); // Claude Code looks for the transcript under the folder it starts in
    const r = await act.resumeChat(ctx, chat, { cwd: dir, fetchImpl: deps.fetchImpl, model });
    if (r.ok) { continued.push({ sessionId: chat.sessionId, chatId: r.chatId, cwd: dir }); if (!json) log.ok(`Continued in the dashboard as chat ${r.chatId} (folder ${short(dir)}). The original conversation is not changed.`); }
    else { failed++; log.err(`${chat.sessionId}: ${r.error}`); }
  }
  if (json) console.log(JSON.stringify({ continued, failed }, null, 2));
  return failed ? 1 : 0;
}

/** Copy the setup from the laptop (bridge). */
export async function laptopFlow(ctx, { yes = false, chats = false, dryRun = false, filesOnly = false, deps = {} } = {}) {
  const { log } = ctx;
  const live = ctx.isInteractive();
  const agree = async (question, def = true) => (yes ? true : live ? ctx.confirm(question, def) : false);
  if (!ctx.get('laptop.host')) { log.err('No laptop is set. Connect it first: 0to1 connect laptop'); return { code: 1, error: 'no laptop is set' }; }
  log.step('Reading the setup of your laptop …');
  const got = act.readLaptop(ctx, { run: deps.run });
  if (!got.ok) { log.err(got.error); return { code: 1, error: got.error }; }
  const { remote, laptop } = got;
  for (const p of remote.problems) log.warn(`Laptop: could not read ${p.file}: ${p.problem}.`);
  const summary = { copied: 0, conflicts: 0, memory: 0, plugins: 0, mcp: 0, chats: 0 };

  // 1. files
  const plan = act.planCopy(remote);
  summary.conflicts = plan.conflicts.length;
  const by = (list, kind) => list.filter((c) => c.kind === kind).map((c) => c.name);
  log.info(`On the laptop: ${plural(remote.skills.length, 'skill')}, ${plural(remote.agents.length, 'agent')}, ${plural(remote.rules.length, 'rule')}, CLAUDE.md: ${remote.claudeMd ? 'yes' : 'no'}.`);
  for (const kind of ['skills', 'agents', 'rules', 'claude-md']) {
    if (by(plan.copy, kind).length) log.info(`  to copy, ${kind}: ${few(by(plan.copy, kind), 12)}`);
    if (by(plan.conflicts, kind).length) log.warn(`already here, ${kind} (yours stay as they are): ${few(by(plan.conflicts, kind), 12)}`);
  }
  for (const r of plan.rejected) log.warn(`"${r.name}" (${r.kind}) is left out: its name has characters that are not allowed.`);
  if (remote.memoryFiles) log.info(`  project memory files on the laptop: ${remote.memoryFiles}`);
  if ((plan.copy.length || remote.memoryFiles) && !dryRun) {
    if (await agree(`  Copy ${plural(plan.copy.length, 'item')}${remote.memoryFiles ? ' and the project memory files' : ''} into ${short(claudeDir())} on this machine? Nothing is replaced.`)) {
      const r = act.copyFromLaptop(ctx, laptop, plan, { run: deps.run });
      summary.copied = r.copied.length;
      for (const f of r.failed) log.err(`${f.kind}: ${f.error}`);
      if (remote.memoryFiles) {
        const m = act.copyMemoryFromLaptop(ctx, laptop, { run: deps.run });
        summary.memory = m.files.length;
        if (!m.ok) log.err(`memory files: ${m.error}`);
      }
      log.ok(`Copied ${plural(r.copied.length, 'item')}${summary.memory ? ` and ${plural(summary.memory, 'project memory file')}` : ''}. Take it back at any time: 0to1 import --undo`);
      if (summary.memory) log.dim('  Fold the memory files into shared memory: 0to1 import --memory');
    } else log.dim(live ? '  Not copied.' : '  Not copied: no terminal to ask. Run it again with --yes.');
  } else if (!plan.copy.length) log.info('  Nothing new to copy.');

  // 2. plugins
  const pp = act.pluginPlan(remote.plugins, listPlugins(claudeDir()));
  if (remote.plugins.length) log.info(`Plugins on the laptop (${remote.plugins.length}): ${few(remote.plugins.map((p) => p.id), 12)}`);
  for (const p of pp.unportable) log.warn(`${p.id}: its marketplace is a local folder on the laptop. Install it by hand.`);
  if (pp.install.length && !dryRun && !filesOnly) {
    if (await agree(`  Install ${plural(pp.install.length, 'plugin')} here with "claude plugin install"? (${few(pp.install.map((p) => p.id), 6)})`)) {
      const known = new Set(Object.keys(readMarkets()));
      const r = act.installPlugins(ctx, pp.install, { knownMarkets: known });
      summary.plugins = r.installed.length;
      if (r.installed.length) log.ok(`Installed ${plural(r.installed.length, 'plugin')}.`);
      for (const f of r.failed) log.err(`${f.id}: ${f.error}`);
    }
  } else if (pp.install.length) log.dim(`  Not installed here yet: ${few(pp.install.map((p) => p.id), 12)}`);

  // 3. MCP servers (Claude Code first, then the Claude Desktop app's)
  const localNames = new Set(Object.keys(rawMcp(claudeJson())));
  const mp = act.mcpPlan(remote.mcpRaw, { localNames, which: ctx.which });
  const codeNames = new Set(mp.map((m) => m.name));
  mp.push(...act.mcpPlan(remote.desktopRaw, { localNames, which: ctx.which, source: 'claude-desktop' }).filter((m) => !codeNames.has(m.name)));
  const addable = mp.filter((m) => m.action === 'add');
  if (mp.length) log.info(`MCP servers on the laptop (${mp.length}):`);
  for (const m of mp) log.info(`  ${m.name}${m.source === 'claude-desktop' ? ' (Claude Desktop app)' : ''}: ${m.action === 'add' ? `can be added${m.secrets.length ? `, needs ${m.secrets.join(', ')}` : ''}${m.note ? ` (${m.note})` : ''}` : `left out: ${m.reason}`}`);
  if (addable.length && !dryRun && !filesOnly) {
    let names = addable.map((m) => m.name);
    if (!yes && live) names = await pickMany(ctx, 'Add which servers to Claude Code on this machine? Keys are asked with hidden input and stay in the Mission Control secret store.', addable.map((m) => ({ name: m.name, note: m.secrets.join(', ') })), names);
    else if (!yes) names = [];
    for (const m of addable.filter((x) => names.includes(x.name))) {
      const sec = await act.collectSecrets(ctx, m.secrets);
      const r = act.registerMcp(ctx, m);
      if (!r.ok) { log.err(`${m.name}: ${r.error}`); continue; }
      summary.mcp++;
      log.ok(`Added the MCP server ${m.name}.`);
      for (const n of sec.missing) log.warn(`${m.name} needs ${n}. Add it: 0to1 secret set ${n} tools`);
    }
  }

  // 4. conversations (only when asked: they can be large)
  if (chats && !dryRun) {
    log.info(`Conversations on the laptop: ${plural(remote.chatFiles, 'file')}, about ${mb(remote.chatKb * 1024)}.`);
    if (remote.chatFiles && (await agree('  Copy them to this machine? Files that are here already are not replaced.', false))) {
      const r = act.copyChatsFromLaptop(ctx, laptop, { run: deps.run });
      summary.chats = r.files.length;
      if (r.ok) log.ok(`Copied ${plural(r.files.length, 'conversation file')}. Continue one: 0to1 import --chats`); else log.err(`Conversations: ${r.error}`);
    }
  } else if (remote.chatFiles) log.dim(`  Conversations on the laptop: ${remote.chatFiles} (about ${mb(remote.chatKb * 1024)}). Copy them: 0to1 import --from laptop --chats`);
  if (dryRun) log.dim('Dry run: nothing was changed.');
  return { code: 0, summary };
}

function readMarkets() {
  try { return JSON.parse(fs.readFileSync(path.join(claudeDir(), 'plugins', 'known_marketplaces.json'), 'utf8')) ?? {}; } catch { return {}; }
}

export async function undoFlow(ctx, { yes = false } = {}) {
  const { log } = ctx;
  const s = act.loadState(ctx.paths);
  if (!s.copied.length && !s.mcpAdded.length) { log.info('Nothing to take back: no copied files and no added MCP servers are recorded.'); return 0; }
  log.info(`Recorded: ${plural(s.copied.length, 'copied item')} in ${short(claudeDir())}, ${plural(s.mcpAdded.length, 'added MCP server')}.`);
  for (const c of s.copied.slice(0, 20)) log.info(`  ${short(c.path)}`);
  if (s.copied.length > 20) log.info(`  … and ${s.copied.length - 20} more`);
  if (!yes && !(ctx.isInteractive() && (await ctx.confirm('  Remove them from this machine?', false)))) { log.dim('  Nothing was removed. Without a terminal, add --yes.'); return yes ? 0 : 1; }
  const r = act.undoImport(ctx);
  log.ok(`Removed ${plural(r.removed.length, 'item')} and ${plural(r.mcpRemoved.length, 'MCP server')}.`);
  for (const f of r.refused) log.warn(`Not removed (outside ~/.claude): ${f}`);
  for (const n of r.mcpFailed) log.warn(`Could not remove the MCP server ${n}. Try: claude mcp remove --scope user ${n}`);
  if (r.plugins.length) log.dim(`  Plugins stay installed (${few(r.plugins)}). Remove one: claude plugin uninstall <name>`);
  log.dim('  Shared memory facts, stored keys and dashboard chats stay.');
  return 0;
}

// ---------- the setup step / `0to1 connect import` ----------
/**
 * run(ctx, o) → { status: 'done' | 'skipped' | 'pending', detail }
 * With a terminal: the inventory, then one question per part (each can be skipped).
 * Without one: MC_IMPORT=local | laptop with safe defaults — fold memories; from the laptop also copy
 * skills, agents, rules and CLAUDE.md without replacing anything. No roles, no private-mode tools,
 * no plugins, no MCP servers, no chats.
 */
export async function runImport(ctx, o = {}) {
  const { log } = ctx;
  const deps = o.deps?.import ?? {};
  if (!ctx.isInteractive()) {
    const src = (process.env.MC_IMPORT ?? '').trim().toLowerCase();
    if (!src) return act.loadState(ctx.paths).completedAt ? done('already imported') : skipped('no value in the environment variable MC_IMPORT');
    if (src !== 'local' && src !== 'laptop') return skipped('MC_IMPORT must be "local" or "laptop"');
    let extra = '';
    if (src === 'laptop') {
      if (!ctx.get('laptop.host')) return skipped('no laptop is set. Run "0to1 connect laptop", then "0to1 import --from laptop"');
      const r = await laptopFlow(ctx, { yes: true, filesOnly: true, deps });
      if (r.code !== 0) return skipped(`the laptop copy failed (${r.error})`);
      extra = `, ${plural(r.summary.copied, 'item')} copied from the laptop`;
    }
    const m = await act.importMemory(ctx);
    act.markComplete(ctx.paths, src);
    return done(`${m.ok ? `${plural(m.copied, 'memory fact')} folded into shared memory` : 'memory not imported'}${extra}`);
  }

  const inv = localInventory(ctx, { chatLimit: 5 });
  printInventory(ctx, inv);
  const onServer = kindOf(ctx) === 'server';
  const laptopSet = !!ctx.get('laptop.host');
  if (isEmpty(inv) && !(onServer && laptopSet)) {
    if (onServer) log.dim('  To copy your setup from your laptop: 0to1 connect laptop, then 0to1 import --from laptop');
    return skipped('nothing to bring in on this machine');
  }
  log.dim('  Dashboard agents on this machine already use your skills, agents, rules, plugins and MCP servers.');
  const parts = [];
  let source = 'local';

  if (onServer && laptopSet) {
    if (await ctx.confirm('  Copy your Claude Code setup from your laptop to this machine?', isEmpty(inv))) {
      const r = await laptopFlow(ctx, { chats: false, deps });
      if (r.code === 0) { source = 'laptop'; parts.push(`laptop: ${plural(r.summary.copied, 'item')}, ${plural(r.summary.plugins, 'plugin')}, ${plural(r.summary.mcp, 'MCP server')}`); }
    }
  } else if (onServer) log.dim('  To copy your setup from your laptop later: 0to1 connect laptop, then 0to1 import --from laptop');

  const now = source === 'laptop' ? localInventory(ctx, { chatLimit: 5 }) : inv;
  if (now.memory.length && (await ctx.confirm(`  Fold ${plural(now.memory.length, 'project memory folder')} into the shared memory of all chats? (copies only)`, true))) {
    const m = await act.importMemory(ctx);
    if (m.ok) { log.ok(`Copied ${plural(m.copied, 'fact')} into shared memory. Skipped ${m.skipped} (same name).`); parts.push(`${plural(m.copied, 'memory fact')}`); } else log.warn(`Memory was not imported: ${m.reason}.`);
  }
  if (now.agents.length && (await ctx.confirm('  Add some of your agents to the dashboard role menu?', false))) {
    await rolesFlow(ctx);
    parts.push(`${plural((ctx.get('roles.userAgents') ?? []).length, 'role')}`);
  }
  if ((now.skills.length || now.mcp.length) && (await ctx.confirm('  Let private sessions use some of your skills and MCP servers?', false))) {
    await privateFlow(ctx);
    parts.push('private-mode tools');
  }
  if (now.chatsTotal) log.dim(`  Continue a past conversation in the dashboard at any time: 0to1 import --chats${o.inSetup ? ' (after "0to1 start")' : ''}`);
  if (!o.inSetup && now.chats.length && (await ctx.confirm('  Continue a past conversation in the dashboard now? (the dashboard must run)', false))) await chatsFlow(ctx, { deps });
  act.markComplete(ctx.paths, source);
  return done(parts.length ? parts.join(', ') : 'looked at, nothing added');
}
