// `0to1 ops …` — health checks and alerts.
import { runChecks } from './lib/checks.mjs';
import { formatMessage, processResults, sendTelegram, telegramConfig, writeHandoff } from './lib/alerts.mjs';
import { watch } from './lib/run.mjs';

const USAGE = `Usage:
  0to1 ops check [--json] [--alert]   Run every check once and print a table.
                                      --alert also sends alerts for new problems.
  0to1 ops watch                      Check on a timer and send alerts (0to1 start runs this).
  0to1 ops test-alert [--handoff]     Send a test message to Telegram. --handoff also writes a test handoff.`;

/** Aligned text table. rows: string[][] (first row = header). */
export function renderTable(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c] ?? '').length)));
  return rows.map((r) => r.map((cell, c) => (c === r.length - 1 ? String(cell ?? '') : String(cell ?? '').padEnd(widths[c]))).join('  ').trimEnd()).join('\n');
}

export function resultsTable(results) {
  const rows = [['CHECK', 'STATE', 'DETAIL']];
  for (const r of results) {
    rows.push([r.id, r.skipped ? 'skipped' : r.ok ? 'ok' : r.severity, r.message]);
    if (!r.ok && r.fix) rows.push(['', '', `Fix: ${r.fix}`]);
  }
  return renderTable(rows);
}

export default {
  name: 'ops',
  summary: 'Check that everything is healthy and send alerts',
  usage: '0to1 ops check [--json] [--alert] | watch | test-alert [--handoff]',
  /** `io` is a test seam: { out(line), err(line), deps (passed to the checks and alerts) } */
  async run(argv, ctx, io = {}) {
    const out = io.out ?? ((s) => console.log(s));
    const err = io.err ?? ((s) => console.error(s));
    const deps = io.deps ?? {};
    const [sub, ...rest] = argv;
    const flags = new Set(rest);
    const allow = (...names) => { for (const f of flags) if (!names.includes(f)) throw new Error(`unknown option ${f}`); };
    try {
      if (sub === 'check') {
        allow('--json', '--alert');
        const results = await runChecks(ctx, deps);
        let alerts = null;
        if (flags.has('--alert')) alerts = await processResults(ctx, results, deps);
        const badCount = results.filter((r) => !r.ok).length;
        if (flags.has('--json')) out(JSON.stringify({ ok: badCount === 0, results, ...(alerts ? { alerts: { events: alerts.events, telegram: alerts.telegram, handoffs: alerts.handoffs } } : {}) }, null, 2));
        else {
          out(resultsTable(results));
          out('');
          out(badCount ? `${badCount} of ${results.length} checks need attention.` : `All ${results.length} checks are ok.`);
          if (alerts) out(alerts.events.length ? `Alerts: ${alerts.events.length} new. Telegram: ${alerts.telegram ? (alerts.telegram.ok ? 'sent' : `failed (${alerts.telegram.error})`) : 'not set up'}.` : 'Alerts: nothing new.');
        }
        return badCount ? 1 : 0;
      }
      if (sub === 'watch') {
        allow();
        const ctl = new AbortController();
        const stop = () => ctl.abort();
        process.once('SIGTERM', stop);
        process.once('SIGINT', stop);
        await watch(ctx, { ...deps, signal: deps.signal ?? ctl.signal });
        return 0;
      }
      if (sub === 'test-alert') {
        allow('--handoff');
        const now = deps.now ?? Date.now();
        const event = { type: 'problem', id: 'test', severity: 'critical', message: 'This is a test alert. Nothing is wrong.', fix: '0to1 ops check', since: now, handoff: null };
        if (flags.has('--handoff')) {
          event.handoff = writeHandoff(event, { dir: deps.handoffDir ?? ctx.paths.handoffs, now: new Date(now), log: err });
          out(event.handoff ? `Handoff: wrote ${event.handoff}. Remove it with: 0to1 handoff done ${event.handoff}` : 'Handoff: not written.');
        }
        const tg = deps.telegram ?? telegramConfig(ctx, deps.env);
        if (!tg.token || !tg.chatId) {
          out('Telegram: not set up.');
          if (!tg.token) out('  Add the bot token: 0to1 secret set TELEGRAM_BOT_TOKEN tools');
          if (!tg.chatId) out('  Set your Telegram user id: 0to1 config set telegram.ownerId <id>');
          out('Until then, alerts go to the ops log, and critical problems also get a handoff file.');
          return flags.has('--handoff') && event.handoff ? 0 : 1;
        }
        const r = await sendTelegram({ token: tg.token, chatId: tg.chatId, text: formatMessage([event], { host: deps.host, now }), fetch: deps.fetch });
        out(r.ok ? 'Telegram: test message sent. Look at your chat with the bot.' : `Telegram: failed (${r.error}). Open your bot in Telegram and press Start, then try again.`);
        return r.ok ? 0 : 1;
      }
      if (sub === undefined || sub === 'help' || sub === '--help' || sub === '-h') { out(USAGE); return 0; }
      err(`unknown ops command "${sub}".\n${USAGE}`);
      return 2;
    } catch (e) {
      err(e.message);
      return /^unknown option/.test(e.message) ? 2 : 1;
    }
  },
};
