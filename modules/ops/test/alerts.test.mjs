import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decide, durationText, formatEvent, formatMessage, loadState, processResults, saveState, sendTelegram, stateFile, telegramConfig, REALERT_MS,
} from '../lib/alerts.mjs';
import { runOnce, watch, intervalMs } from '../lib/run.mjs';
import cmd, { resultsTable } from '../cli.mjs';
import { doctor } from '../doctor.mjs';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const T0 = new Date(2026, 9, 16, 12, 0, 0).getTime();
const FAKE_TOKEN = '1234567890' + ':' + 'TESTtoken'.repeat(4); // built from parts: not a real token
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const okDisk = { id: 'disk', ok: true, severity: 'info', message: 'Disk is 40% full (limit 85%).' };
const badDisk = { id: 'disk', ok: false, severity: 'warning', message: 'Disk is 91% full (limit 85%). 3.2 GB free.', fix: 'du -sh /h/* | sort -h' };
const badEngine = { id: 'engine', ok: false, severity: 'critical', message: 'The dashboard at http://127.0.0.1:7777 does not answer.', fix: '0to1 start' };
const okEngine = { id: 'engine', ok: true, severity: 'info', message: 'The dashboard answers at http://127.0.0.1:7777.' };

/** A fake clock plus a state that is carried from pass to pass, like the watcher does. */
function timeline() {
  let state = { version: 1, checks: {} };
  let now = T0;
  return {
    get now() { return now; },
    advance(ms) { now += ms; },
    pass(results) { const d = decide(results, state, now); state = d.state; return d.events.map((e) => `${e.type}:${e.id}`); },
    get state() { return state; },
  };
}

test('dedupe: alert once when a check turns bad, nothing while it stays bad', () => {
  const t = timeline();
  assert.deepEqual(t.pass([okDisk]), [], 'a healthy check says nothing');
  t.advance(5 * MIN);
  assert.deepEqual(t.pass([badDisk]), ['problem:disk']);
  for (let i = 0; i < 20; i++) { t.advance(5 * MIN); assert.deepEqual(t.pass([badDisk]), []); }
  assert.equal(t.state.checks.disk.since, T0 + 5 * MIN);
});

test('recovery: one "fixed" alert, then silence, and a new problem alerts again', () => {
  const t = timeline();
  t.pass([badDisk]);
  t.advance(2 * HOUR);
  assert.deepEqual(t.pass([okDisk]), ['recovered:disk']);
  assert.deepEqual(t.state.checks, {});
  t.advance(5 * MIN);
  assert.deepEqual(t.pass([okDisk]), []);
  t.advance(5 * MIN);
  assert.deepEqual(t.pass([badDisk]), ['problem:disk']);
});

test('re-alert: a reminder after 24 h, and again every 24 h', () => {
  const t = timeline();
  assert.deepEqual(t.pass([badDisk]), ['problem:disk']);
  t.advance(REALERT_MS - MIN);
  assert.deepEqual(t.pass([badDisk]), [], '23 h 59 min: not yet');
  t.advance(MIN);
  assert.deepEqual(t.pass([badDisk]), ['reminder:disk'], 'exactly 24 h');
  t.advance(12 * HOUR);
  assert.deepEqual(t.pass([badDisk]), []);
  t.advance(12 * HOUR);
  assert.deepEqual(t.pass([badDisk]), ['reminder:disk']);
  assert.equal(t.state.checks.disk.since, T0, '"since" keeps the first bad time');
  t.advance(HOUR);
  assert.deepEqual(t.pass([okDisk]), ['recovered:disk']);
});

test('checks are tracked one by one; a skipped check keeps its state', () => {
  const t = timeline();
  assert.deepEqual(t.pass([badDisk, badEngine]), ['problem:disk', 'problem:engine']);
  t.advance(5 * MIN);
  assert.deepEqual(t.pass([badDisk, okEngine]), ['recovered:engine']);
  t.advance(5 * MIN);
  assert.deepEqual(t.pass([{ ...okDisk, skipped: true }, okEngine]), [], 'skipped is not "fixed"');
  assert.ok(t.state.checks.disk);
  t.advance(5 * MIN);
  assert.deepEqual(t.pass([okDisk, okEngine]), ['recovered:disk']);
});

test('a check that is no longer run is forgotten after a week', () => {
  const t = timeline();
  t.pass([badDisk, { id: 'service.old', ok: false, severity: 'warning', message: 'Service old is not running.' }]);
  t.advance(6 * 24 * HOUR);
  t.pass([badDisk]);
  assert.ok(t.state.checks['service.old']);
  t.advance(2 * 24 * HOUR);
  t.pass([badDisk]);
  assert.equal(t.state.checks['service.old'], undefined);
});

test('message text: short, plain, with the fix command', () => {
  assert.equal(durationText(30 * 1000), '1 min');
  assert.equal(durationText(130 * MIN), '2 h 10 min');
  assert.equal(durationText(26 * HOUR), '26 h');
  assert.equal(durationText(72 * HOUR), '3 days');
  const now = T0 + 26 * HOUR;
  assert.equal(formatEvent({ type: 'problem', ...badDisk, since: T0 }, T0), 'PROBLEM: Disk is 91% full (limit 85%). 3.2 GB free.\nFix: du -sh /h/* | sort -h');
  assert.equal(formatEvent({ type: 'problem', ...badEngine, since: T0, handoff: '2026-10-16-ops-engine.txt' }, T0),
    'CRITICAL: The dashboard at http://127.0.0.1:7777 does not answer.\nFix: 0to1 start\nSteps: 0to1 handoff show 2026-10-16-ops-engine.txt');
  assert.equal(formatEvent({ type: 'reminder', ...badDisk, since: T0 }, now), 'STILL A PROBLEM (for 26 h): Disk is 91% full (limit 85%). 3.2 GB free.\nFix: du -sh /h/* | sort -h');
  assert.equal(formatEvent({ type: 'recovered', id: 'disk', severity: 'warning', message: okDisk.message, since: T0 }, T0 + 130 * MIN), 'FIXED: Disk is 40% full (limit 85%).\nIt was a problem for 2 h 10 min.');

  const text = formatMessage([
    { type: 'recovered', id: 'x', severity: 'warning', message: 'Service x runs.', since: T0 - HOUR },
    { type: 'problem', ...badDisk, since: T0 },
    { type: 'problem', ...badEngine, since: T0 },
  ], { host: 'box', now: T0 });
  assert.equal(text, [
    'Mission Control on box', '',
    'CRITICAL: The dashboard at http://127.0.0.1:7777 does not answer.', 'Fix: 0to1 start', '',
    'PROBLEM: Disk is 91% full (limit 85%). 3.2 GB free.', 'Fix: du -sh /h/* | sort -h', '',
    'FIXED: Service x runs.', 'It was a problem for 1 h.',
  ].join('\n'));
  const many = Array.from({ length: 200 }, (_, i) => ({ type: 'problem', id: `s${i}`, severity: 'warning', message: 'Service is not running. '.repeat(3), fix: '0to1 restart', since: T0 }));
  const long = formatMessage(many, { host: 'box', now: T0 });
  assert.ok(long.length < 4096, 'fits in one Telegram message');
  assert.match(long, /Run: 0to1 ops check$/);
});

test('telegram: sendMessage request shape (no network: fetch is injected)', async () => {
  const calls = [];
  const r = await sendTelegram({ token: FAKE_TOKEN, chatId: '4242', text: 'hello <b>&', fetch: async (url, init) => { calls.push({ url, init }); return json(200, { ok: true, result: {} }); } });
  assert.deepEqual(r, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.telegram.org/bot${FAKE_TOKEN}/sendMessage`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), { chat_id: '4242', text: 'hello <b>&', disable_web_page_preview: true });
  assert.equal(JSON.parse(calls[0].init.body).parse_mode, undefined, 'plain text: nothing to escape');
});

test('telegram: failures are reported without the token, and never throw', async () => {
  const denied = await sendTelegram({ token: FAKE_TOKEN, chatId: '1', text: 'x', fetch: async () => json(403, { ok: false, description: 'Forbidden: bot was blocked by the user' }) });
  assert.deepEqual(denied, { ok: false, error: 'HTTP 403: Forbidden: bot was blocked by the user' });
  const net = await sendTelegram({ token: FAKE_TOKEN, chatId: '1', text: 'x', fetch: async (url) => { throw new Error(`request to ${url} failed`); } });
  assert.equal(net.ok, false);
  assert.ok(!net.error.includes(FAKE_TOKEN));
  assert.match(net.error, /\[token\]/);
  const slow = await sendTelegram({ token: FAKE_TOKEN, chatId: '1', text: 'x', timeoutMs: 20, fetch: (_u, { signal }) => new Promise((_r, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  assert.deepEqual(slow, { ok: false, error: 'timeout' });
  let called = 0;
  assert.deepEqual(await sendTelegram({ token: '', chatId: '1', text: 'x', fetch: async () => { called += 1; } }), { ok: false, error: 'not configured' });
  assert.deepEqual(await sendTelegram({ token: FAKE_TOKEN, chatId: '', text: 'x', fetch: async () => { called += 1; } }), { ok: false, error: 'not configured' });
  assert.equal(called, 0);
});

// ── processResults with a temp MC_HOME ───────────────────────────────────────────────────────────
function fakeCtx({ ownerId = '4242', token = FAKE_TOKEN, config = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ops-alerts-'));
  const cfg = { ops: { healthIntervalSec: 300 }, telegram: { ownerId }, private: {}, modules: { enabled: [] }, ...config };
  return {
    home, app: '/nonexistent-app', config: cfg,
    get: (k) => k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), cfg),
    reloadConfig() {},
    paths: { root: home, run: path.join(home, 'run'), state: path.join(home, 'state'), backups: path.join(home, 'backups'), handoffs: path.join(home, 'handoffs'), private: path.join(home, 'private') },
    engine: { url: () => 'http://127.0.0.1:18903' },
    secrets: { get: (n) => (n === 'TELEGRAM_BOT_TOKEN' ? token || undefined : undefined) },
  };
}
function recorder(reply = () => json(200, { ok: true })) {
  const sent = [];
  const fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return reply(sent.length); };
  return { sent, fetch };
}

test('telegramConfig: token from the service env or the secret store; owner id from config', () => {
  assert.deepEqual(telegramConfig(fakeCtx(), {}), { token: FAKE_TOKEN, chatId: '4242', ready: true });
  assert.equal(telegramConfig(fakeCtx({ token: '' }), { TELEGRAM_BOT_TOKEN: 'from-env' }).token, 'from-env');
  assert.equal(telegramConfig(fakeCtx({ ownerId: '' }), {}).ready, false);
  assert.equal(telegramConfig(fakeCtx({ token: '' }), {}).ready, false);
});

test('processResults: one Telegram message per change; state in <home>/state/alerts.json', async () => {
  const ctx = fakeCtx();
  const tg = recorder();
  const deps = (now) => ({ now, fetch: tg.fetch, env: {}, host: 'box' });
  assert.equal((await processResults(ctx, [okDisk], deps(T0))).events.length, 0);
  assert.equal(tg.sent.length, 0);

  const first = await processResults(ctx, [badDisk], deps(T0 + 5 * MIN));
  assert.deepEqual(first.events.map((e) => e.type), ['problem']);
  assert.deepEqual(first.telegram, { ok: true });
  assert.deepEqual(tg.sent, [{ chat_id: '4242', text: 'Mission Control on box\n\nPROBLEM: Disk is 91% full (limit 85%). 3.2 GB free.\nFix: du -sh /h/* | sort -h', disable_web_page_preview: true }]);
  assert.equal(stateFile(ctx), path.join(ctx.home, 'state', 'alerts.json'));
  assert.equal(JSON.parse(fs.readFileSync(stateFile(ctx), 'utf8')).checks.disk.lastAlertAt, T0 + 5 * MIN);
  assert.equal(fs.statSync(stateFile(ctx)).mode & 0o777, 0o600);
  assert.deepEqual(first.handoffs, [], 'a warning does not write a handoff');

  await processResults(ctx, [badDisk], deps(T0 + 10 * MIN));
  await processResults(ctx, [badDisk], deps(T0 + 23 * HOUR));
  assert.equal(tg.sent.length, 1, 'still bad: no second message');
  await processResults(ctx, [badDisk], deps(T0 + 5 * MIN + 24 * HOUR));
  assert.equal(tg.sent.length, 2);
  assert.match(tg.sent[1].text, /STILL A PROBLEM \(for 24 h\)/);
  await processResults(ctx, [okDisk], deps(T0 + 26 * HOUR));
  assert.equal(tg.sent.length, 3);
  assert.match(tg.sent[2].text, /FIXED: Disk is 40% full/);
  await processResults(ctx, [okDisk], deps(T0 + 27 * HOUR));
  assert.equal(tg.sent.length, 3);
  assert.deepEqual(loadState(stateFile(ctx)).checks, {});
});

test('processResults: a critical problem always writes a handoff; recovery closes it', async () => {
  const ctx = fakeCtx();
  const tg = recorder();
  const r = await processResults(ctx, [badEngine], { now: T0, fetch: tg.fetch, env: {}, host: 'box' });
  assert.deepEqual(r.handoffs, ['2026-10-16-ops-engine.txt']);
  const text = fs.readFileSync(path.join(ctx.paths.handoffs, '2026-10-16-ops-engine.txt'), 'utf8');
  assert.equal(text, [
    'WHAT: The dashboard at http://127.0.0.1:7777 does not answer.',
    'WHY: Mission Control found a critical problem and cannot fix it alone.',
    'FROM: ops', '',
    '1. Run the fix command.', '[server] 0to1 start',
    '2. Check that the problem is gone.', '[server] 0to1 ops check', '',
  ].join('\n'));
  assert.match(tg.sent[0].text, /CRITICAL: .*\nFix: 0to1 start\nSteps: 0to1 handoff show 2026-10-16-ops-engine\.txt/);
  assert.equal(loadState(stateFile(ctx)).checks.engine.handoff, '2026-10-16-ops-engine.txt');

  await processResults(ctx, [okEngine], { now: T0 + HOUR, fetch: tg.fetch, env: {}, host: 'box' });
  assert.equal(fs.existsSync(path.join(ctx.paths.handoffs, '2026-10-16-ops-engine.txt')), false);
  assert.ok(fs.existsSync(path.join(ctx.paths.handoffs, 'done', '2026-10-16-ops-engine.txt')), 'the handoff moved to done/');
  assert.match(tg.sent[1].text, /FIXED: The dashboard answers/);
});

test('processResults: no Telegram set up → critical still gets a handoff, warnings go to the log, nothing repeats', async () => {
  const ctx = fakeCtx({ ownerId: '', token: '' });
  const log = [];
  let fetched = 0;
  const deps = (now) => ({ now, env: {}, host: 'box', log: (l) => log.push(l), fetch: async () => { fetched += 1; } });
  const r = await processResults(ctx, [badEngine, badDisk], deps(T0));
  assert.equal(r.telegram, null);
  assert.equal(fetched, 0);
  assert.deepEqual(r.handoffs, ['2026-10-16-ops-engine.txt']);
  assert.ok(log.some((l) => /PROBLEM: Disk is 91% full/.test(l)));
  assert.equal((await processResults(ctx, [badEngine, badDisk], deps(T0 + 5 * MIN))).events.length, 0);
});

test('processResults: when Telegram fails the alert is tried again on the next pass', async () => {
  const ctx = fakeCtx();
  let fail = true;
  const tg = recorder(() => (fail ? json(502, { ok: false, description: 'Bad Gateway' }) : json(200, { ok: true })));
  const log = [];
  const deps = (now) => ({ now, fetch: tg.fetch, env: {}, host: 'box', log: (l) => log.push(l) });
  const a = await processResults(ctx, [badDisk], deps(T0));
  assert.deepEqual(a.telegram, { ok: false, error: 'HTTP 502: Bad Gateway' });
  assert.ok(log.includes('telegram alert failed: HTTP 502: Bad Gateway'));
  assert.equal(loadState(stateFile(ctx)).checks.disk.lastAlertAt, null);
  fail = false;
  const b = await processResults(ctx, [badDisk], deps(T0 + 5 * MIN));
  assert.deepEqual(b.events.map((e) => e.type), ['problem']);
  assert.equal(loadState(stateFile(ctx)).checks.disk.since, T0, 'the first bad time is kept');
  assert.equal((await processResults(ctx, [badDisk], deps(T0 + 10 * MIN))).events.length, 0);

  // same for "fixed"
  fail = true;
  await processResults(ctx, [okDisk], deps(T0 + 15 * MIN));
  assert.ok(loadState(stateFile(ctx)).checks.disk, 'undelivered "fixed" keeps the state');
  fail = false;
  const c = await processResults(ctx, [okDisk], deps(T0 + 20 * MIN));
  assert.deepEqual(c.events.map((e) => e.type), ['recovered']);
  assert.deepEqual(loadState(stateFile(ctx)).checks, {});
});

test('state file: missing or damaged → clean start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-state-'));
  const f = path.join(dir, 'state', 'alerts.json');
  assert.deepEqual(loadState(f), { version: 1, checks: {} });
  saveState(f, { version: 1, checks: { a: { since: 1 } } });
  assert.deepEqual(loadState(f).checks, { a: { since: 1 } });
  fs.writeFileSync(f, '{broken');
  assert.deepEqual(loadState(f), { version: 1, checks: {} });
});

// ── runner, CLI, doctor ──────────────────────────────────────────────────────────────────────────
const NOWMS = T0;
const sysDeps = (over = {}) => ({
  now: NOWMS, env: {}, host: 'box', enabled: new Set(['core', 'ops']),
  statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 600, bavail: 600 }),
  services: [{ id: 'ops-watch', running: true }], privateHealthy: null, pools: null,
  newestBackup: NOWMS - HOUR, installedAt: NOWMS - 30 * 24 * HOUR, counterFiles: [],
  ...over,
});
/** fetch for a whole system: engine health + runs + Telegram, all recorded. */
function world({ engineUp = true } = {}) {
  const w = { engineUp, telegram: [], calls: [] };
  w.fetch = async (url, init) => {
    w.calls.push(String(url));
    if (String(url).startsWith('https://api.telegram.org/')) { w.telegram.push(JSON.parse(init.body).text); return json(200, { ok: true }); }
    if (!w.engineUp) throw new Error('ECONNREFUSED');
    return String(url).endsWith('/api/health') ? json(200, {}) : json(200, { runs: [] });
  };
  return w;
}

test('runOnce: checks → alert → recovery, end to end with fakes', async () => {
  const ctx = fakeCtx();
  const w = world({ engineUp: false });
  const a = await runOnce(ctx, sysDeps({ fetch: w.fetch }));
  assert.deepEqual(a.results.filter((r) => !r.ok).map((r) => r.id), ['engine']);
  assert.deepEqual(a.alerts.events.map((e) => `${e.type}:${e.id}`), ['problem:engine']);
  assert.equal(w.telegram.length, 1);
  await runOnce(ctx, sysDeps({ fetch: w.fetch, now: NOWMS + 5 * MIN }));
  assert.equal(w.telegram.length, 1, 'told once');
  w.engineUp = true;
  const c = await runOnce(ctx, sysDeps({ fetch: w.fetch, now: NOWMS + 10 * MIN }));
  assert.deepEqual(c.alerts.events.map((e) => `${e.type}:${e.id}`), ['recovered:engine']);
  assert.equal(w.telegram.length, 2);
  assert.ok(w.calls.every((u) => u.startsWith('http://127.0.0.1:18903/') || u.startsWith('https://api.telegram.org/')));
});

test('watch: loops on the configured interval, survives a failing pass, stops on abort', async () => {
  const ctx = fakeCtx({ config: { ops: { healthIntervalSec: 120 } } });
  assert.equal(intervalMs(ctx), 120000);
  assert.equal(intervalMs(fakeCtx({ config: { ops: { healthIntervalSec: 1 } } })), 30000, 'never faster than 30 s');
  assert.equal(intervalMs(fakeCtx({ config: { ops: {} } })), 300000);
  const w = world();
  const ctl = new AbortController();
  const sleeps = [];
  const log = [];
  let n = 0;
  const statfs = async () => { n += 1; if (n === 2) throw new Error('boom'); return { bsize: 4096, blocks: 1000, bfree: 600, bavail: 600 }; };
  const passes = await watch(ctx, sysDeps({ fetch: w.fetch, statfs, signal: ctl.signal, log: (l) => log.push(l), sleep: async (ms) => { sleeps.push(ms); if (sleeps.length === 4) ctl.abort(); } }));
  assert.equal(passes, 3);
  assert.deepEqual(sleeps, [60000, 120000, 120000, 120000], 'first a start delay, then the interval');
  assert.equal(log.filter((l) => /^pass done/.test(l)).length, 3);
  assert.equal(log.at(-1), 'ops watch stopped.');
});

function cli(ctx, argv, deps) {
  const out = [];
  const err = [];
  return cmd.run(argv, ctx, { out: (s) => out.push(s), err: (s) => err.push(s), deps }).then((code) => ({ code, out: out.join('\n'), err: err.join('\n') }));
}

test('0to1 ops check: table, --json, exit code, and no alerts unless --alert', async () => {
  assert.equal(cmd.name, 'ops');
  const ctx = fakeCtx();
  const w = world();
  const good = await cli(ctx, ['check'], sysDeps({ fetch: w.fetch }));
  assert.equal(good.code, 0);
  assert.match(good.out, /^CHECK\s+STATE\s+DETAIL\nengine\s+ok\s+The dashboard answers/);
  assert.match(good.out, /All 6 checks are ok\.$/);

  w.engineUp = false;
  const badRun = await cli(ctx, ['check'], sysDeps({ fetch: w.fetch }));
  assert.equal(badRun.code, 1);
  assert.match(badRun.out, /engine\s+critical\s+The dashboard at .* does not answer\.\n\s+Fix: 0to1 start/);
  assert.match(badRun.out, /runs\.blocked\s+skipped/);
  assert.match(badRun.out, /1 of 6 checks need attention\./);
  assert.equal(w.telegram.length, 0, 'check alone sends nothing');
  assert.equal(fs.existsSync(stateFile(ctx)), false, 'check alone changes no state');

  const asJson = JSON.parse((await cli(ctx, ['check', '--json'], sysDeps({ fetch: w.fetch }))).out);
  assert.equal(asJson.ok, false);
  assert.deepEqual(asJson.results[0], { id: 'engine', ok: false, severity: 'critical', message: 'The dashboard at http://127.0.0.1:18903 does not answer.', fix: '0to1 start' });

  const alerted = await cli(ctx, ['check', '--alert'], sysDeps({ fetch: w.fetch }));
  assert.match(alerted.out, /Alerts: 1 new\. Telegram: sent\./);
  assert.equal(w.telegram.length, 1);
  assert.equal((await cli(ctx, ['check', '--bogus'], sysDeps({ fetch: w.fetch }))).code, 2);
  assert.equal((await cli(ctx, ['nope'], {})).code, 2);
  assert.equal((await cli(ctx, [], {})).code, 0);
  assert.equal(resultsTable([{ id: 'a', ok: true, severity: 'info', message: 'fine' }]), 'CHECK  STATE  DETAIL\na      ok     fine');
});

test('0to1 ops test-alert: sends a test message, or says what to set up', async () => {
  const w = world();
  const sent = await cli(fakeCtx(), ['test-alert'], { fetch: w.fetch, env: {}, host: 'box', now: NOWMS });
  assert.equal(sent.code, 0);
  assert.match(sent.out, /Telegram: test message sent/);
  assert.equal(w.telegram[0], 'Mission Control on box\n\nCRITICAL: This is a test alert. Nothing is wrong.\nFix: 0to1 ops check');

  const ctx = fakeCtx({ ownerId: '', token: '' });
  const none = await cli(ctx, ['test-alert'], { fetch: w.fetch, env: {}, now: NOWMS });
  assert.equal(none.code, 1);
  assert.match(none.out, /Telegram: not set up\.\n {2}Add the bot token: 0to1 secret set TELEGRAM_BOT_TOKEN tools\n {2}Set your Telegram user id: 0to1 config set telegram\.ownerId <id>/);
  assert.equal(w.telegram.length, 1);
  const withHandoff = await cli(ctx, ['test-alert', '--handoff'], { fetch: w.fetch, env: {}, now: NOWMS });
  assert.equal(withHandoff.code, 0);
  assert.ok(fs.existsSync(path.join(ctx.paths.handoffs, '2026-10-16-ops-test.txt')));

  const failing = await cli(fakeCtx(), ['test-alert'], { fetch: async () => json(401, { ok: false, description: 'Unauthorized' }), env: {}, now: NOWMS });
  assert.equal(failing.code, 1);
  assert.match(failing.out, /Telegram: failed \(HTTP 401: Unauthorized\)/);
});

test('doctor hook: one row per check plus the alert channel', async () => {
  const w = world({ engineUp: false });
  const rows = await doctor(fakeCtx(), sysDeps({ fetch: w.fetch }));
  // runtime checks (dashboard up, services, proxy, runs, jobs) belong to `ops check`, not doctor
  assert.ok(!rows.some((r) => /^ops: (engine|service|proxy|runs|jobs)/.test(r.name)), 'no runtime rows in doctor');
  assert.ok(rows.some((r) => r.name === 'ops: disk' && r.ok === true));
  assert.ok(rows.every((r) => typeof r.warn === 'boolean' || r.name === 'ops: alert channel'));
  assert.ok(rows.every((r) => typeof r.name === 'string' && typeof r.ok === 'boolean' && typeof r.detail === 'string'));
  assert.ok(!rows.some((r) => /runs\./.test(r.name)), 'skipped checks are left out');
  assert.match(rows.at(-1).detail, /Telegram is set up/);
  assert.equal(w.telegram.length, 0, 'doctor never sends');
});
