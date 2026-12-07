// jobs plugin — the `run(ctx)` implementation: allow-list → runs row →
// spawn (argv, no shell, minimal env, own process group) → timeout kill →
// result mapping → finish row + records upsert. One job per schedule at a time.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { validateJob, parseResultFile, mapExit, redact, randomId } from './job.mjs';

export const KIND = 'jobs:command';
export const DEFAULT_TIMEOUT_MS = 300_000; // host default when timeout_ms is null
export const KILL_GRACE_MS = 60_000;
export const TAIL_LINES = 40;
export const ERROR_LINES = 5;

function isExecutable(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function realpath(p) {
  return fs.realpathSync(p);
}

function lastLines(text, n) {
  const lines = text.split('\n').filter((l) => l.length);
  return lines.slice(-n).map((l) => redact(l).slice(0, 300));
}

/**
 * @param deps { runs (makeRunsRepo), records?: { put(name, payload) }, logger, spawn?,
 *               killGraceMs?, logUrl?: (runId) => string, env?: minimal env, now?: () => Date }
 */
export function createJobRunner(deps) {
  const spawnFn = deps.spawn ?? nodeSpawn;
  const killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
  const logger = deps.logger ?? { info() {}, warn() {}, error() {} };
  const logUrl = deps.logUrl ?? ((runId) => `/api/p/jobs/log/${runId}`);
  /** scheduleId → runId, the in-process overlap guard (G10). */
  const running = new Map();

  async function record(payload) {
    if (!deps.records) return;
    try {
      await deps.records.put('job-runs', payload);
    } catch (err) {
      logger.warn({ err: String(err), runId: payload.runId }, 'jobs: records.put failed');
    }
  }

  function minimalEnv(extra) {
    const src = deps.env ?? process.env;
    const env = {};
    for (const k of ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ']) if (src[k]) env[k] = src[k];
    return { ...env, ...extra };
  }

  /**
   * Starts a job. Resolves as soon as the `runs` row exists (the host awaits
   * `run()`; a 3-hour job must not stall the poller or the Run-now request).
   * Returns `{ runId, status, done }` — `done` settles when the child exits.
   */
  async function start(ctx) {
    const scheduleId = ctx.scheduleId ?? null;
    const trigger = ctx.trigger ?? 'cron';
    const timeoutMs = ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const runId = randomId(12);
    const startedAt = new Date();

    // G10: overlap → blocked row, no spawn.
    if (scheduleId && running.has(scheduleId)) {
      const other = running.get(scheduleId);
      await deps.runs.insert({ id: runId, workflowKind: KIND, trigger, scheduleId });
      const result = { outcome: 'blocked', summary: `already running (run ${other})`, links: [] };
      await deps.runs.finish(runId, { status: 'blocked', result, error: `run ${other} still running` });
      await record({ runId, scheduleId, status: 'blocked', exitCode: null, startedAt: startedAt.toISOString(), endedAt: new Date().toISOString(), logPath: null, logTail: `blocked: run ${other} already running` });
      logger.warn({ runId, scheduleId, other }, 'jobs: blocked (overlap)');
      return { runId, status: 'blocked', done: Promise.resolve('blocked') };
    }

    // Allow-list (G1 safety): failures become a `failed` row, never a thrown error.
    let job;
    try {
      job = validateJob(ctx.repoPath, ctx.config, { realpath, isExecutable });
    } catch (err) {
      await deps.runs.insert({ id: runId, workflowKind: KIND, trigger, scheduleId });
      const msg = redact(err.message);
      await deps.runs.finish(runId, { status: 'failed', result: { outcome: 'failed', summary: `refused: ${msg}`, links: [] }, error: msg });
      await record({ runId, scheduleId, status: 'failed', exitCode: null, startedAt: startedAt.toISOString(), endedAt: new Date().toISOString(), logPath: null, logTail: `refused: ${msg}` });
      logger.warn({ runId, scheduleId, err: msg }, 'jobs: refused by allow-list');
      return { runId, status: 'failed', done: Promise.resolve('failed') };
    }

    const logDir = path.join(job.repoReal, 'data', 'logs');
    fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(logDir, `jobs-${runId}.log`);
    const logFd = fs.openSync(logPath, 'a', 0o600);

    await deps.runs.insert({ id: runId, workflowKind: KIND, trigger, scheduleId });
    if (scheduleId) running.set(scheduleId, runId);
    await record({ runId, scheduleId, status: 'running', exitCode: null, startedAt: startedAt.toISOString(), endedAt: null, logPath, logTail: '', script: ctx.config?.script, args: job.args.join(' ') });
    logger.info({ runId, scheduleId, trigger, script: ctx.config?.script, args: job.args, timeoutMs }, 'jobs: started');

    const done = new Promise((resolve) => {
      let child;
      let timedOut = false;
      let timer = null;
      let killTimer = null;
      let buf = '';
      const onData = (chunk) => {
        const s = chunk.toString();
        fs.writeSync(logFd, s);
        buf = (buf + s).slice(-64 * 1024);
      };

      const finalize = async (code, signal, spawnError) => {
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        try { fs.closeSync(logFd); } catch { /* already closed */ }
        if (scheduleId && running.get(scheduleId) === runId) running.delete(scheduleId);

        if (spawnError) buf += `\nspawn error: ${spawnError.message}\n`;
        let fileResult = null;
        if (job.resultFile) {
          try {
            const st = fs.statSync(job.resultFile);
            if (st.mtimeMs >= startedAt.getTime() - 2000) fileResult = parseResultFile(fs.readFileSync(job.resultFile, 'utf8'));
          } catch { /* no result file this run */ }
        }
        const tail = lastLines(buf, ERROR_LINES);
        const mapped = mapExit({ code, signal, timedOut, timeoutMs }, fileResult, tail, logUrl(runId));
        if (spawnError && mapped.status === 'done') { mapped.status = 'failed'; mapped.result = { outcome: 'failed', summary: redact(spawnError.message), links: mapped.result.links }; }
        await deps.runs.finish(runId, mapped);
        await record({ runId, scheduleId, status: mapped.status, exitCode: code, signal: signal ?? null, timedOut, startedAt: startedAt.toISOString(), endedAt: new Date().toISOString(), logPath, logTail: lastLines(buf, TAIL_LINES).join('\n'), script: ctx.config?.script, args: job.args.join(' ') });
        logger.info({ runId, scheduleId, status: mapped.status, code, signal, timedOut }, 'jobs: finished');
        resolve(mapped.status);
      };

      try {
        child = spawnFn(job.scriptPath, job.args, {
          cwd: job.repoReal,
          env: minimalEnv({ JOB_RUN_ID: runId, JOB_SCHEDULE_ID: scheduleId ?? '', JOB_TIMEOUT_MS: String(timeoutMs), JOB_TRIGGER: trigger }),
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true, // own process group → the timeout kill reaches the whole tree
          shell: false,
        });
      } catch (err) {
        finalize(null, null, err);
        return;
      }
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.on('error', (err) => finalize(null, null, err));
      child.on('exit', (code, signal) => finalize(code, signal, null));

      const killGroup = (sig) => {
        try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
      };
      timer = setTimeout(() => {
        timedOut = true;
        fs.writeSync(logFd, `\n[jobs] timeout after ${timeoutMs} ms — SIGTERM (SIGKILL in ${killGraceMs} ms)\n`);
        killGroup('SIGTERM');
        killTimer = setTimeout(() => killGroup('SIGKILL'), killGraceMs);
      }, timeoutMs);
    });

    return { runId, status: 'running', done };
  }

  return { start, running };
}
