// Where the engine keeps its database, read from the env the engine itself runs with.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The engine's state root: its data-dir variable, else its home variable, else <MC_HOME>/engine. */
export function engineRoot(env = process.env) {
  if (env.OCTOMUX_DATA_DIR) return env.OCTOMUX_DATA_DIR; // engine-internal
  if (env.OCTOMUX_HOME) return env.OCTOMUX_HOME; // engine-internal
  if (env.MC_HOME) return path.join(env.MC_HOME, 'engine');
  return path.join(os.homedir(), '.0to1', 'engine');
}

/**
 * The engine's sqlite file. An explicit override variable wins; else `<root>/data/tasks.db`
 * (where the engine creates it); else, if only `<root>/tasks.db` exists, that one.
 */
export function engineDbPath(env = process.env, exists = fs.existsSync) {
  if (env.OCTOMUX_DB_PATH) return env.OCTOMUX_DB_PATH; // engine-internal
  const root = engineRoot(env);
  const nested = path.join(root, 'data', 'tasks.db');
  const flat = path.join(root, 'tasks.db');
  return !exists(nested) && exists(flat) ? flat : nested;
}
