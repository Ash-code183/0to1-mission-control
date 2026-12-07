import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeCtx } from '../../../cli/lib/ctx.mjs';
import { loadModules } from '../../../cli/lib/manifest.mjs';
import { buildEnv, validate, tmuxSocket, nodeArgs, collect, GATEWAY_TOKEN } from '../run.mjs';
import { setup, checkToken, STEPS } from '../setup.mjs';
import { doctor, nodeOk } from '../doctor.mjs';

const TOKEN = '123456789:' + 'A'.repeat(35);
const quiet = () => { const lines = []; const f = (...a) => lines.push(a.join(' ')); return { lines, info: f, ok: f, warn: f, err: f, step: f, dim: f }; };
function tmpCtx() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-telegram-'));
  const ctx = makeCtx({ home });
  ctx.log = quiet();
  return ctx;
}

test('manifest: off by default, order 60, one service that runs the launcher with the tools secrets', () => {
  const m = loadModules().find((x) => x.id === 'telegram');
  assert.equal(m.default, false);
  assert.equal(m.order, 60);
  assert.deepEqual(m.services, [{ name: 'telegram', exec: ['node', 'run.mjs'], cwd: '.', envScopes: ['tools'] }]);
  assert.deepEqual(m.requires.secrets.map((s) => [s.name, s.scope, s.required]), [['TELEGRAM_BOT_TOKEN', 'tools', true]]);
  assert.deepEqual(m.config.map((c) => [c.key, c.required]), [['telegram.ownerId', true], ['telegram.groupId', true]]);
});

test('buildEnv maps our names to the names the client reads', () => {
  const ctx = tmpCtx();
  const p = ctx.paths;
  const env = buildEnv({ token: TOKEN, ownerId: 4242, groupId: '-1001234567', engineUrl: 'http://127.0.0.1:7801', paths: p, engineBin: null, base: { PATH: '/bin', TELEGRAM_BOT_TOKEN: TOKEN }, exists: () => false });
  assert.equal(env.MC_TELEGRAM_TOKEN, TOKEN);
  assert.equal(env.TELEGRAM_BOT_TOKEN, undefined);
  assert.equal(env.MC_TELEGRAM_OWNER_ID, '4242');
  assert.equal(env.MC_TELEGRAM_GROUP_ID, '-1001234567');
  assert.equal(env.MC_ENGINE_URL, 'http://127.0.0.1:7801');
  assert.equal(env.MC_ENGINE_HOME, p.engineHome);
  assert.equal(env.MC_ENGINE_BIN, path.join(p.bin, 'mc-engine'));
  assert.equal(env.MC_TMUX_SOCK, path.join(p.engineHome, 'run', 'tmux.sock'));
  assert.equal(env.MC_TELEGRAM_DB, path.join(p.state, 'telegram.db'));
  assert.equal(env.MC_TELEGRAM_MODEL_USAGE_LOG, path.join(p.logs, 'model-usage.log'));
  assert.match(env.MC_ROUTER_BIN, /modules\/telegram\/bin\/router-status$/);
  assert.equal(env.PATH, '/bin');
  assert.match(nodeArgs().at(-1), /dist\/main\.js$/);
});

test('tmuxSocket: explicit value, else the engine rule (root/run/tmux.sock, hashed tmpdir path when too long)', () => {
  const engineHome = '/h/engine';
  assert.equal(tmuxSocket({ engineHome, env: { MC_TMUX_SOCK: '/x.sock' } }), '/x.sock');
  assert.equal(tmuxSocket({ engineHome, env: {} }), '/h/engine/run/tmux.sock');
  const long = '/' + 'd'.repeat(120) + '/engine';
  const s = tmuxSocket({ engineHome: long, env: {}, tmpdir: '/tmp' });
  assert.match(s, /^\/tmp\/[a-z]+-[0-9a-f]{8}\/tmux\.sock$/);
});

test('validate names each missing value and the shared-token conflict', () => {
  assert.deepEqual(validate({ token: TOKEN, ownerId: '4242', groupId: '-1001234567', gatewayToken: '' }), []);
  const errs = validate({ token: '', ownerId: '', groupId: '12', gatewayToken: '' });
  assert.equal(errs.length, 3);
  assert.match(errs[0], /0to1 secret set TELEGRAM_BOT_TOKEN tools/);
  assert.match(errs[1], /telegram\.ownerId/);
  assert.match(errs[2], /telegram\.groupId/);
  assert.match(validate({ token: TOKEN, ownerId: '4242', groupId: '-1001234567', gatewayToken: TOKEN })[0], /one reader per bot/);
  assert.deepEqual(validate({ token: TOKEN, ownerId: '4242', groupId: '-1001234567', gatewayToken: 'other' }), []);
});

test('collect reads the secret store and config; no default owner ID exists', () => {
  const ctx = tmpCtx();
  assert.deepEqual(collect(ctx, {}), { token: '', ownerId: '', groupId: '', gatewayToken: '' });
  ctx.secrets.set('tools', 'TELEGRAM_BOT_TOKEN', TOKEN);
  ctx.set('telegram.ownerId', '4242');
  assert.equal(collect(ctx, {}).token, TOKEN);
  assert.equal(collect(ctx, {}).ownerId, '4242');
});

test('checkToken uses getMe through the injected fetch and never leaks the token', async () => {
  const urls = [];
  const okFetch = async (url) => { urls.push(url); return { status: 200, json: async () => ({ ok: true, result: { username: 'my_bot' } }) }; };
  assert.deepEqual(await checkToken(TOKEN, okFetch), { ok: true, username: 'my_bot' });
  assert.equal(urls[0], `https://api.telegram.org/bot${TOKEN}/getMe`);
  assert.deepEqual(await checkToken(TOKEN, async () => ({ status: 401, json: async () => ({ ok: false, description: 'Unauthorized' }) })), { ok: false, error: 'Unauthorized' });
  const failed = await checkToken(TOKEN, async (url) => { throw new Error(`cannot reach ${url}`); });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.includes(TOKEN), false);
});

test('setup without a keyboard: no network call, no build, clear next steps', async () => {
  const ctx = tmpCtx();
  let fetched = 0;
  let ran = 0;
  const deps = { interactive: false, fetch: async () => { fetched++; }, run: () => { ran++; return { code: 0, stdout: '', stderr: '' }; }, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tg-empty-')) };
  const prev = process.env.MC_NONINTERACTIVE;
  process.env.MC_NONINTERACTIVE = '1';
  try {
    const r = await setup(ctx, deps);
    assert.equal(r.problems.length, 3);
    assert.deepEqual([fetched, ran, r.built], [0, 0, false]);
    for (const s of STEPS) assert.ok(ctx.log.lines.some((l) => l.includes(s)));
    assert.ok(ctx.log.lines.some((l) => /not built yet/.test(l)));
  } finally {
    if (prev === undefined) delete process.env.MC_NONINTERACTIVE; else process.env.MC_NONINTERACTIVE = prev;
  }
});

test('setup with a person present: checks the token with the injected fetch, builds only after a yes', async () => {
  const ctx = tmpCtx();
  ctx.secrets.set('tools', 'TELEGRAM_BOT_TOKEN', TOKEN);
  ctx.set('telegram.ownerId', '4242');
  ctx.set('telegram.groupId', '-1001234567');
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tg-empty-'));
  const fetchOk = async () => ({ status: 200, json: async () => ({ ok: true, result: { username: 'my_bot' } }) });
  const cmds = [];
  const run = (cmd, args, opts) => { cmds.push([cmd, ...args, opts.cwd]); return { code: 0, stdout: '', stderr: '' }; };

  const no = await setup(ctx, { interactive: true, fetch: fetchOk, run, confirm: async () => false, dir: empty });
  assert.deepEqual([no.problems.length, no.bot.username, no.built, cmds.length], [0, 'my_bot', false, 0]);

  const yes = await setup(ctx, { interactive: true, fetch: fetchOk, run, confirm: async () => true, dir: empty });
  assert.equal(yes.built, true);
  assert.deepEqual(cmds.map((c) => c.slice(0, -1).join(' ')), ['npm ci --include=dev --no-audit --no-fund', 'npm run build']);
  assert.ok(cmds.every((c) => /modules\/telegram$/.test(c.at(-1))), 'npm runs inside the module folder only');
  assert.equal(ctx.log.lines.some((l) => l.includes(TOKEN)), false, 'the token is never printed');
});

test('doctor: reports missing values, and the shared bot token as a failure', async () => {
  const ctx = tmpCtx();
  let rows = await doctor(ctx);
  assert.equal(rows.find((r) => r.name === 'telegram bot token').ok, false);
  assert.equal(rows.find((r) => r.name === 'telegram IDs').ok, false);
  ctx.secrets.set('tools', 'TELEGRAM_BOT_TOKEN', TOKEN);
  ctx.set('telegram.ownerId', '4242');
  ctx.set('telegram.groupId', '-1001234567');
  rows = await doctor(ctx);
  assert.equal(rows.find((r) => r.name === 'telegram bot token').ok, true);
  assert.equal(rows.find((r) => r.name === 'telegram IDs').ok, true);
  assert.equal(rows.find((r) => r.name === 'one reader per bot').ok, true);
  ctx.secrets.set('core', GATEWAY_TOKEN, TOKEN);
  rows = await doctor(ctx);
  assert.equal(rows.find((r) => r.name === 'one reader per bot').ok, false);
  assert.equal(JSON.stringify(rows).includes(TOKEN), false);
  assert.equal(nodeOk('22.12.0'), false);
  assert.equal(nodeOk('22.13.0'), true);
  assert.equal(nodeOk('24.1.0'), true);
});

test('scrub: no personal data and no upstream name outside marked lines', () => {
  const root = new URL('..', import.meta.url).pathname;
  const bad = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git'].includes(e.name) || e.name === 'package-lock.json') continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { walk(f); continue; }
      if (f === new URL(import.meta.url).pathname) continue;
      fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/octo(mux|gram|route)/i.test(line) && !line.includes('engine-internal')) bad.push(`${path.relative(root, f)}:${i + 1} upstream name`);
        if (/\/home\/[a-z]|\b(?!1234567890)\d{10}\b|macbook|tailscale/i.test(line)) bad.push(`${path.relative(root, f)}:${i + 1} personal data shape`);
      });
    }
  };
  walk(root);
  assert.deepEqual(bad, []);
});
