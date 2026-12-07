// `0to1 setup` — guided first run in 12 numbered steps (docs/ONBOARDING-SPEC.md).
// Safe to run again: it shows the done steps in one line each and asks only for what is missing.
// Optional steps offer: Enter = set up now, s = skip for now, ? = what is this.
// The step list, the state file and the JSON reports live in lib/steps.mjs.
// The integrations (the optional steps) live in lib/services.mjs; `0to1 connect` runs the same code.
import os from 'node:os';
import { loadModules, enabledModules } from '../lib/manifest.mjs';
import { DEFAULTS, getKey, parseValue } from '../lib/config.mjs';
import { log, color } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { ensureHome, appVersion, kindOf, machineKind, loadSetupState, saveSetupState } from './lib/home.mjs';
import { checkPrereqs } from './lib/prereqs.mjs';
import { installEngine, releaseUrl } from './lib/enginefile.mjs';
import { installedMode } from './lib/svc.mjs';
import { runDoctor, printDoctor } from './doctor.mjs';
import { envSet, moduleExport, runHooks, writeManifest, syncLinks } from './lib/apply.mjs';
import { CLAUDE_TOKEN, claudeAuth, detectClaudeLogin } from './lib/claude-auth.mjs';
import { SERVICES, DEPS, envReady } from './lib/services.mjs';
import { STEPS, TOTAL, findStep, stepCommands, stepStatus, markStep, statusReport, printStatus, planReport } from './lib/steps.mjs';

export { CLAUDE_TOKEN, detectClaudeLogin };

// Built-in doctor checks that never make setup fail.
const NON_BLOCKING = new Set(['disk space', 'engine reachable']);

// Modules that a later step turns on. The "features" step does not ask about them.
const STEP_OF_MODULE = { telegram: 'telegram', bridge: 'laptop' };
// Keys and settings that a step of their own asks for. With a person at the keyboard, the general
// "module settings" pass leaves them alone.
const STEP_SECRETS = { TAVILY_API_KEY: 'tavily', EXA_API_KEY: 'exa', VENICE_API_KEY: 'venice', TELEGRAM_BOT_TOKEN: 'telegram', OPENROUTER_API_KEY: 'openrouter', CURSOR_API_KEY: 'cursor', [CLAUDE_TOKEN]: 'claude' };
const STEP_CONFIG = [[/^telegram\./, 'telegram'], [/^laptop\./, 'laptop'], [/^private\./, 'venice']];

/** Every environment variable setup reads. Shown by `0to1 setup --help`. */
export const ENV_VARS = [
  ['MC_HOME', 'Home folder of this install. Default: ~/.0to1'],
  ['MC_NONINTERACTIVE', '1 = ask nothing (the same as --yes)'],
  ['MC_MACHINE', '"server" or "laptop". Default: detected'],
  ['MC_OWNER_NAME', 'Your name (owner.name). Default: your user name'],
  ['MC_TIMEZONE', 'Your timezone (owner.timezone). Default: the system timezone'],
  ['MC_BIND', 'Address the dashboard listens on (server.bind). Default: 127.0.0.1'],
  ['MC_PORT', 'Dashboard port (server.port). Default: 7777'],
  [CLAUDE_TOKEN, 'Claude token from "claude setup-token". Stored as a core secret.'],
  ['MC_AUTONOMOUS', '0 = agents wait for your approval on each action. Default: 1'],
  ['MC_MODULES', 'Modules to turn on: a comma list of ids, or "all", or "default". Required modules are always on.'],
  ['TAVILY_API_KEY', 'Step "search": Tavily key'],
  ['EXA_API_KEY', 'Step "search": Exa key'],
  ['MC_NEW_KEY', 'Step "cheap-models": a daily Venice key (expires at 00:00 UTC)'],
  ['VENICE_API_KEY', 'Step "cheap-models": a paid Venice key'],
  ['TELEGRAM_BOT_TOKEN', 'Step "telegram": bot token. Also set MC_TELEGRAM_OWNER_ID and MC_TELEGRAM_GROUP_ID'],
  ['MC_LAPTOP_HOST', 'Step "laptop": laptop host name. Also: MC_LAPTOP_USER, MC_LAPTOP_HANDOFF_DIR'],
  ['OPENROUTER_API_KEY', 'Step "providers": OpenRouter key'],
  ['CURSOR_API_KEY', 'Step "providers": Cursor key'],
  ['MC_INSTALL_SERVICE', 'Step "autostart": 1 = install the boot service. Default with --yes: no'],
  ['MC_SERVICE_MODE', 'Force the service type: systemd-user, systemd-system or launchd'],
  ['MC_CFG_<KEY>', 'A module setting. The key in upper case, dots as underscores: telegram.ownerId → MC_CFG_TELEGRAM_OWNERID'],
  ['<SECRET_NAME>', 'A secret that a module declares, under its own name. Example: PEXELS_API_KEY'],
  ['MC_ENGINE_BIN', 'Path of an engine binary to install (the same as --engine-bin)'],
  ['MC_SKIP_ENGINE', '1 = do not install the engine binary'],
  ['MC_REPO', 'GitHub repository to download the engine from. Default: Ash-code183/0to1-mission-control'],
  ['MC_LINK_CLAUDE', '0 = do not link agents, skills and rules into ~/.claude. Default with --yes: link'],
  ['MC_REGISTER_MCP', '0 = the tools module does not register MCP servers with Claude Code'],
];

const envName = (key) => `MC_CFG_${key.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}`;
const stepNo = (id) => STEPS.findIndex((s) => s.id === id) + 1;

// ── step 1: machine ───────────────────────────────────────────────────────────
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

async function stepMachine(s, { compact }) {
  const { ctx } = s;
  const checks = checkPrereqs(ctx);
  for (const c of checks) {
    if (!c.ok) log.err(`${c.name}: ${c.detail}`);
    else if (c.warn) { if (!compact) log.warn(`${c.name}: ${c.detail}`); }
    else if (!compact) log.ok(`${c.name}: ${c.detail}`);
    if ((!c.ok || (c.warn && !compact)) && c.fix) console.log(`    Install: ${c.fix}`);
  }
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    log.err(`Missing: ${failed.map((c) => c.name).join(', ')}. Install them, then run "0to1 setup" again.`);
    if (!ctx.isInteractive() || !(await ctx.confirm('Continue anyway?', false))) return 'abort';
  }
  ensureHome(ctx.paths);
  s.homeReady = true;
  if (!compact) log.ok(`Home folder: ${ctx.paths.root}`);
  const engineOk = await stepEngine(ctx, { source: s.source, skip: s.skipEngine });
  return failed.length || !engineOk ? 'pending' : 'done';
}

// ── step 2: basics ────────────────────────────────────────────────────────────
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

/** The first question of setup: where the dashboard runs. One line per choice. */
export const WHERE_LINES = [
  'laptop   This laptop — the dashboard runs while this machine is on',
  'server   A server (VPS) — runs 24/7, reach it from your laptop or phone',
];
export const DEPLOY_HINT = 'Want it on a VPS instead? From this laptop run: 0to1 deploy <user@host>';

async function stepBasics(s, { force }) {
  const { ctx, state } = s;
  const fresh = force || !state.basicDone;
  const cfg = ctx.config;
  const field = async (key, label, env, def, validate) => {
    if (!fresh && !envSet(env)) return;
    const v = await ctx.ask(label, { default: String(def ?? ''), env, validate });
    ctx.set(key, typeof getKey(DEFAULTS, key) === 'number' ? Number(v) : v);
  };
  let user = '';
  try { user = os.userInfo().username; } catch { /* no passwd entry */ }
  if (fresh || envSet('MC_MACHINE')) {
    let kind = kindOf(ctx); // a valid MC_MACHINE wins, then the saved answer, then what the machine looks like
    if (fresh && ctx.isInteractive() && !envSet('MC_MACHINE')) {
      console.log('  Where does Mission Control run?');
      for (const l of WHERE_LINES) console.log(`    ${l}`);
      kind = await ctx.ask('This laptop or a server (VPS)?', { default: kind, choices: ['laptop', 'server'] });
    }
    if (kind !== ctx.get('machine.kind')) ctx.set('machine.kind', kind);
    // The user sits at a laptop and keeps it there: say once how to move to a VPS.
    if (fresh && kind === 'laptop' && machineKind({ DISPLAY: process.env.DISPLAY, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY }, ctx.platform) === 'laptop') console.log(`  ${DEPLOY_HINT}`);
  }
  await field('owner.name', 'Your name', 'MC_OWNER_NAME', cfg.owner.name || user);
  await field('owner.timezone', 'Your timezone', 'MC_TIMEZONE', cfg.owner.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  if (fresh && ctx.isInteractive()) console.log('  Keep 127.0.0.1 unless you know why. The dashboard has no login.');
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
  log.ok(`This machine is a ${kindOf(ctx)}. Owner ${ctx.config.owner.name || '(not set)'}, timezone ${ctx.config.owner.timezone}, dashboard at ${ctx.engine.url()}`);
  return 'done';
}

// ── step 3: Claude account ────────────────────────────────────────────────────
async function stepClaude(s, { force }) {
  const r = await claudeAuth(s.ctx, { reconfigure: force });
  return r.connected ? 'done' : 'pending';
}

// ── step 4: autonomy ──────────────────────────────────────────────────────────
async function stepAutonomy(s, { force }) {
  const { ctx } = s;
  const cur = ctx.get('agents.autonomous');
  let on = cur;
  if (envSet('MC_AUTONOMOUS')) on = !['0', 'false', 'no'].includes(process.env.MC_AUTONOMOUS.toLowerCase());
  else if (typeof cur !== 'boolean' || force) {
    if (ctx.isInteractive()) {
      console.log('  Agents work in background terminals. They cannot stop to ask you before each file edit or command.');
      console.log('  Yes: agents act without asking. They run as your user, inside their task folder.');
      console.log('  No: each action waits until you approve it in the dashboard.');
      console.log('  Read first if you are not sure: docs/SECURITY.md');
    }
    on = await ctx.confirm('Let agents work without asking for each action?', typeof cur === 'boolean' ? cur : true);
  }
  if (on !== cur) ctx.set('agents.autonomous', on);
  // The core module writes the answer into the engine settings (it does not ask again).
  const apply = await moduleExport(ctx, 'core', 'setup.mjs', 'autonomy');
  if (apply) await apply(ctx);
  else if (!on) log.warn('Agents will wait for your approval on each action.');
  if (on) log.ok('Agents work without asking for each action. Change it: 0to1 config set agents.autonomous false && 0to1 setup');
  return 'done';
}

// ── step 5: features ──────────────────────────────────────────────────────────
async function stepFeatures(s, { force, compact }) {
  const { ctx, state } = s;
  const all = loadModules(ctx.app);
  const seen = new Set(state.seenModules ?? []);
  const on = new Set(ctx.config.modules.enabled ?? []);
  const fromEnv = envSet('MC_MODULES') ? process.env.MC_MODULES.split(',').map((x) => x.trim()).filter(Boolean) : null;
  const live = ctx.isInteractive();
  if (live && !compact) console.log('  One line per feature. Enter takes the suggestion in capitals.');
  for (const m of all) {
    if (m.required) { on.add(m.id); if (!compact) log.ok(`${m.title}: ${m.description} ${color.dim('(always on)')}`); continue; }
    let want;
    let asked = false;
    const own = STEP_OF_MODULE[m.id];
    if (fromEnv) want = fromEnv.includes('all') || fromEnv.includes(m.id) || (fromEnv.includes('default') && !!m.default);
    else if (live && own && findStep(own)) {
      want = on.has(m.id);
      if (!compact) log.info(`  ${color.dim('–  ')} ${m.title}: step ${stepNo(own)} asks about it.`);
      continue;
    } else if (seen.has(m.id) && !force) want = on.has(m.id);
    else {
      const def = seen.has(m.id) ? on.has(m.id) : !!m.default;
      if (live) console.log(`\n  ${color.bold(m.title)}: ${m.description}`);
      want = await ctx.confirm(`  Turn on ${m.title}?`, def);
      asked = live;
    }
    if (want) on.add(m.id); else on.delete(m.id);
    if (!asked && !compact) log.info(`  ${want ? color.green('on ') : color.dim('off')} ${m.title}: ${m.description}`);
  }
  // a module that needs another module turns it on
  for (let changed = true; changed;) {
    changed = false;
    for (const m of all) if (on.has(m.id)) for (const dep of m.requires?.modules ?? []) {
      if (!on.has(dep) && all.some((x) => x.id === dep)) { on.add(dep); changed = true; log.info(`  ${color.green('on ')} ${dep} (needed by ${m.id})`); }
    }
  }
  const list = all.filter((m) => on.has(m.id)).map((m) => m.id);
  if (JSON.stringify(list) !== JSON.stringify(ctx.config.modules.enabled ?? [])) ctx.set('modules.enabled', list);
  state.seenModules = all.map((m) => m.id);
  log.ok(`${list.length} feature${list.length === 1 ? '' : 's'} on: ${all.filter((m) => on.has(m.id)).map((m) => m.title).join(', ')}`);
  return 'done';
}

// ── steps 6–11: optional ──────────────────────────────────────────────────────
/** Enter = set up now (true), s = skip for now (false), ? = explain and ask again. */
async function choose(ctx, step) {
  for (;;) {
    const a = String(await ctx.ask('  Enter = set up now · s = skip for now · ? = what is this', {})).trim().toLowerCase();
    if (a === '' || a === 'y' || a === 'yes') return true;
    if (a === 's' || a === 'skip' || a === 'n' || a === 'no') return false;
    if (a === '?') { for (const l of step.explain ?? []) console.log(`  ${l}`); continue; }
    console.log('  Press Enter, s or ?.');
  }
}

/** Run the services of one step. Never throws: a failed service is "skipped". → true when one is done. */
async function runServices(s, step) {
  const { ctx, state } = s;
  const live = ctx.isInteractive();
  let anyDone = false;
  for (const id of step.services) {
    const svc = SERVICES.find((x) => x.id === id);
    if (svc.primary === false) continue; // a helper (Tailscale): the main service offers it
    if (!live && !envReady(svc, { inSetup: true })) continue;
    let res;
    try {
      res = await svc.run(ctx, { inSetup: !s.only, inStep: step.services.length > 1, keepModules: envSet('MC_MODULES'), hooksRun: s.hooksRun, state, deps: s.deps });
    } catch (err) {
      log.warn(`${svc.title}: ${err.message}`);
      res = { status: 'skipped', detail: err.message };
    }
    if (res.status === 'deferred') { s.autostart = true; anyDone = true; continue; }
    state.services ??= {};
    state.services[id] = { status: res.status === 'done' ? 'done' : 'skipped', at: new Date().toISOString() };
    if (res.status === 'done') anyDone = true;
    else if (res.detail && (live || envReady(svc, { inSetup: true }))) log.dim(`  ${svc.title}: not set up (${res.detail}).`);
  }
  return anyDone;
}

async function stepOptional(s, step, cur, head) {
  const { ctx, state } = s;
  const live = ctx.isInteractive();
  const force = s.reconfigure || !!s.only;
  const later = `Finish it later: ${stepCommands(step).join('   or: ')}`;
  if (cur.status === 'not-needed' && !s.only) {
    console.log(`\n${color.dim(`–  ${head} · not needed (${step.notNeededText})`)}`);
    return;
  }
  const hasValues = step.services.some((id) => envReady(SERVICES.find((x) => x.id === id), { inSetup: true }));
  if (cur.status === 'done' && (!force || (!live && !hasValues))) {
    console.log(`\n${color.green('✓')} ${color.bold(head)} ${color.dim('· done')}`);
    if (!live && hasValues) await runServices(s, step); // new env values still apply
    return;
  }
  if (!live && !hasValues) {
    // unattended and nothing to work with: one line, recorded as skipped, never a failure
    markStep(state, step.id, 'skipped');
    console.log(`\n${color.dim(`–  ${head} · skipped. ${later}`)}`);
    return;
  }
  console.log(`\n${color.bold(head)}`);
  console.log(`  ${step.value}`);
  console.log(`  ${color.dim(step.cost)}`);
  if (live && cur.status === 'done') console.log('  This step is done. Enter = change it. s = keep it as it is.');
  if (live && !(await choose(ctx, step))) {
    if (cur.status !== 'done') { markStep(state, step.id, 'skipped'); log.dim(`  Skipped for now. ${later}`); }
    return;
  }
  const anyDone = await runServices(s, step);
  if (s.autostart && step.id === 'autostart') return; // the last step installs it and records the result
  if (anyDone || cur.status === 'done') { markStep(state, step.id, 'done'); if (anyDone) log.ok(`${step.title}: done.`); }
  else { markStep(state, step.id, 'skipped'); log.dim(`  Skipped for now. ${later}`); }
}

// ── step 12: finish ───────────────────────────────────────────────────────────
/**
 * Settings and keys that modules declare and no step of its own asks for. → ids of modules turned off.
 * With a person at the keyboard it asks for required values and optional keys only; optional settings
 * keep their defaults (use --reconfigure or `0to1 config set`).
 */
async function moduleInputs(ctx, state, { reconfigure }) {
  const all = loadModules(ctx.app);
  const live = ctx.isInteractive();
  const disabled = new Map();
  let advanced = 0;
  const ownerOf = (key) => STEP_CONFIG.find(([re]) => re.test(key))?.[1];
  for (const m of enabledModules(ctx.config, ctx.app)) {
    let reason = null;
    for (const c of m.config ?? []) {
      const cur = ctx.get(c.key);
      const has = cur !== undefined && cur !== '' && cur !== null;
      const env = envName(c.key);
      if (has && !reconfigure && !envSet(env)) continue;
      if (live && ownerOf(c.key)) {
        if (!has && c.required) { reason = `setting "${c.key}" is missing (${c.label || c.key}). Finish it: 0to1 connect ${ownerOf(c.key)}`; break; }
        continue;
      }
      if (live && !c.required && !reconfigure && !envSet(env)) { advanced++; continue; }
      if (live && c.help) console.log(`  ${color.dim(c.help)}`);
      const v = await ctx.ask(`  ${m.title}: ${c.label || c.key}`, { default: has ? String(cur) : c.default !== undefined ? String(c.default) : '', env, choices: c.choices });
      if (v === '' || v === undefined) {
        if (c.required) { reason = `setting "${c.key}" is required (${c.label || c.key}). Set it with: 0to1 config set ${c.key} <value>   or env ${env}`; break; }
        continue;
      }
      const typed = typeof getKey(DEFAULTS, c.key) === 'string' ? v : parseValue(v);
      if (typed !== cur) ctx.set(c.key, typed);
    }
    for (const sec of reason ? [] : m.requires?.secrets ?? []) {
      const has = ctx.secrets.has(sec.name);
      if (has && !reconfigure && !envSet(sec.name)) continue;
      if (has && !live && envSet(sec.name) && ctx.secrets.get(sec.name) === process.env[sec.name].trim()) continue; // its step stored it already
      if (live && STEP_SECRETS[sec.name]) {
        if (!has && sec.required) { reason = `secret ${sec.name} is missing. Finish it: 0to1 connect ${STEP_SECRETS[sec.name]}`; break; }
        continue;
      }
      // An optional key that you skipped once is not asked again (only with --reconfigure).
      if (live && !sec.required && !reconfigure && state.askedSecrets?.includes(sec.name)) continue;
      if (live && !sec.required) state.askedSecrets = [...new Set([...(state.askedSecrets ?? []), sec.name])];
      if (live) {
        console.log(`\n  ${color.bold(sec.name)} for ${m.title} (${sec.required ? 'required' : 'optional, press Enter to skip'})`);
        if (sec.help) console.log(`  ${sec.help}`);
        if (sec.url) console.log(`  Get it here: ${sec.url}`);
      }
      const v = await ctx.ask(`  ${sec.name} (hidden)`, { secret: true, env: sec.name, default: has ? ctx.secrets.get(sec.name) : '' });
      if (v) { ctx.secrets.set(sec.scope, sec.name, v.trim()); log.ok(`Stored ${sec.name} (${sec.scope} secret).`); }
      else if (sec.required) { reason = `secret ${sec.name} is required. Add it with: 0to1 secret set ${sec.name}${sec.url ? `   (get it: ${sec.url})` : ''}`; break; }
      else if (!STEP_SECRETS[sec.name]) log.dim(`  Skipped ${sec.name}. Add it later: 0to1 secret set ${sec.name}`); // a step-owned key: its step already said how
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
  if (advanced) log.dim(`  ${advanced} advanced setting${advanced > 1 ? 's keep their' : ' keeps its'} default. See them: 0to1 config list   Change one: 0to1 config set <key> <value>`);
  return [...disabled.keys()];
}

function nextSteps(ctx) {
  const url = ctx.engine.url();
  const { port } = ctx.config.server;
  const managed = installedMode(ctx);
  console.log(`\n${color.bold('Next steps')}`);
  let n = 1;
  if (!managed) console.log(`  ${n++}. Start Mission Control:   0to1 start`);
  if (kindOf(ctx) === 'server') {
    console.log(`  ${n++}. On your laptop, open a tunnel:   ssh -L ${port}:127.0.0.1:${port} <this-server>`);
    console.log(`  ${n++}. Open the dashboard:   http://127.0.0.1:${port}`);
  } else console.log(`  ${n++}. Open the dashboard:   ${url}   (or: 0to1 open)`);
  console.log(`  ${n++}. Your first chat: click "New chat" and type what you want. Example: "Read this repo and tell me what it does."`);
  console.log(`  ${n++}. Your first task: click "New task", pick a git repo and describe one change. An agent does it on its own branch.`);
  console.log('\n  The checklist: 0to1 setup --status     Add an integration: 0to1 connect');
  console.log('  Check health: 0to1 doctor     All commands: 0to1 help');
}

async function stepFinish(s) {
  const { ctx, state } = s;
  if (s.only) { ensureHome(ctx.paths); await stepEngine(ctx, { source: s.source, skip: s.skipEngine }); }
  log.step('Set up the features you turned on');
  await moduleInputs(ctx, state, { reconfigure: s.reconfigure });
  const hookFailures = await runHooks(ctx, { skip: s.hooksRun });
  writeManifest(ctx);
  await syncLinks(ctx, state, { reconfigure: s.reconfigure });
  s.save();

  if (s.autostart) {
    log.step('Install the boot service');
    let code = 1;
    if (!ctx.engine.binary()) log.warn('No engine yet, so no service. After the engine is installed, run: 0to1 connect autostart');
    else {
      try { code = await s.deps.installService(ctx); } catch (err) { log.warn(`The boot service was not installed: ${err.message}`); }
    }
    markStep(state, 'autostart', code === 0 ? 'done' : 'skipped');
    if (code !== 0) log.dim('  Finish it later: 0to1 connect autostart');
  }

  log.step('Check');
  const report = await runDoctor(ctx);
  printDoctor(report);
  state.completedAt = new Date().toISOString();
  state.version = appVersion(ctx.app);
  // Setup fails only when setup itself failed: a module's setup step, or a broken foundation
  // (engine binary, prerequisites, permissions, config). Other findings (no key yet, disk nearly
  // full, dashboard not started) are a to-do list, not a failed setup.
  const blocking = report.checks.filter((c) => !c.ok && !c.module && !NON_BLOCKING.has(c.name));
  const todo = report.checks.filter((c) => !c.ok).length - blocking.length;
  const ok = !blocking.length && !hookFailures;
  markStep(state, 'finish', ok ? 'done' : 'pending');
  s.save();

  console.log(`\n${color.bold('Your checklist')}`);
  printStatus(statusReport(ctx, state));
  if (ok) {
    if (todo) console.log(`\nSetup is done. ${todo} item${todo > 1 ? 's' : ''} above need${todo > 1 ? '' : 's'} attention before every feature works.`);
    nextSteps(ctx);
    s.exit = 0;
  } else {
    console.log('\nFix the items above, then run "0to1 setup" again. It asks only for what is missing.');
    s.exit = 1;
  }
  return null; // already recorded
}

const REQUIRED = { machine: stepMachine, basics: stepBasics, claude: stepClaude, autonomy: stepAutonomy, features: stepFeatures, finish: stepFinish };

/** Run one step: header, body, record. → 'abort' to stop setup. */
async function runStep(s, step) {
  const { ctx, state } = s;
  const n = STEPS.indexOf(step) + 1;
  const cur = stepStatus(ctx, state, step);
  const force = s.reconfigure || !!s.only;
  const head = `Step ${n} of ${TOTAL} · ${step.title}${step.required ? '' : ' (optional)'}`;
  if (!step.required) { await stepOptional(s, step, cur, head); s.save(); return null; }
  const compact = cur.status === 'done' && !force && step.id !== 'finish';
  console.log(compact ? `\n${color.green('✓')} ${color.bold(head)} ${color.dim('· done')}` : `\n${color.bold(head)}`);
  const status = await REQUIRED[step.id](s, { force, compact });
  if (status === 'abort') return 'abort';
  if (status) markStep(state, step.id, status);
  s.save();
  return null;
}

/** Engine, plugin list and links only. Used by `0to1 update`. Never asks, never touches config or secrets. */
async function refresh(ctx, flags) {
  ensureHome(ctx.paths);
  const state = loadSetupState(ctx.paths);
  const source = flags['engine-bin'] || process.env.MC_ENGINE_BIN;
  const ok = await stepEngine(ctx, { source, skip: flags['skip-engine'] || process.env.MC_SKIP_ENGINE === '1' });
  writeManifest(ctx);
  await syncLinks(ctx, state, { refresh: true });
  return ok ? 0 : 1;
}

export default {
  name: 'setup',
  summary: 'Set up or repair this install (guided, step by step)',
  usage: '0to1 setup [--yes] [--reconfigure] [--only <step>] [--status [--json]] [--plan --json] [--engine-bin <file>] [--skip-engine] [--refresh]',
  help: [
    '--yes           Ask nothing. Take the values from the environment (list below) or the defaults.',
    '                An optional step with no value is recorded as skipped. It never fails.',
    '--reconfigure   Ask every question again. Your current values are the defaults.',
    '--only <step>   Run one step. Give its id or its number.',
    '--status        Show the checklist: each step done, skipped, to do or not needed, and the command that finishes it.',
    '                --json prints it for programs.',
    '--plan --json   For AI agents: every step, what it needs (secret names, settings, programs),',
    '                if it is done, and the command that does it. Asks nothing. Changes nothing.',
    '--engine-bin    Install this engine binary and do not download one.',
    '--skip-engine   Do not install the engine binary.',
    '--refresh       Only refresh the engine, the plugin list and the Claude Code links.',
    '',
    'Steps:',
    ...STEPS.map((st, i) => `  ${String(i + 1).padStart(2)}  ${st.id.padEnd(13)} ${st.title}${st.required ? '' : ' (optional)'}`),
    '',
    'In an optional step: Enter = set up now, s = skip for now, ? = what is this.',
    'Finish a skipped step at any time: 0to1 connect <service>   (list: 0to1 connect)',
    'Secrets come from a hidden prompt or from the environment. Never from the command line.',
    '',
    'Environment variables that setup reads:',
    ...ENV_VARS.map(([k, v]) => `  ${k.padEnd(24)} ${v}`),
  ].join('\n'),
  /** deps: replacements for lib/services.mjs DEPS (tests). */
  async run(argv, ctx, deps = {}) {
    let flags;
    try {
      ({ flags } = parseFlags(argv, { bool: ['yes', 'y', 'reconfigure', 'refresh', 'skip-engine', 'status', 'plan', 'json'], str: ['engine-bin', 'only'], alias: { y: 'yes' } }));
    } catch (err) {
      // Do not print the argument back: it may hold a secret someone put on the command line.
      log.err(/needs a value$/.test(err.message) ? err.message : 'Unknown option. See: 0to1 setup --help   (secrets never go on the command line)');
      return 2;
    }
    if (flags.status) {
      const report = statusReport(ctx);
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      else { console.log(color.bold('0to1 Mission Control setup checklist') + color.dim(`   home: ${ctx.paths.root}`)); printStatus(report); }
      return 0;
    }
    if (flags.plan) { console.log(JSON.stringify(planReport(ctx), null, 2)); return 0; }
    if (flags.yes) process.env.MC_NONINTERACTIVE = '1';
    if (flags.refresh) return refresh(ctx, flags);

    let only = null;
    if (flags.only !== undefined) {
      only = findStep(flags.only);
      if (!only) { log.err(`Unknown step. Steps: ${STEPS.map((st) => st.id).join(', ')}`); return 2; }
    }
    const s = {
      ctx, only, reconfigure: !!flags.reconfigure, deps: { ...DEPS, ...deps }, hooksRun: new Set(), autostart: false, exit: 0,
      source: flags['engine-bin'] || process.env.MC_ENGINE_BIN,
      skipEngine: !!flags['skip-engine'] || process.env.MC_SKIP_ENGINE === '1',
      state: loadSetupState(ctx.paths),
      homeReady: false,
      save() { if (this.homeReady) saveSetupState(ctx.paths, this.state); },
    };

    console.log(color.bold('0to1 Mission Control setup') + color.dim(`   home: ${ctx.paths.root}`));
    if (!ctx.isInteractive()) log.dim('Non-interactive mode: values come from the environment and the defaults. Optional steps with no value are skipped.');
    else if (!only) log.dim(`${TOTAL} steps. Optional steps can wait: press s to skip one, and finish it later with one command.`);

    if (only && only.id !== 'machine') { ensureHome(ctx.paths); s.homeReady = true; }
    for (const step of STEPS) {
      if (only && step !== only) continue;
      if ((await runStep(s, step)) === 'abort') return 1;
    }
    if (only && only.id !== 'finish') {
      const st = stepStatus(ctx, s.state, only);
      log.dim(`\nStep "${only.id}" is ${st.status === 'pending' ? 'not done' : st.status}. The checklist: 0to1 setup --status`);
      if (only.services?.length && st.status === 'done') log.dim('To apply it to a running dashboard: 0to1 restart');
    }
    return s.exit;
  },
};
