import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, PLUGIN_ID } from '../index.mjs';
import { CLAUDE_ALIASES, cleanModels, createClaudeCatalog, createCursorCatalog, parseCursorModels } from '../lib/models.mjs';
import { cleanLabel, openDb, renameChat } from '../lib/rename.mjs';
import { engineDbPath } from '../lib/engine-paths.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const quiet = () => { const lines = []; const p = (l) => (...a) => lines.push([l, ...a]); return { lines, info: p('info'), warn: p('warn'), error: p('error') }; };

/** A throwaway install folder (MC_APP) with the real cli/ linked in and fake optional modules. */
function fakeApp({ router, priv } = {}) {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-app-'));
  fs.symlinkSync(path.join(REPO, 'cli'), path.join(app, 'cli'));
  const mod = (id, file, src) => {
    fs.mkdirSync(path.join(app, 'modules', id, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(app, 'modules', id, 'module.json'), JSON.stringify({ id, title: id, description: id }));
    if (src) fs.writeFileSync(path.join(app, 'modules', id, 'lib', file), src);
  };
  if (router !== undefined) mod('router', 'providers.mjs', router);
  if (priv !== undefined) mod('private', 'models.mjs', priv);
  return app;
}
function fakeHome(enabled) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-home-'));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ modules: { enabled } }));
  return home;
}
const ROUTER = `export function loadProviders(ctx) { return [{ id: 'mesh:flash', label: 'Flash (' + ctx.get('server.port') + ')', provider: 'mesh' }, { id: 'opus', label: 'dup' }, { id: 'bad id', label: 'x' }]; }`;
const PRIVATE = `export async function privateModels() { return [{ id: 'private:glm', label: 'Private: GLM' }]; }`;

/** Minimal stand-in for the engine's plugin ctx: records routes and lets a test call them. */
function fakeCtx() {
  const routes = new Map();
  const ctx = { logger: quiet(), http: { route: (method, p, handler) => routes.set(`${method} ${p}`, handler) } };
  const call = async (key, req) => {
    const out = { code: 0, body: undefined };
    const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; } };
    await routes.get(key)({ params: {}, query: {}, body: undefined, headers: {}, ...req }, res);
    return out;
  };
  return { ctx, routes, call };
}

test('plugin id is the one the dashboard calls', () => {
  assert.equal(PLUGIN_ID, 'chat-rename');
});

test('claude list: aliases only when no optional module is installed', async () => {
  const models = await createClaudeCatalog({ app: fakeApp(), home: fakeHome([]) })();
  assert.deepEqual(models, CLAUDE_ALIASES);
  assert.deepEqual(models.map((m) => m.id), ['', 'opus', 'sonnet', 'haiku', 'fable']);
  // no install folder known at all → still the aliases
  assert.deepEqual(await createClaudeCatalog({ app: '', home: '' })(), CLAUDE_ALIASES);
});

test('claude list: aliases + router providers + private models, in that order', async () => {
  const app = fakeApp({ router: ROUTER, priv: PRIVATE });
  const models = await createClaudeCatalog({ app, home: fakeHome(['router', 'private']) })();
  assert.deepEqual(models.map((m) => m.id), ['', 'opus', 'sonnet', 'haiku', 'fable', 'mesh:flash', 'private:glm']);
  assert.equal(models[5].label, 'Flash (7777)', 'provider loader got a working app ctx (config defaults)');
  assert.deepEqual(Object.keys(models[5]), ['id', 'label'], 'extra fields are not sent to the browser');
});

test('claude list: a disabled module is skipped even when its files exist', async () => {
  const app = fakeApp({ router: ROUTER, priv: PRIVATE });
  const models = await createClaudeCatalog({ app, home: fakeHome(['router']) })();
  assert.deepEqual(models.map((m) => m.id), ['', 'opus', 'sonnet', 'haiku', 'fable', 'mesh:flash']);
});

test('claude list: a module that throws or has no file is skipped and logged once', async () => {
  const app = fakeApp({ router: `export function loadProviders() { throw new Error('boom'); }`, priv: null });
  const logger = quiet();
  const list = createClaudeCatalog({ app, home: fakeHome(['router', 'private']), logger });
  assert.deepEqual(await list(), CLAUDE_ALIASES);
  assert.deepEqual(await list(), CLAUDE_ALIASES);
  assert.equal(logger.lines.filter((l) => l[0] === 'warn').length, 1);
});

test('cleanModels drops malformed rows and duplicates', () => {
  assert.deepEqual(cleanModels([{ id: 'a:b', label: ' L ' }, { id: 'a:b', label: 'again' }, { id: 5 }, null, { id: 'x y' }, { id: 'c' }]), [{ id: 'a:b', label: 'L' }, { id: 'c', label: 'c' }]);
  assert.deepEqual(cleanModels('nope'), []);
});

test('cursor list: parses the CLI output, caches it, and falls back when the CLI is missing', async () => {
  const out = '\x1b[1mAvailable models\x1b[0m\n\n  auto - Auto (default)\n  gpt-5 - GPT-5\n  sonnet-4.5 - Sonnet 4.5  (current)\n\nTip: use --model\n';
  assert.deepEqual(parseCursorModels(out), [{ id: '', label: 'Auto' }, { id: 'gpt-5', label: 'GPT-5' }, { id: 'sonnet-4.5', label: 'Sonnet 4.5' }]);
  let runs = 0;
  let t = 1000;
  const list = createCursorCatalog({ bin: 'cursor-x', now: () => t, run: async (bin, args) => { runs += 1; assert.equal(bin, 'cursor-x'); assert.deepEqual(args, ['--list-models']); return out; } });
  assert.equal((await list()).length, 3);
  await list();
  assert.equal(runs, 1, 'second call is served from the cache');
  t += 11 * 60 * 1000;
  await list();
  assert.equal(runs, 2);
  const missing = createCursorCatalog({ run: async () => { throw new Error('ENOENT'); } });
  assert.deepEqual(await missing(), [{ id: '', label: 'Auto (default)' }]);
});

test('routes: GET /models/:harness', async () => {
  const f = fakeCtx();
  await apply(f.ctx, { claudeModels: async () => CLAUDE_ALIASES, cursorModels: async () => [{ id: 'gpt-5', label: 'GPT-5' }] });
  assert.deepEqual([...f.routes.keys()].sort(), ['GET /models/:harness', 'PATCH /chats/:id']);
  assert.deepEqual(await f.call('GET /models/:harness', { params: { harness: 'claude-code' } }), { code: 200, body: { harness: 'claude-code', models: CLAUDE_ALIASES } });
  assert.deepEqual((await f.call('GET /models/:harness', { params: { harness: 'cursor' } })).body.models, [{ id: 'gpt-5', label: 'GPT-5' }]);
  assert.deepEqual((await f.call('GET /models/:harness', { params: { harness: 'other' } })).body, { harness: 'other', models: [] });
});

test('db path comes from the engine env', () => {
  assert.equal(engineDbPath({ OCTOMUX_DB_PATH: '/x/y.db', OCTOMUX_DATA_DIR: '/d' }), '/x/y.db'); // engine-internal
  assert.equal(engineDbPath({ OCTOMUX_DATA_DIR: '/d' }, () => false), '/d/data/tasks.db'); // engine-internal
  assert.equal(engineDbPath({ OCTOMUX_HOME: '/h' }, () => false), '/h/data/tasks.db'); // engine-internal
  assert.equal(engineDbPath({ MC_HOME: '/m' }, () => false), '/m/engine/data/tasks.db');
  assert.equal(engineDbPath({ OCTOMUX_DATA_DIR: '/d' }, (f) => f === '/d/tasks.db'), '/d/tasks.db'); // engine-internal
});

test('routes: PATCH /chats/:id renames a standalone chat only', async () => {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-db-')), 'tasks.db');
  const db = await openDb(dbFile);
  db.exec('CREATE TABLE workers (id TEXT PRIMARY KEY, task_id TEXT, label TEXT)');
  db.run('INSERT INTO workers (id, task_id, label) VALUES (?, ?, ?)', 'chat1234', null, 'old');
  db.run('INSERT INTO workers (id, task_id, label) VALUES (?, ?, ?)', 'work1234', 'task1', 'w');
  db.close();
  const f = fakeCtx();
  await apply(f.ctx, { dbFile });
  const patch = (id, body) => f.call('PATCH /chats/:id', { params: { id }, body });
  assert.deepEqual(await patch('chat1234', { label: '  New\tname \n' }), { code: 200, body: { id: 'chat1234', label: 'New name' } });
  assert.equal((await patch('work1234', { label: 'x' })).code, 400);
  assert.equal((await patch('nochat99', { label: 'x' })).code, 404);
  assert.equal((await patch('../etc', { label: 'x' })).code, 400);
  assert.equal((await patch('chat1234', { label: '   ' })).code, 400);
  assert.equal((await patch('chat1234', undefined)).code, 400);
  const check = await openDb(dbFile);
  assert.equal(check.get('SELECT label FROM workers WHERE id = ?', 'chat1234').label, 'New name');
  assert.equal(check.get('SELECT label FROM workers WHERE id = ?', 'work1234').label, 'w');
  check.close();
  // unreadable database → 500, never a crash
  const g = fakeCtx();
  await apply(g.ctx, { dbFile: path.join(os.tmpdir(), 'no-such-dir-mc', 'x', 'tasks.db') });
  assert.equal((await g.call('PATCH /chats/:id', { params: { id: 'chat1234' }, body: { label: 'x' } })).code, 500);
  assert.equal(cleanLabel('a'.repeat(200)).length, 80);
  assert.equal((await renameChat('chat1234', 5, { dbFile })).status, 400);
});
