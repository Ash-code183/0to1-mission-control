// `0to1 connect import` and setup step "import": bring in an existing Claude Code setup.
// The work lives in the import module (modules/import, also `0to1 import …`). This file is the
// bridge to it. Contract: runImport(ctx, o) → {status, detail}; importDone(ctx) → boolean.
import path from 'node:path';
import { readJson } from '../../lib/fsutil.mjs';
import { moduleExport } from './apply.mjs';

/**
 * With a terminal: the inventory, then one question per part (laptop copy, memories, role menu,
 * private mode). Without one: MC_IMPORT=local|laptop runs the safe defaults (see modules/import/lib/run.mjs).
 */
export async function runImport(ctx, o = {}) {
  const run = await moduleExport(ctx, 'import', 'lib/run.mjs', 'runImport');
  if (!run) return { status: ctx.isInteractive() ? 'pending' : 'skipped', detail: 'this install has no import module' };
  return run(ctx, o);
}

/** Done = <home>/state/import.json records a completed import. */
export function importDone(ctx) {
  try {
    return !!readJson(path.join(ctx.paths.state, 'import.json'), {})?.completedAt;
  } catch {
    return false;
  }
}
