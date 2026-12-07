// Direct access to the engine's own sqlite db (same file, WAL, short busy timeout).
// The engine's built-in sqlite inside the engine binary, node:sqlite under `node --test`.
// Connections are short-lived. The file location comes from the engine's env (lib/engine-paths.mjs).
import { engineDbPath } from './engine-paths.mjs';

/** Resolved on each call so the engine env is read when it is used, not at import. */
export const dbPath = () => engineDbPath();

export async function openDb(file = dbPath()) {
  try {
    const { Database } = await import('bun:sqlite');
    const db = new Database(file);
    db.exec('PRAGMA busy_timeout = 3000');
    return {
      run: (sql, ...a) => db.query(sql).run(...a),
      get: (sql, ...a) => db.query(sql).get(...a),
      all: (sql, ...a) => db.query(sql).all(...a),
      exec: (sql) => db.exec(sql),
      close: () => db.close(),
    };
  } catch {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 3000');
    return {
      run: (sql, ...a) => db.prepare(sql).run(...a),
      get: (sql, ...a) => db.prepare(sql).get(...a),
      all: (sql, ...a) => db.prepare(sql).all(...a),
      exec: (sql) => db.exec(sql),
      close: () => db.close(),
    };
  }
}

/** Columns the plugin relies on; checked once at boot (see `checkSchema`). */
export const RUNS_COLUMNS = ['id', 'workflow_kind', 'trigger', 'schedule_id', 'status', 'result_json', 'error', 'started_at', 'ended_at'];
export const SCHEDULE_COLUMNS = ['id', 'kind', 'repo_path', 'name', 'cron', 'timezone', 'enabled', 'timeout_ms', 'last_run_at', 'config_json', 'created_at'];

/** Returns a list of missing columns (empty = schema matches what we write). */
export async function checkSchema(file = dbPath()) {
  const db = await openDb(file);
  try {
    const missing = [];
    for (const [table, cols] of [['runs', RUNS_COLUMNS], ['schedules', SCHEDULE_COLUMNS]]) {
      const have = new Set(db.all(`PRAGMA table_info(${table})`).map((r) => r.name));
      for (const c of cols) if (!have.has(c)) missing.push(`${table}.${c}`);
    }
    return missing;
  } finally {
    db.close();
  }
}

/** The `runs` row the host UI reads (Schedules "Run history", Runs page). */
export function makeRunsRepo(file = dbPath()) {
  return {
    async insert({ id, workflowKind, trigger, scheduleId }) {
      const db = await openDb(file);
      try {
        db.run(
          `INSERT INTO runs (id, workflow_kind, trigger, schedule_id, status) VALUES (?, ?, ?, ?, 'running')`,
          id, workflowKind, trigger, scheduleId ?? null,
        );
        return db.get(`SELECT id, status, started_at FROM runs WHERE id = ?`, id);
      } finally {
        db.close();
      }
    },
    async finish(id, { status, result, error }) {
      const db = await openDb(file);
      try {
        db.run(
          `UPDATE runs SET status = ?, result_json = ?, error = ?, ended_at = datetime('now') WHERE id = ?`,
          status, result === undefined ? null : JSON.stringify(result), error ?? null, id,
        );
      } finally {
        db.close();
      }
    },
    async get(id) {
      const db = await openDb(file);
      try {
        return db.get(`SELECT * FROM runs WHERE id = ?`, id);
      } finally {
        db.close();
      }
    },
    /** Enabled schedule rows of one kind, with created_at (core's repo omits it). */
    async listSchedules(kind) {
      const db = await openDb(file);
      try {
        return db
          .all(`SELECT ${SCHEDULE_COLUMNS.join(', ')} FROM schedules WHERE kind = ?`, kind)
          .map((r) => ({ ...r, config: safeJson(r.config_json) }));
      } finally {
        db.close();
      }
    },
    async getSchedule(id) {
      const db = await openDb(file);
      try {
        const r = db.get(`SELECT ${SCHEDULE_COLUMNS.join(', ')} FROM schedules WHERE id = ?`, id);
        return r ? { ...r, config: safeJson(r.config_json) } : undefined;
      } finally {
        db.close();
      }
    },
    async touchLastRun(id) {
      const db = await openDb(file);
      try {
        db.run(`UPDATE schedules SET last_run_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, id);
      } finally {
        db.close();
      }
    },
  };
}

function safeJson(s) {
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
}

/** Minimal schema for unit tests (the columns of the engine's `runs` and `schedules` tables that this plugin uses). */
export const TEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, workflow_kind TEXT NOT NULL, trigger TEXT NOT NULL, schedule_id TEXT,
  task_id TEXT, chat_id TEXT, loop_run_id TEXT, status TEXT NOT NULL DEFAULT 'running',
  result_json TEXT, error TEXT, started_at TEXT NOT NULL DEFAULT (datetime('now')), ended_at TEXT
);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, repo_path TEXT NOT NULL, name TEXT, cron TEXT NOT NULL,
  timezone TEXT, enabled INTEGER NOT NULL DEFAULT 1, model TEXT, timeout_ms INTEGER, last_run_at TEXT,
  config_json TEXT, prompt TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);`;
