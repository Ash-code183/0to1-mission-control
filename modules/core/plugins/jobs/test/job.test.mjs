import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateJob, splitArgs, redact, mapExit, parseResultFile, previousDue, shouldCatchUp, parseCron, randomId,
} from '../lib/job.mjs';

function tmpRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-repo-'));
  fs.mkdirSync(path.join(repo, 'bin'));
  fs.writeFileSync(path.join(repo, 'bin', 'ok.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
  fs.writeFileSync(path.join(repo, 'bin', 'noexec.sh'), '#!/bin/sh\necho no\n', { mode: 0o644 });
  return repo;
}
const io = {
  realpath: (p) => fs.realpathSync(p),
  isExecutable: (p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } },
};

test('allow-list: accepts a relative executable inside repo_path', () => {
  const repo = tmpRepo();
  const job = validateJob(repo, { script: 'bin/ok.sh', args: '--dry-run x=1' }, io);
  assert.equal(job.scriptPath, path.join(fs.realpathSync(repo), 'bin', 'ok.sh'));
  assert.deepEqual(job.args, ['--dry-run', 'x=1']);
  assert.equal(job.resultFile, null);
});

test('allow-list: rejects ../ escapes, absolute paths, shell metacharacters, non-executables', () => {
  const repo = tmpRepo();
  const outside = path.join(os.tmpdir(), 'jobs-outside.sh');
  fs.writeFileSync(outside, '#!/bin/sh\n', { mode: 0o755 });
  assert.throws(() => validateJob(repo, { script: '../jobs-outside.sh' }, io), /\.\./);
  assert.throws(() => validateJob(repo, { script: outside }, io), /relative/);
  assert.throws(() => validateJob(repo, { script: '/bin/sh' }, io), /relative/);
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh; rm -rf /' }, io), /characters/);
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh && id' }, io), /characters/);
  assert.throws(() => validateJob(repo, { script: '$(id)' }, io), /characters/);
  assert.throws(() => validateJob(repo, { script: 'bin/noexec.sh' }, io), /not an executable/);
  assert.throws(() => validateJob(repo, { script: 'bin/missing.sh' }, io), /not an executable|ENOENT/);
  assert.throws(() => validateJob(repo, {}, io), /required/);
  assert.throws(() => validateJob('relative/repo', { script: 'bin/ok.sh' }, io), /absolute/);
});

test('allow-list: a symlink that points outside repo_path is rejected', () => {
  const repo = tmpRepo();
  const outside = path.join(os.tmpdir(), `jobs-outside-${process.pid}.sh`);
  fs.writeFileSync(outside, '#!/bin/sh\n', { mode: 0o755 });
  fs.symlinkSync(outside, path.join(repo, 'bin', 'link.sh'));
  assert.throws(() => validateJob(repo, { script: 'bin/link.sh' }, io), /outside repo_path/);
});

test('allow-list: args are a token list, never a shell string', () => {
  const repo = tmpRepo();
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh', args: '--x "a b"' }, io), /characters/);
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh', args: '$(id)' }, io), /characters/);
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh', args: 'a|b' }, io), /characters/);
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh', args: '1 2 3 4 5 6 7 8 9' }, io), /more than 8/);
  assert.deepEqual(splitArgs('  --a  --b=c '), ['--a', '--b=c']);
  assert.deepEqual(splitArgs(['--a']), ['--a']);
  assert.deepEqual(splitArgs(undefined), []);
});

test('allow-list: resultFile must stay inside repo_path', () => {
  const repo = tmpRepo();
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh', resultFile: '../x.json' }, io), /resultFile/);
  assert.throws(() => validateJob(repo, { script: 'bin/ok.sh', resultFile: '/tmp/x.json' }, io), /resultFile/);
  const job = validateJob(repo, { script: 'bin/ok.sh', resultFile: 'data/last-run.json' }, io);
  assert.equal(job.resultFile, path.join(fs.realpathSync(repo), 'data', 'last-run.json'));
});

test('redact: masks tokens, key=value secrets, long opaque and hex strings', () => {
  assert.equal(redact('bot 1234567890:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef012345 x'), 'bot [redacted] x');
  assert.equal(redact('Authorization: Bearer abc'), 'Authorization: [redacted] abc'); // leftmost keyword wins
  assert.equal(redact('Bearer abc'), 'Bearer [redacted]');
  assert.equal(redact('api_key=shortkey'), 'api_key=[redacted]');
  assert.match(redact(`k ${'a'.repeat(44)} end`), /k \[redacted\] end/);
  assert.match(redact(`h ${'f'.repeat(32)} end`), /h \[redacted\] end/);
  assert.equal(redact('laptop check 1/3: online'), 'laptop check 1/3: online');
});

test('mapExit: exit 0 → done, non-zero → failed, 124/137/timedOut → failed "timed out", file outcome wins', () => {
  const url = '/api/p/jobs/log/r1';
  assert.equal(mapExit({ code: 0 }, null, [], url).status, 'done');
  assert.deepEqual(mapExit({ code: 0 }, null, [], url).result.links, [{ label: 'log', url }]);
  const f = mapExit({ code: 1 }, null, ['last line'], url);
  assert.equal(f.status, 'failed');
  assert.equal(f.result.summary, 'exit 1');
  assert.equal(f.error, 'last line');
  assert.match(mapExit({ code: 124 }, null, [], url).result.summary, /timed out/);
  assert.match(mapExit({ code: 137 }, null, [], url).result.summary, /timed out/);
  const t = mapExit({ code: null, signal: 'SIGTERM', timedOut: true, timeoutMs: 600000 }, null, [], url);
  assert.equal(t.status, 'failed');
  assert.match(t.result.summary, /timed out after 10 min/);
  const b = mapExit({ code: 0 }, { outcome: 'blocked', summary: 'laptop offline, run skipped' }, ['x'], url);
  assert.equal(b.status, 'blocked');
  assert.equal(b.result.outcome, 'blocked');
  const d = mapExit({ code: 0 }, { outcome: 'done', summary: 'run 12 done', counts: { selected: 3 } }, [], url);
  assert.equal(d.status, 'done');
  assert.deepEqual(d.result.counts, { selected: 3 });
  assert.equal(d.error, undefined);
  const fb = mapExit({ code: 1 }, { outcome: 'failed', summary: 'pipeline crashed' }, ['tail'], url);
  assert.equal(fb.status, 'failed');
  assert.equal(fb.result.summary, 'pipeline crashed');
});

test('parseResultFile: accepts the envelope only', () => {
  assert.equal(parseResultFile('not json'), null);
  assert.equal(parseResultFile('{"outcome":"maybe","summary":"x"}'), null);
  assert.equal(parseResultFile('{"outcome":"done"}'), null);
  assert.deepEqual(parseResultFile('{"outcome":"done","summary":"ok","runId":7,"links":[{"label":"evil","url":"x"}],"logPath":"/srv/app/data/logs/daily-20261017.log"}'), { outcome: 'done', summary: 'ok', runId: 7 });
  // strings inside the file are redacted before they reach the DB
  const r = parseResultFile('{"outcome":"failed","summary":"token=abcdefghij1234567890abcdefghij1234567890 died","extra":{"note":"api_key=zzz"}}');
  assert.equal(r.summary, 'token=[redacted] died');
  assert.equal(r.extra.note, 'api_key=[redacted]');
});

test('cron: previousDue for "0 3 * * *" UTC', () => {
  const now = new Date('2026-10-17T04:30:12Z');
  assert.equal(previousDue('0 3 * * *', 'UTC', now).toISOString(), '2026-10-17T03:00:00.000Z');
  assert.equal(previousDue('0 3 * * *', 'UTC', new Date('2026-10-17T02:59:00Z')).toISOString(), '2026-10-16T03:00:00.000Z');
  assert.equal(previousDue('0 3 * * *', 'UTC', new Date('2026-10-17T03:00:30Z')).toISOString(), '2026-10-17T03:00:00.000Z');
  // 08:30 Asia/Kolkata = 03:00 UTC
  assert.equal(previousDue('30 8 * * *', 'Asia/Kolkata', now).toISOString(), '2026-10-17T03:00:00.000Z');
  // weekday-only: 2026-10-17 is a Saturday → last weekday due was Friday 16th (25.5 h back: outside the 24 h window, inside 72 h)
  assert.equal(previousDue('0 3 * * 1-5', 'UTC', now), null);
  assert.equal(previousDue('0 3 * * 1-5', 'UTC', now, 72 * 3600 * 1000).toISOString(), '2026-10-16T03:00:00.000Z');
  // window too small → null
  assert.equal(previousDue('0 3 * * *', 'UTC', now, 60 * 60 * 1000), null);
  assert.throws(() => parseCron('* * *'), /5 fields/);
  assert.throws(() => parseCron('61 * * * *'), /range/);
});

test('catch-up decision fires only for a missed due minute after last_run_at and created_at', () => {
  const now = new Date('2026-10-17T04:30:00Z');
  const base = { cron: '0 3 * * *', timezone: 'UTC', enabled: 1, config: { catchUp: true }, created_at: '2026-10-10 12:00:00' };
  assert.equal(shouldCatchUp({ ...base, last_run_at: '2026-10-16 03:00:05' }, now).fire, true);
  assert.equal(shouldCatchUp({ ...base, last_run_at: null }, now).fire, true);
  assert.equal(shouldCatchUp({ ...base, last_run_at: '2026-10-17 03:00:02' }, now).fire, false);
  assert.equal(shouldCatchUp({ ...base, last_run_at: '2026-10-17 04:10:00' }, now).fire, false);
  // row created after the due minute was never "missed"
  assert.equal(shouldCatchUp({ ...base, last_run_at: null, created_at: '2026-10-17 04:00:00' }, now).fire, false);
  assert.equal(shouldCatchUp({ ...base, last_run_at: null, config: { catchUp: false } }, now).fire, false);
  assert.equal(shouldCatchUp({ ...base, last_run_at: null, enabled: 0 }, now).fire, false);
  // due more than 24 h ago → outside window
  assert.equal(shouldCatchUp({ ...base, last_run_at: null }, new Date('2026-10-18T03:30:00Z'), 60 * 1000).fire, false);
});

test('randomId: nanoid alphabet, 12 chars', () => {
  const id = randomId();
  assert.match(id, /^[A-Za-z0-9_-]{12}$/);
  assert.notEqual(id, randomId());
});
