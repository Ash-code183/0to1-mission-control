import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, TEST_SCHEMA, dbPath } from '../lib/db.mjs';

/** Minimal stand-in for the engine's plugin ctx. */
function fakeCtx() {
  const seen = { stores: [], panels: [], workflows: [], routes: new Map(), disposers: [], records: new Map(), log: [] };
  const push = (level) => (...a) => seen.log.push([level, ...a]);
  const ctx = {
    logger: { info: push('info'), warn: push('warn'), error: push('error') },
    records: {
      define: (d) => seen.stores.push(d),
      put: async (name, payload) => { seen.records.set(`${name}:${payload.runId}`, payload); },
      query: async (name, q) => [...seen.records.entries()].filter(([k, v]) => k.startsWith(`${name}:`) && v.runId === q?.where?.runId).map(([, payload]) => ({ payload })),
    },
    ui: { panel: (b) => seen.panels.push(b) },
    workflows: { register: (w) => seen.workflows.push(w) },
    http: { route: (m, p, h) => seen.routes.set(`${m} ${p}`, h) },
    effect: (d) => seen.disposers.push(d),
  };
  const call = async (key, req) => {
    const out = { code: 0, body: undefined };
    const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; } };
    await seen.routes.get(key)({ params: {}, query: {}, headers: {}, ...req }, res);
    return out;
  };
  return { ctx, seen, call };
}

test('apply registers the kind, the record store, the panel and the log route; a run is served by the route', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-plugin-')));
  const dbFile = path.join(dir, 'engine', 'data', 'tasks.db');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const prev = { ...process.env };
  process.env.OCTOMUX_DATA_DIR = path.join(dir, 'engine'); // engine-internal
  delete process.env.OCTOMUX_DB_PATH; // engine-internal
  try {
    assert.equal(dbPath(), dbFile, 'database path comes from the engine env');
    const db = await openDb(dbFile);
    db.exec(TEST_SCHEMA);
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'bin', 'hi.sh'), '#!/bin/sh\necho "hi there"\necho "api_key=abc123"\n', { mode: 0o755 });
    db.run(`INSERT INTO schedules (id, kind, repo_path, name, cron, timezone, config_json) VALUES ('sch1', 'jobs:command', ?, 'hi', '0 3 * * *', 'UTC', '{"script":"bin/hi.sh"}')`, repo);
    db.close();

    const { apply } = await import('../index.mjs');
    const f = fakeCtx();
    await apply(f.ctx);
    assert.deepEqual(f.seen.stores, [{ name: 'job-runs', scope: 'durable', mode: 'upsert', key: 'runId' }]);
    assert.deepEqual(f.seen.panels, [{ slot: 'run.detail', record: 'job-runs', as: 'log', value: 'logTail', title: 'Job log' }]);
    assert.equal(f.seen.workflows.length, 1);
    const wf = f.seen.workflows[0];
    assert.equal(wf.kind, 'command', 'bare kind: the engine prefixes the plugin id → jobs:command');
    assert.deepEqual(wf.trigger, { kind: 'cron' });
    assert.equal(wf.config.properties.script.type, 'string');
    assert.deepEqual([...f.seen.routes.keys()], ['GET /log/:runId']);
    assert.equal(f.seen.disposers.length, 1);

    // run through the registered workflow, then read the log through the route
    await wf.run({ repoPath: repo, config: { script: 'bin/hi.sh' }, scheduleId: 'sch1', trigger: 'manual', timeoutMs: 10_000 });
    const runId = [...f.seen.records.values()][0].runId;
    for (let i = 0; i < 100 && [...f.seen.records.values()][0].status === 'running'; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal([...f.seen.records.values()][0].status, 'done');
    const ok = await f.call('GET /log/:runId', { params: { runId }, query: { lines: '50' } });
    assert.equal(ok.code, 200);
    assert.equal(ok.body.status, 'done');
    assert.ok(ok.body.lines.includes('hi there'));
    assert.ok(ok.body.lines.includes('api_key=[redacted]'), 'log lines are redacted on the way out');
    assert.equal((await f.call('GET /log/:runId', { params: { runId: '../../etc' } })).code, 400);
    assert.equal((await f.call('GET /log/:runId', { params: { runId: 'unknownrun12' } })).code, 404);
    f.seen.disposers[0]();
  } finally {
    process.env = prev;
  }
});
