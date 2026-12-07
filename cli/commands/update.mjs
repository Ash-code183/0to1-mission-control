import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { appVersion } from './lib/home.mjs';

export const REINSTALL = 'curl -fsSL https://0to1.space/install.sh | bash';

export default {
  name: 'update',
  summary: 'Get the newest version (keeps your settings and secrets)',
  usage: '0to1 update [--no-pull] [--engine-bin <file>] [--skip-engine]',
  help: 'It refreshes the app, the engine, the plugin list and the Claude Code links.\nIt does not change your settings, your secrets or your data.',
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['no-pull', 'skip-engine'], str: ['engine-bin'] });
    const before = appVersion(ctx.app);
    const isGit = fs.existsSync(path.join(ctx.app, '.git'));
    if (flags['no-pull']) log.dim('Skipped the app refresh (--no-pull).');
    else if (isGit) {
      if (!ctx.which('git')) { log.err('git is not installed.'); return 1; }
      log.step('Getting the newest app…');
      const r = spawnSync('git', ['-C', ctx.app, 'pull', '--ff-only'], { stdio: 'inherit' });
      if (r.status !== 0) {
        log.err('git pull failed. If you changed files in the app folder, undo or commit the changes first.');
        console.error(`  App folder: ${ctx.app}`);
        return 1;
      }
    } else {
      log.warn('This install is not a git checkout, so it cannot update in place.');
      console.log(`  Run the installer again. It keeps your settings:\n    ${REINSTALL}`);
      console.log('  Now refreshing the engine, the plugin list and the links with the current app.');
    }
    // A new process: it runs the code that was just pulled, not the code loaded in this one.
    const args = [path.join(ctx.app, 'cli', 'bin', '0to1.mjs'), 'setup', '--refresh'];
    if (flags['engine-bin']) args.push('--engine-bin', flags['engine-bin']);
    if (flags['skip-engine']) args.push('--skip-engine');
    const r = spawnSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, MC_HOME: ctx.paths.root, MC_NONINTERACTIVE: '1' } });
    if (r.status !== 0) return r.status ?? 1;
    const after = appVersion(ctx.app);
    log.ok(before === after ? `Version ${after}.` : `Updated ${before} → ${after}.`);
    log.dim('Restart to apply: 0to1 restart');
    return 0;
  },
};
