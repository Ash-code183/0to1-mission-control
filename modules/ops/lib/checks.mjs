// Health checks. Each check is a small function of plain inputs that returns
//   { id, ok, severity: 'critical' | 'warning', message, fix?, skipped? }
// (or a list of them). No check sends anything; lib/alerts.mjs decides what to tell the human.
// `fix` is always one command the human can copy. `skipped: true` means "could not look this
// time": the alert state for that id is left as it is.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const good = (id, message, extra = {}) => ({ id, ok: true, severity: 'info', message, ...extra });
const bad = (id, severity, message, fix) => ({ id, ok: false, severity, message, ...(fix ? { fix } : {}) });
const skipped = (id, message) => ({ id, ok: true, severity: 'info', message, skipped: true });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function timedFetch(fetchFn, url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchFn(url, { signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ── engine ───────────────────────────────────────────────────────────────────────────────────────
/** The dashboard answers on its health URL. */
export async function checkEngine({ url, fetch: fetchFn = globalThis.fetch, timeoutMs = 5000 }) {
  try {
    const res = await timedFetch(fetchFn, `${url}/api/health`, timeoutMs);
    if (res.ok) return good('engine', `The dashboard answers at ${url}.`);
    return bad('engine', 'critical', `The dashboard at ${url} answers with an error (HTTP ${res.status}).`, '0to1 restart');
  } catch {
    return bad('engine', 'critical', `The dashboard at ${url} does not answer.`, '0to1 start');
  }
}

// ── module services ──────────────────────────────────────────────────────────────────────────────
/** True when the process in a pid record is alive (and, on Linux, is still the same program). */
export function pidAlive(info, { kill = process.kill.bind(process), readFile = fs.readFileSync, platform = process.platform } = {}) {
  if (!info || !Number.isInteger(info.pid) || info.pid <= 0) return false;
  try { kill(info.pid, 0); } catch (err) { if (err.code !== 'EPERM') return false; }
  if (platform === 'linux') {
    try {
      if (/\) Z /.test(readFile(`/proc/${info.pid}/stat`, 'utf8'))) return false; // zombie
      if (info.match && !readFile(`/proc/${info.pid}/cmdline`, 'utf8').includes(info.match)) return false; // pid reused
    } catch { return false; }
  }
  return true;
}

/** Read every pid file in <home>/run: JSON `{pid, …}` or a bare number. → [{id, running, pid}] */
export function readPidFiles(runDir, deps = {}) {
  const readFile = deps.readFile ?? fs.readFileSync;
  let names = [];
  try { names = (deps.readdir ?? fs.readdirSync)(runDir); } catch { return []; }
  const out = [];
  for (const name of names.filter((n) => n.endsWith('.pid')).sort()) {
    let info = null;
    try {
      const raw = String(readFile(path.join(runDir, name), 'utf8')).trim();
      info = /^\d+$/.test(raw) ? { pid: Number(raw) } : JSON.parse(raw);
    } catch { /* unreadable → not running */ }
    out.push({ id: name.slice(0, -4), running: (deps.alive ?? pidAlive)(info, deps), pid: info?.pid ?? null });
  }
  return out;
}

/**
 * services: [{ id, running }] — the module services that should run (the engine has its own check).
 * One result per service, so each one is reported and cleared on its own.
 */
export function checkServices({ services }) {
  return services.filter((s) => s.id !== 'engine').map((s) => (s.running
    ? good(`service.${s.id}`, `Service ${s.id} runs.`)
    : bad(`service.${s.id}`, 'warning', `Service ${s.id} is not running.`, '0to1 restart')));
}

// ── private mode proxy ───────────────────────────────────────────────────────────────────────────
/** healthy: true | false | null (null = private mode is off or was never started → nothing to check). */
export function checkPrivateProxy({ healthy }) {
  if (healthy === null || healthy === undefined) return [];
  return [healthy
    ? good('private.proxy', 'The private-mode proxy answers.')
    : bad('private.proxy', 'warning', 'The private-mode proxy does not answer. Private chats cannot start.', '0to1 private up')];
}

// ── disk ─────────────────────────────────────────────────────────────────────────────────────────
/** Used space on the disk that holds `dir`, the way `df` counts it. */
export async function checkDisk({ dir, alertPct = 85, criticalPct = 95, statfs = fs.promises.statfs }) {
  let st;
  try { st = await statfs(dir); } catch (err) { return skipped('disk', `Cannot read disk usage of ${dir}: ${err.code || err.message}`); }
  const used = Number(st.blocks) - Number(st.bfree);
  const total = used + Number(st.bavail);
  if (!(total > 0)) return skipped('disk', `Cannot read disk usage of ${dir}.`);
  const pct = Math.min(100, Math.ceil((100 * used) / total));
  if (pct < alertPct) return good('disk', `Disk is ${pct}% full (limit ${alertPct}%).`, { pct });
  const freeGb = ((Number(st.bavail) * Number(st.bsize)) / 1e9).toFixed(1);
  return { ...bad('disk', pct >= criticalPct ? 'critical' : 'warning', `Disk is ${pct}% full (limit ${alertPct}%). ${freeGb} GB free.`, `du -sh ${dir}/* | sort -h`), pct };
}

// ── private-mode key pools ───────────────────────────────────────────────────────────────────────
function hoursText(ms) {
  const h = ms / HOUR;
  return h < 1 ? `${Math.max(1, Math.round(ms / 60000))} min` : `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} h`;
}

/**
 * pools: rows from the private module's poolStatus():
 *   { provider, slot, hint, expiresAt, balance, unit, lowPct, kind?, error? }
 *   lowPct = percent of the key's reference balance that is left (0–100) or null when unknown.
 * pools === null → private mode is off → no results.
 * Three results: no usable key at all, a daily key that ends soon, a key that is nearly empty.
 */
export function checkKeyPools({ pools, expiryAlertHours = 3, lowBalancePct = 20, now = Date.now(), needsKeys = true }) {
  if (pools === null || pools === undefined) return [];
  const t = typeof now === 'number' ? now : new Date(now).getTime();
  const name = (r) => `${r.slot}${r.hint ? ` (…${r.hint})` : ''}`;
  const expiry = (r) => (r.expiresAt ? new Date(r.expiresAt).getTime() : null);
  const dead = (r) => r.error === 'expired' || r.error === 'access denied' || (expiry(r) !== null && expiry(r) <= t) || r.balance === 0 || r.lowPct === 0;
  const usable = pools.filter((r) => !dead(r));
  const out = [];

  if (!pools.length && !needsKeys) out.push(good('keys.empty', 'This private provider needs no key pool.'));
  else if (!usable.length) {
    out.push(bad('keys.empty', 'warning', pools.length
      ? `No private-mode key works: ${plural(pools.length, 'key')}, all expired, denied or empty.`
      : 'The private-mode key pool is empty.', '0to1 keys add'));
  } else out.push(good('keys.empty', `${plural(usable.length, 'private-mode key')} can be used.`));

  const soon = usable.filter((r) => expiry(r) !== null && expiry(r) - t <= expiryAlertHours * HOUR);
  out.push(soon.length
    ? bad('keys.expiring', 'warning', `${soon.map((r) => `Key ${name(r)} expires in ${hoursText(expiry(r) - t)}`).join('. ')}.`, '0to1 keys add')
    : good('keys.expiring', `No key expires in the next ${expiryAlertHours} h.`));

  const low = usable.filter((r) => typeof r.lowPct === 'number' && r.lowPct < lowBalancePct);
  out.push(low.length
    ? bad('keys.low', 'warning', `${low.map((r) => `Key ${name(r)} has ${r.lowPct}% left${typeof r.balance === 'number' ? ` (${r.balance}${r.unit ? ` ${r.unit}` : ''})` : ''}`).join('. ')}. Limit: ${lowBalancePct}%.`, '0to1 keys add')
    : good('keys.low', `No key is below ${lowBalancePct}%.`));
  return out;
}

// ── runs ─────────────────────────────────────────────────────────────────────────────────────────
/** 'YYYY-MM-DD HH:MM:SS' (UTC, as the engine stores it) or ISO → ms, else null. */
export function parseEngineTime(s) {
  if (!s || typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/** GET <engine>/api/runs → array of run rows, or null when the engine cannot be asked. */
export async function fetchRuns({ url, fetch: fetchFn = globalThis.fetch, timeoutMs = 8000 }) {
  try {
    const res = await timedFetch(fetchFn, `${url}/api/runs`, timeoutMs);
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body?.runs) ? body.runs : Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/**
 * runs: rows of the engine's run list ({ id, workflow_kind, schedule_id, status, effective_status,
 * started_at }) or null. Two results: runs that are blocked, and scheduled jobs that failed.
 * Only runs that started in the window count, so an old row does not alert for ever.
 */
export function checkRuns({ runs, now = Date.now(), windowHours = 24, openCmd = '0to1 open' }) {
  if (!Array.isArray(runs)) return [skipped('runs.blocked', 'Runs were not checked: the dashboard does not answer.'), skipped('runs.failed', 'Scheduled jobs were not checked: the dashboard does not answer.')];
  const t = typeof now === 'number' ? now : new Date(now).getTime();
  const recent = runs.filter((r) => { const s = parseEngineTime(r.started_at); return s !== null && t - s <= windowHours * HOUR; });
  const kinds = (rows) => [...new Set(rows.map((r) => r.workflow_kind).filter(Boolean))].slice(0, 4).join(', ');
  const blocked = recent.filter((r) => r.status === 'blocked' || r.effective_status === 'blocked');
  const failed = recent.filter((r) => r.schedule_id && (r.status === 'failed' || r.effective_status === 'failed'));
  return [
    blocked.length
      ? { ...bad('runs.blocked', 'warning', `${plural(blocked.length, 'run is', 'runs are')} blocked and wait for you (${kinds(blocked)}). Open the Runs page.`, openCmd), count: blocked.length }
      : good('runs.blocked', `No blocked run in the last ${windowHours} h.`, { count: 0 }),
    failed.length
      ? { ...bad('runs.failed', 'warning', `${plural(failed.length, 'scheduled job')} failed in the last ${windowHours} h (${kinds(failed)}). Open the Runs page to read the log.`, openCmd), count: failed.length }
      : good('runs.failed', `No scheduled job failed in the last ${windowHours} h.`, { count: 0 }),
  ];
}

// ── backups ──────────────────────────────────────────────────────────────────────────────────────
/** Newest file time in a folder (ms) or null. */
export function newestMtime(dir, { readdir = fs.readdirSync, stat = fs.statSync } = {}) {
  let newest = null;
  let names = [];
  try { names = readdir(dir); } catch { return null; }
  for (const n of names) {
    try {
      const st = stat(path.join(dir, n));
      if (st.isFile() && (newest === null || st.mtimeMs > newest)) newest = st.mtimeMs;
    } catch { /* gone */ }
  }
  return newest;
}

/** newest: ms of the newest backup file or null. installedAt: ms when this install was made. */
export function checkBackup({ newest, installedAt = null, maxAgeDays = 2, now = Date.now() }) {
  const t = typeof now === 'number' ? now : new Date(now).getTime();
  if (newest === null || newest === undefined) {
    if (installedAt !== null && t - installedAt <= maxAgeDays * DAY) return good('backup', 'No backup yet. This install is new.');
    return bad('backup', 'warning', 'There is no backup.', '0to1 backup');
  }
  const age = t - newest;
  if (age <= maxAgeDays * DAY) return good('backup', `The newest backup is ${hoursText(Math.max(age, 60000))} old.`);
  return bad('backup', 'warning', `The newest backup is ${Math.floor(age / DAY)} days old (limit ${maxAgeDays} days).`, '0to1 backup');
}

// ── counters files ───────────────────────────────────────────────────────────────────────────────
/**
 * Counters files are small state files that some part rewrites on every cycle (usage counters and
 * the like). files: [{ name, mtimeMs }]. No such file → no result.
 */
export function checkCounters({ files, staleHours = 24, now = Date.now() }) {
  if (!files?.length) return [];
  const t = typeof now === 'number' ? now : new Date(now).getTime();
  const stale = files.filter((f) => t - f.mtimeMs > staleHours * HOUR);
  return [stale.length
    ? bad('counters', 'warning', `${plural(stale.length, 'counters file is', 'counters files are')} stale (no update for more than ${staleHours} h): ${stale.map((f) => f.name).join(', ')}.`, '0to1 status')
    : good('counters', `${plural(files.length, 'counters file is', 'counters files are')} fresh.`)];
}

export function findCounterFiles(stateDir, { readdir = fs.readdirSync, stat = fs.statSync } = {}) {
  let names = [];
  try { names = readdir(stateDir); } catch { return []; }
  const out = [];
  for (const n of names.filter((x) => /counter/i.test(x) && x.endsWith('.json')).sort()) {
    try { out.push({ name: n, mtimeMs: stat(path.join(stateDir, n)).mtimeMs }); } catch { /* gone */ }
  }
  return out;
}

// ── one pass over everything ─────────────────────────────────────────────────────────────────────
const importFrom = (app, ...rel) => import(pathToFileURL(path.join(app, ...rel)).href);

async function enabledIds(ctx) {
  try {
    const { enabledModules } = await importFrom(ctx.app, 'cli', 'lib', 'manifest.mjs');
    return new Set(enabledModules(ctx.config, ctx.app).map((m) => m.id));
  } catch {
    return new Set(ctx.config?.modules?.enabled ?? []);
  }
}

/** Services that should run. Uses the status command's own view (it knows about boot services). */
async function defaultServices(ctx) {
  try {
    const { collectStatus } = await importFrom(ctx.app, 'cli', 'commands', 'status.mjs');
    return (await collectStatus(ctx)).services.map((s) => ({ id: s.id, running: !!s.running }));
  } catch {
    return readPidFiles(ctx.paths.run);
  }
}

/** true/false, or null when private mode is off or its proxy was never started. */
async function defaultPrivateHealthy(ctx, enabled, fetchFn) {
  if (!enabled.has('private')) return null;
  if (!fs.existsSync(path.join(ctx.paths.private, 'proxy', 'config.yaml'))) return null;
  try {
    const { isHealthy } = await importFrom(ctx.app, 'modules', 'private', 'lib', 'proxy.mjs');
    return await isHealthy(ctx, { fetch: fetchFn });
  } catch {
    return null;
  }
}

async function defaultPools(ctx, enabled, fetchFn) {
  if (!enabled.has('private')) return null;
  const { poolStatus } = await importFrom(ctx.app, 'modules', 'private', 'lib', 'pools.mjs');
  return poolStatus(ctx, { fetch: fetchFn });
}

function installTime(root) {
  try {
    const st = fs.statSync(root);
    return st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs;
  } catch {
    return null;
  }
}

/**
 * Run every check once. → results[]
 * `deps` replaces any input (tests pass all of them; nothing then touches the network or the disk):
 *   fetch, statfs, now, services, privateHealthy, pools, runs, newestBackup, installedAt,
 *   counterFiles, skip: ['keys', …]
 */
export async function runChecks(ctx, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now();
  const skip = new Set(deps.skip ?? []);
  const ops = ctx.get('ops') ?? {};
  const url = ctx.engine.url();
  const results = [];
  const add = (r) => results.push(...(Array.isArray(r) ? r : [r]));
  const guard = async (id, fn) => {
    try { add(await fn()); } catch (err) { add(skipped(id, `Check ${id} could not run: ${String(err?.message ?? err).split('\n')[0]}`)); }
  };

  const enabled = deps.enabled ?? await enabledIds(ctx);
  const engine = await checkEngine({ url, fetch: fetchFn });
  add(engine);
  await guard('services', async () => checkServices({ services: deps.services ?? await defaultServices(ctx) }));
  await guard('private.proxy', async () => checkPrivateProxy({ healthy: deps.privateHealthy !== undefined ? deps.privateHealthy : await defaultPrivateHealthy(ctx, enabled, fetchFn) }));
  await guard('disk', () => checkDisk({ dir: ctx.paths.root, alertPct: Number(ops.diskAlertPct) || 85, statfs: deps.statfs }));
  if (!skip.has('keys')) {
    await guard('keys', async () => checkKeyPools({
      pools: deps.pools !== undefined ? deps.pools : await defaultPools(ctx, enabled, fetchFn),
      expiryAlertHours: Number(ops.keyExpiryAlertHours) || 3,
      lowBalancePct: Number(ops.keyLowBalancePct) || 20,
      needsKeys: (ctx.get('private.provider') || 'venice') === 'venice',
      now,
    }));
  }
  await guard('runs', async () => checkRuns({ runs: deps.runs !== undefined ? deps.runs : engine.ok ? await fetchRuns({ url, fetch: fetchFn }) : null, now }));
  await guard('backup', () => checkBackup({
    newest: deps.newestBackup !== undefined ? deps.newestBackup : newestMtime(ctx.paths.backups),
    installedAt: deps.installedAt !== undefined ? deps.installedAt : installTime(ctx.paths.root),
    maxAgeDays: Number(ops.backupMaxAgeDays) || 2,
    now,
  }));
  await guard('counters', () => checkCounters({ files: deps.counterFiles ?? findCounterFiles(ctx.paths.state), staleHours: Number(ops.countersStaleHours) || 24, now }));
  return results;
}
