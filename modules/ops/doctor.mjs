// `0to1 doctor` hook for the ops module: the same checks as `0to1 ops check`, without alerts and
// without the key-pool check (that one calls the key provider; run `0to1 ops check` for it).
import { runChecks } from './lib/checks.mjs';
import { telegramConfig } from './lib/alerts.mjs';

const RUNTIME = ['engine', 'service', 'proxy', 'runs', 'jobs'];

export async function doctor(ctx, deps = {}) {
  const out = [];
  const results = await runChecks(ctx, { skip: ['keys'], ...deps });
  for (const r of results) {
    if (r.skipped) continue;
    // Runtime checks (dashboard up, services alive, blocked runs) are for `0to1 ops check` / the watcher.
    // `0to1 doctor` has its own reachability check, and before the first start they are not problems.
    if (RUNTIME.some((x) => r.id === x || r.id.startsWith(`${x}.`))) continue;
    // Only critical problems fail doctor; warnings (e.g. disk above the alert level) stay warnings.
    const failed = !r.ok && r.severity === 'critical';
    out.push({ name: `ops: ${r.id}`, ok: !failed, warn: !r.ok && !failed, detail: r.message, ...(r.fix ? { fix: r.fix } : {}) });
  }
  const tg = deps.telegram ?? telegramConfig(ctx, deps.env);
  out.push(tg.token && tg.chatId
    ? { name: 'ops: alert channel', ok: true, detail: 'Telegram is set up. Test it with: 0to1 ops test-alert' }
    : { name: 'ops: alert channel', ok: true, detail: 'Telegram is not set up. Alerts go to the ops log; critical problems also get a handoff file.' });
  return out;
}
