// Where everything lives. One home folder per install (default ~/.0to1), overridable with MC_HOME.
// Nothing outside this folder is written without the user's consent, except ~/.claude/* links that
// `0to1 setup` asks about first.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo / install root (the folder that holds cli/, modules/, engine/). */
export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** All per-install paths. Call again after changing process.env.MC_HOME (tests do). */
export function paths(home = process.env.MC_HOME || '~/.0to1') {
  const root = path.resolve(expandHome(home));
  return {
    root,
    config: path.join(root, 'config.json'),
    secretsDir: path.join(root, 'secrets'),          // core.env models.env tools.env (0600), registry.tsv
    engineHome: path.join(root, 'engine'),            // the engine's state root (data/, runtime/, run/tmux.sock, logs)
    engineManifest: path.join(root, 'engine', 'octomux.yml'), // engine plugin manifest — engine-internal file name
    engineTmuxSocket: path.join(root, 'engine', 'run', 'tmux.sock'), // agents' tmux server (0to1 attach)
    bin: path.join(root, 'bin'),                      // engine binary + model shims, first on agents' PATH
    handoffs: path.join(root, 'handoffs'),            // handoff notes for the human (text only)
    memory: path.join(root, 'memory'),                // chat memory: shared/, chats/, private/ lives elsewhere
    private: path.join(root, 'private'),              // private-mode config dir (isolated Claude config)
    backups: path.join(root, 'backups'),
    logs: path.join(root, 'logs'),
    run: path.join(root, 'run'),                      // pid files, sockets
    state: path.join(root, 'state'),                  // small JSON state files (alerts sent, gardener runs)
  };
}

/** Engine binary name inside paths().bin */
export const ENGINE_BIN = 'mc-engine';
