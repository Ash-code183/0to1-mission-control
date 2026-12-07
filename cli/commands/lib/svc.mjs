// Install, remove and drive OS services (systemd user units, system unit files, launchd).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enabledModules } from '../../lib/manifest.mjs';
import { ensureDir, writeAtomic } from '../../lib/fsutil.mjs';
import { unitSpecs, renderSystemd, renderLaunchd, unitName, launchdLabel, UNIT_PREFIX, LAUNCHD_PREFIX } from './units.mjs';
import { serviceDefs, ENGINE_ID } from './proc.mjs';

export const userUnitDir = () => path.join(os.homedir(), '.config', 'systemd', 'user');
export const launchAgentsDir = () => path.join(os.homedir(), 'Library', 'LaunchAgents');
export const systemUnitDir = '/etc/systemd/system';
export const stagedDir = (p) => path.join(p.root, 'services');
const cliPath = (ctx) => path.join(ctx.app, 'cli', 'bin', '0to1.mjs');

function mentions(file, needle) {
  try { return fs.readFileSync(file, 'utf8').includes(needle); } catch { return false; }
}

/** Which service manager runs THIS install (the unit must name this home), or null. */
export function installedMode(ctx) {
  const home = ctx.paths.root;
  if (mentions(path.join(userUnitDir(), unitName(ENGINE_ID)), home)) return 'systemd-user';
  if (mentions(path.join(launchAgentsDir(), `${launchdLabel(ENGINE_ID)}.plist`), home)) return 'launchd';
  if (mentions(path.join(systemUnitDir, unitName(ENGINE_ID)), home)) return 'systemd-system';
  return null;
}

/** Which mode an install would use here. MC_SERVICE_MODE overrides: systemd-user | systemd-system | launchd. */
export function pickMode(ctx) {
  const forced = process.env.MC_SERVICE_MODE;
  if (['systemd-user', 'systemd-system', 'launchd'].includes(forced)) return forced;
  if (ctx.platform === 'darwin') return 'launchd';
  if (ctx.which('systemctl') && ctx.sh('systemctl', ['--user', 'show-environment'], { timeout: 10000 }).code === 0) return 'systemd-user';
  return 'systemd-system';
}

export function specsFor(ctx) {
  const services = serviceDefs(enabledModules(ctx.config, ctx.app), ctx.which);
  return unitSpecs({ p: ctx.paths, cfg: ctx.config, app: ctx.app, cli: cliPath(ctx), services });
}

function ourFiles(dir, re) {
  try { return fs.readdirSync(dir).filter((f) => re.test(f)).map((f) => path.join(dir, f)); } catch { return []; }
}
const SD_RE = new RegExp(`^${UNIT_PREFIX}-.+\\.service$`);
const LD_RE = new RegExp(`^${LAUNCHD_PREFIX.replace(/\./g, '\\.')}\\..+\\.plist$`);

/** Write unit files and (for user-level managers) enable and start them. → {mode, files, commands, ran} */
export function installService(ctx, mode = pickMode(ctx)) {
  const specs = specsFor(ctx);
  const res = { mode, files: [], commands: [], ran: [], failed: [] };
  const run = (cmd, args) => {
    const r = ctx.sh(cmd, args, { timeout: 60000 });
    (r.code === 0 ? res.ran : res.failed).push(`${cmd} ${args.join(' ')}${r.code === 0 ? '' : `  (${(r.stderr || '').trim().split('\n')[0]})`}`);
    return r.code === 0;
  };
  if (mode === 'systemd-user') {
    const dir = ensureDir(userUnitDir());
    const units = renderSystemd(specs);
    const keep = new Set(units.map((u) => path.join(dir, u.file)));
    for (const old of ourFiles(dir, SD_RE)) if (!keep.has(old) && mentions(old, ctx.paths.root)) {
      run('systemctl', ['--user', 'disable', '--now', path.basename(old)]);
      fs.rmSync(old, { force: true });
    }
    for (const u of units) { writeAtomic(path.join(dir, u.file), u.text, 0o644); res.files.push(path.join(dir, u.file)); }
    run('systemctl', ['--user', 'daemon-reload']);
    for (const u of units) run('systemctl', ['--user', 'enable', '--now', u.file]);
    res.commands.push(`sudo loginctl enable-linger ${os.userInfo().username}`);
  } else if (mode === 'systemd-system') {
    const dir = ensureDir(stagedDir(ctx.paths));
    const units = renderSystemd(specs, { system: true });
    for (const old of ourFiles(dir, SD_RE)) fs.rmSync(old, { force: true });
    for (const u of units) { writeAtomic(path.join(dir, u.file), u.text, 0o644); res.files.push(path.join(dir, u.file)); }
    res.commands.push(`sudo cp ${units.map((u) => path.join(dir, u.file)).join(' ')} ${systemUnitDir}/`);
    res.commands.push('sudo systemctl daemon-reload');
    res.commands.push(`sudo systemctl enable --now ${units.map((u) => u.file).join(' ')}`);
  } else if (mode === 'launchd') {
    const dir = ensureDir(launchAgentsDir());
    const uid = process.getuid();
    for (const u of renderLaunchd(specs)) {
      const file = path.join(dir, u.file);
      if (fs.existsSync(file)) ctx.sh('launchctl', ['bootout', `gui/${uid}/${u.label}`], { timeout: 30000 });
      writeAtomic(file, u.text, 0o644);
      res.files.push(file);
      run('launchctl', ['bootstrap', `gui/${uid}`, file]);
    }
  } else throw new Error(`unknown service mode ${mode}`);
  return res;
}

/** Remove the units of this install. Unit files of another install are left alone. */
export function uninstallService(ctx) {
  const res = { removed: [], commands: [], ran: [] };
  const home = ctx.paths.root;
  for (const f of ourFiles(userUnitDir(), SD_RE)) {
    if (!mentions(f, home)) continue;
    ctx.sh('systemctl', ['--user', 'disable', '--now', path.basename(f)], { timeout: 60000 });
    res.ran.push(`systemctl --user disable --now ${path.basename(f)}`);
    fs.rmSync(f, { force: true });
    res.removed.push(f);
  }
  if (res.removed.length) ctx.sh('systemctl', ['--user', 'daemon-reload'], { timeout: 30000 });
  for (const f of ourFiles(launchAgentsDir(), LD_RE)) {
    if (!mentions(f, home)) continue;
    ctx.sh('launchctl', ['bootout', `gui/${process.getuid()}/${path.basename(f, '.plist')}`], { timeout: 30000 });
    fs.rmSync(f, { force: true });
    res.removed.push(f);
  }
  for (const f of ourFiles(stagedDir(ctx.paths), SD_RE)) { fs.rmSync(f, { force: true }); res.removed.push(f); }
  const system = ourFiles(systemUnitDir, SD_RE).filter((f) => mentions(f, home));
  if (system.length) {
    const names = system.map((f) => path.basename(f)).join(' ');
    res.commands.push(`sudo systemctl disable --now ${names}`, `sudo rm ${system.join(' ')}`, 'sudo systemctl daemon-reload');
  }
  return res;
}

/** start | stop | restart the installed units. → {handled, commands} (commands = what the user must run with sudo) */
export function controlService(ctx, action, mode = installedMode(ctx)) {
  const ids = specsFor(ctx).map((s) => s.id);
  if (mode === 'systemd-user') {
    const r = ctx.sh('systemctl', ['--user', action, ...ids.map(unitName)], { timeout: 120000 });
    return { handled: true, ok: r.code === 0, detail: r.stderr.trim() };
  }
  if (mode === 'launchd') {
    const uid = process.getuid();
    let ok = true;
    for (const id of ids) {
      const target = `gui/${uid}/${launchdLabel(id)}`;
      const file = path.join(launchAgentsDir(), `${launchdLabel(id)}.plist`);
      if (action === 'stop' || action === 'restart') ctx.sh('launchctl', ['bootout', target], { timeout: 30000 });
      if (action === 'start' || action === 'restart') ok = ctx.sh('launchctl', ['bootstrap', `gui/${uid}`, file], { timeout: 30000 }).code === 0 && ok;
    }
    return { handled: true, ok, detail: '' };
  }
  if (mode === 'systemd-system') {
    return { handled: true, ok: false, needsSudo: true, commands: [`sudo systemctl ${action} ${ids.map(unitName).join(' ')}`] };
  }
  return { handled: false };
}

/** Per-unit state from the service manager: [{id, unit, active, pid}] */
export function serviceStatus(ctx, mode = installedMode(ctx)) {
  if (!mode) return [];
  return specsFor(ctx).map((s) => {
    if (mode === 'launchd') {
      const r = ctx.sh('launchctl', ['print', `gui/${process.getuid()}/${launchdLabel(s.id)}`], { timeout: 15000 });
      const pid = Number(/^\s*pid = (\d+)/m.exec(r.stdout)?.[1]) || null;
      return { id: s.id, unit: launchdLabel(s.id), active: r.code === 0 && !!pid, pid };
    }
    const args = [...(mode === 'systemd-user' ? ['--user'] : []), 'show', '-p', 'ActiveState,MainPID,ActiveEnterTimestamp', unitName(s.id)];
    const r = ctx.sh('systemctl', args, { timeout: 15000 });
    const get = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(r.stdout)?.[1] ?? '';
    const pid = Number(get('MainPID')) || null;
    const since = get('ActiveEnterTimestamp');
    return { id: s.id, unit: unitName(s.id), active: get('ActiveState') === 'active', pid, started: since && !Number.isNaN(Date.parse(since)) ? new Date(since).toISOString() : undefined };
  });
}
