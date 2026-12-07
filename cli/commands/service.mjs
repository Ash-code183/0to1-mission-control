import { log } from '../lib/log.mjs';
import { parseFlags, table } from './lib/args.mjs';
import { installService, uninstallService, installedMode, pickMode, serviceStatus } from './lib/svc.mjs';
import { stopProc, running, serviceDefs, ENGINE_ID } from './lib/proc.mjs';
import { enabledModules } from '../lib/manifest.mjs';
import { ensureHome } from './lib/home.mjs';

const MODE_TEXT = {
  'systemd-user': 'systemd user units',
  'systemd-system': 'systemd system units',
  launchd: 'launchd agents',
};

export async function runInstall(ctx) {
  ensureHome(ctx.paths);
  if (!ctx.engine.binary()) { log.err('The engine is not installed. Run: 0to1 setup'); return 1; }
  const mode = pickMode(ctx);
  if (mode !== 'systemd-system') {
    // the service manager takes over: stop what `0to1 start` started
    for (const s of serviceDefs(enabledModules(ctx.config, ctx.app), ctx.which)) if (running(ctx.paths, s.id)) await stopProc(ctx.paths, s.id);
    if (running(ctx.paths, ENGINE_ID)) await stopProc(ctx.paths, ENGINE_ID);
  }
  const res = installService(ctx, mode);
  log.ok(`Wrote ${res.files.length} unit file(s) (${MODE_TEXT[mode]}):`);
  for (const f of res.files) console.log(`  ${f}`);
  for (const c of res.ran) log.dim(`ran: ${c}`);
  for (const c of res.failed) log.err(`failed: ${c}`);
  if (mode === 'systemd-system') {
    log.warn('User services are not available here. Run these commands to finish:');
    for (const c of res.commands) console.log(`  ${c}`);
  } else if (mode === 'systemd-user') {
    log.info('To keep Mission Control running after you log out, run this once:');
    for (const c of res.commands) console.log(`  ${c}`);
  }
  return res.failed.length ? 1 : 0;
}

export default {
  name: 'service',
  summary: 'Start Mission Control at boot (systemd or launchd)',
  usage: '0to1 service install | uninstall | status [--json]',
  help: 'install    Linux: systemd user units. If those are not available, it writes unit files and prints the sudo commands.\n           macOS: launchd agents in ~/Library/LaunchAgents.\nuninstall  Removes the units of this install.',
  async run(argv, ctx) {
    const { flags, rest } = parseFlags(argv, { bool: ['json'] });
    const sub = rest[0] || 'status';
    if (sub === 'install') return runInstall(ctx);
    if (sub === 'uninstall') {
      const res = uninstallService(ctx);
      if (!res.removed.length && !res.commands.length) { log.info('No service is installed.'); return 0; }
      for (const f of res.removed) log.ok(`Removed ${f}`);
      if (res.commands.length) {
        log.warn('System units need sudo. Run:');
        for (const c of res.commands) console.log(`  ${c}`);
      }
      return 0;
    }
    if (sub === 'status') {
      const mode = installedMode(ctx);
      const units = serviceStatus(ctx, mode);
      if (flags.json) { console.log(JSON.stringify({ installed: !!mode, mode, units }, null, 2)); return mode ? 0 : 1; }
      if (!mode) { log.info('No service is installed. To install one: 0to1 service install'); return 1; }
      console.log(`Service manager: ${MODE_TEXT[mode]}`);
      console.log(table([['UNIT', 'STATE', 'PID'], ...units.map((u) => [u.unit, u.active ? 'active' : 'inactive', u.pid ?? '-'])]));
      return units.every((u) => u.active) ? 0 : 1;
    }
    log.err(`Unknown subcommand "${sub}". Usage: ${this.usage}`);
    return 2;
  },
};
