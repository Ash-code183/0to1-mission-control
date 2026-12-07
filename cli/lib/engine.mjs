// How we run the dashboard engine. The engine is a compiled binary (built from upstream + our
// patches, see engine/). We give it its own home inside ours so it never touches another install.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths, ENGINE_BIN, APP_DIR } from './paths.mjs';
import { loadConfig } from './config.mjs';
import { envFor } from './secrets.mjs';

export function engineBinary(p = paths()) {
  const own = path.join(p.bin, ENGINE_BIN);
  if (fs.existsSync(own)) return own;
  if (process.env.MC_ENGINE_BIN && fs.existsSync(process.env.MC_ENGINE_BIN)) return process.env.MC_ENGINE_BIN;
  return null;
}

/** Env for the engine process and for every agent it starts. */
export function engineEnv(p = paths(), cfg = loadConfig(p), base = process.env) {
  const env = { ...base, ...envFor(['core'], p) };
  env.MC_HOME = p.root;
  env.MC_APP = APP_DIR;                      // install root: plugins, shims and hooks find modules/ here
  // The engine's state root (DB at <root>/data/tasks.db, plugin manifest <root>/octomux.yml, // engine-internal
  // runtime <root>/runtime/<ver>, private tmux socket <root>/run/tmux.sock). A separate root per
  // install keeps two installs on one machine fully apart, tmux included.
  env.OCTOMUX_DATA_DIR = p.engineHome;      // engine-internal
  env.OCTOMUX_PORT = String(cfg.server.port); // engine-internal
  env.OCTOMUX_BIND = cfg.server.bind;         // engine-internal
  // Engine CLI subcommands are HTTP clients that default to port 7777; point them at our server.
  env.OCTOMUX_URL = engineUrl(cfg);           // engine-internal
  // Never let the engine write into the user's ~/.claude/skills, ~/.claude/workflows or ~/.local/bin
  // (it would overwrite same-named skills). Agents get the bundled skills via the runtime plugin dir.
  env.MC_ENGINE_SKIP_HOME_INSTALL = '1';
  env.PATH = `${p.bin}:${base.PATH || '/usr/local/bin:/usr/bin:/bin'}`; // our shims first
  return env;
}

/**
 * The engine's private tmux socket — same rule as the engine: <root>/run/tmux.sock, or a short
 * tmpdir path keyed by a hash of the root when that path is too long for a Unix socket.
 */
export function engineTmuxSocket(p = paths(), tmpdir = os.tmpdir()) {
  const preferred = path.join(p.engineHome, 'run', 'tmux.sock');
  if (preferred.length <= 100) return preferred;
  const hash = crypto.createHash('sha1').update(p.engineHome).digest('hex').slice(0, 8);
  return path.join(tmpdir, `octomux-${hash}`, 'tmux.sock'); // engine-internal folder name
}

export function engineUrl(cfg = loadConfig()) {
  const host = cfg.server.bind === '0.0.0.0' ? '127.0.0.1' : cfg.server.bind;
  return `http://${host}:${cfg.server.port}`;
}

/** Run an engine CLI command synchronously, inheriting stdio. Returns exit code. */
export function runEngine(args, { p = paths(), stdio = 'inherit' } = {}) {
  const bin = engineBinary(p);
  if (!bin) throw new Error('engine binary not installed. Run: 0to1 setup');
  const r = spawnSync(bin, args, { stdio, env: engineEnv(p) });
  if (r.error) throw r.error;
  return r;
}

export function spawnEngine(args, opts = {}) {
  const p = opts.p ?? paths();
  const bin = engineBinary(p);
  if (!bin) throw new Error('engine binary not installed. Run: 0to1 setup');
  return spawn(bin, args, { env: engineEnv(p), ...opts });
}

/** GET a JSON endpoint on the local engine. */
export async function engineGet(route, { cfg = loadConfig(), timeoutMs = 5000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(engineUrl(cfg) + route, { signal: ctl.signal });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  } finally {
    clearTimeout(t);
  }
}
