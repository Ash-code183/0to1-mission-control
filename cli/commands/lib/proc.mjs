// Background processes: pid files in <home>/run, logs in <home>/logs.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ensureDir, readJson, writeJson } from '../../lib/fsutil.mjs';

export const ENGINE_ID = 'engine';
export const pidFile = (p, id) => path.join(p.run, `${id}.pid`);
export const logFile = (p, id) => path.join(p.logs, `${id}.log`);

export function readPid(p, id) {
  const info = readJsonSafe(pidFile(p, id));
  return info && Number.isInteger(info.pid) ? info : null;
}

function readJsonSafe(f) {
  try { return readJson(f, null); } catch { return null; }
}

/** True when the recorded process is still ours (pid alive and, on Linux, the same program). */
export function isAlive(info) {
  if (!info?.pid) return false;
  try { process.kill(info.pid, 0); } catch (err) { if (err.code !== 'EPERM') return false; }
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${info.pid}/stat`, 'utf8');
      if (/\) Z /.test(stat)) return false; // zombie
      if (info.match) {
        const cmdline = fs.readFileSync(`/proc/${info.pid}/cmdline`, 'utf8');
        if (!cmdline.includes(info.match)) return false; // pid was reused by another program
      }
    } catch { return false; }
  }
  return true;
}

/** → pid info when running, else null (and removes a stale pid file). */
export function running(p, id) {
  const info = readPid(p, id);
  if (!info) return null;
  if (isAlive(info)) return info;
  fs.rmSync(pidFile(p, id), { force: true });
  return null;
}

/** Start a detached process with output appended to its log file. → child */
export function startBackground(p, id, cmd, args, { env, cwd } = {}) {
  ensureDir(p.run);
  ensureDir(p.logs);
  const out = fs.openSync(logFile(p, id), 'a', 0o600);
  const child = spawn(cmd, args, { env, cwd, detached: true, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  if (!child.pid) return child; // spawn error arrives as an 'error' event
  writeJson(pidFile(p, id), { pid: child.pid, started: new Date().toISOString(), match: path.basename(cmd), cmd: [cmd, ...args].join(' ') }, 0o600);
  child.unref();
  return child;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Stop one process: TERM, wait, then KILL. Only that pid is signalled, so agent terminals keep running. */
export async function stopProc(p, id, { timeoutMs = 10000 } = {}) {
  const info = running(p, id);
  if (!info) return { wasRunning: false };
  try { process.kill(info.pid, 'SIGTERM'); } catch { /* gone */ }
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && isAlive(info)) await sleep(150);
  let killed = false;
  if (isAlive(info)) {
    try { process.kill(info.pid, 'SIGKILL'); killed = true; } catch { /* gone */ }
    await sleep(200);
  }
  fs.rmSync(pidFile(p, id), { force: true });
  return { wasRunning: true, pid: info.pid, killed };
}

/** Module services of the enabled modules: [{id, module, name, cmd, args, cwd, envScopes}] */
export function serviceDefs(mods, which = () => null) {
  const out = [];
  for (const m of mods) for (const s of m.services ?? []) {
    if (!s?.name || !Array.isArray(s.exec) || !s.exec.length) continue;
    const cwd = path.resolve(m.dir, s.cwd || '.');
    let cmd = s.exec[0];
    if (cmd === 'node') cmd = process.execPath;
    else if (cmd.includes('/') && !path.isAbsolute(cmd)) cmd = path.resolve(cwd, cmd);
    else if (!path.isAbsolute(cmd)) cmd = which(cmd) || cmd;
    out.push({ id: `${m.id}-${s.name}`, module: m.id, name: s.name, cmd, args: s.exec.slice(1), cwd, envScopes: s.envScopes ?? [] });
  }
  return out;
}

/** Env for a module service: our home and app, our bin first on PATH, and only the secret scopes it asked for. */
export function serviceEnv(ctx, def, base = process.env) {
  return {
    ...base,
    MC_HOME: ctx.paths.root,
    MC_APP: ctx.app,
    PATH: `${ctx.paths.bin}:${base.PATH || '/usr/local/bin:/usr/bin:/bin'}`,
    ...ctx.secrets.envFor(def.envScopes),
  };
}

export function uptime(info) {
  if (!info?.started) return '';
  let s = Math.max(0, Math.floor((Date.now() - Date.parse(info.started)) / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}
