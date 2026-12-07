// `0to1 setup` — guided onboarding. Safe to run again: it asks only for what is missing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadModules, enabledModules, importModuleFile } from '../lib/manifest.mjs';
import { DEFAULTS, getKey, parseValue } from '../lib/config.mjs';
import { log, color } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { ensureHome, appVersion, machineKind, loadSetupState, saveSetupState } from './lib/home.mjs';
import { checkPrereqs } from './lib/prereqs.mjs';
import { installEngine, writeEngineManifest, releaseUrl } from './lib/enginefile.mjs';
import { wantedLinks, applyLinks, removeLinks, claudeDir } from './lib/links.mjs';
import { installedMode } from './lib/svc.mjs';
import { runInstall as installServiceCmd } from './service.mjs';
import { runDoctor, printDoctor } from './doctor.mjs';

// Built-in doctor checks that never make setup fail.
const NON_BLOCKING = new Set(['disk space', 'engine reachable']);

export const CLAUDE_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';

/** Every environment variable setup reads. Shown by `0to1 setup --help`. */
export const ENV_VARS = [
  ['MC_HOME', 'Home folder of this install. Default: ~/.0to1'],
  ['MC_NONINTERACTIVE', '1 = ask nothing (the same as --yes)'],
  ['MC_MODULES', 'Modules to turn on: a comma list of ids, or "all", or "default". Required modules are always on.'],
  ['MC_OWNER_NAME', 'Your name (owner.name). Default: your user name'],
  ['MC_TIMEZONE', 'Your timezone (owner.timezone). Default: the system timezone'],
  ['MC_BIND', 'Address the dashboard listens on (server.bind). Default: 127.0.0.1'],
  ['MC_PORT', 'Dashboard port (server.port). Default: 7777'],
  ['MC_MACHINE', '"server" or "laptop". Default: detected'],
  [CLAUDE_TOKEN, 'Claude token from "claude setup-token". Stored as a core secret.'],
  ['MC_CFG_<KEY>', 'A module setting. The key in upper case, dots as underscores: telegram.ownerId → MC_CFG_TELEGRAM_OWNERID'],
  ['<SECRET_NAME>', 'A secret that a module declares, under its own name. Example: TAVILY_API_KEY'],
  ['MC_ENGINE_BIN', 'Path of an engine binary to install (the same as --engine-bin)'],
  ['MC_SKIP_ENGINE', '1 = do not install the engine binary'],
  ['MC_REPO', 'GitHub repository to download the engine from. Default: Ash-code183/0to1-mission-control'],
  ['MC_LINK_CLAUDE', '0 = do not link agents, skills and rules into ~/.claude. Default with --yes: link'],
  ['MC_INSTALL_SERVICE', '1 = install the boot service. Default with --yes: no'],
  ['MC_SERVICE_MODE', 'Force the service type: systemd-user, systemd-system or launchd'],
  ['MC_REGISTER_MCP', '0 = the tools module does not register MCP servers with Claude Code'],
];

const envName = (key) => `MC_CFG_${key.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}`;
const envSet = (name) => process.env[name] !== undefined && process.env[name] !== '';
const title = (n, text) => console.log(`\n${color.bold(`${n}. ${text}`)}`);

// ── (a) prerequisites ─────────────────────────────────────────────────────────
async function stepPrereqs(ctx) {
  title(1, 'Check the programs Mission Control needs');
  const checks = checkPrereqs(ctx);
  for (const c of checks) {
    if (!c.ok) log.err(`${c.name}: ${c.detail}`);
    else if (c.warn) log.warn(`${c.name}: ${c.detail}`);
    else log.ok(`${c.name}: ${c.detail}`);
    if ((!c.ok || c.warn) && c.fix) console.log(`    Install: ${c.fix}`);
  }
  const failed = checks.filter((c) => !c.ok);
  if (!failed.length) return true;
  log.err(`Missing: ${failed.map((c) => c.name).join(', ')}. Install them, then run "0to1 setup" again.`);
  if (ctx.isInteractive() && (await ctx.confirm('Continue anyway?', false))) return true;
  return false;
}

// ── (c) modules ───────────────────────────────────────────────────────────────
async function stepModules(ctx, state, { reconfigure }) {
  title(3, 'Choose modules');
  const all = loadModules(ctx.app);
  const seen = new Set(state.seenModules ?? []);
  const on = new Set(ctx.config.modules.enabled ?? []);
  const fromEnv = envSet('MC_MODULES') ? process.env.MC_MODULES.split(',').map((s) => s.trim()).filter(Boolean) : null;
  for (const m of all) {
    if (m.required) { on.add(m.id); log.ok(`${m.title}: ${m.description} ${color.dim('(always on)')}`); continue; }
    let want;
    if (fromEnv) want = fromEnv.includes('all') || fromEnv.includes(m.id) || (fromEnv.includes('default') && !!m.default);
    else if (seen.has(m.id) && !reconfigure) want = on.has(m.id);
    else {
      const def = seen.has(m.id) ? on.has(m.id) : !!m.default;
      if (ctx.isInteractive()) console.log(`\n  ${color.bold(m.title)}: ${m.description}`);
      want = await ctx.confirm(`  Turn on ${m.title}?`, def);
    }
    if (want) on.add(m.id); else on.delete(m.id);
    if (!ctx.isInteractive() || (seen.has(m.id) && !reconfigure)) log.info(`  ${want ? color.green('on ') : color.dim('off')} ${m.title}: ${m.description}`);
  }
  // a module that needs another module turns it on
  for (let changed = true; changed;) {
    changed = false;
    for (const m of all) if (on.has(m.id)) for (const dep of m.requires?.modules ?? []) {
      if (!on.has(dep) && all.some((x) => x.id === dep)) { on.add(dep); changed = true; log.info(`  ${color.green('on ')} ${dep} (needed by ${m.id})`); }
    }
  }
  ctx.set('modules.enabled', all.filter((m) => on.has(m.id)).map((m) => m.id));
  state.seenModules = all.map((m) => m.id);
}

// ── (d) basic config ──────────────────────────────────────────────────────────
function validBind(v) {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(v) || v === 'localhost' || v === '::1' || v === '::' ? null : 'use an IP address, for example 127.0.0.1';
}
function validPort(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? null : 'use a number from 1 to 65535';
}

function warnOpenBind() {
  log.warn(color.bold('WARNING: bind 0.0.0.0 opens the dashboard to every network this machine is on.'));
  log.warn('The dashboard has no login. Anyone who reaches the port controls your agents.');
  log.warn('Safer: keep 127.0.0.1 and use an SSH tunnel or a private network (VPN).');
}

async function stepBasic(ctx, state, { reconfigure }) {
  title(4, 'Basic settings');
  const fresh = reconfigure || !state.basicDone;
  const cfg = ctx.config;
  const field = async (key, label, env, def, validate) => {
    if (!fresh && !envSet(env)) return;
    const v = await ctx.ask(label, { default: String(def ?? ''), env, validate });
    ctx.set(key, typeof getKey(DEFAULTS, key) === 'number' ? Number(v) : v);
  };
  let user = '';
  try { user = os.userInfo().username; } catch { /* no passwd entry */ }
  await field('owner.name', 'Your name', 'MC_OWNER_NAME', cfg.owner.name || user);
  await field('owner.timezone', 'Your timezone', 'MC_TIMEZONE', cfg.owner.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  await field('server.bind', 'Address the dashboard listens on', 'MC_BIND', cfg.server.bind, validBind);
  await field('server.port', 'Dashboard port', 'MC_PORT', cfg.server.port, validPort);
  if (ctx.config.server.bind === '0.0.0.0') {
    warnOpenBind();
    if (ctx.isInteractive() && fresh && !(await ctx.confirm('Keep 0.0.0.0?', false))) {
      ctx.set('server.bind', '127.0.0.1');
      log.ok('The dashboard listens on 127.0.0.1.');
    }
  }
  state.basicDone = true;
  log.ok(`Owner ${ctx.config.owner.name || '(not set)'}, timezone ${ctx.config.owner.timezone}, dashboard at ${ctx.engine.url()}`);
}

// ── (e) Claude auth ───────────────────────────────────────────────────────────
/** Is the `claude` CLI logged in? Looks only at whether credentials exist, never at their content. */
export function detectClaudeLogin(ctx) {
  const dir = process.env.CLAUDE_CONFIG_DIR || claudeDir();
  if (fs.existsSync(path.join(dir, '.credentials.json'))) return { loggedIn: true, how: 'login file' };
  if (ctx.platform === 'darwin' && ctx.sh('security', ['find-generic-password', '-s', 'Claude Code-credentials'], { timeout: 10000 }).code === 0) {
    return { loggedIn: true, how: 'keychain' };
  }
  if (ctx.which('claude') && ctx.sh('claude', ['auth', 'status'], { timeout: 20000 }).code === 0) return { loggedIn: true, how: 'claude auth status' };
  return { loggedIn: false };
}

async function stepClaudeAuth(ctx, { reconfigure }) {
  title(5, 'Connect your Claude account');
  const has = ctx.secrets.has(CLAUDE_TOKEN);
  if (has && !reconfigure && !envSet(CLAUDE_TOKEN)) { log.ok('A Claude token is stored.'); return; }
  const kind = machineKind();
  const login = detectClaudeLogin(ctx);
  if (kind === 'laptop' && login.loggedIn && !envSet(CLAUDE_TOKEN) && !has) {
    log.ok('Claude Code is already logged in on this machine. Agents use that login.');
    if (!ctx.isInteractive() || !(await ctx.confirm('Store a long-lived token too? (needed only if agents must run while you are logged out)', false))) return;
  }
  if (ctx.isInteractive()) {
    if (kind === 'server') console.log('  On a server, use a long-lived token. It works without a browser on this machine.');
    else if (!login.loggedIn) console.log('  Claude Code is not logged in. Log in with "claude" then /login, or store a token here.');
    console.log(`  1. In another terminal, run: ${color.bold('claude setup-token')}`);
    console.log('  2. Follow the link, approve, and copy the token it prints.');
    console.log('  3. Paste the token here. Press Enter to skip.');
  }
  const token = await ctx.ask('Claude token (hidden)', { secret: true, env: CLAUDE_TOKEN, default: has ? ctx.secrets.get(CLAUDE_TOKEN) : '' });
  if (token) {
    if (!/^sk-ant-/.test(token)) log.warn('This does not look like a Claude token (it normally starts with sk-ant-). Stored it anyway.');
    ctx.secrets.set('core', CLAUDE_TOKEN, token.trim());
    log.ok('Stored the Claude token (core secret).');
  } else if (login.loggedIn) {
    log.ok('No token stored. Agents use the Claude Code login on this machine.');
  } else {
    log.warn('Claude is not connected yet. Agents cannot run until you do one of these:');
    console.log(`    claude setup-token   then: 0to1 secret set ${CLAUDE_TOKEN} core`);
    console.log('    or log in: start "claude" and type /login');
  }
}

// ── (f) module config + secrets ───────────────────────────────────────────────
async function stepModuleInputs(ctx, { reconfigure }) {
  title(6, 'Module settings and keys');
  const all = loadModules(ctx.app);
  const disabled = new Map();
  let asked = 0;
  for (const m of enabledModules(ctx.config, ctx.app)) {
    let reason = null;
    for (const c of m.config ?? []) {
      const cur = ctx.get(c.key);
      const has = cur !== undefined && cur !== '' && cur !== null;
      const env = envName(c.key);
      if (has && !reconfigure && !envSet(env)) continue;
      asked++;
      if (ctx.isInteractive() && c.help) console.log(`  ${color.dim(c.help)}`);
      const v = await ctx.ask(`  ${m.title}: ${c.label || c.key}`, { default: has ? String(cur) : c.default !== undefined ? String(c.default) : '', env, choices: c.choices });
      if (v === '' || v === undefined) {
        if (c.required) { reason = `setting "${c.key}" is required (${c.label || c.key}). Set it with: 0to1 config set ${c.key} <value>   or env ${env}`; break; }
        continue;
      }
      const typed = typeof getKey(DEFAULTS, c.key) === 'string' ? v : parseValue(v);
      ctx.set(c.key, typed);
    }
    for (const s of reason ? [] : m.requires?.secrets ?? []) {
      const has = ctx.secrets.has(s.name);
      if (has && !reconfigure && !envSet(s.name)) continue;
      asked++;
      if (ctx.isInteractive()) {
        console.log(`\n  ${color.bold(s.name)} for ${m.title} (${s.required ? 'required' : 'optional, press Enter to skip'})`);
        if (s.help) console.log(`  ${s.help}`);
        if (s.url) console.log(`  Get it here: ${s.url}`);
      }
      const v = await ctx.ask(`  ${s.name} (hidden)`, { secret: true, env: s.name, default: has ? ctx.secrets.get(s.name) : '' });
      if (v) { ctx.secrets.set(s.scope, s.name, v.trim()); log.ok(`Stored ${s.name} (${s.scope} secret).`); }
      else if (s.required) { reason = `secret ${s.name} is required. Add it with: 0to1 secret set ${s.name}${s.url ? `   (get it: ${s.url})` : ''}`; break; }
      else log.dim(`  Skipped ${s.name}. Add it later: 0to1 secret set ${s.name}`);
    }
    if (reason) disabled.set(m.id, reason);
  }
  // required modules cannot be turned off
  for (const [id, reason] of disabled) {
    const m = all.find((x) => x.id === id);
    if (m.required) throw new Error(`module ${m.title} is required but not complete: ${reason}`);
  }
  // a module that needs a disabled module goes off too
  for (let changed = true; changed;) {
    changed = false;
    for (const m of enabledModules(ctx.config, ctx.app)) {
      if (disabled.has(m.id) || m.required) continue;
      const dep = (m.requires?.modules ?? []).find((d) => disabled.has(d));
      if (dep) { disabled.set(m.id, `it needs module ${dep}, which is off`); changed = true; }
    }
  }
  if (disabled.size) {
    ctx.set('modules.enabled', ctx.config.modules.enabled.filter((id) => !disabled.has(id)));
    for (const [id, reason] of disabled) {
      log.warn(`Module "${id}" is now OFF: ${reason}`);
      console.log('    Then run "0to1 setup" again to turn it on.');
    }
  }
  if (!asked) log.ok('Nothing to ask.');
  return [...disabled.keys()];
}

// ── (g) module setup hooks ────────────────────────────────────────────────────
async function stepModuleHooks(ctx) {
  title(7, 'Set up modules');
  let failed = 0;
  for (const m of enabledModules(ctx.config, ctx.app)) {
    if (!m.setup) continue;
    try {
      const mod = await importModuleFile(m, m.setup);
      await (mod.setup ?? mod.default)(ctx);
      log.ok(`${m.title} is set up.`);
    } catch (err) {
      failed++;
      log.err(`${m.title}: setup failed: ${err.message}`);
    }
  }
  return failed;
}

// ── (h) engine binary ─────────────────────────────────────────────────────────
async function stepEngine(ctx, { source, skip, force }) {
  if (skip) { log.dim('Skipped the engine install.'); return true; }
  const version = appVersion(ctx.app);
  try {
    if (!source && !ctx.engine.binary()) log.step(`Downloading the engine ${version}…`);
    const r = await installEngine(ctx.paths, { source, version, force });
    if (r.installed) log.ok(`Installed the engine from ${r.from}`);
    else log.ok('The engine is installed.');
    return true;
  } catch (err) {
    log.err(`Could not install the engine: ${err.message}`);
    let url = '';
    try { url = releaseUrl({ version }); } catch { /* unsupported platform */ }
    if (url) console.log(`    Download it yourself: ${url}`);
    console.log('    Then run: 0to1 setup --engine-bin <file>');
    return false;
  }
}

// ── (i) engine plugin manifest ────────────────────────────────────────────────
function stepManifest(ctx) {
  const res = writeEngineManifest(ctx.paths, enabledModules(ctx.config, ctx.app));
  log.ok(`Registered ${res.written.length} dashboard plugin(s).`);
  for (const s of res.skipped) log.warn(`Plugin "${s.id}" (module ${s.module}) left out: ${s.reason}.`);
}

// ── (j) Claude content links ──────────────────────────────────────────────────
async function stepLinks(ctx, state, { reconfigure, refresh }) {
  const mods = enabledModules(ctx.config, ctx.app);
  const wanted = wantedLinks(mods);
  if (!wanted.length && state.linkConsent === undefined) return;
  if (!refresh && wanted.length && (state.linkConsent === undefined || reconfigure || envSet('MC_LINK_CLAUDE'))) {
    const count = (k) => wanted.filter((w) => w.kind === k).length;
    if (envSet('MC_LINK_CLAUDE')) state.linkConsent = process.env.MC_LINK_CLAUDE !== '0';
    else {
      console.log(`  Modules ship ${count('agents')} agent(s), ${count('skills')} skill(s) and ${count('rules')} rule(s) for Claude Code.`);
      console.log(`  Setup can link them into ${claudeDir()}. It never replaces a file of yours.`);
      state.linkConsent = await ctx.confirm(`  Link them into ${claudeDir()}?`, true);
    }
  }
  if (!state.linkConsent) {
    const r = removeLinks(ctx.paths);
    if (r.removed.length) log.ok(`Removed ${r.removed.length} link(s) from ${claudeDir()}.`);
    else log.dim('No links made in ~/.claude.');
    return;
  }
  const r = applyLinks(ctx.paths, mods, ctx.app);
  log.ok(`Claude Code links: ${r.created.length} new, ${r.kept.length} unchanged, ${r.removed.length} removed.`);
  for (const s of r.skipped) log.warn(`Not linked: ${s.link} (${s.reason}).`);
}

// ── (k) service ───────────────────────────────────────────────────────────────
async function stepService(ctx, state, { reconfigure }) {
  title(9, 'Start at boot');
  if (installedMode(ctx)) { log.ok('A boot service is installed. To refresh it: 0to1 service install'); return; }
  let want = false;
  if (envSet('MC_INSTALL_SERVICE')) want = process.env.MC_INSTALL_SERVICE === '1';
  else if (ctx.isInteractive() && (!state.serviceAsked || reconfigure)) want = await ctx.confirm('Start Mission Control when this machine boots?', machineKind() === 'server');
  state.serviceAsked = true;
  if (!want) { log.dim('No boot service. Add one later: 0to1 service install'); return; }
  if (!ctx.engine.binary()) { log.warn('No engine yet, so no service. After the engine is installed, run: 0to1 service install'); return; }
  await installServiceCmd(ctx);
}

function nextSteps(ctx) {
  const url = ctx.engine.url();
  const { port } = ctx.config.server;
  const managed = installedMode(ctx);
  console.log(`\n${color.bold('Next steps')}`);
  let n = 1;
  if (!managed) console.log(`  ${n++}. Start Mission Control:   0to1 start`);
  if (machineKind() === 'server') {
    console.log(`  ${n++}. On your laptop, open a tunnel:   ssh -L ${port}:127.0.0.1:${port} <this-server>`);
    console.log(`  ${n++}. Open the dashboard:   http://127.0.0.1:${port}`);
  } else console.log(`  ${n++}. Open the dashboard:   ${url}   (or: 0to1 open)`);
  console.log(`  ${n++}. Start your first chat in the dashboard. Tell the agent what you want done.`);
  console.log(`\n  Check health: 0to1 doctor     All commands: 0to1 help`);
}

/** Steps h–j only. Used by `0to1 update`. Never asks, never touches config or secrets. */
async function refresh(ctx, flags) {
  ensureHome(ctx.paths);
  const state = loadSetupState(ctx.paths);
  const source = flags['engine-bin'] || process.env.MC_ENGINE_BIN;
  const ok = await stepEngine(ctx, { source, skip: flags['skip-engine'] || process.env.MC_SKIP_ENGINE === '1' });
  stepManifest(ctx);
  await stepLinks(ctx, state, { refresh: true });
  return ok ? 0 : 1;
}

export default {
  name: 'setup',
  summary: 'Set up or repair this install (guided)',
  usage: '0to1 setup [--yes] [--reconfigure] [--engine-bin <file>] [--skip-engine] [--refresh]',
  help: [
    '--yes           Ask nothing. Take the values from the environment (list below) or the defaults.',
    '--reconfigure   Ask every question again. Your current values are the defaults.',
    '--engine-bin    Install this engine binary and do not download one.',
    '--skip-engine   Do not install the engine binary.',
    '--refresh       Only refresh the engine, the plugin list and the Claude Code links.',
    '',
    'Environment variables that setup reads:',
    ...ENV_VARS.map(([k, v]) => `  ${k.padEnd(24)} ${v}`),
  ].join('\n'),
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['yes', 'y', 'reconfigure', 'refresh', 'skip-engine'], str: ['engine-bin'], alias: { y: 'yes' } });
    if (flags.yes) process.env.MC_NONINTERACTIVE = '1';
    if (flags.refresh) return refresh(ctx, flags);
    const opts = { reconfigure: !!flags.reconfigure };

    console.log(color.bold(`0to1 Mission Control setup`) + color.dim(`   home: ${ctx.paths.root}`));
    if (!ctx.isInteractive()) log.dim('Non-interactive mode: values come from the environment and the defaults.');

    if (!(await stepPrereqs(ctx))) return 1;

    title(2, 'Create the home folder');
    ensureHome(ctx.paths);
    log.ok(ctx.paths.root);
    const state = loadSetupState(ctx.paths);
    const save = () => saveSetupState(ctx.paths, state);

    await stepModules(ctx, state, opts); save();
    await stepBasic(ctx, state, opts); save();
    await stepClaudeAuth(ctx, opts);
    await stepModuleInputs(ctx, opts);
    const hookFailures = await stepModuleHooks(ctx);

    title(8, 'Install the engine and connect the modules');
    const source = flags['engine-bin'] || process.env.MC_ENGINE_BIN;
    await stepEngine(ctx, { source, skip: flags['skip-engine'] || process.env.MC_SKIP_ENGINE === '1' });
    stepManifest(ctx);
    await stepLinks(ctx, state, opts); save();

    await stepService(ctx, state, opts); save();

    title(10, 'Check');
    const report = await runDoctor(ctx);
    printDoctor(report);
    state.completedAt = new Date().toISOString();
    state.version = appVersion(ctx.app);
    save();
    // Setup fails only when setup itself failed: a module's setup step, or a broken foundation
    // (engine binary, prerequisites, permissions, config). Other findings (no key yet, disk nearly
    // full, dashboard not started) are a to-do list, not a failed setup.
    const blocking = report.checks.filter((c) => !c.ok && !c.module && !NON_BLOCKING.has(c.name));
    const todo = report.checks.filter((c) => !c.ok).length - blocking.length;
    if (!blocking.length && !hookFailures) {
      if (todo) console.log(`\nSetup is done. ${todo} item${todo > 1 ? 's' : ''} above need${todo > 1 ? '' : 's'} attention before every feature works.`);
      nextSteps(ctx);
      return 0;
    }
    console.log('\nFix the items above, then run "0to1 setup" again. It asks only for what is missing.');
    return 1;
  },
};
