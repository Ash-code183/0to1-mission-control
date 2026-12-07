// `0to1 doctor` hook for the handoffs module.
import fs from 'node:fs';
import { list } from './lib/handoffs.mjs';

export async function doctor(ctx) {
  const dir = ctx.paths.handoffs;
  const out = [];
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.accessSync(dir, fs.constants.W_OK);
    out.push({ name: 'handoff folder', ok: true, detail: dir });
  } catch (err) {
    out.push({ name: 'handoff folder', ok: false, detail: `cannot write ${dir}: ${err.code || err.message}`, fix: `mkdir -p ${dir}` });
    return out;
  }
  const open = list({ dir });
  out.push({ name: 'open handoffs', ok: true, detail: open.length ? `${open.length} waiting. Run: 0to1 handoff list` : 'none' });
  return out;
}
