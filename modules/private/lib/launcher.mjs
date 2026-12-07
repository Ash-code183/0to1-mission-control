// Private-mode launcher: start Claude Code on a private model with no data going to Anthropic.
//
// Privacy layers (all of them apply to every launch):
//   1. Credentials: every key, token, secret and all ANTHROPIC_* / CLAUDE_* / AWS_* variables are removed
//      from the environment. The only credential the session gets is the local proxy's own access key.
//   2. Config: an isolated Claude config folder (<home>/private/claude): no account login, no hooks, no
//      global instructions, its own transcripts. Telemetry, error reports, updates and surveys are off.
//      Memory goes to <home>/private/memory, apart from normal chats. Only our MCP config is loaded.
//   3. Network: all HTTPS goes through the egress guard, which blocks Anthropic / Claude / Statsig /
//      Sentry / Datadog hosts and logs each host to <home>/private/egress.log.
// We do NOT pass --bare: it removes the Task tool (no subagents). The layers above keep the session private.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { privateSkillDirs } from '../../packs/lib/install.mjs';
import { ensureDir, readJson, writeJson } from '../../../cli/lib/fsutil.mjs';
import { enabledModules } from '../../../cli/lib/manifest.mjs';
import { proxyUrl, masterKey } from './proxy.mjs';
import { DEFAULT_CONTEXT } from './models.mjs';

const MODULE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GUARD = path.join(MODULE_DIR, 'lib', 'egress_guard.py');
const SHIM_MARK = '0to1-router-shim';

// WebSearch runs on Anthropic's servers. SendMessage / ListAgents could pass private text to a
// non-private session. Workflow / Cron* / ScheduleWakeup / RemoteTrigger start cloud agents.
export const DISALLOWED_TOOLS = ['WebSearch', 'SendMessage', 'ListAgents', 'Workflow', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'RemoteTrigger'];
// Print mode trims Glob and Grep from the default tool set. Listing them adds them back (it restricts nothing).
export const ALLOWED_TOOLS = ['Glob', 'Grep'];

export const privatePaths = (ctx) => ({
  root: ctx.paths.private,
  claude: path.join(ctx.paths.private, 'claude'), //     CLAUDE_CONFIG_DIR
  memory: path.join(ctx.paths.private, 'memory'), //     autoMemoryDirectory
  sticky: path.join(ctx.paths.private, 'sticky.d'),
  egressLog: path.join(ctx.paths.private, 'egress.log'),
  settings: path.join(ctx.paths.private, 'settings.json'),
  mcp: path.join(ctx.paths.private, 'mcp.json'),
  plugin: path.join(ctx.paths.private, 'plugin'),
});

// ---------- layer 1: environment ----------

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;
const SECRET_PREFIX = /^(AWS_|ANTHROPIC_|CLAUDE_|CLAUDECODE$)/;
const PROXY_VARS = /^(https?_proxy|all_proxy|no_proxy)$/i;

/** A copy of env without credentials, Claude/Anthropic settings and proxy settings. */
export function stripEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (SECRET_NAME.test(k) || SECRET_PREFIX.test(k) || PROXY_VARS.test(k)) continue;
    out[k] = v;
  }
  return out;
}

/** The full environment of a private session (pure). */
export function privateEnv(baseEnv, { proxy, token, served, context = DEFAULT_CONTEXT, think = false, guardPort, configDir }) {
  const guard = `http://127.0.0.1:${guardPort}`;
  return {
    ...stripEnv(baseEnv),
    HTTPS_PROXY: guard, HTTP_PROXY: guard, https_proxy: guard, http_proxy: guard,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_BASE_URL: proxy,
    // Both set, so Claude Code never looks for an account login or a keychain entry.
    ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_API_KEY: token,
    ANTHROPIC_MODEL: served,
    ANTHROPIC_DEFAULT_OPUS_MODEL: served, ANTHROPIC_DEFAULT_SONNET_MODEL: served, ANTHROPIC_DEFAULT_HAIKU_MODEL: served,
    ANTHROPIC_SMALL_FAST_MODEL: served, CLAUDE_CODE_SUBAGENT_MODEL: served,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(context),
    // A thinking model needs room for its reasoning and for the answer.
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: think ? '32000' : '16000',
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_BUG_COMMAND: '1', DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1', DISABLE_COST_WARNINGS: '1',
  };
}

// ---------- layer 2: config files ----------

export function writeSettings(ctx) {
  const pp = privatePaths(ctx);
  ensureDir(pp.memory, 0o700);
  writeJson(pp.settings, privateSettings(ctx), 0o600);
  return pp.settings;
}

/**
 * Private session settings. All private chats share one memory (autoMemoryDirectory). A local hook
 * gives them a READ-ONLY view of the normal chats' shared memory (config private.readNormalMemory,
 * default on) and gives subagents both indexes (subagents never load auto memory). A PreToolUse guard
 * blocks writes into the normal memory: normal chats run on Claude, so private → normal would leak.
 */
export function privateSettings(ctx, node = process.execPath) {
  const pp = privatePaths(ctx);
  const bridge = path.join(ctx.app, 'modules', 'private', 'hooks', 'memory-bridge.mjs');
  const normal = path.join(ctx.paths.memory, 'shared');
  const readNormal = ctx.get('private.readNormalMemory') === false ? '0' : '1';
  const q = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
  const cmd = (event) => ({
    type: 'command',
    command: `${q(node)} ${q(bridge)} --event ${event} --priv ${q(pp.memory)} --normal ${q(normal)} --read-normal ${readNormal}`,
    timeout: 5,
  });
  return {
    skipDangerousModePermissionPrompt: true,
    autoMemoryDirectory: pp.memory,
    hooks: {
      SessionStart: [{ matcher: 'startup|resume|clear|compact|fork', hooks: [cmd('session')] }],
      SubagentStart: [{ hooks: [cmd('subagent')] }],
      PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit|Bash', hooks: [cmd('pretool')] }],
    },
  };
}

/** Pre-accept onboarding and folder trust in the PRIVATE config only, so an engine chat never stalls on a dialog. */
export function prepareClaudeConfig(ctx, cwd, proxyKey = null) {
  const pp = privatePaths(ctx);
  ensureDir(pp.claude, 0o700);
  fs.chmodSync(pp.root, 0o700);
  const file = path.join(pp.claude, '.claude.json');
  let doc = {};
  try { doc = readJson(file, {}); } catch { /* damaged file: start again */ }
  doc.hasCompletedOnboarding = true;
  doc.bypassPermissionsModeAccepted = true;
  doc.theme ??= 'dark';
  const proj = ((doc.projects ??= {})[cwd] ??= {});
  proj.hasTrustDialogAccepted = true;
  proj.hasCompletedProjectOnboarding = true;
  // Claude asks once per custom API key ("Detected a custom API key … use it?"). The only key here is
  // our own local proxy key, so approve exactly that one (Claude records approvals by the last 20
  // characters) in this private config only.
  if (proxyKey) {
    const tail = String(proxyKey).slice(-20);
    const r = (doc.customApiKeyResponses ??= {});
    r.approved = [...new Set([...(r.approved ?? []), tail])];
    r.rejected = (r.rejected ?? []).filter((x) => x !== tail);
  }
  writeJson(file, doc, 0o600);
  return pp.claude;
}

/**
 * MCP servers for private mode. Source, first that exists:
 *   1. the tools module (when enabled): modules/tools/servers.mjs — its SERVERS list filtered by
 *      eligible(), or an mcpServers(ctx, {profile:'private'}) function when it exports one
 *   2. <home>/private/mcp.servers.json  ({"mcpServers": {...}} or the bare map)
 * A server that needs a key starts through `0to1 with-tools`, because the session itself holds no keys.
 * A server marked `private: false` is left out.
 */
export async function mcpServers(ctx) {
  const cli = path.join(ctx.app, 'cli', 'bin', '0to1.mjs');
  const viaTools = (command, args = []) => ({ command: process.execPath, args: [cli, 'with-tools', command, ...args], env: { MC_HOME: ctx.paths.root } });
  let servers = null;
  const mod = path.join(ctx.app, 'modules', 'tools', 'servers.mjs');
  if ((ctx.config?.modules?.enabled ?? []).includes('tools') && fs.existsSync(mod)) {
    try {
      const m = await import(pathToFileURL(mod).href);
      if (typeof m.mcpServers === 'function') servers = await m.mcpServers(ctx, { profile: 'private' });
      else if (Array.isArray(m.SERVERS)) {
        const list = typeof m.eligible === 'function' ? m.eligible((name) => ctx.secrets.has(name), { home: ctx.paths.root }) : m.SERVERS;
        servers = Object.fromEntries(list.map((s) => [s.name, s.bin
          // a local program: private mode runs its private variant (egress guard / blocked hosts)
          ? { command: path.join(ctx.paths.bin, s.privateBin || s.bin), args: [...(s.args ?? [])], private: s.private }
          : { command: 'npx', args: ['-y', s.pkg, ...(s.args ?? [])], secrets: s.key ? [s.key] : [], private: s.private }]));
      }
    } catch (err) {
      ctx.log.warn(`tools module: MCP servers not loaded (${err.message})`);
    }
  }
  if (!servers) {
    const user = readJson(path.join(ctx.paths.private, 'mcp.servers.json'), {});
    servers = user.mcpServers ?? user;
  }
  servers = { ...(await importedMcp(ctx)), ...(servers ?? {}) }; // on a name clash, ours wins
  const out = {};
  for (const [name, s] of Object.entries(servers ?? {})) {
    if (!s || s.private === false) continue;
    const { secrets, withTools, private: _p, ...rest } = s;
    const wrapped = (rest.args ?? []).includes('with-tools');
    out[name] = rest.command && (withTools || secrets?.length) && !wrapped ? { ...rest, ...viaTools(rest.command, rest.args), env: { ...rest.env, MC_HOME: ctx.paths.root } } : rest;
  }
  return out;
}

/**
 * The user's own MCP servers chosen with `0to1 import --private` (config private.importedMcp, names
 * only). The definitions come from the user's Claude Code config at launch time; secret values are
 * left out and reach the server through `0to1 with-tools`. No import module, or no choice: {}.
 */
async function importedMcp(ctx) {
  const names = ctx.get('private.importedMcp') ?? [];
  const mod = path.join(ctx.app, 'modules', 'import', 'lib', 'private-hook.mjs');
  if (!Array.isArray(names) || !names.length || !fs.existsSync(mod)) return {};
  try {
    return (await import(pathToFileURL(mod).href)).privateMcp(names, { home: os.homedir() });
  } catch (err) {
    ctx.log.warn(`imported MCP servers not loaded (${err.message})`);
    return {};
  }
}

export async function writeMcpConfig(ctx) {
  const file = privatePaths(ctx).mcp;
  writeJson(file, { mcpServers: await mcpServers(ctx) }, 0o600);
  return file;
}

// Skills that must not run in a private session unless the user opts in:
// they start other agents or write memory files that normal sessions read.
export const SKILLS_EXCLUDED = ['dispatch-cursor', 'feedback-harness', 'llm-council'];

/**
 * Build the private skills plugin: <home>/private/plugin/skills/<name> → links to the enabled modules'
 * skills. Left out: SKILLS_EXCLUDED, config private.skillsExclude, and any skill whose SKILL.md front
 * matter says `private: false`.
 */
export function syncSkills(ctx) {
  const pp = privatePaths(ctx);
  const skillsDir = ensureDir(path.join(pp.plugin, 'skills'));
  ensureDir(path.join(pp.plugin, '.claude-plugin'));
  fs.copyFileSync(path.join(MODULE_DIR, 'plugin', '.claude-plugin', 'plugin.json'), path.join(pp.plugin, '.claude-plugin', 'plugin.json'));
  const deny = new Set([...SKILLS_EXCLUDED, ...(ctx.get('private.skillsExclude') ?? [])]);
  const allow = new Set(ctx.get('private.skillsInclude') ?? []);
  const want = new Map();
  for (const m of enabledModules(ctx.config, ctx.app)) {
    for (const pattern of m.claude?.skills ?? []) {
      const base = path.join(m.dir, pattern.replace(/\/?\*$/, ''));
      const dirs = pattern.endsWith('*') ? (fs.existsSync(base) ? fs.readdirSync(base).map((n) => path.join(base, n)) : []) : [base];
      for (const dir of dirs) {
        const name = path.basename(dir);
        const skill = path.join(dir, 'SKILL.md');
        if (name.startsWith('.') || !fs.existsSync(skill)) continue;
        if (deny.has(name) && !allow.has(name)) continue;
        const head = fs.readFileSync(skill, 'utf8').split(/^---\s*$/m)[1] ?? '';
        if (/^private:\s*false\s*$/m.test(head)) continue;
        want.set(name, dir);
      }
    }
  }
  // The user's own skills chosen with `0to1 import --private` (names only). A module skill of the same name wins.
  for (const name of ctx.get('private.importedSkills') ?? []) {
    const dir = path.join(os.homedir(), '.claude', 'skills', String(name));
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(name)) || want.has(name) || !fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
    want.set(name, dir);
  }
  // Skill packs the user turned on for private mode (`0to1 packs private <id> on`). Module skills win.
  try {
    for (const s of privateSkillDirs(ctx)) if (!want.has(s.name) && (!deny.has(s.name) || allow.has(s.name))) want.set(s.name, s.dir);
  } catch (err) { ctx.log?.warn?.(`private skill packs not linked: ${err.message}`); }
  for (const name of fs.readdirSync(skillsDir)) {
    const link = path.join(skillsDir, name);
    if (fs.lstatSync(link).isSymbolicLink() && want.get(name) !== fs.readlinkSync(link)) fs.unlinkSync(link);
  }
  for (const [name, dir] of want) {
    const link = path.join(skillsDir, name);
    if (!fs.existsSync(link)) fs.symlinkSync(dir, link);
  }
  return [...want.keys()].sort();
}

/** Text for --append-system-prompt: model line + context file (+ the worker prompt for engine tasks). */
export function systemPrompt(ctx, { name, spec, env = process.env }) {
  const parts = [`YOUR MODEL: ${name} (${spec.label || name}). Vision: ${spec.vision ? 'yes' : 'no'}.`];
  const user = path.join(ctx.paths.private, 'context.txt'); // the user's own version wins
  const file = fs.existsSync(user) ? user : path.join(MODULE_DIR, 'context.txt');
  parts.push(fs.readFileSync(file, 'utf8').trim());
  const worker = path.join(ctx.app, 'modules', 'roles', 'worker.md');
  if (env.OCTOMUX_TASK_ID && fs.existsSync(worker)) parts.push(fs.readFileSync(worker, 'utf8').trim()); // engine-internal variable
  return parts.join('\n\n');
}

/** argv for the real claude (pure). */
export function claudeArgs({ settings, mcp, plugin, sysprompt, lean = false, userArgs = [] }) {
  const extra = lean
    ? ['--strict-mcp-config', '--disable-slash-commands'] // smallest prompt: built-in tools only
    : ['--mcp-config', mcp, '--strict-mcp-config', '--plugin-dir', plugin, '--append-system-prompt', sysprompt];
  return ['--settings', settings, ...extra, '--effort', 'medium', '--allowedTools', ...ALLOWED_TOOLS, '--disallowedTools', ...DISALLOWED_TOOLS, ...userArgs];
}

// ---------- the real claude ----------

function isShim(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(200);
    const n = fs.readSync(fd, buf, 0, 200, 0);
    fs.closeSync(fd);
    return buf.subarray(0, n).includes(SHIM_MARK);
  } catch {
    return false;
  }
}

/** The real claude program: never our model shim (the shim would send a private folder back to us). */
export function findRealClaude(ctx, env = process.env) {
  const ok = (f) => {
    try { const st = fs.statSync(f); return st.isFile() && (st.mode & 0o111) && !isShim(f); } catch { return false; }
  };
  if (env.MC_REAL_CLAUDE && ok(env.MC_REAL_CLAUDE)) return env.MC_REAL_CLAUDE;
  // Pinned by `0to1 start`: agent terminals can be login shells whose PATH misses it.
  try {
    const pin = fs.readFileSync(path.join(ctx.paths.bin, '.real-claude'), 'utf8').trim();
    if (pin && ok(pin)) return pin;
  } catch { /* no pin yet */ }
  for (const dir of (env.PATH || '').split(':')) {
    if (path.resolve(dir || '.') === path.resolve(ctx.paths.bin)) continue;
    const f = path.join(dir || '.', 'claude');
    if (ok(f)) return f;
  }
  return null;
}

// ---------- layer 3: egress guard ----------

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

/** Start the guard on a free local port. → {port, proc}. Throws when it does not come up. */
export async function startGuard(ctx, { python = 'python3' } = {}) {
  const pp = privatePaths(ctx);
  ensureDir(pp.root, 0o700);
  const port = await freePort();
  const proc = spawn(python, ['-I', GUARD, String(port), pp.egressLog], { stdio: ['ignore', 'ignore', 'inherit'], env: { PATH: process.env.PATH || '/usr/bin:/bin' } });
  let dead = false;
  proc.once('exit', () => { dead = true; });
  proc.once('error', () => { dead = true; });
  for (let i = 0; i < 25 && !dead; i++) {
    if (await canConnect(port)) return { port, proc };
    await new Promise((r) => setTimeout(r, 200));
  }
  try { proc.kill(); } catch { /* already gone */ }
  throw new Error('the network guard did not start (python3 is required). Private session not started.');
}

// ---------- launch ----------

/**
 * Run a private session and wait for it. → exit code.
 * model = {name, spec} from resolveModel(). Never falls back to a normal Claude session.
 */
export async function launch(ctx, model, userArgs, { env = process.env, cwd = process.cwd() } = {}) {
  const real = findRealClaude(ctx, env);
  if (!real) throw new Error('cannot find the claude program on PATH. Install Claude Code first.');
  const pp = privatePaths(ctx);
  const lean = env.MC_PRIVATE_LEAN === '1';
  const token = masterKey(ctx);
  const settings = writeSettings(ctx);
  const configDir = prepareClaudeConfig(ctx, cwd, token);
  const mcp = lean ? null : await writeMcpConfig(ctx);
  if (!lean) {
    try { syncSkills(ctx); } catch (err) { ctx.log.warn(`private skills not refreshed: ${err.message}`); }
  }
  const sysprompt = lean ? '' : systemPrompt(ctx, { ...model, env });
  const args = claudeArgs({ settings, mcp, plugin: pp.plugin, sysprompt, lean, userArgs });

  const guard = await startGuard(ctx);
  const stopGuard = () => { try { guard.proc.kill(); } catch { /* gone */ } };
  process.once('exit', stopGuard);
  const childEnv = privateEnv(env, {
    proxy: proxyUrl(ctx), token, served: model.name, context: model.spec.context || DEFAULT_CONTEXT,
    think: model.spec.think === true, guardPort: guard.port, configDir,
  });
  childEnv.MC_HOME = ctx.paths.root;
  childEnv.MC_APP = ctx.app;
  // Launch log: time, model, folder. No prompt text.
  ensureDir(ctx.paths.logs);
  fs.appendFileSync(path.join(ctx.paths.logs, 'model-usage.log'), `${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}\tmodel=private:${model.name}\tcwd=${cwd}\n`);

  return await new Promise((resolve, reject) => {
    const child = spawn(real, args, { stdio: 'inherit', env: childEnv, cwd });
    const forward = (sig) => { try { child.kill(sig); } catch { /* gone */ } };
    const onInt = () => {}; // Ctrl-C goes to the session (same terminal group); we wait for it to end
    const onTerm = () => forward('SIGTERM');
    const onHup = () => forward('SIGHUP');
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm); process.on('SIGHUP', onHup);
    const done = () => {
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm); process.off('SIGHUP', onHup);
      stopGuard();
    };
    child.once('error', (err) => { done(); reject(err); });
    child.once('exit', (code, signal) => { done(); resolve(code ?? (signal ? 128 : 1)); });
  });
}
