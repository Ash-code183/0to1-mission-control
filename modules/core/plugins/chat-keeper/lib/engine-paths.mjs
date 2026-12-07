// Where the engine keeps its state, read from the env the engine itself runs with.
// Pure functions of `env` so tests can pass a fake one. No machine-specific paths.
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/** The engine's state root: its data-dir variable, else its home variable, else <MC_HOME>/engine. */
export function engineRoot(env = process.env) {
  if (env.OCTOMUX_DATA_DIR) return env.OCTOMUX_DATA_DIR; // engine-internal
  if (env.OCTOMUX_HOME) return env.OCTOMUX_HOME; // engine-internal
  if (env.MC_HOME) return path.join(env.MC_HOME, 'engine');
  return path.join(os.homedir(), '.0to1', 'engine');
}

/** Loopback URL of the engine's own HTTP API. The port comes from the engine's env, never a constant. */
export function apiBase(env = process.env) {
  const port = env.OCTOMUX_PORT || env.PORT; // engine-internal
  if (!port) return null;
  const bind = env.OCTOMUX_BIND || ''; // engine-internal
  const wildcard = ['', '0.0.0.0', '::', '[::]', 'localhost', '127.0.0.1', '::1'].includes(bind);
  const host = wildcard ? '127.0.0.1' : bind.includes(':') ? `[${bind}]` : bind;
  return `http://${host}:${port}`;
}

/**
 * The engine's private tmux socket. The engine addresses its tmux server by socket path
 * (`<root>/run/tmux.sock`, or a short hashed path under the temp dir when that is too long for a
 * Unix socket), so a revived session must be created on the same socket or the engine cannot see it.
 * MC_TMUX_SOCKET overrides. TMUX_TMPDIR is passed through to tmux untouched (see tmuxEnv).
 */
export function tmuxSocket(env = process.env, tmpdir = os.tmpdir()) {
  if (env.MC_TMUX_SOCKET) return env.MC_TMUX_SOCKET;
  const root = engineRoot(env);
  const preferred = path.join(root, 'run', 'tmux.sock');
  if (preferred.length <= 100) return preferred;
  const hash = crypto.createHash('sha1').update(root).digest('hex').slice(0, 8);
  return path.join(tmpdir, `octomux-${hash}`, 'tmux.sock'); // engine-internal folder name
}

/** tmux binary: the engine's override variable, else `tmux` from PATH. */
export function tmuxBin(env = process.env) {
  return env.OCTOMUX_TMUX_BIN || 'tmux'; // engine-internal
}

/** Env for tmux child processes: the engine's env as-is (keeps PATH with our shims and TMUX_TMPDIR). */
export function tmuxEnv(env = process.env) {
  const out = { ...env };
  delete out.TMUX; // never nest into a session the engine itself may run in
  return out;
}

/** Claude Code keeps one transcript folder per working directory. */
export function claudeProjectDir(dir, env = process.env) {
  const base = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude');
  return path.join(base, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
}
