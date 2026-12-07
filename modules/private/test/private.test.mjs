// Private-mode tests. No network beyond 127.0.0.1, no docker, no real model call.
// Provider calls use a fake fetch; the clock is a fixed date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { PROVIDERS, activeProvider, resolveModel, privateModels } from '../lib/models.mjs';
import {
  addDailyKey, setPaidKey, pruneKeys, poolStatus, keyChain, loadPools, poolOf, nextMidnightUtc, isExpired,
  parseUsage, usageReport, poolsFile,
} from '../lib/pools.mjs';
import { genConfig, stringifyConfig, writeConfig, dockerRunArgs, uvxArgs, proxyEnv, configFile, LITELLM_VERSION, MASTER_KEY, CONTAINER } from '../lib/proxy.mjs';
import {
  stripEnv, privateEnv, claudeArgs, writeSettings, prepareClaudeConfig, mcpServers, syncSkills, systemPrompt,
  findRealClaude, startGuard, launch, privatePaths, DISALLOWED_TOOLS, GUARD,
} from '../lib/launcher.mjs';
import privateCmd from '../cli.mjs';
import keysCmd from '../cli-keys.mjs';
import { setup } from '../setup.mjs';

const NOW = new Date('2026-12-07T10:30:00Z');
const tmp = (p = 'mc-private-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const quiet = (ctx, lines = []) => ({ ...ctx, config: ctx.config, isInteractive: () => false,
  log: { info: (...a) => lines.push(a.join(' ')), ok: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), err: (...a) => lines.push(a.join(' ')), step: () => {}, dim: (...a) => lines.push(a.join(' ')) } });
const newCtx = () => makeCtx({ home: tmp() });

/** Fake provider: `book` maps key → {diem, usd, ok, expires, fail}. Records every call. */
function fakeFetch(book, calls = []) {
  return async (url, init) => {
    const key = init.headers.Authorization.replace('Bearer ', '');
    calls.push({ url, key });
    const e = book[key];
    if (!e) return { ok: false, status: 401, json: async () => ({}) };
    if (e.fail) throw new Error(e.fail);
    return { ok: true, status: 200, json: async () => ({ data: { accessPermitted: e.ok ?? true, keyExpiration: e.expires ?? null, balances: { USD: e.usd ?? 0, DIEM: e.diem ?? 0, BUNDLED_CREDITS: 0 } } }) };
  };
}

// ---------- models ----------

test('models: verified set, default first, short and retired names map to live models', () => {
  const ctx = newCtx();
  const prov = activeProvider(ctx);
  assert.equal(prov.id, 'venice');
  assert.deepEqual(Object.fromEntries(Object.entries(prov.models).map(([n, s]) => [n, s.upstream])), {
    'venice-glm-flash-uncensored': 'openai/glm-5-3-flash-uncensored',
    'venice-qwen': 'openai/qwen-3-6-plus',
    'venice-deepseek-flash': 'openai/deepseek-v4-1-flash-uncensored',
  });
  assert.equal(prov.models['venice-qwen'].think, false);
  assert.deepEqual(privateModels(ctx).map((m) => m.id), ['private:venice-glm-flash-uncensored', 'private:venice-qwen', 'private:venice-deepseek-flash']);
  assert.ok(privateModels(ctx).every((m) => typeof m.label === 'string' && m.label.startsWith('Private: ')));

  assert.equal(resolveModel(prov, 'venice-qwen').retiredFrom, null);
  for (const [old, live] of [['venice-qwen-think', 'venice-qwen'], ['venice-qwen-uncensored', 'venice-qwen'], ['venice-heretic', 'venice-glm-flash-uncensored'],
    ['venice-abliterated', 'venice-glm-flash-uncensored'], ['glm', 'venice-glm-flash-uncensored'], ['deepseek', 'venice-deepseek-flash']]) {
    const r = resolveModel(prov, old);
    assert.equal(r.name, live);
    assert.equal(r.retiredFrom, old);
  }
  assert.equal(resolveModel(prov, 'no-such-model'), null);
  // every alias target is a live model
  for (const p of Object.values(PROVIDERS)) for (const target of Object.values(p.aliases)) assert.ok(p.models[target], target);

  // user additions: a new model, a new alias, and a different default
  fs.mkdirSync(ctx.paths.private, { recursive: true });
  fs.writeFileSync(path.join(ctx.paths.private, 'models.json'), JSON.stringify({ models: { mine: { upstream: 'openai/my-model', label: 'Mine' } }, aliases: { old: 'mine', loop: 'loop' } }));
  ctx.set('private.defaultModel', 'mine');
  const p2 = activeProvider(ctx);
  assert.equal(p2.defaultModel, 'mine');
  assert.equal(resolveModel(p2, 'old').name, 'mine');
  assert.equal(resolveModel(p2, 'loop'), null); // an alias loop does not hang
  assert.equal(privateModels(ctx)[0].id, 'private:mine');
});

test('models: openai-compatible endpoint uses private.endpoint and private.defaultModel', () => {
  const ctx = newCtx();
  ctx.set('private.provider', 'openai-compatible');
  ctx.set('private.endpoint', 'http://127.0.0.1:8000/v1/');
  ctx.set('private.defaultModel', 'org/My Model');
  const prov = activeProvider(ctx);
  assert.equal(prov.api, 'http://127.0.0.1:8000/v1');
  assert.deepEqual(privateModels(ctx).map((m) => m.id), ['private:org-My-Model']);
  // no key needed: one deployment, key read from the environment by name
  const cfg = genConfig({ prov, chain: keyChain(ctx) });
  assert.equal(cfg.model_list.length, 1);
  assert.equal(cfg.model_list[0].litellm_params.model, 'openai/chat_completions/org/My Model');
  assert.equal(cfg.model_list[0].litellm_params.api_key, 'os.environ/PRIVATE_API_KEY');
  assert.equal(cfg.model_list[0].litellm_params.extra_body, undefined);
  assert.equal(proxyEnv(ctx, keyChain(ctx), { usageLog: 'u', pythonPath: 'p' }).PRIVATE_API_KEY, 'none');
  ctx.set('private.provider', 'nope');
  assert.throws(() => activeProvider(ctx), /unknown private.provider/);
});

// ---------- pools ----------

test('pools: daily keys expire at 00:00 UTC; add validates, dedupes and drops expired keys', async () => {
  assert.equal(nextMidnightUtc(NOW).toISOString(), '2026-12-08T00:00:00.000Z');
  assert.equal(nextMidnightUtc(new Date('2026-12-31T23:59:59Z')).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(isExpired('2026-12-07T10:30:00Z', NOW), true);
  assert.equal(isExpired('2026-12-07T10:30:01Z', NOW), false);
  assert.equal(isExpired(null, NOW), false);
  assert.equal(isExpired('garbage', NOW), false);

  const ctx = newCtx();
  const calls = [];
  const fetch = fakeFetch({ 'daily-key-AAAA': { diem: 10 }, 'daily-key-BBBB': { diem: 4, expires: '2026-12-07T23:00:00Z' }, 'denied-key-0000': { ok: false } }, calls);
  await assert.rejects(addDailyKey(ctx, 'unknown-key', { fetch, now: NOW }), /rejected this key: HTTP 401/);
  await assert.rejects(addDailyKey(ctx, 'denied-key-0000', { fetch, now: NOW }), /access not permitted/);
  assert.equal(poolOf(loadPools(ctx), 'venice').slots.length, 0);

  const a = await addDailyKey(ctx, 'daily-key-AAAA', { fetch, now: NOW });
  assert.deepEqual({ slot: a.slot, hint: a.hint, expires: a.expires, balance: a.balance, unit: a.unit, duplicate: a.duplicate },
    { slot: 'VENICE_DAILY_1', hint: 'AAAA', expires: '2026-12-08T00:00:00Z', balance: 10, unit: 'DIEM', duplicate: false });
  const b = await addDailyKey(ctx, 'daily-key-BBBB', { fetch, now: NOW });
  assert.equal(b.slot, 'VENICE_DAILY_2');
  assert.equal(b.expires, '2026-12-07T23:00:00Z'); // the provider's own expiry wins
  assert.equal((await addDailyKey(ctx, 'daily-key-AAAA', { fetch, now: NOW })).duplicate, true);
  assert.equal(calls[0].url, 'https://api.venice.ai/api/v1/api_keys/rate_limits');

  // values are in the secret store (models scope) only; the pool file has names and last-4
  assert.equal(ctx.secrets.get('VENICE_DAILY_1'), 'daily-key-AAAA');
  assert.ok(ctx.secrets.list().every((s) => s.scope === 'models'));
  const raw = fs.readFileSync(poolsFile(ctx), 'utf8');
  assert.ok(!raw.includes('daily-key-AAAA') && raw.includes('"hint": "AAAA"'));
  assert.equal(fs.statSync(poolsFile(ctx)).mode & 0o777, 0o600);

  // chain: daily keys in order; the paid key joins last once it is set
  assert.deepEqual(keyChain(ctx, { now: NOW }).map((l) => l.slot), ['VENICE_DAILY_1', 'VENICE_DAILY_2']);
  await setPaidKey(ctx, 'paid-key-PPPP', { fetch: fakeFetch({ 'paid-key-PPPP': { usd: 50 } }) });
  assert.deepEqual(keyChain(ctx, { now: NOW }), [
    { slot: 'VENICE_DAILY_1', env: 'VENICE_DAILY_1', kind: 'daily' },
    { slot: 'VENICE_DAILY_2', env: 'VENICE_DAILY_2', kind: 'daily' },
    { slot: 'PAID', env: 'VENICE_API_KEY', kind: 'paid' },
  ]);
  // after 23:00 the second key is out of the chain even before a prune
  assert.deepEqual(keyChain(ctx, { now: new Date('2026-12-07T23:30:00Z') }).map((l) => l.slot), ['VENICE_DAILY_1', 'PAID']);

  // next day: adding a key drops both expired ones; slot numbers never repeat
  const tomorrow = new Date('2026-12-08T00:00:01Z');
  const c = await addDailyKey(ctx, 'daily-key-CCCC', { fetch: fakeFetch({ 'daily-key-CCCC': { diem: 10 } }), now: tomorrow });
  assert.equal(c.slot, 'VENICE_DAILY_3');
  assert.deepEqual(c.pruned, ['VENICE_DAILY_1', 'VENICE_DAILY_2']);
  assert.equal(c.expires, '2026-12-09T00:00:00Z');
  assert.equal(ctx.secrets.has('VENICE_DAILY_1'), false);
  assert.deepEqual(poolOf(loadPools(ctx), 'venice').ledger, { AAAA: 'VENICE_DAILY_1', BBBB: 'VENICE_DAILY_2', CCCC: 'VENICE_DAILY_3' });
});

test('pools: prune drops expired, denied and empty keys; a failed balance call never drops a key', async () => {
  const ctx = newCtx();
  const book = { 'k-good-1111': { diem: 5 }, 'k-empty-2222': { diem: 5 }, 'k-flaky-3333': { diem: 5 }, 'k-denied-4444': { diem: 5 }, 'k-old-5555': { diem: 5, expires: '2026-12-07T11:00:00Z' } };
  for (const k of Object.keys(book)) await addDailyKey(ctx, k, { fetch: fakeFetch(book), now: NOW });
  // one hour later: key 5 expired by its stored time; 2 is empty; 3 has a network error; 4 is denied
  const later = new Date('2026-12-07T11:30:00Z');
  const calls = [];
  const fetch = fakeFetch({ 'k-good-1111': { diem: 3 }, 'k-empty-2222': { diem: 0, usd: 0 }, 'k-flaky-3333': { fail: 'socket hang up' }, 'k-denied-4444': { diem: 5, ok: false } }, calls);
  const r = await pruneKeys(ctx, { fetch, now: later });
  assert.deepEqual(r.dropped, [{ name: 'VENICE_DAILY_2', reason: 'empty' }, { name: 'VENICE_DAILY_4', reason: 'denied' }, { name: 'VENICE_DAILY_5', reason: 'expired' }]);
  assert.equal(r.kept.length, 1);
  assert.match(r.kept[0].note, /socket hang up.*not pruned/);
  assert.ok(!calls.some((c) => c.key === 'k-old-5555')); // expiry is decided from the stored time, without a call
  assert.deepEqual(poolOf(loadPools(ctx), 'venice').slots.map((s) => s.name), ['VENICE_DAILY_1', 'VENICE_DAILY_3']);
  assert.deepEqual(ctx.secrets.list().map((s) => s.name).sort(), ['VENICE_DAILY_1', 'VENICE_DAILY_3']);
  // HTTP 401 (for example a rate-limited or revoked key) is an error too: kept
  assert.deepEqual((await pruneKeys(ctx, { fetch: fakeFetch({}), now: later })).dropped, []);
  // at midnight everything left expires
  const r2 = await pruneKeys(ctx, { fetch: fakeFetch({}), now: new Date('2026-12-08T00:00:00Z') });
  assert.deepEqual(r2.dropped.map((d) => d.reason), ['expired', 'expired']);
  assert.deepEqual(keyChain(ctx), []);
});

test('pools: poolStatus shape for ops alerts', async () => {
  const ctx = newCtx();
  assert.deepEqual(await poolStatus(ctx, { fetch: fakeFetch({}), now: NOW }), []);
  await addDailyKey(ctx, 'daily-key-AAAA', { fetch: fakeFetch({ 'daily-key-AAAA': { diem: 10 } }), now: NOW });
  await addDailyKey(ctx, 'daily-key-BBBB', { fetch: fakeFetch({ 'daily-key-BBBB': { diem: 8 } }), now: NOW });
  await setPaidKey(ctx, 'paid-key-PPPP', { fetch: fakeFetch({ 'paid-key-PPPP': { usd: 40 } }) });
  const rows = await poolStatus(ctx, { fetch: fakeFetch({ 'daily-key-AAAA': { diem: 1.5 }, 'daily-key-BBBB': { fail: 'timeout' }, 'paid-key-PPPP': { usd: 10 } }), now: NOW });
  assert.deepEqual(rows, [
    { provider: 'venice', slot: 'VENICE_DAILY_1', hint: 'AAAA', expiresAt: '2026-12-08T00:00:00Z', balance: 1.5, unit: 'DIEM', lowPct: 15, kind: 'daily', error: null },
    { provider: 'venice', slot: 'VENICE_DAILY_2', hint: 'BBBB', expiresAt: '2026-12-08T00:00:00Z', balance: null, unit: 'DIEM', lowPct: null, kind: 'daily', error: 'timeout' },
    { provider: 'venice', slot: 'VENICE_API_KEY', hint: 'PPPP', expiresAt: null, balance: 10, unit: 'USD', lowPct: 25, kind: 'paid', error: null },
  ]);
  for (const r of rows) assert.deepEqual(Object.keys(r).slice(0, 7), ['provider', 'slot', 'hint', 'expiresAt', 'balance', 'unit', 'lowPct']);
  // a top-up raises the reference for the paid key
  const up = await poolStatus(ctx, { fetch: fakeFetch({ 'daily-key-AAAA': { diem: 10 }, 'daily-key-BBBB': { diem: 8 }, 'paid-key-PPPP': { usd: 80 } }), now: NOW });
  assert.equal(up[2].lowPct, 100);
  assert.equal(poolOf(loadPools(ctx), 'venice').paid.peak, 80);
  // after midnight a daily key reports as expired without a call
  const late = await poolStatus(ctx, { fetch: fakeFetch({ 'paid-key-PPPP': { usd: 80 } }), now: new Date('2026-12-08T01:00:00Z') });
  assert.deepEqual([late[0].error, late[0].balance, late[0].lowPct], ['expired', 0, 0]);
});

// ---------- proxy config ----------

test('proxy config: paid key only', () => {
  const ctx = newCtx();
  ctx.secrets.set('models', 'VENICE_API_KEY', 'paid-secret-value-1234');
  const cfg = genConfig({ prov: activeProvider(ctx), chain: keyChain(ctx) });
  assert.deepEqual(cfg.model_list.map((m) => m.model_name), ['venice-glm-flash-uncensored', 'venice-qwen', 'venice-deepseek-flash']);
  assert.equal(cfg.router_settings, undefined);
  assert.deepEqual(cfg.model_list[1], {
    model_name: 'venice-qwen',
    litellm_params: {
      model: 'openai/chat_completions/qwen-3-6-plus',
      api_base: 'https://api.venice.ai/api/v1',
      api_key: 'os.environ/VENICE_API_KEY',
      input_cost_per_token: 6.3e-7,
      output_cost_per_token: 0.00000375,
      cache_read_input_token_cost: 6e-8,
      model_info: { public: 'venice-qwen', slot: 'PAID', provider: 'venice', supports_function_calling: true, supports_tool_choice: true },
      extra_body: { prompt_cache_retention: 'extended', venice_parameters: { disable_thinking: true } },
    },
  });
  assert.deepEqual(cfg.litellm_settings, { drop_params: true, telemetry: false, callbacks: ['mc_usage_callback.mc_usage'] });
  assert.deepEqual(cfg.general_settings, { master_key: 'os.environ/LITELLM_MASTER_KEY' });
  assert.throws(() => genConfig({ prov: activeProvider(ctx), chain: [] }), /no key/);
});

test('proxy config: daily keys first, paid key last, written without any key value', async () => {
  const ctx = newCtx();
  const book = { 'daily-key-AAAA': { diem: 10 }, 'daily-key-BBBB': { diem: 10 }, 'paid-secret-value-1234': { usd: 5 } };
  await addDailyKey(ctx, 'daily-key-AAAA', { fetch: fakeFetch(book), now: NOW });
  await addDailyKey(ctx, 'daily-key-BBBB', { fetch: fakeFetch(book), now: NOW });
  await setPaidKey(ctx, 'paid-secret-value-1234', { fetch: fakeFetch(book) });
  const { file, chain } = writeConfig(ctx, { now: NOW });
  assert.equal(file, configFile(ctx));
  const text = fs.readFileSync(file, 'utf8');
  const cfg = JSON.parse(text.split('\n').filter((l) => !l.startsWith('#')).join('\n'));

  assert.equal(cfg.model_list.length, 9); // 3 models × (primary + 1 more daily + paid)
  const forQwen = cfg.model_list.filter((m) => m.litellm_params.model_info.public === 'venice-qwen');
  assert.deepEqual(forQwen.map((m) => [m.model_name, m.litellm_params.api_key, m.litellm_params.model_info.slot]), [
    ['venice-qwen', 'os.environ/VENICE_DAILY_1', 'VENICE_DAILY_1'],
    ['venice-qwen__VENICE_DAILY_2', 'os.environ/VENICE_DAILY_2', 'VENICE_DAILY_2'],
    ['venice-qwen__paid', 'os.environ/VENICE_API_KEY', 'PAID'],
  ]);
  assert.deepEqual(cfg.router_settings.fallbacks, [
    { 'venice-glm-flash-uncensored': ['venice-glm-flash-uncensored__VENICE_DAILY_2', 'venice-glm-flash-uncensored__paid'] },
    { 'venice-qwen': ['venice-qwen__VENICE_DAILY_2', 'venice-qwen__paid'] },
    { 'venice-deepseek-flash': ['venice-deepseek-flash__VENICE_DAILY_2', 'venice-deepseek-flash__paid'] },
  ]);
  for (const m of cfg.model_list) {
    const lp = m.litellm_params;
    assert.match(lp.model, /^openai\/chat_completions\/[a-z0-9-]+$/); // required for tool calls through the messages bridge
    assert.match(lp.api_key, /^os\.environ\/[A-Z0-9_]+$/);
    assert.equal(lp.model_info.supports_function_calling, true);
    assert.equal(lp.model_info.supports_tool_choice, true);
    assert.equal(lp.extra_body.venice_parameters.disable_thinking, true);
  }
  assert.equal(cfg.litellm_settings.drop_params, true);
  // no key value anywhere in the config; costs are plain decimals (YAML-safe)
  for (const v of ['daily-key-AAAA', 'daily-key-BBBB', 'paid-secret-value-1234']) assert.ok(!text.includes(v));
  assert.ok(text.includes('"input_cost_per_token": 0.000000165,'));
  assert.ok(text.includes('"cache_read_input_token_cost": 0.00000000825,'));
  assert.ok(!/\d[eE][-+]?\d/.test(text.replace(/"[^"]*"/g, '')));
  assert.ok(text.startsWith('# GENERATED'));
  assert.ok(fs.existsSync(path.join(path.dirname(file), 'mc_usage_callback.py')));
  assert.equal(stringifyConfig({ a: 3e-7, b: 2, c: 'x 1e-7' }).split('\n').slice(2).join('\n'), '{\n  "a": 0.0000003,\n  "b": 2,\n  "c": "x 1e-7"\n}\n');

  // values reach the proxy through its environment only
  const env = proxyEnv(ctx, chain, { usageLog: '/usage/usage.jsonl', pythonPath: '/app' });
  assert.equal(env.VENICE_DAILY_1, 'daily-key-AAAA');
  assert.equal(env.VENICE_API_KEY, 'paid-secret-value-1234');
  assert.equal(env.MC_PRIMARY_SLOT, 'VENICE_DAILY_1');
  assert.match(env.LITELLM_MASTER_KEY, /^sk-mc-[0-9a-f]{48}$/);
  assert.equal(ctx.secrets.get(MASTER_KEY), env.LITELLM_MASTER_KEY);
  const args = dockerRunArgs(ctx, Object.keys(env));
  const joined = args.join(' ');
  for (const v of Object.values(env).filter((x) => /key|secret|sk-mc/.test(x))) assert.ok(!joined.includes(v), 'no key value in docker argv');
  assert.ok(joined.includes(`--name ${CONTAINER} `) && joined.includes('-p 127.0.0.1:4111:4000') && joined.includes('-e VENICE_DAILY_1 '));
  assert.ok(joined.includes(`${path.join(ctx.paths.private, 'usage.jsonl')}:/usage/usage.jsonl`));
  // Python >= 3.12: on 3.11 the proxy's built-in request limiter crashes on every call
  assert.deepEqual(uvxArgs(ctx).slice(0, 5), ['--python', '3.12', '--from', `litellm[proxy]==${LITELLM_VERSION}`, 'litellm']);
  ctx.set('private.python', '3.13');
  assert.deepEqual(uvxArgs(ctx).slice(0, 2), ['--python', '3.13']);
  ctx.set('private.python', '');
  assert.ok(uvxArgs(ctx).join(' ').includes('--host 127.0.0.1 --port 4111'));

  // if PyYAML is on this machine, check that a YAML reader sees the same document
  const py = spawnSync('python3', ['-I', '-c', 'import sys,json,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))', file], { encoding: 'utf8' });
  if (py.status === 0) assert.deepEqual(JSON.parse(py.stdout), cfg);
});

test('usage callback: slot attribution, and it writes no conversation text', () => {
  const src = fs.readFileSync(new URL('../lib/mc_usage_callback.py', import.meta.url), 'utf8');
  const rec = src.slice(src.indexOf('rec = {'), src.indexOf('line = json.dumps'));
  assert.deepEqual([...rec.matchAll(/"(\w+)":/g)].map((m) => m[1]), ['ts', 'public', 'group', 'slot', 'key4', 'in', 'cached', 'out', 'cost']);
  assert.ok(!/messages|content|prompt"|response_obj\.choices/.test(rec));
  // slot_for() is plain Python: run it without the proxy package
  const fn = src.slice(src.indexOf('def slot_for'), src.indexOf('class McUsage'));
  const py = spawnSync('python3', ['-I', '-c', `${fn}\nprint(slot_for("m__paid", {}, "D1"), slot_for("m__VENICE_DAILY_2", {}, "D1"), slot_for("m", {}, "D1"), slot_for("m", {"slot": "PAID"}, None), slot_for("", {}, "D1"))`], { encoding: 'utf8' });
  assert.equal(py.stdout.trim(), 'PAID VENICE_DAILY_2 D1 PAID None', py.stderr);
});

test('usage report: windows by key and by model', () => {
  const rows = parseUsage([
    { ts: '2026-12-07T09:00:00Z', public: 'venice-qwen', slot: 'VENICE_DAILY_1', in: 100, cached: 40, out: 10, cost: 0.01 },
    { ts: '2026-12-07T00:00:00Z', public: 'venice-qwen', slot: 'PAID', in: 50, cached: 0, out: 5, cost: 0.02 },
    { ts: '2026-12-06T23:59:59Z', public: 'venice-deepseek-flash', key4: 'AAAA', in: 7, cached: 0, out: 1, cost: 0.001 },
    { ts: '2026-10-01T00:00:00Z', public: 'venice-qwen', key4: 'ZZZZ', in: 1, out: 1, cost: null },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n{torn line');
  assert.equal(rows.length, 4);
  const rep = usageReport(rows, { now: NOW, ledger: { AAAA: 'VENICE_DAILY_9' } });
  assert.deepEqual(Object.keys(rep.windows.today.bySlot).sort(), ['PAID', 'VENICE_DAILY_1']);
  assert.deepEqual(rep.windows.today.byModel['venice-qwen'], { n: 2, in: 150, cached: 40, out: 15, cost: 0.03 });
  assert.equal(rep.windows['7d'].bySlot.VENICE_DAILY_9.in, 7);
  assert.equal(rep.windows['30d'].bySlot['key:ZZZZ'], undefined);
  assert.equal(rep.windows.all.bySlot['key:ZZZZ'].n, 1);
});

// ---------- launcher ----------

test('env: credentials, Claude/Anthropic settings and proxies are stripped; private values set', () => {
  const dirty = {
    PATH: '/usr/bin', HOME: '/tmp/u', TERM: 'xterm', MC_HOME: '/h', MC_REAL_CLAUDE: '/x/claude', OCTOMUX_TASK_ID: 't1', LANG: 'C', // engine-internal
    CLAUDE_CODE_OAUTH_TOKEN: 'a', ANTHROPIC_API_KEY: 'b', ANTHROPIC_BASE_URL: 'https://api.anthropic.com', CLAUDE_CONFIG_DIR: '/tmp/u/.claude', CLAUDECODE: '1',
    OPENAI_API_KEY: 'c', GITHUB_TOKEN: 'd', MY_SECRET: 'e', DB_PASSWORD: 'f', AWS_PROFILE: 'g', AWS_SECRET_ACCESS_KEY: 'h', VENICE_DAILY_KEY: 'i',
    npm_config_authToken: 'j', GOOGLE_APPLICATION_CREDENTIALS: '/k.json', HTTPS_PROXY: 'http://corp:8080', no_proxy: 'x', ALL_PROXY: 'socks5://y',
  };
  assert.deepEqual(stripEnv(dirty), { PATH: '/usr/bin', HOME: '/tmp/u', TERM: 'xterm', MC_HOME: '/h', MC_REAL_CLAUDE: '/x/claude', OCTOMUX_TASK_ID: 't1', LANG: 'C' }); // engine-internal
  const env = privateEnv(dirty, { proxy: 'http://127.0.0.1:4111', token: 'sk-mc-local', served: 'venice-qwen', guardPort: 45001, configDir: '/h/private/claude' });
  assert.equal(env.CLAUDE_CONFIG_DIR, '/h/private/claude');
  assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4111');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'sk-mc-local');
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-mc-local');
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) assert.equal(env[k], 'venice-qwen');
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) assert.equal(env[k], 'http://127.0.0.1:45001');
  assert.equal(env.NO_PROXY, '127.0.0.1,localhost');
  assert.equal(env.ALL_PROXY, undefined);
  for (const k of ['DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_AUTOUPDATER', 'DISABLE_BUG_COMMAND', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY']) assert.equal(env[k], '1');
  assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '200000');
  assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '16000');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  // the only values that came from outside are harmless ones
  const leaked = Object.values(env).filter((v) => ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', '/k.json', 'http://corp:8080'].includes(v));
  assert.deepEqual(leaked, []);
});

test('claude args: every privacy flag, same tool lists, no --bare', () => {
  const args = claudeArgs({ settings: '/s.json', mcp: '/m.json', plugin: '/plug', sysprompt: 'CTX', userArgs: ['--resume', 'abc', '-p', 'hi'] });
  assert.deepEqual(args, ['--settings', '/s.json', '--mcp-config', '/m.json', '--strict-mcp-config', '--plugin-dir', '/plug', '--append-system-prompt', 'CTX',
    '--effort', 'medium', '--allowedTools', 'Glob', 'Grep',
    '--disallowedTools', 'WebSearch', 'SendMessage', 'ListAgents', 'Workflow', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'RemoteTrigger',
    '--resume', 'abc', '-p', 'hi']);
  assert.ok(!args.includes('--bare'));
  const lean = claudeArgs({ settings: '/s.json', lean: true });
  assert.ok(lean.includes('--strict-mcp-config') && lean.includes('--disable-slash-commands') && !lean.includes('--mcp-config') && !lean.includes('--bare'));
  assert.equal(DISALLOWED_TOOLS.length, 9);
});

test('config files: settings, private Claude config, context text', () => {
  const ctx = newCtx();
  const pp = privatePaths(ctx);
  const s = JSON.parse(fs.readFileSync(writeSettings(ctx), 'utf8'));
  assert.equal(s.skipDangerousModePermissionPrompt, true);
  assert.equal(s.autoMemoryDirectory, path.join(ctx.paths.private, 'memory'));
  assert.deepEqual(Object.keys(s.hooks), ['SessionStart', 'SubagentStart', 'PreToolUse'], 'private memory bridge + write guard');
  assert.ok(!pp.memory.startsWith(ctx.paths.memory)); // private memory is apart from normal chat memory
  const dir = prepareClaudeConfig(ctx, '/work/project');
  assert.equal(dir, path.join(ctx.paths.private, 'claude'));
  prepareClaudeConfig(ctx, '/work/other');
  const cj = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'));
  assert.equal(cj.hasCompletedOnboarding, true);
  assert.deepEqual(Object.keys(cj.projects), ['/work/project', '/work/other']);
  assert.equal(fs.statSync(ctx.paths.private).mode & 0o777, 0o700);

  const prov = activeProvider(ctx);
  const text = systemPrompt(ctx, { ...resolveModel(prov, 'venice-qwen'), env: {} });
  assert.match(text, /^YOUR MODEL: venice-qwen .*Vision: no\./);
  for (const section of ['SUBAGENTS', 'VISION', 'CACHING', 'WRITING', 'VERIFICATION']) assert.ok(text.includes(`${section}`), section);
  // generic text only: no hosts, addresses, user paths or engine name
  assert.ok(!/\b\d{1,3}(\.\d{1,3}){3}\b|\/home\/|\/Users\/|tailscale|macbook|octomux|ssh /i.test(text)); // engine-internal
  fs.writeFileSync(path.join(ctx.paths.private, 'context.txt'), 'MY OWN CONTEXT\n');
  assert.ok(systemPrompt(ctx, { ...resolveModel(prov, 'glm'), env: {} }).endsWith('MY OWN CONTEXT'));
});

test('mcp config: servers from the tools module; key-holding servers start through `0to1 with-tools`', async () => {
  const ctx = newCtx();
  assert.deepEqual(await mcpServers({ ...ctx, app: tmp() }), {}); // no tools module, no user file
  const app = tmp();
  fs.mkdirSync(path.join(app, 'modules', 'tools'), { recursive: true });
  const file = path.join(app, 'modules', 'tools', 'servers.mjs');
  fs.writeFileSync(file, `export const SERVERS = [
    { name: 'search', pkg: 'some-search-mcp@1.0.0', args: [], key: 'SEARCH_API_KEY' },
    { name: 'paid', pkg: 'needs-missing-key@1.0.0', args: [], key: 'MISSING_API_KEY' },
    { name: 'browser', pkg: 'some-browser-mcp@2.0.0', args: ['--headless'] },
    { name: 'engine', pkg: 'engine-mcp', args: [], private: false },
  ];
  export const eligible = (has) => SERVERS.filter((s) => !s.key || has(s.key));\n`);
  ctx.secrets.set('tools', 'SEARCH_API_KEY', 'search-key-value-1');
  const cli = path.join(app, 'cli', 'bin', '0to1.mjs');
  // tools module off → not used
  assert.deepEqual(await mcpServers({ ...ctx, app, config: ctx.config }), {});
  ctx.set('modules.enabled', ['tools']);
  const servers = await mcpServers({ ...ctx, app, config: ctx.config });
  assert.deepEqual(servers, {
    search: { command: process.execPath, args: [cli, 'with-tools', 'npx', '-y', 'some-search-mcp@1.0.0'], env: { MC_HOME: ctx.paths.root } },
    browser: { command: 'npx', args: ['-y', 'some-browser-mcp@2.0.0', '--headless'] },
  });
  assert.ok(!JSON.stringify(servers).includes('search-key-value-1')); // the key is not in the MCP config
  // a module that exports mcpServers() is used as it is
  const app2 = tmp();
  fs.mkdirSync(path.join(app2, 'modules', 'tools'), { recursive: true });
  fs.writeFileSync(path.join(app2, 'modules', 'tools', 'servers.mjs'), `export const mcpServers = (ctx, o) => ({ docs: { type: 'http', url: 'https://docs.example.test/' + o.profile }, k: { command: 'x', withTools: true } });\n`);
  const s2 = await mcpServers({ ...ctx, app: app2, config: ctx.config });
  assert.deepEqual(s2.docs, { type: 'http', url: 'https://docs.example.test/private' });
  assert.deepEqual(s2.k.args, [path.join(app2, 'cli', 'bin', '0to1.mjs'), 'with-tools', 'x']);
  // fallback: the user's own file
  fs.mkdirSync(ctx.paths.private, { recursive: true });
  fs.writeFileSync(path.join(ctx.paths.private, 'mcp.servers.json'), JSON.stringify({ mcpServers: { mine: { command: 'my-mcp' } } }));
  assert.deepEqual(await mcpServers({ ...ctx, app: tmp(), config: ctx.config }), { mine: { command: 'my-mcp' } });
});

test('skills plugin: links module skills, leaves out excluded and `private: false` ones', () => {
  const ctx = newCtx();
  const app = tmp();
  const mod = path.join(app, 'modules', 'crew');
  for (const [name, head] of [['writing', ''], ['dispatch-cursor', ''], ['trader', 'private: false\n'], ['.hidden', '']]) {
    fs.mkdirSync(path.join(mod, 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(mod, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n${head}---\nbody\n`);
  }
  fs.writeFileSync(path.join(mod, 'module.json'), JSON.stringify({ id: 'crew', title: 'Crew', description: 'd', claude: { skills: ['skills/*'] } }));
  ctx.set('modules.enabled', ['crew']);
  const c2 = { ...ctx, app, config: ctx.config };
  assert.deepEqual(syncSkills(c2), ['writing']);
  const plug = privatePaths(ctx).plugin;
  assert.equal(JSON.parse(fs.readFileSync(path.join(plug, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'private-skills');
  assert.equal(fs.readlinkSync(path.join(plug, 'skills', 'writing')), path.join(mod, 'skills', 'writing'));
  // exclude by config; a stale link goes away; second run is stable
  ctx.set('private.skillsExclude', ['writing']);
  assert.deepEqual(syncSkills({ ...ctx, app, config: ctx.config }), []);
  assert.deepEqual(fs.readdirSync(path.join(plug, 'skills')), []);
});

test('real claude lookup never returns the model shim', () => {
  const ctx = newCtx();
  const root = tmp();
  const shimDir = path.join(root, 'shims');
  const realDir = path.join(root, 'real');
  for (const d of [shimDir, realDir, ctx.paths.bin]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(shimDir, 'claude'), '#!/usr/bin/env bash\n# 0to1-router-shim (claude)\n', { mode: 0o755 });
  fs.writeFileSync(path.join(ctx.paths.bin, 'claude'), '#!/usr/bin/env bash\necho other\n', { mode: 0o755 });
  fs.writeFileSync(path.join(realDir, 'claude'), '#!/usr/bin/env bash\necho real\n', { mode: 0o755 });
  const PATH = `${ctx.paths.bin}:${shimDir}:${realDir}`;
  assert.equal(findRealClaude(ctx, { PATH }), path.join(realDir, 'claude'));
  assert.equal(findRealClaude(ctx, { PATH, MC_REAL_CLAUDE: path.join(shimDir, 'claude') }), path.join(realDir, 'claude'));
  assert.equal(findRealClaude(ctx, { PATH: shimDir }), null);
});

// ---------- egress guard ----------

test('egress guard: allow / block decision', () => {
  const hosts = ['api.anthropic.com', 'anthropic.com', 'ANTHROPIC.COM.', 'claude.ai', 'console.claude.com', 'clau.de', 'api.statsig.com', 'statsigapi.net',
    'featuregates.org', 'o123.ingest.sentry.io', 'http-intake.logs.datadoghq.com', 'app.datadoghq.eu',
    'api.venice.ai', 'example.com', 'notanthropic.com', 'anthropic.com.example.org', 'claude.ai.evil.test', 'registry.npmjs.org', '127.0.0.1'];
  const r = spawnSync('python3', ['-I', GUARD, '--check', ...hosts], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const verdict = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split(' ').reverse()));
  for (const h of hosts.slice(0, 12)) assert.equal(verdict[h], 'BLOCK', h);
  for (const h of hosts.slice(12)) assert.equal(verdict[h], 'ALLOW', h);
});

function connectVia(port, target) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let buf = '';
    s.on('data', (d) => { buf += d; if (buf.includes('\r\n\r\n')) { s.destroy(); resolve(buf.split('\r\n')[0]); } });
    s.on('error', reject);
    s.on('close', () => resolve(buf.split('\r\n')[0]));
  });
}

test('egress guard: running guard blocks, tunnels and logs (localhost only)', async () => {
  const ctx = newCtx();
  const upstream = net.createServer((c) => c.end());
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const guard = await startGuard(ctx);
  try {
    assert.equal(await connectVia(guard.port, 'api.anthropic.com:443'), 'HTTP/1.1 403 Forbidden');
    assert.equal(await connectVia(guard.port, 'statsig.com:443'), 'HTTP/1.1 403 Forbidden');
    assert.equal(await connectVia(guard.port, `127.0.0.1:${upstream.address().port}`), 'HTTP/1.1 200 Connection Established');
    const plain = await new Promise((resolve) => {
      const s = net.connect(guard.port, '127.0.0.1', () => s.write('GET http://example.com/?q=secret HTTP/1.1\r\n\r\n'));
      let b = ''; s.on('data', (d) => { b += d; }); s.on('close', () => resolve(b.split('\r\n')[0]));
    });
    assert.equal(plain, 'HTTP/1.1 403 Forbidden');
  } finally {
    guard.proc.kill();
    upstream.close();
  }
  const log = fs.readFileSync(privatePaths(ctx).egressLog, 'utf8').trim().split('\n').map((l) => l.split('\t').slice(1));
  assert.deepEqual(log, [['BLOCK', 'api.anthropic.com:443'], ['BLOCK', 'statsig.com:443'], ['ALLOW', `127.0.0.1:${upstream.address()?.port ?? log[2][1].split(':')[1]}`], ['DENY-NON-CONNECT', 'GET http://example.com/']]);
});

// ---------- end to end with a fake claude ----------

test('launch: fake claude sees only the private environment and the full flag set', async () => {
  const ctx = quiet(newCtx());
  const root = tmp();
  const out = path.join(root, 'seen.txt');
  const fake = path.join(root, 'claude');
  fs.writeFileSync(fake, `#!/usr/bin/env bash\n{ for a in "$@"; do printf 'ARG:%s\\n' "$a"; done; env | sed 's/^/ENV:/'; } > "${out}"\nexit 7\n`, { mode: 0o755 });
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  ctx.secrets.set('models', 'VENICE_API_KEY', 'paid-secret-value-1234');
  ctx.secrets.set('core', 'CLAUDE_CODE_OAUTH_TOKEN', 'account-oauth-token');
  const env = { PATH: process.env.PATH, HOME: root, MC_REAL_CLAUDE: fake, CLAUDE_CODE_OAUTH_TOKEN: 'account-oauth-token', ANTHROPIC_API_KEY: 'account-api-key',
    VENICE_API_KEY: 'paid-secret-value-1234', TAVILY_API_KEY: 'tool-key', HTTPS_PROXY: 'http://corp:8080' };
  const model = resolveModel(activeProvider(ctx), 'venice-heretic');
  const code = await launch(ctx, model, ['--session-id', 's1', '-p', 'hello'], { env, cwd: work });
  assert.equal(code, 7); // the session's exit code comes back

  const seen = fs.readFileSync(out, 'utf8');
  const args = seen.split('\n').filter((l) => l.startsWith('ARG:')).map((l) => l.slice(4));
  const envSeen = Object.fromEntries(seen.split('\n').filter((l) => l.startsWith('ENV:') && l.includes('=')).map((l) => { const i = l.indexOf('='); return [l.slice(4, i), l.slice(i + 1)]; }));
  const pp = privatePaths(ctx);
  assert.deepEqual(args.slice(0, 8), ['--settings', pp.settings, '--mcp-config', pp.mcp, '--strict-mcp-config', '--plugin-dir', pp.plugin, '--append-system-prompt']);
  assert.ok(!args.includes('--bare'));
  assert.deepEqual(args.slice(args.indexOf('--allowedTools'), args.indexOf('--disallowedTools')), ['--allowedTools', 'Glob', 'Grep']);
  assert.deepEqual(args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--session-id')), DISALLOWED_TOOLS);
  assert.deepEqual(args.slice(-4), ['--session-id', 's1', '-p', 'hello']);
  assert.match(seen, /ARG:YOUR MODEL: venice-glm-flash-uncensored/);

  assert.equal(envSeen.CLAUDE_CONFIG_DIR, pp.claude);
  assert.equal(envSeen.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4111');
  assert.equal(envSeen.ANTHROPIC_MODEL, 'venice-glm-flash-uncensored');
  assert.equal(envSeen.ANTHROPIC_AUTH_TOKEN, ctx.secrets.get(MASTER_KEY));
  assert.match(envSeen.HTTPS_PROXY, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(envSeen.MC_HOME, ctx.paths.root);
  for (const gone of ['CLAUDE_CODE_OAUTH_TOKEN', 'VENICE_API_KEY', 'TAVILY_API_KEY']) assert.equal(envSeen[gone], undefined, gone);
  for (const v of ['account-oauth-token', 'account-api-key', 'paid-secret-value-1234', 'tool-key', 'corp:8080']) assert.ok(!seen.includes(v), v);

  // files on disk: private config only, launch log without prompt text
  assert.equal(JSON.parse(fs.readFileSync(path.join(pp.claude, '.claude.json'), 'utf8')).projects[work].hasTrustDialogAccepted, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(pp.mcp, 'utf8')), { mcpServers: {} });
  const log = fs.readFileSync(path.join(ctx.paths.logs, 'model-usage.log'), 'utf8');
  assert.match(log, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\tmodel=private:venice-glm-flash-uncensored\tcwd=.*work\n$/);
  assert.ok(!log.includes('hello'));
  assert.ok(!fs.existsSync(path.join(root, '.claude'))); // nothing written to the user's normal Claude folder
});

// ---------- commands ----------

test('cli: private models / unknown model / proxy down / unpin / egress', async () => {
  const lines = [];
  const ctx = quiet(newCtx(), lines);
  // a port nothing listens on, so the health check fails fast and never reaches a real proxy
  const srv = net.createServer(); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port; await new Promise((r) => srv.close(r));
  ctx.set('private.port', port);
  assert.equal(await privateCmd.run(['models'], ctx), 0);
  assert.ok(lines.some((l) => l.includes('venice-glm-flash-uncensored') && l.includes('[default]')));
  assert.equal(await privateCmd.run(['no-such-model', '-p', 'x'], ctx), 2);
  lines.length = 0;
  assert.equal(await privateCmd.run(['venice-qwen', '-p', 'x'], ctx), 1);
  assert.ok(lines.some((l) => l.includes('0to1 private up')));
  assert.equal(await privateCmd.run(['-p', 'x'], ctx), 1); // no model, no terminal: default model, same proxy check
  lines.length = 0;
  assert.equal(await privateCmd.run(['egress'], ctx), 0);
  assert.deepEqual(lines, ['no egress log yet']);
  fs.mkdirSync(ctx.paths.private, { recursive: true });
  fs.writeFileSync(privatePaths(ctx).egressLog, Array.from({ length: 40 }, (_, i) => `t\tALLOW\thost${i}:443`).join('\n') + '\n');
  lines.length = 0;
  await privateCmd.run(['egress', '2'], ctx);
  assert.deepEqual(lines, ['t\tALLOW\thost38:443\nt\tALLOW\thost39:443']);
  const pin = path.join(privatePaths(ctx).sticky, '-work-dir');
  fs.mkdirSync(path.dirname(pin), { recursive: true });
  fs.writeFileSync(pin, 'glm\n');
  assert.equal(await privateCmd.run(['unpin', '/work/dir'], ctx), 0);
  assert.ok(!fs.existsSync(pin));
});

test('cli: keys add (hidden input via env), list, balance, usage, prune', async () => {
  const lines = [];
  const ctx = quiet(newCtx(), lines);
  const book = { 'daily-key-AAAA': { diem: 10 }, 'paid-key-PPPP': { usd: 20 } };
  ctx.fetch = fakeFetch(book);
  process.env.MC_NONINTERACTIVE = '1';
  try {
    process.env.MC_NEW_KEY = 'daily-key-AAAA';
    assert.equal(await keysCmd.run(['add', '--daily', '--provider', 'venice', '--no-restart'], ctx), 0);
    process.env.MC_NEW_KEY = 'paid-key-PPPP';
    assert.equal(await keysCmd.run(['add', '--no-restart'], ctx), 0);
    process.env.MC_NEW_KEY = 'bad-key';
    assert.equal(await keysCmd.run(['add', '--daily', '--no-restart'], ctx), 1);
    assert.equal(await keysCmd.run(['add', '--provider=openai-compatible', '--no-restart'], ctx), 1);
    delete process.env.MC_NEW_KEY;
    assert.equal(await keysCmd.run(['add', '--no-restart'], ctx), 1); // no value → error, nothing stored
  } finally {
    delete process.env.MC_NEW_KEY; delete process.env.MC_NONINTERACTIVE;
  }
  assert.deepEqual(ctx.secrets.list().map((s) => `${s.scope}:${s.name}`).sort(), ['models:VENICE_API_KEY', 'models:VENICE_DAILY_1']);
  assert.ok(fs.existsSync(configFile(ctx))); // config regenerated after a pool change
  assert.equal(fs.statSync(ctx.secrets.file('models')).mode & 0o777, 0o600);
  lines.length = 0;
  assert.equal(await keysCmd.run(['list'], ctx), 0);
  assert.equal(await keysCmd.run(['balance'], ctx), 0);
  assert.equal(await keysCmd.run(['usage'], ctx), 0);
  const text = lines.join('\n');
  assert.ok(text.includes('VENICE_DAILY_1 …AAAA') && text.includes('10.0000 DIEM') && text.includes('(100% left)') && text.includes('No usage recorded yet.'));
  assert.ok(!text.includes('daily-key-AAAA') && !text.includes('paid-key-PPPP')); // never prints a key
  fs.writeFileSync(path.join(ctx.paths.private, 'usage.jsonl'), JSON.stringify({ ts: new Date().toISOString(), public: 'venice-qwen', slot: 'VENICE_DAILY_1', in: 10, cached: 5, out: 2, cost: 0.5 }) + '\n');
  lines.length = 0;
  assert.equal(await keysCmd.run(['usage'], ctx), 0);
  assert.ok(lines.some((l) => l.includes('VENICE_DAILY_1') && l.includes('req=1') && l.includes('$0.5000')));
  book['daily-key-AAAA'] = { diem: 0 };
  assert.equal(await keysCmd.run(['prune', '--no-restart'], ctx), 0);
  assert.deepEqual(ctx.secrets.list().map((s) => s.name), ['VENICE_API_KEY']);
  assert.equal(await keysCmd.run(['nope'], ctx), 2);
});

test('setup hook: creates the private folders (0700) and files; safe to run twice', async () => {
  const lines = [];
  const base = newCtx();
  const ctx = { ...quiet(base, lines), app: tmp() }; // empty app: no other module is read
  await setup(ctx);
  await setup(ctx);
  const pp = privatePaths(ctx);
  for (const d of [pp.root, pp.claude, pp.memory, pp.sticky]) assert.equal(fs.statSync(d).mode & 0o777, 0o700, d);
  assert.ok(fs.existsSync(pp.settings) && fs.existsSync(pp.mcp) && fs.existsSync(path.join(pp.plugin, '.claude-plugin', 'plugin.json')));
  assert.ok(lines.some((l) => l.includes('0to1 keys add')));
  assert.ok(!fs.existsSync(configFile(ctx))); // no key yet → no proxy config, and no proxy start
});

test('prepareClaudeConfig: approves only our proxy key (last 20 chars) in the private config', async () => {
  const { prepareClaudeConfig } = await import('../lib/launcher.mjs');
  const { makeCtx } = await import('../../../cli/lib/ctx.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-priv-cfg-'));
  const ctx = makeCtx({ home });
  const key = 'sk-local-proxy-key-0123456789abcdefghij';
  const dir = prepareClaudeConfig(ctx, '/w/chat1', key);
  const f = path.join(dir, '.claude.json');
  let doc = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepEqual(doc.customApiKeyResponses.approved, [key.slice(-20)]);
  assert.equal(doc.projects['/w/chat1'].hasTrustDialogAccepted, true);
  // keeps other entries, removes a previous rejection of our key, never duplicates
  doc.customApiKeyResponses = { approved: ['other-approved-key-00'], rejected: [key.slice(-20), 'x'] };
  fs.writeFileSync(f, JSON.stringify(doc));
  prepareClaudeConfig(ctx, '/w/chat1', key);
  prepareClaudeConfig(ctx, '/w/chat1', key);
  doc = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepEqual(doc.customApiKeyResponses.approved, ['other-approved-key-00', key.slice(-20)]);
  assert.deepEqual(doc.customApiKeyResponses.rejected, ['x']);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});
