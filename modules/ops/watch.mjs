#!/usr/bin/env node
// Service entry for the ops watcher. `0to1 start` runs this file (see module.json → services).
// It does the same as `0to1 ops watch`. MC_HOME and MC_APP come from the service environment.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { watch } from './lib/run.mjs';

const app = process.env.MC_APP || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { makeCtx } = await import(pathToFileURL(path.join(app, 'cli', 'lib', 'ctx.mjs')).href);
const ctx = makeCtx();

const ctl = new AbortController();
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => ctl.abort());
await watch(ctx, { signal: ctl.signal });
