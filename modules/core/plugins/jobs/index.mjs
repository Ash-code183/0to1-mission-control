// jobs — engine plugin. Manifest id: "jobs".
// Schedule kind `jobs:command`: a schedule row runs an ALLOW-LISTED executable
// inside its repo_path (argv array, no shell, minimal env, timeout → SIGTERM/SIGKILL,
// one run per schedule at a time, boot-time catch-up for a run missed while the server was down).
// Writes the engine's `runs` rows (Schedules "Run history", Runs page card) and a
// `job-runs` record store (log tail) + GET /api/p/jobs/log/:runId.
// Grants: workflows.register, records.define, records.write, ui.panel, http.route.
// Secrets: none here. The child gets a minimal env; a script that needs keys loads its own
// (for example by calling `0to1 with-tools …` inside the script).
import fs from 'node:fs';
import path from 'node:path';
import { makeRunsRepo, checkSchema } from './lib/db.mjs';
import { createJobRunner, KIND } from './lib/runner.mjs';
import { shouldCatchUp, redact } from './lib/job.mjs';

// The engine reads kind presets at its own start, BEFORE plugin apply(),
// so our registration must carry the config schema itself or the API skips config validation.
const PRESET = JSON.parse(fs.readFileSync(new URL('./kinds/command.json', import.meta.url), 'utf8'));

const CATCH_UP_DELAY_MS = 20_000; // let the server finish booting first
const CATCH_UP_WINDOW_MS = 24 * 3600 * 1000;
const RUN_ID_RE = /^[A-Za-z0-9_-]{6,40}$/;

/** Engine plugin entry. */
export async function apply(ctx) {
  const runs = makeRunsRepo();
  const runner = createJobRunner({ runs, records: ctx.records, logger: ctx.logger });

  ctx.records.define({
    name: 'job-runs',
    scope: 'durable',
    mode: 'upsert',
    key: 'runId',
  });
  ctx.ui.panel({ slot: 'run.detail', record: 'job-runs', as: 'log', value: 'logTail', title: 'Job log' });

  ctx.workflows.register({
    kind: 'command',
    displayName: PRESET.displayName,
    surfaces: ['feed'],
    execution: 'session',
    config: PRESET.config,
    trigger: { kind: 'cron' },
    async run(runCtx) {
      // Returns once the runs row exists; the job finishes in the background.
      await runner.start(runCtx);
    },
  });

  // GET /api/p/jobs/log/:runId?lines=200 — serves only files under <repo>/data/logs/, redacted.
  ctx.http.route('GET', '/log/:runId', async (req, res) => {
    const runId = String(req.params.runId ?? '');
    if (!RUN_ID_RE.test(runId)) return res.status(400).json({ error: 'bad run id' });
    const n = Math.min(Math.max(Number(req.query.lines) || 200, 1), 2000);
    const recs = await ctx.records.query('job-runs', { where: { runId }, limit: 1 });
    const rec = recs[0]?.payload;
    if (!rec) return res.status(404).json({ error: 'unknown run' });
    if (!rec.logPath) return res.status(200).json({ runId, status: rec.status, lines: [rec.logTail ?? ''] });
    const sched = rec.scheduleId ? await runs.getSchedule(rec.scheduleId) : undefined;
    const logsDir = sched ? path.join(fs.realpathSync(sched.repo_path), 'data', 'logs') : null;
    const real = (() => { try { return fs.realpathSync(rec.logPath); } catch { return null; } })();
    if (!real || !logsDir || !real.startsWith(logsDir + path.sep)) return res.status(404).json({ error: 'log not available' });
    const text = fs.readFileSync(real, 'utf8');
    const lines = text.split('\n').slice(-n).map((l) => redact(l));
    return res.status(200).json({ runId, status: rec.status, exitCode: rec.exitCode, startedAt: rec.startedAt, endedAt: rec.endedAt, logPath: real, lines });
  });

  // Boot: schema check (history feature degrades, the run itself does not) + catch-up (G9).
  const boot = setTimeout(async () => {
    try {
      const missing = await checkSchema();
      if (missing.length) ctx.logger.error({ missing }, 'jobs: tasks.db schema mismatch — runs rows may fail');
      const now = new Date();
      for (const row of await runs.listSchedules(KIND)) {
        const d = shouldCatchUp(row, now, CATCH_UP_WINDOW_MS);
        ctx.logger.info({ scheduleId: row.id, name: row.name, fire: d.fire, dueAt: d.dueAt?.toISOString() ?? null, reason: d.reason }, 'jobs: catch-up check');
        if (!d.fire) continue;
        await runs.touchLastRun(row.id);
        await runner.start({ repoPath: row.repo_path, config: row.config, scheduleId: row.id, trigger: 'cron', timeoutMs: row.timeout_ms ?? null });
      }
    } catch (err) {
      ctx.logger.error({ err: String(err) }, 'jobs: boot check failed');
    }
  }, CATCH_UP_DELAY_MS);
  boot.unref?.();
  ctx.effect(() => clearTimeout(boot));

  ctx.logger.info({ kind: KIND }, 'jobs: armed');
}
