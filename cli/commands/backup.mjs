import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureDir, writeJson } from '../lib/fsutil.mjs';
import { expandHome } from '../lib/paths.mjs';
import { log } from '../lib/log.mjs';
import { parseFlags } from './lib/args.mjs';
import { appVersion } from './lib/home.mjs';

export const BACKUP_RE = /^0to1-backup-\d{8}-\d{6}\.tar\.gz$/;
export const KEEP = 7;
const DB_RE = /\.(db|sqlite|sqlite3)$/;

/** What a backup holds, relative to the home folder. */
export function backupItems(p, { secrets = false } = {}) {
  const rel = (f) => path.relative(p.root, f);
  const items = [rel(p.config), rel(path.join(p.engineHome, 'data')), rel(p.memory), rel(p.handoffs), rel(p.state)];
  if (secrets) items.push(rel(p.secretsDir));
  return items;
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** Copy a tree. Database files go through the online-backup API when sqlite3 is installed. → 'online-backup' | 'file-copy' | 'none' */
function copyTree(src, dest, sqlite3) {
  let mode = 'none';
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) { fs.symlinkSync(fs.readlinkSync(src), dest); return mode; }
  if (st.isFile()) { fs.copyFileSync(src, dest); fs.chmodSync(dest, st.mode & 0o777); return mode; }
  if (!st.isDirectory()) return mode; // sockets, pipes: nothing to save
  fs.mkdirSync(dest, { recursive: true, mode: st.mode & 0o777 });
  const names = fs.readdirSync(src);
  for (const name of names) {
    const from = path.join(src, name);
    const to = path.join(dest, name);
    const base = name.replace(/-(wal|shm)$/, '');
    if (DB_RE.test(name) && fs.lstatSync(from).isFile()) {
      if (sqlite3) {
        const r = spawnSync(sqlite3, [from, `.backup '${to.replace(/'/g, "''")}'`], { encoding: 'utf8' });
        if (r.status === 0) { mode = 'online-backup'; continue; }
      }
      fs.copyFileSync(from, to);
      for (const ext of ['-wal', '-shm']) if (fs.existsSync(from + ext)) fs.copyFileSync(from + ext, to + ext);
      mode = mode === 'online-backup' ? mode : 'file-copy';
      continue;
    }
    if (base !== name && DB_RE.test(base) && names.includes(base)) continue; // handled with its database
    const sub = copyTree(from, to, sqlite3);
    if (sub === 'online-backup' || (sub === 'file-copy' && mode === 'none')) mode = sub;
  }
  return mode;
}

/** Make one backup archive. → { file, items, sqlite, includesSecrets } */
export function createBackup(ctx, { outDir, secrets = false } = {}) {
  const p = ctx.paths;
  const dir = ensureDir(outDir ? path.resolve(expandHome(outDir)) : p.backups, 0o700);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), '0to1-backup-'));
  try {
    const sqlite3 = ctx.which('sqlite3');
    let sqlite = 'none';
    const items = [];
    for (const rel of backupItems(p, { secrets })) {
      const src = path.join(p.root, rel);
      if (!fs.existsSync(src)) continue;
      fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true });
      const m = copyTree(src, path.join(stage, rel), sqlite3);
      if (m === 'online-backup' || (m === 'file-copy' && sqlite === 'none')) sqlite = m;
      items.push(rel);
    }
    writeJson(path.join(stage, 'manifest.json'), { app: '0to1-mission-control', version: appVersion(ctx.app), createdAt: new Date().toISOString(), includesSecrets: !!secrets, sqlite, items });
    let file = path.join(dir, `0to1-backup-${stamp()}.tar.gz`);
    while (fs.existsSync(file)) file = path.join(dir, `0to1-backup-${stamp(new Date(Date.now() + 1000 * (1 + Math.floor(Math.random() * 50))))}.tar.gz`);
    const r = spawnSync('tar', ['-czf', file, '-C', stage, '.'], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`tar failed: ${(r.stderr || r.error?.message || '').trim()}`);
    fs.chmodSync(file, 0o600); // chats, memory and maybe secrets: owner only
    return { file, items, sqlite, includesSecrets: !!secrets };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** Keep the newest `keep` archives in dir. → removed files */
export function pruneBackups(dir, keep = KEEP) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => BACKUP_RE.test(n)).sort(); } catch { return []; }
  const old = names.slice(0, Math.max(0, names.length - keep));
  for (const n of old) fs.rmSync(path.join(dir, n), { force: true });
  return old.map((n) => path.join(dir, n));
}

export default {
  name: 'backup',
  summary: 'Save settings, chats, memory and notes to one file',
  usage: '0to1 backup [--out <dir>] [--include-secrets] [--keep <n>]',
  help: [
    'The file holds: config.json, the engine data, memory, handoffs and state.',
    `Default folder: <home>/backups. It keeps the newest ${KEEP} files there.`,
    '--include-secrets  Also save your secrets. Keep that file private.',
    'To restore: 0to1 restore <file>',
  ].join('\n'),
  async run(argv, ctx) {
    const { flags } = parseFlags(argv, { bool: ['include-secrets'], str: ['out', 'keep'] });
    if (!fs.existsSync(ctx.paths.root)) { log.err(`Nothing to back up: ${ctx.paths.root} does not exist.`); return 1; }
    if (!ctx.which('tar')) { log.err('tar is not installed.'); return 1; }
    const res = createBackup(ctx, { outDir: flags.out, secrets: !!flags['include-secrets'] });
    log.ok(`Backup written: ${res.file}`);
    log.dim(`Holds: ${res.items.join(', ')}`);
    if (res.sqlite === 'file-copy') log.warn('sqlite3 is not installed, so the database files were copied as they are (with their -wal and -shm files). For the safest copy, stop Mission Control first or install sqlite3.');
    if (res.includesSecrets) log.warn('This file holds your secrets. Its mode is 600. Do not share it.');
    if (!flags.out) {
      const removed = pruneBackups(ctx.paths.backups, Math.max(1, Number(flags.keep) || KEEP));
      if (removed.length) log.dim(`Removed ${removed.length} old backup(s).`);
    }
    return 0;
  },
};
