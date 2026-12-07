// Chat rename: writes the label on the engine's own chat row (same sqlite file, short busy timeout).
// The engine has no rename endpoint, so this plugin provides one.
import { engineDbPath } from './engine-paths.mjs';

const MAX_LEN = 80;
export const CHAT_ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

export function cleanLabel(raw) {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > MAX_LEN ? s.slice(0, MAX_LEN) : s;
}

/** sqlite from the engine's runtime when available, else Node's (used by the tests). */
export async function openDb(file = engineDbPath()) {
  try {
    const { Database } = await import('bun:sqlite');
    const db = new Database(file);
    db.exec('PRAGMA busy_timeout = 3000');
    return { run: (sql, ...a) => db.query(sql).run(...a), get: (sql, ...a) => db.query(sql).get(...a), exec: (sql) => db.exec(sql), close: () => db.close() };
  } catch {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 3000');
    return { run: (sql, ...a) => db.prepare(sql).run(...a), get: (sql, ...a) => db.prepare(sql).get(...a), exec: (sql) => db.exec(sql), close: () => db.close() };
  }
}

/** → { status, body } for the HTTP handler. Only standalone chats (no task) can be renamed. */
export async function renameChat(id, rawLabel, { dbFile } = {}) {
  if (!CHAT_ID_RE.test(String(id ?? ''))) return { status: 400, body: { error: 'bad chat id' } };
  const label = cleanLabel(rawLabel);
  if (!label) return { status: 400, body: { error: 'label must be a non-empty string' } };
  let db;
  try {
    db = await openDb(dbFile ?? engineDbPath());
    const row = db.get('SELECT id, task_id FROM workers WHERE id = ?', id);
    if (!row) return { status: 404, body: { error: 'chat not found' } };
    if (row.task_id) return { status: 400, body: { error: 'not a standalone chat' } };
    db.run('UPDATE workers SET label = ? WHERE id = ?', label, id);
    return { status: 200, body: { id, label } };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}
