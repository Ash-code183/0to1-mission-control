// What `0to1 import` can do. Each function does one thing, asks nothing and prints nothing:
// the questions and the text live in run.mjs and cli.mjs.
//
// State file <home>/state/import.json (the undo record):
// { version: 1, completedAt: <ISO> | null, source: 'local' | 'laptop' | null,
//   copied:   [{kind: 'skills'|'agents'|'rules'|'claude-md'|'memory'|'chats', name, path, at}],   // files we put into ~/.claude
//   mcpAdded: [{name, at}],                                                              // servers we registered
//   plugins:  [{id, at}],                                                                // plugins we installed
//   chats:    [{sessionId, chatId, cwd, at}] }                                           // conversations continued in the dashboard
// Secret values never go into this file or into config.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDir, readJson, writeJson } from '../../../cli/lib/fsutil.mjs';
import { enabledModules } from '../../../cli/lib/manifest.mjs';
import { linkRoles } from '../../../cli/commands/lib/enginefile.mjs';
import { laptopConfig, validateConfig, sshOptions, target, realRun } from '../../bridge/lib/bridge.mjs';
import {
  SAFE_NAME, SESSION_ID, claudeDir, claudeJson, rawMcp, parsePlugins, describeMcp, cleanUrl,
  listSkills, listAgents,
} from './inventory.mjs';
import { privateBlock } from './private-hook.mjs';

const SECRET_NAME_OK = /^[A-Z][A-Z0-9_]{1,63}$/;
const now = () => new Date().toISOString();

// ---------- state ----------
export const stateFile = (p) => path.join(p.state, 'import.json');

export function loadState(p) {
  let s = {};
  try { s = readJson(stateFile(p), {}) ?? {}; } catch { /* a broken file: start again */ }
  return { version: 1, completedAt: null, source: null, ...s, copied: s.copied ?? [], mcpAdded: s.mcpAdded ?? [], plugins: s.plugins ?? [], chats: s.chats ?? [] };
}
export const saveState = (p, s) => writeJson(stateFile(p), s, 0o600);

export function markComplete(p, source) {
  const s = loadState(p);
  s.completedAt = now();
  s.source = source;
  saveState(p, s);
  return s;
}

// ---------- laptop: read ----------
const MARK = (n) => `@@0to1:${n}@@`;
/** Runs on the laptop (through `sh -s`). It prints names and four config files. It changes nothing. */
export const REMOTE_SCRIPT = `C="$HOME/.claude"
m() { printf '\\n@@0to1:%s@@\\n' "$1"; }
m present; [ -d "$C" ] && echo yes
m skills; for d in "$C"/skills/*/; do [ -f "$d/SKILL.md" ] && basename "$d"; done
m agents; for f in "$C"/agents/*.md; do [ -f "$f" ] && basename "$f"; done
m rules; for f in "$C"/rules/*.md; do [ -f "$f" ] && basename "$f"; done
m claudemd; [ -f "$C/CLAUDE.md" ] && echo yes
m plugins; cat "$C/plugins/installed_plugins.json" 2>/dev/null
m marketplaces; cat "$C/plugins/known_marketplaces.json" 2>/dev/null
m mcp; head -c 8000000 "$HOME/.claude.json" 2>/dev/null
m desktop; cat "$HOME/Library/Application Support/Claude/claude_desktop_config.json" 2>/dev/null || cat "$HOME/.config/Claude/claude_desktop_config.json" 2>/dev/null
m chats; find "$C/projects" -maxdepth 2 -name '*.jsonl' -type f 2>/dev/null | wc -l
find "$C/projects" -maxdepth 2 -name '*.jsonl' -type f -exec du -ck {} + 2>/dev/null | awk '$2=="total"{s+=$1} END{print s+0}'
m memory; find "$C/projects" -maxdepth 3 -path '*/memory/*.md' -type f 2>/dev/null | wc -l
m end
true
`;

export function remoteListArgv(l) {
  return ['ssh', ...sshOptions(), target(l), 'sh -s'];
}

function jsonOr(text, problems, what) {
  const t = text.trim();
  if (!t) return null;
  try {
    const d = JSON.parse(t);
    return d && typeof d === 'object' ? d : null;
  } catch {
    problems.push({ file: what, problem: 'not valid JSON' });
    return null;
  }
}

/**
 * Parse the output of REMOTE_SCRIPT.
 * → { present, skills, agents, rules, claudeMd, plugins, mcpRaw, desktopRaw, memoryFiles, chatFiles, chatKb, problems }
 * mcpRaw / desktopRaw hold secret values (in memory only): never print or store them.
 */
export function parseRemote(stdout) {
  const sec = {};
  let cur = null;
  for (const line of String(stdout).split('\n')) {
    const m = /^@@0to1:([a-z]+)@@$/.exec(line.trim());
    if (m) { cur = m[1]; sec[cur] = []; continue; }
    if (cur) sec[cur].push(line);
  }
  const text = (k) => (sec[k] ?? []).join('\n');
  const names = (k) => (sec[k] ?? []).map((x) => x.trim()).filter(Boolean);
  const problems = [];
  if (!('end' in sec)) problems.push({ file: 'laptop', problem: 'the answer of the laptop is not complete' });
  const [files = '0', kb = '0'] = names('chats');
  const servers = (doc) => (doc?.mcpServers && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers) ? doc.mcpServers : {});
  return {
    present: names('present').includes('yes'),
    skills: names('skills'),
    agents: names('agents'),
    rules: names('rules'),
    claudeMd: names('claudemd').includes('yes'),
    plugins: parsePlugins(jsonOr(text('plugins'), problems, 'plugins/installed_plugins.json'), jsonOr(text('marketplaces'), problems, 'plugins/known_marketplaces.json')),
    mcpRaw: servers(jsonOr(text('mcp'), problems, '~/.claude.json')),
    desktopRaw: servers(jsonOr(text('desktop'), problems, 'claude_desktop_config.json')),
    memoryFiles: Number(names('memory')[0]) || 0,
    chatFiles: Number(files) || 0,
    chatKb: Number(kb) || 0,
    problems,
  };
}

/** Read the laptop's setup over ssh. → { ok, error?, remote? } */
export function readLaptop(ctx, { run = realRun } = {}) {
  const l = laptopConfig(ctx.config);
  const errs = validateConfig(l);
  if (errs.length) return { ok: false, error: errs[0] };
  const r = run(remoteListArgv(l), { input: REMOTE_SCRIPT, timeoutMs: 60_000 });
  if (r.code !== 0) return { ok: false, error: `cannot reach the laptop over ssh (${String(r.stderr).trim().split('\n').pop() || `exit ${r.code}`}). Test it: 0to1 bridge pair` };
  const remote = parseRemote(r.stdout);
  if (!remote.present) return { ok: false, error: 'the laptop has no ~/.claude folder' };
  return { ok: true, remote, laptop: l };
}

// ---------- laptop: copy files ----------
const lexists = (f) => { try { fs.lstatSync(f); return true; } catch { return false; } };
const KINDS = ['skills', 'agents', 'rules'];

/**
 * Decide what to copy. A name that exists on this machine is a conflict and stays as it is.
 * → { copy: [{kind, name}], conflicts: [{kind, name}], rejected: [{kind, name}] }
 */
export function planCopy(remote, localDir = claudeDir()) {
  const plan = { copy: [], conflicts: [], rejected: [] };
  for (const kind of KINDS) for (const name of remote[kind] ?? []) {
    if (!SAFE_NAME.test(name)) plan.rejected.push({ kind, name });
    else if (lexists(path.join(localDir, kind, name))) plan.conflicts.push({ kind, name });
    else plan.copy.push({ kind, name });
  }
  if (remote.claudeMd) (lexists(path.join(localDir, 'CLAUDE.md')) ? plan.conflicts : plan.copy).push({ kind: 'claude-md', name: 'CLAUDE.md' });
  return plan;
}

const rsyncBase = (timeout) => ['rsync', '--ignore-existing', `--timeout=${timeout}`, '--out-format=%n', '-e', `ssh ${sshOptions().join(' ')}`];

/** Pull the named entries of one kind. -L: a skill that is a link on the laptop arrives as real files. Never overwrites, never deletes. */
export function rsyncPullArgv(l, kind, names, localDir) {
  if (kind === 'claude-md') return [...rsyncBase(60), '-tzL', `${target(l)}:.claude/CLAUDE.md`, path.join(localDir, 'CLAUDE.md')];
  const inc = names.filter((n) => SAFE_NAME.test(n)).map((n) => (kind === 'skills' ? `--include=/${n}/***` : `--include=/${n}`));
  return [...rsyncBase(60), '-rptzL', ...inc, '--exclude=*', `${target(l)}:.claude/${kind}/`, `${path.join(localDir, kind)}/`];
}

/** Pull the conversation files (top level of each project only: no subagent logs, no tool output). */
export function rsyncChatsArgv(l, localDir) {
  return [...rsyncBase(300), '-rtz', '--prune-empty-dirs', '--include=/*/', '--include=/*/*.jsonl', '--exclude=*', `${target(l)}:.claude/projects/`, `${path.join(localDir, 'projects')}/`];
}

/** Pull the per-project memory files (projects/<name>/memory/*.md). Never overwrites. */
export function rsyncMemoryArgv(l, localDir) {
  return [...rsyncBase(120), '-rtz', '--prune-empty-dirs', '--include=/*/', '--include=/*/memory/', '--include=/*/memory/*.md', '--exclude=*', `${target(l)}:.claude/projects/`, `${path.join(localDir, 'projects')}/`];
}

/** Run the copy of a plan and write the undo record. → { copied: [{kind, name, path}], failed: [{kind, error}] } */
export function copyFromLaptop(ctx, laptop, plan, { run = realRun, localDir = claudeDir() } = {}) {
  const out = { copied: [], failed: [] };
  for (const kind of [...KINDS, 'claude-md']) {
    const names = plan.copy.filter((c) => c.kind === kind).map((c) => c.name);
    if (!names.length) continue;
    if (kind !== 'claude-md') ensureDir(path.join(localDir, kind)); else ensureDir(localDir);
    const r = run(rsyncPullArgv(laptop, kind, names, localDir), { timeoutMs: 600_000 });
    // 23/24 = some files could not be read (for example a broken link on the laptop): keep what arrived
    if (![0, 23, 24].includes(r.code)) out.failed.push({ kind, error: String(r.stderr).trim().split('\n').pop() || `rsync exit ${r.code}` });
    for (const name of names) {
      const dest = kind === 'claude-md' ? path.join(localDir, 'CLAUDE.md') : path.join(localDir, kind, name);
      if (lexists(dest)) out.copied.push({ kind, name, path: dest });
    }
  }
  if (out.copied.length) {
    const s = loadState(ctx.paths);
    const at = now();
    const seen = new Set(s.copied.map((c) => c.path));
    for (const c of out.copied) if (!seen.has(c.path)) s.copied.push({ ...c, at });
    saveState(ctx.paths, s);
  }
  return out;
}

/** Copy the laptop's per-project memory files (the memory step then folds them into shared memory). → { ok, files, error? } */
export function copyMemoryFromLaptop(ctx, laptop, o = {}) {
  return pullProjects(ctx, laptop, { ...o, kind: 'memory', ext: '.md', argv: rsyncMemoryArgv, timeoutMs: 600_000 });
}

/** Copy the laptop's conversation files. → { ok, files: [relative names], error? } */
export function copyChatsFromLaptop(ctx, laptop, o = {}) {
  return pullProjects(ctx, laptop, { ...o, kind: 'chats', ext: '.jsonl', argv: rsyncChatsArgv, timeoutMs: 1_800_000 });
}

function pullProjects(ctx, laptop, { run = realRun, localDir = claudeDir(), kind, ext, argv, timeoutMs }) {
  ensureDir(path.join(localDir, 'projects'));
  const r = run(argv(laptop, localDir), { timeoutMs });
  const files = String(r.stdout).split('\n').map((x) => x.trim()).filter((x) => x.endsWith(ext) && !x.startsWith('/') && !x.split('/').includes('..'));
  if (files.length) {
    const s = loadState(ctx.paths);
    const at = now();
    const seen = new Set(s.copied.map((c) => c.path));
    for (const f of files) {
      const dest = path.join(localDir, 'projects', f);
      if (!seen.has(dest)) s.copied.push({ kind, name: f, path: dest, at });
    }
    saveState(ctx.paths, s);
  }
  const ok = [0, 23, 24].includes(r.code);
  return { ok, files, error: ok ? '' : String(r.stderr).trim().split('\n').pop() || `rsync exit ${r.code}` };
}

// ---------- plugins ----------
const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** → { install: [plugin], present: [plugin], unportable: [plugin] } (unportable = its marketplace has no source we can add) */
export function pluginPlan(remotePlugins, localPlugins) {
  const have = new Set(localPlugins.map((p) => p.id));
  const plan = { install: [], present: [], unportable: [] };
  for (const p of remotePlugins) {
    if (have.has(p.id)) plan.present.push(p);
    else if (!p.source || !PLUGIN_ID.test(p.id)) plan.unportable.push(p);
    else plan.install.push(p);
  }
  return plan;
}

/** `claude plugin marketplace add <source>` then `claude plugin install <name>@<marketplace>`. → { installed: [id], failed: [{id, error}] } */
export function installPlugins(ctx, list, { knownMarkets = new Set() } = {}) {
  const res = { installed: [], failed: [] };
  const tail = (r) => (String(r.stderr).trim() || String(r.stdout).trim()).split('\n').pop() || `exit ${r.code}`;
  const added = new Set(knownMarkets);
  const badMarket = new Map();
  for (const p of list) {
    if (!added.has(p.marketplace) && !badMarket.has(p.marketplace)) {
      const r = ctx.sh('claude', ['plugin', 'marketplace', 'add', p.source], { timeout: 180_000 });
      if (r.code === 0 || /already/i.test(r.stderr + r.stdout)) added.add(p.marketplace); else badMarket.set(p.marketplace, tail(r));
    }
    if (badMarket.has(p.marketplace)) { res.failed.push({ id: p.id, error: `marketplace: ${badMarket.get(p.marketplace)}` }); continue; }
    const r = ctx.sh('claude', ['plugin', 'install', p.id], { timeout: 300_000 });
    if (r.code === 0) res.installed.push(p.id); else res.failed.push({ id: p.id, error: tail(r) });
  }
  if (res.installed.length) {
    const s = loadState(ctx.paths);
    const at = now();
    for (const id of res.installed) if (!s.plugins.some((x) => x.id === id)) s.plugins.push({ id, at });
    saveState(ctx.paths, s);
  }
  return res;
}

// ---------- MCP servers ----------
/**
 * Decide how each server of another machine can be registered here.
 * → [{ name, source, action: 'add' | 'skip', reason, type, command, args, env: {non-secret}, secrets: [names], url, note }]
 * A secret value never appears in the result: only its variable name.
 */
export function mcpPlan(rawServers, { localNames = new Set(), which = () => null, exists = fs.existsSync, source = 'claude-code' } = {}) {
  const out = [];
  for (const [name, s] of Object.entries(rawServers ?? {})) {
    if (!s || typeof s !== 'object') continue;
    const d = describeMcp(name, s, source);
    const item = { name, source, action: 'add', reason: '', type: d.type, command: '', args: [], env: {}, secrets: [], url: '', note: '' };
    const skip = (reason) => { out.push({ ...item, action: 'skip', reason }); };
    if (!SAFE_NAME.test(name)) { skip('its name has characters that are not allowed'); continue; }
    if (localNames.has(name)) { skip('a server with this name is already here'); continue; }
    if (d.type !== 'stdio') {
      if (d.headers) { skip('it needs a header (a key). Add it by hand: claude mcp add --transport http … --header …'); continue; }
      if (!cleanUrl(s.url)) { skip('its address holds a login or a query string. Add it by hand'); continue; }
      out.push({ ...item, type: d.type === 'sse' ? 'sse' : 'http', url: String(s.url) });
      continue;
    }
    if (!d.command) { skip('it has no command'); continue; }
    if (d.secretArgs) { skip('a secret is in its arguments. Add it by hand and keep the key in: 0to1 secret set <NAME> tools'); continue; }
    const badName = d.secretEnv.find((n) => !SECRET_NAME_OK.test(n));
    if (badName) { skip(`its secret variable ${badName} is not in UPPER_SNAKE_CASE`); continue; }
    let command = d.command;
    if (path.isAbsolute(command) && !exists(command)) {
      const base = path.basename(command);
      if (which(base)) command = base; else item.note = `the program ${base} is not on this machine yet`;
    }
    const env = Object.fromEntries(Object.entries(s.env && typeof s.env === 'object' ? s.env : {}).filter(([k, v]) => typeof v === 'string' && !d.secretEnv.includes(k) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)));
    out.push({ ...item, command, args: (Array.isArray(s.args) ? s.args : []).map(String), env, secrets: d.secretEnv });
  }
  return out;
}

/** The Mission Control CLI entry: MCP servers start through `<this> with-tools …`, so the key stays in our store. */
export const cliEntry = (ctx) => path.join(ctx.app, 'cli', 'bin', '0to1.mjs');

/** Arguments of `claude mcp add` for one planned server. Holds no secret value. */
export function mcpAddArgv(ctx, item) {
  if (item.type !== 'stdio') return ['mcp', 'add', '--scope', 'user', '--transport', item.type, item.name, item.url];
  const env = { ...item.env, MC_HOME: ctx.paths.root };
  return ['mcp', 'add', '--scope', 'user', item.name, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), '--', cliEntry(ctx), 'with-tools', item.command, ...item.args];
}

/** Register one server with Claude Code (user scope) and note it for undo. → { ok, error } */
export function registerMcp(ctx, item) {
  const r = ctx.sh('claude', mcpAddArgv(ctx, item), { timeout: 60_000 });
  if (r.code !== 0) return { ok: false, error: (String(r.stderr).trim() || String(r.stdout).trim()).split('\n').pop() || `exit ${r.code}` };
  const s = loadState(ctx.paths);
  if (!s.mcpAdded.some((x) => x.name === item.name)) s.mcpAdded.push({ name: item.name, at: now() });
  saveState(ctx.paths, s);
  return { ok: true, error: '' };
}

/**
 * Get each secret into the store (tools scope) without showing it: a hidden prompt, or, with no
 * terminal, the environment variable of the same name. `offer(name)` may return a value the user
 * agreed to copy. → { stored: [names], kept: [names], missing: [names] }
 */
export async function collectSecrets(ctx, names, { offer } = {}) {
  const res = { stored: [], kept: [], missing: [] };
  for (const name of [...new Set(names)]) {
    if (ctx.secrets.has(name)) { res.kept.push(name); continue; }
    let v = offer ? await offer(name) : '';
    if (!v) v = await ctx.ask(`  ${name} (hidden, Enter to skip)`, { secret: true, env: name });
    v = String(v ?? '').trim();
    if (!v || /[\r\n]/.test(v)) { res.missing.push(name); continue; }
    ctx.secrets.set('tools', name, v);
    res.stored.push(name);
  }
  return res;
}

// ---------- private mode ----------
/** What can be chosen for private mode. → { skills: [{name, description}], mcp: [{name, blocked: reason|'', secrets: [names]}] } */
export function privateChoices(home = os.homedir()) {
  const raw = rawMcp(claudeJson(home));
  return {
    skills: listSkills(claudeDir(home)),
    mcp: Object.keys(raw).sort().filter((n) => SAFE_NAME.test(n)).map((name) => ({ name, blocked: privateBlock(raw[name]), secrets: describeMcp(name, raw[name], 'claude-code').secretEnv })),
  };
}

/** Store the choice (names only). Unknown and blocked names are dropped. → { skills, mcp, dropped: [names] } */
export function setPrivate(ctx, { skills, mcp }, home = os.homedir()) {
  const c = privateChoices(home);
  const dropped = [];
  const keep = (want, ok) => [...new Set(want)].filter((n) => (ok(n) ? true : (dropped.push(n), false))).sort();
  const res = { dropped };
  if (skills) { res.skills = keep(skills, (n) => c.skills.some((s) => s.name === n)); ctx.set('private.importedSkills', res.skills); }
  if (mcp) { res.mcp = keep(mcp, (n) => c.mcp.some((s) => s.name === n && !s.blocked)); ctx.set('private.importedMcp', res.mcp); }
  return res;
}

/** The value of a secret env variable in the user's own Claude Code config (to copy it into our store after consent). Never print it. */
export function localMcpSecret(name, home = os.homedir()) {
  for (const s of Object.values(rawMcp(claudeJson(home)))) {
    const v = s?.env?.[name];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

// ---------- role menu ----------
/** Store the chosen agents (names only) and link them into the dashboard role menu. → { agents, dropped, links } */
export function setRoles(ctx, names, home = os.homedir()) {
  const have = new Set(listAgents(claudeDir(home)).map((a) => a.name));
  const dropped = [];
  const agents = [...new Set(names)].filter((n) => (SAFE_NAME.test(n) && have.has(n) ? true : (dropped.push(n), false))).sort();
  ctx.set('roles.userAgents', agents);
  let links = { linked: [], kept: [], skipped: [] };
  try { links = linkRoles(ctx.paths, enabledModules(ctx.config, ctx.app), ctx.app); } catch { /* the next start links them */ }
  return { agents, dropped, links };
}

// ---------- memory ----------
/**
 * Fold every per-project memory folder into shared memory with the memory module's migrate.
 * Copies only: sources are never changed, a fact with a name that exists is skipped.
 * → { ok, reason?, dirs: [paths], copied: n, skipped: n }
 */
export async function importMemory(ctx, { home = os.homedir(), dryRun = false } = {}) {
  let facts;
  let roster;
  try {
    facts = await import('../../memory/lib/facts.mjs');
    roster = await import('../../memory/lib/roster.mjs');
  } catch {
    return { ok: false, reason: 'this install has no memory module', dirs: [], copied: 0, skipped: 0 };
  }
  const d = roster.memDirs(ctx.paths.root);
  const dirs = facts.discoverMemoryDirs(claudeDir(home), { exclude: [d.privateDir, d.shared] });
  if (dryRun || !dirs.length) return { ok: true, dirs, copied: 0, skipped: 0 };
  facts.ensureShared(ctx.paths.root);
  const r = facts.migrate(ctx.paths.root, dirs);
  facts.garden(ctx.paths.root);
  return { ok: true, dirs, copied: r.copied.length, skipped: r.skipped.length };
}

// ---------- continue past chats ----------
/** Claude Code's folder name for a working directory. */
export const projectSlug = (dir) => String(dir).replace(/[^A-Za-z0-9]/g, '-');

/** The body of POST /api/chats that continues a conversation. Pure. */
// Same rule as the engine's model check (POST /api/chats rejects anything else).
export const MODEL_RE = /^[A-Za-z0-9._:/-]{1,80}$/;

export function chatRequestBody(chat, cwd = chat.cwd, model = null) {
  if (!SESSION_ID.test(chat.sessionId ?? '')) throw new Error('not a session id');
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('the conversation has no folder');
  if (model && !MODEL_RE.test(model)) throw new Error(`not a model name: ${model}`);
  const label = (chat.prompt || 'Continued chat').replace(/\s+/g, ' ').trim();
  const body = { label: label.length > 48 ? `${label.slice(0, 47)}…` : label, cwd, resume_session_id: chat.sessionId.toLowerCase() };
  if (model) body.model = model;   // continue on another model (a provider or private model) instead of the default
  return body;
}

/**
 * Make a conversation usable from another folder: copy its transcript into that folder's project
 * folder (Claude Code stores transcripts per folder). Never overwrites, never changes the original.
 */
export function copyTranscriptFor(chat, newCwd, home = os.homedir()) {
  const dest = path.join(claudeDir(home), 'projects', projectSlug(newCwd), `${chat.sessionId}.jsonl`);
  if (path.resolve(dest) === path.resolve(chat.file) || fs.existsSync(dest)) return dest;
  ensureDir(path.dirname(dest));
  fs.copyFileSync(chat.file, dest, fs.constants.COPYFILE_EXCL);
  return dest;
}

/**
 * Create a dashboard chat that continues `chat` (as a fork: the original transcript stays as it is).
 * → { ok, chatId?, error? }. An engine that does not know resume_session_id answers without
 * `resumed_from`: the fresh chat it made is deleted again and the result says so.
 */
export async function resumeChat(ctx, chat, { cwd = chat.cwd, model = null, fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  let body;
  try { body = chatRequestBody(chat, cwd, model); } catch (err) { return { ok: false, error: err.message }; }
  if (!fs.existsSync(cwd)) return { ok: false, error: `the folder ${cwd} is not on this machine` };
  const base = ctx.engine.url();
  const call = async (method, route, json) => {
    const res = await fetchImpl(base + route, { method, headers: json ? { 'content-type': 'application/json' } : {}, body: json ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    let doc = null;
    try { doc = await res.json(); } catch { /* no body */ }
    return { status: res.status, doc };
  };
  let r;
  try { r = await call('POST', '/api/chats', body); } catch { return { ok: false, error: 'the dashboard does not answer. Start it: 0to1 start' }; }
  if (r.status !== 201 || !r.doc?.id) return { ok: false, error: `the dashboard refused the chat (${r.doc?.error || `HTTP ${r.status}`})` };
  if (r.doc.resumed_from !== body.resume_session_id) {
    try { await call('DELETE', `/api/chats/${encodeURIComponent(r.doc.id)}`); } catch { /* best effort */ }
    return { ok: false, error: 'this engine build cannot continue chats yet. Update it: 0to1 update' };
  }
  const s = loadState(ctx.paths);
  s.chats.push({ sessionId: body.resume_session_id, chatId: r.doc.id, cwd, at: now() });
  saveState(ctx.paths, s);
  return { ok: true, chatId: r.doc.id };
}

// ---------- undo ----------
/**
 * Take back what an import put on this machine: copied files (only inside ~/.claude) and MCP
 * registrations. Plugins, shared memory facts and dashboard chats stay (the result names them).
 * → { removed: [paths], missing: [paths], refused: [paths], mcpRemoved: [names], mcpFailed: [names], plugins: [ids] }
 */
export function undoImport(ctx, { home = os.homedir() } = {}) {
  const s = loadState(ctx.paths);
  const root = claudeDir(home);
  const res = { removed: [], missing: [], refused: [], mcpRemoved: [], mcpFailed: [], plugins: s.plugins.map((p) => p.id) };
  for (const c of s.copied) {
    const rel = path.relative(root, path.resolve(c.path));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).length < (c.kind === 'claude-md' ? 1 : 2)) { res.refused.push(c.path); continue; }
    if (!lexists(c.path)) { res.missing.push(c.path); continue; }
    fs.rmSync(c.path, { recursive: true, force: true });
    res.removed.push(c.path);
  }
  for (const m of s.mcpAdded) {
    const r = ctx.sh('claude', ['mcp', 'remove', '--scope', 'user', m.name], { timeout: 60_000 });
    (r.code === 0 ? res.mcpRemoved : res.mcpFailed).push(m.name);
  }
  s.copied = s.copied.filter((c) => res.refused.includes(c.path));
  s.mcpAdded = s.mcpAdded.filter((m) => res.mcpFailed.includes(m.name));
  saveState(ctx.paths, s);
  return res;
}
