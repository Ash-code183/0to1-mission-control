import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson } from '../lib/fsutil.mjs';
import { expandHome } from '../lib/paths.mjs';
import { SCOPES } from '../lib/secrets.mjs';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { ensureHome } from './lib/home.mjs';
import { ENGINE_ID, running } from './lib/proc.mjs';
import { installedMode, serviceStatus } from './lib/svc.mjs';
import { backupItems } from './backup.mjs';

export default {
  name: 'restore',
  summary: 'Put a backup file back',
  usage: '0to1 restore <file> [--yes]',
  help: 'Stop Mission Control first: 0to1 stop\nThe data that is there now moves to <home>/backups/pre-restore-<time>/.',
  async run(argv, ctx) {
    const { flags, rest } = parseFlags(argv, { bool: ['yes', 'y'], alias: { y: 'yes' } });
    if (flags.yes) process.env.MC_NONINTERACTIVE = '1';
    if (rest.length !== 1) { log.err(`Usage: ${this.usage}`); return 2; }
    const file = path.resolve(expandHome(rest[0]));
    if (!fs.existsSync(file)) { log.err(`File not found: ${file}`); return 1; }
    const p = ctx.paths;
    const mode = installedMode(ctx);
    const up = running(p, ENGINE_ID) || (mode && serviceStatus(ctx, mode).some((u) => u.id === ENGINE_ID && u.active));
    if (up) { log.err('Mission Control is running. Stop it first: 0to1 stop'); return 1; }

    const stage = fs.mkdtempSync(path.join(os.tmpdir(), '0to1-restore-'));
    try {
      const r = spawnSync('tar', ['-xzf', file, '-C', stage], { encoding: 'utf8' });
      if (r.status !== 0) { log.err(`Cannot read the backup: ${(r.stderr || '').trim().split('\n')[0]}`); return 1; }
      const manifest = readJson(path.join(stage, 'manifest.json'), null);
      if (manifest?.app !== '0to1-mission-control') { log.err('This file is not a Mission Control backup.'); return 1; }
      const allowed = new Set(backupItems(p, { secrets: true }));
      const items = (manifest.items ?? []).filter((rel) => allowed.has(rel) && fs.existsSync(path.join(stage, rel)));
      if (!items.length) { log.err('The backup is empty.'); return 1; }
      console.log(`Backup from ${manifest.createdAt} (version ${manifest.version}). It holds: ${items.join(', ')}`);
      if (!flags.yes && !(await ctx.confirm(`Replace the current data in ${p.root}?`, false))) { log.info('Nothing changed.'); return 1; }

      ensureHome(p);
      const aside = path.join(p.backups, `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      for (const rel of items) {
        const dest = path.join(p.root, rel);
        if (fs.existsSync(dest)) {
          fs.mkdirSync(path.dirname(path.join(aside, rel)), { recursive: true, mode: 0o700 });
          fs.renameSync(dest, path.join(aside, rel));
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(path.join(stage, rel), dest, { recursive: true, verbatimSymlinks: true });
      }
      if (fs.existsSync(aside)) fs.chmodSync(aside, 0o700);
      ensureHome(p); // secrets back to 700/600
      for (const s of SCOPES) fs.chmodSync(ctx.secrets.file(s), 0o600);
      log.ok(`Restored ${items.length} item(s) into ${p.root}`);
      if (fs.existsSync(aside)) log.dim(`The data from before is in ${aside}`);
      if (!manifest.includesSecrets) log.dim('This backup has no secrets. Your current secrets stay.');
      log.info('Start again: 0to1 start');
      return 0;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  },
};
