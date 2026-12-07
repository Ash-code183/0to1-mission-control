#!/usr/bin/env node
// Service: keeps handoff files in step with the laptop. Runs `bridge sync` on a timer.
// When the laptop is offline (asleep, lid closed) it waits longer and stays quiet.
import { pathToFileURL } from 'node:url';
import { makeCtx } from '../../cli/lib/ctx.mjs';
import { laptopConfig, syncOnce, nextDelayMs, realRun } from './lib/bridge.mjs';

/** One loop step. Returns the pause before the next one. Logs only when something changed. */
export function tick(ctx, { run = realRun, prev = { status: '', delayMs: 0 }, log = console.log } = {}) {
  ctx.reloadConfig();
  let r;
  try {
    r = syncOnce(ctx.paths, ctx.config, { run });
  } catch (err) {
    r = { status: 'error', detail: err.message };
  }
  const stamp = new Date().toISOString();
  if (r.status === 'ok' && (r.pushed.length || r.done.length || r.archived.length) && JSON.stringify(r.pushed) !== JSON.stringify(prev.pushed ?? null)) {
    log(`${stamp} synced: ${r.pushed.length} open on the laptop, ${r.done.length} marked done, ${r.archived.length} archived`);
  } else if (r.status !== prev.status) {
    if (r.status === 'offline') log(`${stamp} laptop offline: waiting`);
    else if (r.status === 'unconfigured') log(`${stamp} no laptop paired (run: 0to1 bridge pair): waiting`);
    else if (r.status === 'ok') log(`${stamp} laptop online`);
  }
  if (r.status === 'error' || r.status === 'invalid') log(`${stamp} ${r.status}: ${r.detail}`);
  const delayMs = nextDelayMs({ status: r.status, baseSec: laptopConfig(ctx.config).syncIntervalSec, prevMs: r.status === prev.status ? prev.delayMs : 0 });
  return { status: r.status, delayMs, pushed: r.pushed };
}

async function main() {
  const ctx = makeCtx();
  let prev = { status: '', delayMs: 0 };
  let stop = false;
  let wake = () => {};
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stop = true; wake(); });
  while (!stop) {
    prev = tick(ctx, { prev });
    await new Promise((res) => { const t = setTimeout(res, prev.delayMs); wake = () => { clearTimeout(t); res(); }; });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
