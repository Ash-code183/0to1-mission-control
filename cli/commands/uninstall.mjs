import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enabledModules, importModuleFile } from '../lib/manifest.mjs';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { removeLinks } from './lib/links.mjs';
import { uninstallService } from './lib/svc.mjs';
import { ENGINE_ID, stopProc, serviceDefs } from './lib/proc.mjs';
import { isInside } from './lib/enginefile.mjs';

export default {
  name: 'uninstall',
  summary: 'Remove links and services (keeps your data unless --purge)',
  usage: '0to1 uninstall [--purge] [--yes]',
  help: 'It stops Mission Control, removes the boot service and removes the links it made in ~/.claude.\n--purge  Also deletes the home folder: settings, secrets, chats, memory and backups.',
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['purge', 'yes', 'y'], alias: { y: 'yes' } });
    const p = ctx.paths;
    if (!flags.yes) {
      if (!ctx.isInteractive()) { log.err('Add --yes to uninstall without questions.'); return 2; }
      const q = flags.purge ? `Uninstall and DELETE all data in ${p.root}?` : 'Uninstall Mission Control? Your data stays.';
      if (!(await ctx.confirm(q, false))) { log.info('Nothing changed.'); return 1; }
    }
    let mods = [];
    try { mods = enabledModules(ctx.config, ctx.app); } catch { /* broken manifests must not block an uninstall */ }

    const svc = uninstallService(ctx);
    for (const f of svc.removed) log.ok(`Removed ${f}`);
    for (const def of serviceDefs(mods, ctx.which)) if ((await stopProc(p, def.id)).wasRunning) log.ok(`Stopped ${def.id}.`);
    if ((await stopProc(p, ENGINE_ID)).wasRunning) log.ok('Stopped the engine.');

    // optional module hook: `export async function uninstall(ctx)` next to its setup function
    for (const m of mods) {
      if (!m.setup) continue;
      try {
        const mod = await importModuleFile(m, m.setup);
        if (typeof mod.uninstall === 'function') await mod.uninstall(ctx);
      } catch (err) { log.warn(`${m.id}: ${err.message}`); }
    }

    const links = removeLinks(p);
    if (links.removed.length) log.ok(`Removed ${links.removed.length} link(s) from ~/.claude.`);
    for (const l of links.left) log.warn(`Left as is (it changed after setup): ${l}`);

    const shim = path.join(os.homedir(), '.local', 'bin', '0to1');
    try {
      if (fs.lstatSync(shim).isSymbolicLink() && isInside(path.resolve(path.dirname(shim), fs.readlinkSync(shim)), ctx.app)) {
        fs.unlinkSync(shim);
        log.ok(`Removed ${shim}`);
      }
    } catch { /* no shim */ }

    if (svc.commands.length) {
      log.warn('System units need sudo. Run:');
      for (const c of svc.commands) console.log(`  ${c}`);
    }

    if (flags.purge) {
      const looksOurs = fs.existsSync(p.config) || fs.existsSync(p.secretsDir) || fs.existsSync(p.state);
      const unsafe = p.root === '/' || p.root === os.homedir() || isInside(os.homedir(), p.root);
      if (unsafe || !looksOurs) { log.err(`Will not delete ${p.root}: it does not look like a Mission Control home.`); return 1; }
      fs.rmSync(p.root, { recursive: true, force: true });
      log.ok(`Deleted ${p.root}`);
    } else {
      log.info(`Your data is still in ${p.root}`);
      log.dim('To delete it too: 0to1 uninstall --purge');
    }
    return 0;
  },
};
