import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openDb, makeRunsRepo, TEST_SCHEMA } from '../lib/db.mjs';
import { createJobRunner } from '../lib/runner.mjs';

async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-run-'));
  const dbFile = path.join(dir, 'tasks.db');
  const db = await openDb(dbFile);
  db.exec(TEST_SCHEMA);
  db.close();
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'bin', 'ok.sh'), '#!/bin/sh\necho "hello $1"\necho "env keys: $(env | cut -d= -f1 | sort | tr "\\n" " ")"\nmkdir -p data\nprintf \'{"outcome":"done","summary":"ok from script","runId":"%s"}\' "$JOB_RUN_ID" > data/last-run.json\n', { mode: 0o755 });
  fs.writeFileSync(path.join(repo, 'bin', 'fail.sh'), '#!/bin/sh\necho "token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH"\necho boom >&2\nexit 3\n', { mode: 0o755 });
  fs.writeFileSync(path.join(repo, 'bin', 'sleep.sh'), '#!/bin/sh\nsleep 30 &\nwait\n', { mode: 0o755 });
  fs.writeFileSync(path.join(repo, 'bin', 'blocked.sh'), '#!/bin/sh\nmkdir -p data\nprintf \'{"outcome":"blocked","summary":"laptop offline, run skipped"}\' > data/last-run.json\nexit 0\n', { mode: 0o755 });
  const records = [];
  const runs = makeRunsRepo(dbFile);
  return { dir, dbFile, repo, runs, records: { put: async (_n, p) => { records.push(p); } }, recorded: records };
}

test('runs a script with argv (no shell), minimal env, writes a done runs row + result card + records', async () => {
  const f = await fixture();
  process.env.SUPER_SECRET_TEST = 'nope';
  const runner = createJobRunner({ runs: f.runs, records: f.records });
  const r = await runner.start({ repoPath: f.repo, config: { script: 'bin/ok.sh', args: 'world', resultFile: 'data/last-run.json' }, scheduleId: 's1', trigger: 'manual', timeoutMs: 10_000 });
  assert.equal(r.status, 'running');
  assert.equal(runner.running.get('s1'), r.runId);
  assert.equal(await r.done, 'done');
  assert.equal(runner.running.has('s1'), false);
  const row = await f.runs.get(r.runId);
  assert.equal(row.status, 'done');
  assert.equal(row.workflow_kind, 'jobs:command');
  assert.equal(row.trigger, 'manual');
  assert.equal(row.schedule_id, 's1');
  assert.ok(row.ended_at);
  const result = JSON.parse(row.result_json);
  assert.equal(result.outcome, 'done');
  assert.equal(result.summary, 'ok from script');
  assert.equal(result.runId, r.runId);
  assert.deepEqual(result.links, [{ label: 'log', url: `/api/p/jobs/log/${r.runId}` }]);
  const log = fs.readFileSync(path.join(f.repo, 'data', 'logs', `jobs-${r.runId}.log`), 'utf8');
  assert.match(log, /hello world/);
  assert.doesNotMatch(log, /SUPER_SECRET_TEST/, 'child env must not inherit the server env');
  assert.match(log, /JOB_RUN_ID/);
  const last = f.recorded.at(-1);
  assert.equal(last.status, 'done');
  assert.equal(last.runId, r.runId);
  assert.match(last.logTail, /hello world/);
});

test('argv is passed as an array with shell:false (fake spawn)', async () => {
  const f = await fixture();
  let seen;
  const fakeSpawn = (file, args, opts) => {
    seen = { file, args, opts };
    const child = spawn('/bin/sh', ['-c', 'exit 0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    return child;
  };
  const runner = createJobRunner({ runs: f.runs, spawn: fakeSpawn });
  const r = await runner.start({ repoPath: f.repo, config: { script: 'bin/ok.sh', args: '--dry-run --x=1' }, scheduleId: 's2', trigger: 'cron' });
  await r.done;
  assert.equal(seen.file, path.join(fs.realpathSync(f.repo), 'bin', 'ok.sh'));
  assert.deepEqual(seen.args, ['--dry-run', '--x=1']);
  assert.equal(seen.opts.shell, false);
  assert.equal(seen.opts.cwd, fs.realpathSync(f.repo));
  assert.deepEqual(Object.keys(seen.opts.env).sort(), ['HOME', 'JOB_RUN_ID', 'JOB_SCHEDULE_ID', 'JOB_TIMEOUT_MS', 'JOB_TRIGGER', 'LANG', 'LC_ALL', 'PATH', 'TZ', 'USER'].filter((k) => ['JOB_RUN_ID', 'JOB_SCHEDULE_ID', 'JOB_TIMEOUT_MS', 'JOB_TRIGGER'].includes(k) || process.env[k]).sort());
});

test('non-zero exit → failed row with redacted last log lines', async () => {
  const f = await fixture();
  const runner = createJobRunner({ runs: f.runs });
  const r = await runner.start({ repoPath: f.repo, config: { script: 'bin/fail.sh' }, scheduleId: 's3' });
  assert.equal(await r.done, 'failed');
  const row = await f.runs.get(r.runId);
  assert.equal(row.status, 'failed');
  assert.equal(JSON.parse(row.result_json).summary, 'exit 3');
  assert.match(row.error, /boom/);
  assert.match(row.error, /token=\[redacted\]/);
  assert.doesNotMatch(row.error, /abcdefghijklmnopqrstuvwxyz0123456789/);
});

test('timeout: SIGTERM then SIGKILL kills the process group; row is failed "timed out"', async () => {
  const f = await fixture();
  const runner = createJobRunner({ runs: f.runs, killGraceMs: 300 });
  const t0 = Date.now();
  const r = await runner.start({ repoPath: f.repo, config: { script: 'bin/sleep.sh' }, scheduleId: 's4', timeoutMs: 400 });
  assert.equal(await r.done, 'failed');
  assert.ok(Date.now() - t0 < 5000, 'child tree died well before its 30 s sleep');
  const row = await f.runs.get(r.runId);
  assert.equal(row.status, 'failed');
  assert.match(JSON.parse(row.result_json).summary, /timed out/);
  const log = fs.readFileSync(path.join(f.repo, 'data', 'logs', `jobs-${r.runId}.log`), 'utf8');
  assert.match(log, /\[jobs\] timeout after 400 ms/);
  assert.equal(runner.running.has('s4'), false);
});

test('overlap: a second start for the same schedule is recorded as blocked and does not spawn', async () => {
  const f = await fixture();
  let spawns = 0;
  const countingSpawn = (...a) => { spawns += 1; return spawn(...a); };
  const runner = createJobRunner({ runs: f.runs, records: f.records, spawn: countingSpawn, killGraceMs: 200 });
  const first = await runner.start({ repoPath: f.repo, config: { script: 'bin/sleep.sh' }, scheduleId: 's5', timeoutMs: 1500 });
  const second = await runner.start({ repoPath: f.repo, config: { script: 'bin/sleep.sh' }, scheduleId: 's5', timeoutMs: 1500 });
  assert.equal(second.status, 'blocked');
  assert.equal(spawns, 1);
  const row = await f.runs.get(second.runId);
  assert.equal(row.status, 'blocked');
  const res = JSON.parse(row.result_json);
  assert.equal(res.outcome, 'blocked');
  assert.match(res.summary, new RegExp(`already running \\(run ${first.runId}\\)`));
  // a different schedule is not blocked
  const other = await runner.start({ repoPath: f.repo, config: { script: 'bin/ok.sh' }, scheduleId: 's6' });
  assert.equal(other.status, 'running');
  await Promise.all([first.done, other.done]);
  // after the first finishes the schedule can run again
  const third = await runner.start({ repoPath: f.repo, config: { script: 'bin/ok.sh' }, scheduleId: 's5' });
  assert.equal(third.status, 'running');
  assert.equal(await third.done, 'done');
});

test('result file outcome "blocked" maps to a blocked row even on exit 0', async () => {
  const f = await fixture();
  const runner = createJobRunner({ runs: f.runs });
  const r = await runner.start({ repoPath: f.repo, config: { script: 'bin/blocked.sh', resultFile: 'data/last-run.json' }, scheduleId: 's7' });
  assert.equal(await r.done, 'blocked');
  const row = await f.runs.get(r.runId);
  assert.equal(row.status, 'blocked');
  assert.equal(JSON.parse(row.result_json).summary, 'laptop offline, run skipped');
});

test('allow-list refusal is a failed row (no spawn, no throw)', async () => {
  const f = await fixture();
  let spawns = 0;
  const runner = createJobRunner({ runs: f.runs, spawn: (...a) => { spawns += 1; return spawn(...a); } });
  const r = await runner.start({ repoPath: f.repo, config: { script: '../etc/passwd' }, scheduleId: 's8' });
  assert.equal(r.status, 'failed');
  assert.equal(spawns, 0);
  const row = await f.runs.get(r.runId);
  assert.equal(row.status, 'failed');
  assert.match(JSON.parse(row.result_json).summary, /^refused: /);
});
