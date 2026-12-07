// Key pools for private mode. One pool per provider: an ordered fallback chain.
//   daily keys (spent first, in the order they were added; each expires at 00:00 UTC) → paid key (last)
// Key VALUES live in the secret store (models scope, 0600). <home>/private/pools.json holds names,
// expiry times and the last 4 characters only.
import path from 'node:path';
import { readJson, writeJson } from '../../../cli/lib/fsutil.mjs';
import { activeProvider, PROVIDERS } from './models.mjs';

export const poolsFile = (ctx) => path.join(ctx.paths.private, 'pools.json');
export const usageFile = (ctx) => path.join(ctx.paths.private, 'usage.jsonl');
const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function loadPools(ctx) {
  const doc = readJson(poolsFile(ctx), { version: 1, providers: {} });
  doc.providers ??= {};
  return doc;
}

export function savePools(ctx, doc) {
  writeJson(poolsFile(ctx), doc, 0o600);
}

/** The pool of one provider (created empty when missing). */
export function poolOf(doc, provider) {
  const pool = (doc.providers[provider] ??= {});
  pool.slots ??= []; //   [{name, kind:'daily', added, expires, hint, initial}]
  pool.next ??= 1; //     next slot number
  pool.ledger ??= {}; //  key last-4 → slot name, kept after a key is pruned (for usage reports)
  pool.paid ??= {}; //    {peak} highest balance seen on the paid key
  return pool;
}

/** Daily keys stop working at the next 00:00 UTC. */
export function nextMidnightUtc(now = new Date()) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
}

export function isExpired(expires, now = new Date()) {
  if (!expires) return false;
  const t = Date.parse(expires);
  return Number.isFinite(t) && t <= new Date(now).getTime();
}

/** Remove slots whose stored expiry has passed (no network). Returns the removed slot names. */
export function dropExpired(ctx, pool, now = new Date()) {
  const gone = pool.slots.filter((s) => isExpired(s.expires, now));
  pool.slots = pool.slots.filter((s) => !isExpired(s.expires, now));
  for (const s of gone) ctx.secrets.remove(s.name);
  return gone.map((s) => s.name);
}

// ---------- provider balance endpoints ----------

async function getJson(url, key, fetchFn, timeoutMs = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'mission-control/1.0' }, signal: ctl.signal });
    if (!res.ok) return { error: `HTTP ${res.status}`, status: res.status };
    return { body: await res.json() };
  } catch (err) {
    return { error: err.name === 'AbortError' ? 'timeout' : String(err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask the provider about one key.
 * → {error} on a failed call, else {ok, usd, diem, bundled, expires}. `ok === false` = the provider denies the key.
 */
export async function keyBalance(prov, key, { fetch: fetchFn = globalThis.fetch } = {}) {
  if (!key) return { error: 'missing value' };
  if (prov.id === 'venice') {
    const r = await getJson(`${prov.api}/api_keys/rate_limits`, key, fetchFn);
    if (r.error) return { error: r.error, status: r.status };
    const d = r.body?.data ?? {};
    const b = d.balances ?? {};
    return { ok: d.accessPermitted, usd: b.USD ?? null, diem: b.DIEM ?? null, bundled: b.BUNDLED_CREDITS ?? null, expires: d.keyExpiration ?? null };
  }
  // Generic OpenAI-compatible endpoint: there is no balance API. A models call proves the key works.
  if (!prov.api) return { error: 'private.endpoint is not set' };
  const r = await getJson(`${prov.api}/models`, key, fetchFn);
  if (r.error) return { error: r.error, status: r.status };
  return { ok: true, usd: null, diem: null, bundled: null, expires: null };
}

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
/** The number a slot is judged by: daily keys by the daily unit, the paid key by USD. */
function mainBalance(prov, kind, bal) {
  if (prov.id !== 'venice') return { balance: null, unit: '' };
  return kind === 'daily' ? { balance: num(bal.diem), unit: prov.dailyUnit } : { balance: num(bal.usd), unit: prov.paidUnit };
}

// ---------- pool changes ----------

/**
 * Add a daily key to the active provider's pool. Validates it first; drops keys already expired.
 * → {slot, hint, expires, balance, unit, pruned:[names], duplicate:bool}
 */
export async function addDailyKey(ctx, key, { fetch: fetchFn, now = new Date() } = {}) {
  const prov = activeProvider(ctx);
  const bal = await keyBalance(prov, key, { fetch: fetchFn });
  if (bal.error || bal.ok === false) throw new Error(`the provider rejected this key: ${bal.error || 'access not permitted'}`);
  const doc = loadPools(ctx);
  const pool = poolOf(doc, prov.id);
  const pruned = dropExpired(ctx, pool, now);
  const dup = pool.slots.find((s) => ctx.secrets.get(s.name) === key);
  if (dup) { savePools(ctx, doc); return { slot: dup.name, hint: dup.hint, expires: dup.expires, pruned, duplicate: true }; }
  const slot = `${prov.dailyPrefix}${pool.next}`;
  pool.next += 1;
  const { balance, unit } = mainBalance(prov, 'daily', bal);
  // The provider's own expiry wins. Without one, a daily key ends at the next 00:00 UTC.
  const expires = bal.expires && !isExpired(bal.expires, now) ? iso(bal.expires) : iso(nextMidnightUtc(now));
  const hint = key.slice(-4);
  pool.slots.push({ name: slot, kind: 'daily', added: iso(now), expires, hint, initial: balance });
  pool.ledger[hint] = slot;
  ctx.secrets.set('models', slot, key);
  savePools(ctx, doc);
  return { slot, hint, expires, balance, unit, pruned, duplicate: false };
}

/** Set the paid (last-resort) key of the active provider after validating it. */
export async function setPaidKey(ctx, key, { fetch: fetchFn } = {}) {
  const prov = activeProvider(ctx);
  const bal = await keyBalance(prov, key, { fetch: fetchFn });
  if (bal.error || bal.ok === false) throw new Error(`the provider rejected this key: ${bal.error || 'access not permitted'}`);
  ctx.secrets.set('models', prov.paidKey, key);
  const doc = loadPools(ctx);
  const pool = poolOf(doc, prov.id);
  const { balance, unit } = mainBalance(prov, 'paid', bal);
  if (balance !== null) pool.paid.peak = Math.max(pool.paid.peak ?? 0, balance);
  savePools(ctx, doc);
  return { slot: prov.paidKey, hint: key.slice(-4), balance, unit };
}

/**
 * Drop daily keys that are expired, denied or empty.
 * Careful by design: a failed balance call never drops a key (a network error is not proof of death).
 * → {dropped:[{name, reason}], kept:[{name, note}]}
 */
export async function pruneKeys(ctx, { fetch: fetchFn, now = new Date() } = {}) {
  const prov = activeProvider(ctx);
  const doc = loadPools(ctx);
  const pool = poolOf(doc, prov.id);
  const keep = [];
  const dropped = [];
  const kept = [];
  for (const s of pool.slots) {
    // 1. Stored expiry: reliable even though an expired key fails the balance call.
    if (isExpired(s.expires, now)) { dropped.push({ name: s.name, reason: 'expired' }); ctx.secrets.remove(s.name); continue; }
    const bal = await keyBalance(prov, ctx.secrets.get(s.name), { fetch: fetchFn });
    // 2. A failed call keeps the key.
    if (bal.error) { keep.push(s); kept.push({ name: s.name, note: `balance check failed (${String(bal.error).slice(0, 50)}): not pruned` }); continue; }
    const total = [bal.diem, bal.usd, bal.bundled].reduce((a, v) => a + (num(v) ?? 0), 0);
    const hasNumbers = [bal.diem, bal.usd, bal.bundled].some((v) => num(v) !== null);
    const dead = bal.ok === false || isExpired(bal.expires, now) || (hasNumbers && total <= 0);
    if (dead) { dropped.push({ name: s.name, reason: bal.ok === false ? 'denied' : 'empty' }); ctx.secrets.remove(s.name); } else keep.push(s);
  }
  if (dropped.length) { pool.slots = keep; savePools(ctx, doc); }
  return { dropped, kept };
}

/** Ordered fallback chain for the proxy config: [{slot, env, kind}] — daily keys, then the paid key. No network. */
export function keyChain(ctx, { now = new Date() } = {}) {
  const prov = activeProvider(ctx);
  const pool = poolOf(loadPools(ctx), prov.id);
  const chain = pool.slots
    .filter((s) => !isExpired(s.expires, now) && ctx.secrets.has(s.name))
    .map((s) => ({ slot: s.name, env: s.name, kind: 'daily' }));
  // Your own endpoint may need no key at all: keep one "paid" entry so the config always has a deployment.
  if (ctx.secrets.has(prov.paidKey) || (prov.id !== 'venice' && !chain.length)) chain.push({ slot: 'PAID', env: prov.paidKey, kind: 'paid' });
  return chain;
}

/**
 * Health of every key, for alerts and `0to1 keys balance`.
 * → [{provider, slot, hint, expiresAt, balance, unit, lowPct, kind, error}]
 *   expiresAt  ISO time or null (paid keys)
 *   balance    number in `unit`, or null when unknown
 *   lowPct     percent of the reference balance that is left (daily: balance when added; paid: highest
 *              balance seen), 0–100, or null when unknown. Alert when it is below your threshold.
 */
export async function poolStatus(ctx, { fetch: fetchFn, now = new Date() } = {}) {
  const prov = activeProvider(ctx);
  const doc = loadPools(ctx);
  const pool = poolOf(doc, prov.id);
  const pct = (bal, ref) => (bal === null || !ref || ref <= 0 ? null : Math.max(0, Math.min(100, Math.round((100 * bal) / ref))));
  const out = [];
  for (const s of pool.slots) {
    const row = { provider: prov.id, slot: s.name, hint: s.hint ?? '', expiresAt: s.expires ?? null, balance: null, unit: prov.dailyUnit, lowPct: null, kind: 'daily', error: null };
    if (isExpired(s.expires, now)) { row.balance = 0; row.lowPct = 0; row.error = 'expired'; out.push(row); continue; }
    const bal = await keyBalance(prov, ctx.secrets.get(s.name), { fetch: fetchFn });
    if (bal.error) row.error = bal.error;
    else {
      Object.assign(row, mainBalance(prov, 'daily', bal));
      row.lowPct = pct(row.balance, s.initial);
      if (bal.ok === false) row.error = 'access denied';
    }
    out.push(row);
  }
  const paid = ctx.secrets.get(prov.paidKey);
  if (paid) {
    const row = { provider: prov.id, slot: prov.paidKey, hint: paid.slice(-4), expiresAt: null, balance: null, unit: prov.paidUnit, lowPct: null, kind: 'paid', error: null };
    const bal = await keyBalance(prov, paid, { fetch: fetchFn });
    if (bal.error) row.error = bal.error;
    else {
      Object.assign(row, mainBalance(prov, 'paid', bal));
      if (row.balance !== null && row.balance > (pool.paid.peak ?? 0)) { pool.paid.peak = row.balance; savePools(ctx, doc); }
      row.lowPct = pct(row.balance, pool.paid.peak);
      if (bal.ok === false) row.error = 'access denied';
    }
    out.push(row);
  }
  return out;
}

// ---------- usage report (from the proxy's usage log: tokens and cost only, no text) ----------

export function parseUsage(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip a torn line */ }
  }
  return rows;
}

/** → {windows: {today|7d|30d|all: {bySlot: {name: agg}, byModel: {name: agg}}}}; agg = {n, in, cached, out, cost} */
export function usageReport(rows, { now = new Date(), ledger = {} } = {}) {
  const n = new Date(now);
  const starts = {
    today: Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()),
    '7d': n.getTime() - 7 * 864e5,
    '30d': n.getTime() - 30 * 864e5,
    all: 0,
  };
  const slotOf = (r) => r.slot || ledger[r.key4] || (r.key4 ? `key:${r.key4}` : '?');
  const windows = {};
  for (const [win, start] of Object.entries(starts)) {
    const bySlot = {};
    const byModel = {};
    for (const r of rows) {
      const t = Date.parse(r.ts);
      if (!Number.isFinite(t) || t < start) continue;
      for (const [bucket, key] of [[bySlot, slotOf(r)], [byModel, r.public || '?']]) {
        const a = (bucket[key] ??= { n: 0, in: 0, cached: 0, out: 0, cost: 0 });
        a.n += 1; a.in += r.in || 0; a.cached += r.cached || 0; a.out += r.out || 0; a.cost += r.cost || 0;
      }
    }
    windows[win] = { bySlot, byModel };
  }
  return { records: rows.length, windows };
}

export { PROVIDERS };
