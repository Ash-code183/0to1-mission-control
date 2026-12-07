import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { enabledModules } from '../lib/manifest.mjs';
import { writeJson } from '../lib/fsutil.mjs';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { ensureHome } from './lib/home.mjs';
import { writeEngineManifest, engineStartArgs, linkRoles } from './lib/enginefile.mjs';
import { engineTmuxSocket } from '../lib/engine.mjs';

/**
 * The agents' terminals show a tmux status bar whose left side is the session name (an engine-internal
 * name). Show the product name there instead. Best effort: never fails a start.
 */
export function brandTmux(ctx) {
  try {
    const sock = engineTmuxSocket(ctx.paths);
    fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 });
    // One tmux call: start the server if it is not up yet and keep it alive while empty (the engine
    // does the same at boot), so the options are there for every agent terminal it opens later.
    ctx.sh('tmux', ['-S', sock, 'start-server', ';', 'set-option', '-g', 'exit-empty', 'off',
      ';', 'set-option', '-g', 'status-left', ' Mission Control ', ';', 'set-option', '-g', 'status-left-length', '20',
      ';', 'set-option', '-g', 'set-titles-string', 'Mission Control: #W'], { timeout: 5000 });
  } catch { /* cosmetic */ }
}
import { ENGINE_ID, running, startBackground, stopProc, serviceDefs, serviceEnv, pidFile, logFile } from './lib/proc.mjs';
import { installedMode, controlService } from './lib/svc.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startTimeoutMs = () => (Number(process.env.MC_START_TIMEOUT) || 60) * 1000;

/** Folders + engine plugin manifest. Runs before every engine start. */
export function prepare(ctx, { quiet = false } = {}) {
  ensureHome(ctx.paths);
  const mods = enabledModules(ctx.config, ctx.app);
  const res = writeEngineManifest(ctx.paths, mods);
  if (!quiet) for (const s of res.skipped) log.warn(`Plugin "${s.id}" (module ${s.module}) left out: ${s.reason}.`);
  return mods;
}

function portBusy(host, port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: host === '0.0.0.0' ? '127.0.0.1' : host, port });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.setTimeout(1500, () => done(false));
    sock.on('connect', () => done(true));
    sock.on('error', () => done(false));
  });
}

/** Wait until the engine answers HTTP. stopIf() → true ends the wait early. */
export async function waitForEngine(ctx, { timeoutMs = startTimeoutMs(), stopIf = () => false } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (stopIf()) return false;
    try {
      const r = await ctx.engine.get('/api/health', { timeoutMs: 2000 });
      if (r.status > 0) return true;
    } catch { /* not up yet */ }
    await sleep(400);
  }
  return false;
}

function reportRoles(res) {
  if (res.linked.length) log.ok(`Linked ${res.linked.length} role(s) into the dashboard role menu.`);
  for (const s of res.skipped) log.warn(`Role not linked: ${s.link} (${s.reason}).`);
}

function startServices(ctx, mods, only) {
  const started = [];
  for (const def of serviceDefs(mods, ctx.which)) {
    if (only && only !== def.id) continue;
    if (running(ctx.paths, def.id)) { log.dim(`${def.id} is already running.`); continue; }
    const child = startBackground(ctx.paths, def.id, def.cmd, def.args, { env: serviceEnv(ctx, def), cwd: def.cwd });
    child.on('error', (err) => log.err(`${def.id}: ${err.message}`));
    if (child.pid) { log.ok(`Started ${def.id} (pid ${child.pid}).`); started.push(def.id); }
  }
  return started;
}

function bindWarning(ctx) {
  if (ctx.config.server.bind === '0.0.0.0') {
    log.warn('WARNING: the dashboard listens on every network (bind 0.0.0.0). It has no login.');
    log.warn('To close it: 0to1 config set server.bind 127.0.0.1 && 0to1 restart');
  }
}

async function runForeground(ctx, mods, only) {
  // One module service in the foreground (launchd uses this).
  if (only && only !== ENGINE_ID) {
    const def = serviceDefs(mods, ctx.which).find((d) => d.id === only);
    if (!def) { log.err(`No service "${only}".`); return 1; }
    return waitChild(spawn(def.cmd, def.args, { stdio: 'inherit', env: serviceEnv(ctx, def), cwd: def.cwd }));
  }
  const bin = ctx.engine.binary();
  if (!bin) { log.err('The engine is not installed. Run: 0to1 setup'); return 1; }
  if (running(ctx.paths, ENGINE_ID)) { log.err('Mission Control is already running. Run: 0to1 stop'); return 1; }
  const started = only ? [] : startServices(ctx, mods);
  bindWarning(ctx);
  const child = spawn(bin, engineStartArgs(ctx.config), { stdio: 'inherit', env: ctx.engine.env(), cwd: os.homedir() });
  let exited = false;
  child.on('exit', () => { exited = true; });
  if (child.pid) writeJson(pidFile(ctx.paths, ENGINE_ID), { pid: child.pid, started: new Date().toISOString(), match: 'mc-engine', cmd: bin }, 0o600);
  waitForEngine(ctx, { stopIf: () => exited }).then((up) => {
    if (up) { reportRoles(linkRoles(ctx.paths, mods, ctx.app)); brandTmux(ctx); log.ok(`Mission Control is running: ${ctx.engine.url()}`); }
  });
  const code = await waitChild(child);
  fs.rmSync(pidFile(ctx.paths, ENGINE_ID), { force: true });
  for (const id of started) await stopProc(ctx.paths, id);
  return code;
}

function waitChild(child) {
  return new Promise((resolve) => {
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
    child.on('error', (err) => { log.err(err.message); resolve(127); });
    child.on('exit', (code, signal) => resolve(signal ? 0 : code ?? 1));
  });
}

export async function startAll(ctx) {
  const mods = prepare(ctx);
  const mode = installedMode(ctx);
  if (mode) {
    const r = controlService(ctx, 'start', mode);
    if (r.needsSudo) { log.info('A system service runs Mission Control. Start it with:'); for (const c of r.commands) console.log(`  ${c}`); return 1; }
    if (!r.ok) { log.err(`The service did not start. ${r.detail}`); return 1; }
    if (!(await waitForEngine(ctx))) { log.err(`The engine did not answer at ${ctx.engine.url()}. Run: 0to1 logs`); return 1; }
    log.ok(`Mission Control is running (service): ${ctx.engine.url()}`);
    return 0;
  }
  const cfg = ctx.config;
  let info = running(ctx.paths, ENGINE_ID);
  if (info) log.info(`The engine is already running (pid ${info.pid}).`);
  else {
    const bin = ctx.engine.binary();
    if (!bin) { log.err('The engine is not installed. Run: 0to1 setup'); return 1; }
    if (await portBusy(cfg.server.bind, cfg.server.port)) {
      log.err(`Port ${cfg.server.port} is in use by another program.`);
      console.error('  Pick another port: 0to1 config set server.port 7801');
      return 1;
    }
    log.step('Starting the engine…');
    let exit = null;
    const child = startBackground(ctx.paths, ENGINE_ID, bin, engineStartArgs(cfg), { env: ctx.engine.env(), cwd: os.homedir() });
    child.on('error', (err) => { exit = err.message; });
    child.on('exit', (code) => { exit = `exit code ${code}`; });
    const up = await waitForEngine(ctx, { stopIf: () => exit !== null });
    if (!up) {
      if (exit === null) { await stopProc(ctx.paths, ENGINE_ID); log.err(`The engine did not answer at ${ctx.engine.url()} in time.`); }
      else { fs.rmSync(pidFile(ctx.paths, ENGINE_ID), { force: true }); log.err(`The engine stopped right after start (${exit}).`); }
      console.error(`  Read the log: 0to1 logs    (${logFile(ctx.paths, ENGINE_ID)})`);
      return 1;
    }
    log.ok(`Engine started (pid ${child.pid}).`);
  }
  reportRoles(linkRoles(ctx.paths, mods, ctx.app)); brandTmux(ctx);
  startServices(ctx, mods);
  bindWarning(ctx);
  log.ok(`Mission Control is running: ${ctx.engine.url()}`);
  return 0;
}

export default {
  name: 'start',
  summary: 'Start Mission Control (engine and module services)',
  usage: '0to1 start [--foreground]',
  help: '--foreground  Keep the engine in this terminal. Ctrl+C stops it.\nLogs: 0to1 logs',
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['foreground', 'prepare', 'link-roles'], str: ['only'] });
    if (flags.prepare) { prepare(ctx); return 0; }           // used by the systemd unit before start
    if (flags['link-roles']) {                               // used by the systemd unit after start
      const mods = enabledModules(ctx.config, ctx.app);
      if (await waitForEngine(ctx)) { reportRoles(linkRoles(ctx.paths, mods, ctx.app)); brandTmux(ctx); }
      return 0;
    }
    if (flags.foreground) return runForeground(ctx, prepare(ctx), flags.only);
    return startAll(ctx);
  },
};
