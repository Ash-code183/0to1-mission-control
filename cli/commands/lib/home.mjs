// Home folder layout and small shared facts (app version, machine kind).
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readJson, writeJson } from '../../lib/fsutil.mjs';
import { SCOPES } from '../../lib/secrets.mjs';

/** Create every home folder. Safe to call often. Secrets and run/tmux are private (0700). */
export function ensureHome(p) {
  ensureDir(p.root);
  for (const d of [p.engineHome, p.bin, p.handoffs, p.memory, p.private, p.backups, p.logs, p.run, p.state]) ensureDir(d);
  for (const d of [p.secretsDir, path.join(p.run, 'tmux')]) {
    ensureDir(d, 0o700);
    fs.chmodSync(d, 0o700);
  }
  for (const s of SCOPES) {
    const f = path.join(p.secretsDir, `${s}.env`);
    if (!fs.existsSync(f)) fs.writeFileSync(f, '', { mode: 0o600 });
    fs.chmodSync(f, 0o600);
  }
}

export function appVersion(app) {
  return readJson(path.join(app, 'package.json'), {}).version || '0.0.0';
}

/**
 * 'laptop' (a person sits at it) or 'server'. Order: MC_MACHINE, then the answer saved by setup
 * (config machine.kind), then what the machine looks like.
 */
export function machineKind(env = process.env, platform = process.platform, saved = '') {
  if (env.MC_MACHINE === 'server' || env.MC_MACHINE === 'laptop') return env.MC_MACHINE;
  if (saved === 'server' || saved === 'laptop') return saved;
  if (platform === 'darwin') return 'laptop';
  return env.DISPLAY || env.WAYLAND_DISPLAY ? 'laptop' : 'server';
}

/** machineKind for a ctx: honours the answer saved by setup. */
export const kindOf = (ctx) => machineKind(process.env, ctx.platform, ctx.get('machine.kind'));

const stateFile = (p) => path.join(p.state, 'setup.json');
export const loadSetupState = (p) => readJson(stateFile(p), {});
export const saveSetupState = (p, s) => writeJson(stateFile(p), s);
