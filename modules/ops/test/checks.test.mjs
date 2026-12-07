import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkBackup, checkCounters, checkDisk, checkEngine, checkKeyPools, checkPrivateProxy, checkRuns, checkServices,
  fetchRuns, findCounterFiles, newestMtime, parseEngineTime, pidAlive, readPidFiles, runChecks,
} from '../lib/checks.mjs';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const sql = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const SHAPE = (r) => { assert.equal(typeof r.id, 'string'); assert.equal(typeof r.ok, 'boolean'); assert.ok(['critical', 'warning', 'info'].includes(r.severity)); assert.equal(typeof r.message, 'string'); };

test('engine: up, HTTP error, no answer', async () => {
  const urls = [];
  const up = await checkEngine({ url: 'http://127.0.0.1:9', fetch: async (u) => { urls.push(u); return json(200, { ok: true }); } });
  assert.deepEqual([up.id, up.ok], ['engine', true]);
  assert.deepEqual(urls, ['http://127.0.0.1:9/api/health']);
  const err = await checkEngine({ url: 'http://127.0.0.1:9', fetch: async () => json(500, {}) });
  assert.deepEqual([err.ok, err.severity, err.fix], [false, 'critical', '0to1 restart']);
  assert.match(err.message, /HTTP 500/);
  const down = await checkEngine({ url: 'http://127.0.0.1:9', fetch: async () => { throw new Error('ECONNREFUSED'); } });
  assert.deepEqual([down.ok, down.severity, down.fix], [false, 'critical', '0to1 start']);
  assert.match(down.message, /does not answer/);
  [up, err, down].forEach(SHAPE);
});

test('engine: a hung request is cut off by the timeout', async () => {
  const hang = (_u, { signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));
  const r = await checkEngine({ url: 'http://127.0.0.1:9', fetch: hang, timeoutMs: 20 });
  assert.equal(r.ok, false);
});

test('services: one result per service; the engine is left to its own check', () => {
  const r = checkServices({ services: [{ id: 'engine', running: false }, { id: 'telegram-telegram', running: true }, { id: 'ops-watch', running: false }] });
  assert.deepEqual(r.map((x) => [x.id, x.ok]), [['service.telegram-telegram', true], ['service.ops-watch', false]]);
  assert.equal(r[1].severity, 'warning');
  assert.match(r[1].message, /ops-watch is not running/);
  assert.equal(r[1].fix, '0to1 restart');
  r.forEach(SHAPE);
});

test('pid files: JSON or bare number, alive or dead, unreadable', () => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-run-'));
  fs.writeFileSync(path.join(run, 'ops-watch.pid'), JSON.stringify({ pid: 111, match: 'node' }));
  fs.writeFileSync(path.join(run, 'private-proxy.pid'), '222\n');
  fs.writeFileSync(path.join(run, 'broken.pid'), '{nope');
  fs.writeFileSync(path.join(run, 'tmux.sock'), '');
  const alive = (info) => info?.pid === 111;
  assert.deepEqual(readPidFiles(run, { alive }), [
    { id: 'broken', running: false, pid: null },
    { id: 'ops-watch', running: true, pid: 111 },
    { id: 'private-proxy', running: false, pid: 222 },
  ]);
  assert.deepEqual(readPidFiles(path.join(run, 'missing')), []);

  const noSuch = () => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); };
  const eperm = () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); };
  assert.equal(pidAlive({ pid: 5 }, { kill: noSuch, platform: 'darwin' }), false);
  assert.equal(pidAlive({ pid: 5 }, { kill: eperm, platform: 'darwin' }), true, 'a process of another user is alive');
  assert.equal(pidAlive({ pid: 5 }, { kill: () => {}, platform: 'darwin' }), true);
  assert.equal(pidAlive({ pid: 0 }, { kill: () => {} }), false);
  assert.equal(pidAlive(null), false);
  const proc = (cmdline, stat = '5 (node) S 1') => (f) => (f.endsWith('/stat') ? stat : cmdline);
  assert.equal(pidAlive({ pid: 5, match: 'node' }, { kill: () => {}, platform: 'linux', readFile: proc('node\0watch.mjs') }), true);
  assert.equal(pidAlive({ pid: 5, match: 'node' }, { kill: () => {}, platform: 'linux', readFile: proc('vim\0x') }), false, 'pid was reused');
  assert.equal(pidAlive({ pid: 5 }, { kill: () => {}, platform: 'linux', readFile: proc('node', '5 (node) Z 1') }), false, 'zombie');
});

test('private proxy: off → nothing, up, down', () => {
  assert.deepEqual(checkPrivateProxy({ healthy: null }), []);
  assert.deepEqual(checkPrivateProxy({ healthy: true }).map((r) => [r.id, r.ok]), [['private.proxy', true]]);
  const d = checkPrivateProxy({ healthy: false })[0];
  assert.deepEqual([d.ok, d.severity, d.fix], [false, 'warning', '0to1 private up']);
  SHAPE(d);
});

test('disk: percent the way df counts it, warning at the limit, critical at 95', async () => {
  const fake = (usedPct) => async () => ({ bsize: 4096, blocks: 1000, bfree: 1000 - usedPct * 10, bavail: 1000 - usedPct * 10 });
  const ok = await checkDisk({ dir: '/h', alertPct: 85, statfs: fake(84) });
  assert.deepEqual([ok.ok, ok.pct], [true, 84]);
  const warn = await checkDisk({ dir: '/h', alertPct: 85, statfs: fake(85) });
  assert.deepEqual([warn.ok, warn.severity, warn.pct], [false, 'warning', 85]);
  assert.match(warn.message, /Disk is 85% full \(limit 85%\)/);
  assert.equal(warn.fix, 'du -sh /h/* | sort -h');
  assert.equal((await checkDisk({ dir: '/h', alertPct: 85, statfs: fake(96) })).severity, 'critical');
  // root-reserved blocks: bfree > bavail → used / (used + avail)
  const reserved = await checkDisk({ dir: '/h', alertPct: 50, statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 500, bavail: 400 }) });
  assert.equal(reserved.pct, 56);
  // lower limit from config
  assert.equal((await checkDisk({ dir: '/h', alertPct: 10, statfs: fake(20) })).ok, false);
  const broken = await checkDisk({ dir: '/h', statfs: async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
  assert.deepEqual([broken.ok, broken.skipped], [true, true]);
  // bigint fields (statfs with bigint: true) also work
  assert.equal((await checkDisk({ dir: '/h', statfs: async () => ({ bsize: 4096n, blocks: 1000n, bfree: 100n, bavail: 100n }) })).pct, 90);
});

const key = (o) => ({ provider: 'venice', slot: 'VENICE_DAILY_1', hint: 'ab12', expiresAt: new Date(NOW + 10 * HOUR).toISOString(), balance: 8, unit: 'DIEM', lowPct: 80, kind: 'daily', error: null, ...o });
const paid = (o) => ({ provider: 'venice', slot: 'VENICE_API_KEY', hint: 'zz99', expiresAt: null, balance: 12.5, unit: 'USD', lowPct: 90, kind: 'paid', error: null, ...o });
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

test('key pools: private mode off → nothing; healthy pool → three ok results', () => {
  assert.deepEqual(checkKeyPools({ pools: null }), []);
  const r = checkKeyPools({ pools: [key(), paid()], now: NOW });
  assert.deepEqual(r.map((x) => [x.id, x.ok]), [['keys.empty', true], ['keys.expiring', true], ['keys.low', true]]);
  r.forEach(SHAPE);
});

test('key pools: empty pool, and a pool where no key works', () => {
  const empty = byId(checkKeyPools({ pools: [], now: NOW }))['keys.empty'];
  assert.deepEqual([empty.ok, empty.severity, empty.fix], [false, 'warning', '0to1 keys add']);
  assert.match(empty.message, /pool is empty/);
  assert.equal(byId(checkKeyPools({ pools: [], now: NOW, needsKeys: false }))['keys.empty'].ok, true, 'a provider without keys does not alert');
  const dead = byId(checkKeyPools({ pools: [key({ error: 'expired', balance: 0, lowPct: 0 }), key({ slot: 'VENICE_DAILY_2', error: 'access denied' }), paid({ balance: 0, lowPct: 0 })], now: NOW }));
  assert.equal(dead['keys.empty'].ok, false);
  assert.match(dead['keys.empty'].message, /3 keys, all expired, denied or empty/);
  assert.equal(dead['keys.expiring'].ok, true, 'dead keys are reported once, as "no key works"');
  assert.equal(dead['keys.low'].ok, true);
  // a key whose balance call failed is unknown, not dead
  assert.equal(byId(checkKeyPools({ pools: [key({ error: 'timeout', balance: null, lowPct: null })], now: NOW }))['keys.empty'].ok, true);
});

test('key pools: a daily key that expires within the limit', () => {
  const r = byId(checkKeyPools({ pools: [key({ expiresAt: new Date(NOW + 2 * HOUR).toISOString() }), paid()], expiryAlertHours: 3, now: NOW }));
  assert.equal(r['keys.expiring'].ok, false);
  assert.match(r['keys.expiring'].message, /Key VENICE_DAILY_1 \(…ab12\) expires in 2 h\./);
  assert.equal(r['keys.empty'].ok, true);
  assert.equal(byId(checkKeyPools({ pools: [key({ expiresAt: new Date(NOW + 4 * HOUR).toISOString() })], expiryAlertHours: 3, now: NOW }))['keys.expiring'].ok, true);
  assert.equal(byId(checkKeyPools({ pools: [key({ expiresAt: new Date(NOW + 4 * HOUR).toISOString() })], expiryAlertHours: 6, now: NOW }))['keys.expiring'].ok, false);
  assert.match(byId(checkKeyPools({ pools: [key({ expiresAt: new Date(NOW + 20 * 60000).toISOString() })], now: NOW }))['keys.expiring'].message, /expires in 20 min/);
  // an already expired key is not "expiring"
  assert.equal(byId(checkKeyPools({ pools: [key({ expiresAt: new Date(NOW - HOUR).toISOString() }), paid()], now: NOW }))['keys.expiring'].ok, true);
});

test('key pools: balance below the limit', () => {
  const r = byId(checkKeyPools({ pools: [key(), paid({ balance: 1.5, lowPct: 12 })], lowBalancePct: 20, now: NOW }));
  assert.equal(r['keys.low'].ok, false);
  assert.equal(r['keys.low'].message, 'Key VENICE_API_KEY (…zz99) has 12% left (1.5 USD). Limit: 20%.');
  assert.equal(byId(checkKeyPools({ pools: [paid({ lowPct: 20 })], lowBalancePct: 20, now: NOW }))['keys.low'].ok, true);
  assert.equal(byId(checkKeyPools({ pools: [paid({ lowPct: null, balance: null })], now: NOW }))['keys.low'].ok, true, 'unknown balance does not alert');
});

test('runs: blocked runs and failed scheduled jobs in the last day', () => {
  const runs = [
    { id: 'r1', workflow_kind: 'loop', schedule_id: null, status: 'blocked', effective_status: 'blocked', started_at: sql(NOW - HOUR) },
    { id: 'r2', workflow_kind: 'jobs:command', schedule_id: 's1', status: 'running', effective_status: 'blocked', started_at: sql(NOW - 2 * HOUR) },
    { id: 'r3', workflow_kind: 'jobs:command', schedule_id: 's1', status: 'failed', effective_status: 'failed', started_at: sql(NOW - 3 * HOUR) },
    { id: 'r4', workflow_kind: 'loop', schedule_id: null, status: 'failed', effective_status: 'failed', started_at: sql(NOW - 3 * HOUR) }, // not scheduled
    { id: 'r5', workflow_kind: 'daily-plan', schedule_id: 's2', status: 'failed', effective_status: 'failed', started_at: sql(NOW - 30 * HOUR) }, // too old
    { id: 'r6', workflow_kind: 'loop', schedule_id: null, status: 'blocked', effective_status: 'blocked', started_at: sql(NOW - 3 * DAY) }, // too old
    { id: 'r7', workflow_kind: 'daily-plan', schedule_id: 's2', status: 'done', effective_status: 'done', started_at: sql(NOW - HOUR) },
  ];
  const r = byId(checkRuns({ runs, now: NOW }));
  assert.deepEqual([r['runs.blocked'].ok, r['runs.blocked'].count, r['runs.blocked'].severity], [false, 2, 'warning']);
  assert.match(r['runs.blocked'].message, /^2 runs are blocked and wait for you \(loop, jobs:command\)/);
  assert.equal(r['runs.blocked'].fix, '0to1 open');
  assert.deepEqual([r['runs.failed'].ok, r['runs.failed'].count], [false, 1]);
  assert.match(r['runs.failed'].message, /^1 scheduled job failed in the last 24 h \(jobs:command\)/);
  const clean = byId(checkRuns({ runs: [runs[6]], now: NOW }));
  assert.deepEqual([clean['runs.blocked'].ok, clean['runs.failed'].ok], [true, true]);
  const none = checkRuns({ runs: null, now: NOW });
  assert.deepEqual(none.map((x) => [x.id, x.ok, x.skipped]), [['runs.blocked', true, true], ['runs.failed', true, true]]);
  assert.equal(parseEngineTime('2026-10-16 11:00:00'), NOW - HOUR);
  assert.equal(parseEngineTime('2026-10-16T11:00:00.000Z'), NOW - HOUR);
  assert.equal(parseEngineTime('yesterday'), null);
});

test('fetchRuns reads { runs: [...] } from the engine and returns null on any failure', async () => {
  const urls = [];
  assert.deepEqual(await fetchRuns({ url: 'http://e', fetch: async (u) => { urls.push(u); return json(200, { runs: [{ id: 'a' }] }); } }), [{ id: 'a' }]);
  assert.deepEqual(urls, ['http://e/api/runs']);
  assert.equal(await fetchRuns({ url: 'http://e', fetch: async () => json(500, {}) }), null);
  assert.equal(await fetchRuns({ url: 'http://e', fetch: async () => json(200, { nope: 1 }) }), null);
  assert.equal(await fetchRuns({ url: 'http://e', fetch: async () => { throw new Error('down'); } }), null);
});

test('backup: fresh, older than 2 days, none', () => {
  assert.equal(checkBackup({ newest: NOW - DAY, now: NOW }).ok, true);
  const old = checkBackup({ newest: NOW - 3 * DAY - HOUR, now: NOW });
  assert.deepEqual([old.ok, old.severity, old.fix], [false, 'warning', '0to1 backup']);
  assert.match(old.message, /3 days old \(limit 2 days\)/);
  assert.equal(checkBackup({ newest: NOW - 3 * DAY, maxAgeDays: 7, now: NOW }).ok, true);
  const none = checkBackup({ newest: null, installedAt: NOW - 10 * DAY, now: NOW });
  assert.deepEqual([none.ok, none.message], [false, 'There is no backup.']);
  assert.equal(checkBackup({ newest: null, installedAt: NOW - HOUR, now: NOW }).ok, true, 'a new install has 2 days to make its first backup');
  assert.equal(checkBackup({ newest: null, installedAt: null, now: NOW }).ok, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-backups-'));
  assert.equal(newestMtime(dir), null);
  assert.equal(newestMtime(path.join(dir, 'missing')), null);
  fs.writeFileSync(path.join(dir, 'a.tar.gz'), 'a');
  fs.writeFileSync(path.join(dir, 'b.tar.gz'), 'b');
  fs.utimesSync(path.join(dir, 'a.tar.gz'), new Date(NOW - 5 * DAY), new Date(NOW - 5 * DAY));
  fs.utimesSync(path.join(dir, 'b.tar.gz'), new Date(NOW - DAY), new Date(NOW - DAY));
  fs.mkdirSync(path.join(dir, 'sub'));
  assert.equal(newestMtime(dir), NOW - DAY);
});

test('counters files: none → nothing, fresh, stale', () => {
  assert.deepEqual(checkCounters({ files: [], now: NOW }), []);
  assert.equal(checkCounters({ files: [{ name: 'usage-counters.json', mtimeMs: NOW - HOUR }], now: NOW })[0].ok, true);
  const s = checkCounters({ files: [{ name: 'usage-counters.json', mtimeMs: NOW - 30 * HOUR }, { name: 'counters.json', mtimeMs: NOW - HOUR }], now: NOW })[0];
  assert.deepEqual([s.id, s.ok, s.severity], ['counters', false, 'warning']);
  assert.match(s.message, /1 counters file is stale \(no update for more than 24 h\): usage-counters\.json\./);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-state-'));
  fs.writeFileSync(path.join(dir, 'alerts.json'), '{}');
  fs.writeFileSync(path.join(dir, 'usage-counters.json'), '{}');
  assert.deepEqual(findCounterFiles(dir).map((f) => f.name), ['usage-counters.json']);
  assert.deepEqual(findCounterFiles(path.join(dir, 'missing')), []);
});

// ── one full pass with everything faked ──────────────────────────────────────────────────────────
function fakeCtx(config = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ops-'));
  const cfg = { ops: { diskAlertPct: 85, keyExpiryAlertHours: 3, keyLowBalancePct: 20, healthIntervalSec: 300 }, private: { provider: 'venice' }, telegram: {}, modules: { enabled: [] }, ...config };
  const get = (k) => k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), cfg);
  return {
    app: '/nonexistent-app', config: cfg, get,
    paths: { root: home, run: path.join(home, 'run'), state: path.join(home, 'state'), backups: path.join(home, 'backups'), handoffs: path.join(home, 'handoffs'), private: path.join(home, 'private') },
    engine: { url: () => 'http://127.0.0.1:18902' },
    secrets: { get: () => undefined },
  };
}
const healthyDeps = () => ({
  now: NOW,
  enabled: new Set(['core', 'private', 'ops']),
  fetch: async (u) => (String(u).endsWith('/api/health') ? json(200, {}) : json(200, { runs: [] })),
  statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 600, bavail: 600 }),
  services: [{ id: 'ops-watch', running: true }],
  privateHealthy: true,
  pools: [key(), paid()],
  newestBackup: NOW - HOUR,
  installedAt: NOW - 30 * DAY,
  counterFiles: [],
});

test('runChecks: a healthy system gives only ok results', async () => {
  const r = await runChecks(fakeCtx(), healthyDeps());
  assert.deepEqual(r.map((x) => x.id), ['engine', 'service.ops-watch', 'private.proxy', 'disk', 'keys.empty', 'keys.expiring', 'keys.low', 'runs.blocked', 'runs.failed', 'backup']);
  assert.deepEqual(r.filter((x) => !x.ok), []);
  r.forEach(SHAPE);
});

test('runChecks: engine down → critical, runs are skipped (not reported as fixed)', async () => {
  const deps = { ...healthyDeps(), fetch: async () => { throw new Error('ECONNREFUSED'); } };
  const r = byId(await runChecks(fakeCtx(), deps));
  assert.deepEqual([r.engine.ok, r.engine.severity], [false, 'critical']);
  assert.equal(r['runs.blocked'].skipped, true);
  assert.equal(r['runs.failed'].skipped, true);
});

test('runChecks: reads limits from config, reads runs from the engine, survives a check that throws', async () => {
  const ctx = fakeCtx({ ops: { diskAlertPct: 30, keyExpiryAlertHours: 12, keyLowBalancePct: 95, backupMaxAgeDays: 0.01 } });
  const deps = {
    ...healthyDeps(),
    fetch: async (u) => (String(u).endsWith('/api/health') ? json(200, {}) : json(200, { runs: [{ id: 'r', workflow_kind: 'loop', status: 'blocked', started_at: sql(NOW - HOUR) }] })),
    services: undefined, // default: status command is not there (fake app) → pid files in <home>/run
  };
  fs.mkdirSync(ctx.paths.run, { recursive: true });
  fs.writeFileSync(path.join(ctx.paths.run, 'telegram-telegram.pid'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
  const r = byId(await runChecks(ctx, deps));
  assert.equal(r.disk.ok, false, 'disk limit 30% from config');
  assert.equal(r['keys.expiring'].ok, false, '12 h window from config');
  assert.equal(r['keys.low'].ok, false, '95% limit from config');
  assert.equal(r.backup.ok, false);
  assert.equal(r['runs.blocked'].ok, false);
  assert.equal(r['service.telegram-telegram'].ok, false, 'dead pid from the pid file');

  const thrown = byId(await runChecks(fakeCtx(), { ...healthyDeps(), statfs: undefined, pools: undefined, enabled: new Set(['private']) }));
  assert.equal(thrown.keys.skipped, true, 'the private module is not in the fake app → the check is skipped, the pass goes on');
  assert.equal(thrown.backup.ok, true);

  const noPrivate = await runChecks(fakeCtx(), { ...healthyDeps(), pools: undefined, privateHealthy: undefined, enabled: new Set(['core']) });
  assert.ok(!noPrivate.some((x) => x.id.startsWith('keys.') || x.id === 'private.proxy'), 'private mode off → no key or proxy checks');
  const skipKeys = await runChecks(fakeCtx(), { ...healthyDeps(), skip: ['keys'] });
  assert.ok(!skipKeys.some((x) => x.id.startsWith('keys.')));
});
