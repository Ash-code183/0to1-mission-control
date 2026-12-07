// Setup hook: install the model shims into <home>/bin (first on the PATH of every agent).
// Idempotent: a shim is rewritten only when its content changed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDir, writeAtomic } from '../../cli/lib/fsutil.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SHIMS = ['claude', 'cursor-agent'];

/** Copy the shims and record the app folder next to them. Returns the names that changed. */
export function installShims(ctx) {
  const bin = ensureDir(ctx.paths.bin);
  const changed = [];
  for (const name of SHIMS) {
    const body = fs.readFileSync(path.join(HERE, 'bin', name));
    const dest = path.join(bin, name);
    let same = false;
    try { same = !fs.lstatSync(dest).isSymbolicLink() && fs.readFileSync(dest).equals(body); } catch { /* not there yet */ }
    if (same) { fs.chmodSync(dest, 0o755); continue; }
    try { fs.unlinkSync(dest); } catch { /* nothing to replace */ }
    writeAtomic(dest, body, 0o755);
    changed.push(name);
  }
  // The shims read this file to find the app when the engine did not set MC_APP.
  const marker = path.join(bin, '.mc-app');
  let cur = '';
  try { cur = fs.readFileSync(marker, 'utf8'); } catch { /* first run */ }
  if (cur !== ctx.app + '\n') writeAtomic(marker, ctx.app + '\n', 0o644);
  return changed;
}

/** First program called `name` on PATH that is not one of our shims. */
export function findReal(name, ctx, envPath = process.env.PATH || '') {
  for (const dir of envPath.split(':')) {
    const f = path.join(dir || '.', name);
    try {
      if (path.resolve(dir) === path.resolve(ctx.paths.bin)) continue;
      const st = fs.statSync(f);
      if (!st.isFile() || !(st.mode & 0o111)) continue;
      const fd = fs.openSync(f, 'r');
      const buf = Buffer.alloc(200);
      const n = fs.readSync(fd, buf, 0, 200, 0);
      fs.closeSync(fd);
      if (buf.subarray(0, n).includes('0to1-router-shim')) continue;
      return f;
    } catch { /* keep looking */ }
  }
  return null;
}

export async function setup(ctx) {
  const changed = installShims(ctx);
  ctx.log.ok(changed.length ? `Model shims installed in ${ctx.paths.bin} (${changed.join(', ')})` : 'Model shims are up to date');
  if (!findReal('claude', ctx)) ctx.log.warn('Claude Code is not on your PATH. Install it, then run: 0to1 doctor');
}
