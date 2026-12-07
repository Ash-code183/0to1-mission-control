// One pass (checks → alerts) and the watch loop.
import { runChecks } from './checks.mjs';
import { processResults } from './alerts.mjs';

/** One pass: run every check, then send what is new. → { results, alerts } */
export async function runOnce(ctx, deps = {}) {
  ctx.reloadConfig?.();
  const results = await runChecks(ctx, deps);
  const alerts = await processResults(ctx, results, deps);
  return { results, alerts };
}

export const START_DELAY_MS = 60_000;

export function intervalMs(ctx) {
  const sec = Number(ctx.get('ops.healthIntervalSec'));
  return Math.max(30, Number.isFinite(sec) && sec > 0 ? sec : 300) * 1000;
}

/**
 * Loop until `signal` aborts. One failed pass never ends the loop.
 * deps: { signal, sleep(ms, signal), log(line), startDelayMs, maxPasses (tests), …runOnce deps }
 */
export async function watch(ctx, deps = {}) {
  const log = deps.log ?? ((line) => console.log(`${new Date().toISOString()} ${line}`));
  const sleep = deps.sleep ?? ((ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  }));
  let passes = 0;
  log(`ops watch started. One pass every ${Math.round(intervalMs(ctx) / 1000)} s.`);
  // `0to1 start` starts this watcher next to the dashboard and the other services. Give them time
  // to come up, or every start would send a false "does not answer" alert.
  const startDelayMs = deps.startDelayMs ?? START_DELAY_MS;
  if (startDelayMs > 0) await sleep(startDelayMs, deps.signal);
  while (!deps.signal?.aborted) {
    try {
      const { results, alerts } = await runOnce(ctx, { ...deps, log });
      const badCount = results.filter((r) => !r.ok).length;
      log(`pass done: ${results.length} checks, ${badCount} bad, ${alerts.events.length} new alerts`);
    } catch (err) {
      log(`pass failed: ${String(err?.message ?? err).split('\n')[0]}`);
    }
    passes += 1;
    if (deps.maxPasses && passes >= deps.maxPasses) break;
    await sleep(intervalMs(ctx), deps.signal);
  }
  log('ops watch stopped.');
  return passes;
}
