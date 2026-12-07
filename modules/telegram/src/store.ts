import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SessionStatus } from './format.js';

export interface SessionRow {
  key: string;
  kind: 'task' | 'chat' | 'agent';
  refId: string;
  project: string;
  title: string;
  status: SessionStatus;
  topicId: number | null;
  cardMsgId: number | null;
  transcriptPath: string | null;
  offset: number;
  convId: string | null;
  tmuxTarget: string | null;
  workerId: string | null;
  updatedAt: number;
}

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS sessions(key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT, text TEXT, from_user INTEGER);
      CREATE TABLE IF NOT EXISTS roles(user_id INTEGER, project TEXT, role TEXT, PRIMARY KEY(user_id, project));
      CREATE TABLE IF NOT EXISTS users(user_id INTEGER PRIMARY KEY, username TEXT);
      CREATE TABLE IF NOT EXISTS cards(card_id TEXT PRIMARY KEY, key TEXT, msg_id INTEGER, chat_id INTEGER, decided_by INTEGER, decision TEXT, conv_id TEXT, project TEXT);
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS audit(ts INTEGER, user_id INTEGER, action TEXT, detail TEXT);`);
  }

  upsertSession(s: SessionRow): void {
    this.db.prepare('INSERT INTO sessions(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data').run(s.key, JSON.stringify(s));
  }

  getSession(key: string): SessionRow | undefined {
    const r = this.db.prepare('SELECT data FROM sessions WHERE key=?').get(key) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : undefined;
  }

  listSessions(): SessionRow[] {
    return (this.db.prepare('SELECT data FROM sessions').all() as { data: string }[]).map(r => JSON.parse(r.data));
  }

  enqueue(key: string, text: string, fromUser: number): number {
    return Number(this.db.prepare('INSERT INTO queue(key,text,from_user) VALUES(?,?,?)').run(key, text, fromUser).lastInsertRowid);
  }

  /** Re-insert at the front of the queue (ids below any existing row) so order is preserved after a failed delivery. */
  requeueFront(key: string, text: string, fromUser: number): void {
    const min = (this.db.prepare('SELECT min(id) m FROM queue').get() as { m: number | null }).m ?? 1;
    this.db.prepare('INSERT INTO queue(id,key,text,from_user) VALUES(?,?,?,?)').run(min - 1, key, text, fromUser);
  }

  queueLength(key: string): number {
    return (this.db.prepare('SELECT count(*) n FROM queue WHERE key=?').get(key) as { n: number }).n;
  }

  dequeueAll(key: string): { id: number; text: string; fromUser: number }[] {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db.prepare('SELECT id,text,from_user fromUser FROM queue WHERE key=? ORDER BY id').all(key) as { id: number; text: string; fromUser: number }[];
      this.db.prepare('DELETE FROM queue WHERE key=?').run(key);
      this.db.exec('COMMIT');
      return rows;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  setRole(userId: number, project: string, role: 'owner' | 'operator' | 'viewer'): void {
    this.db.prepare('INSERT INTO roles VALUES(?,?,?) ON CONFLICT(user_id,project) DO UPDATE SET role=excluded.role').run(userId, project, role);
  }

  removeRole(userId: number, project: string): void {
    this.db.prepare('DELETE FROM roles WHERE user_id=? AND project=?').run(userId, project);
  }

  rolesOf(userId: number): { project: string; role: string }[] {
    return this.db.prepare('SELECT project, role FROM roles WHERE user_id=? ORDER BY project').all(userId) as { project: string; role: string }[];
  }

  setUsername(userId: number, username: string | null): void {
    this.db.prepare('INSERT INTO users VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET username=excluded.username').run(userId, username);
  }

  users(): { userId: number; username: string | null }[] {
    return this.db.prepare('SELECT user_id userId, username FROM users').all() as { userId: number; username: string | null }[];
  }

  recordCard(cardId: string, key: string, msgId: number, chatId: number, convId: string | null = null, project: string | null = null): void {
    this.db.prepare('INSERT OR IGNORE INTO cards(card_id,key,msg_id,chat_id,conv_id,project) VALUES(?,?,?,?,?,?)').run(cardId, key, msgId, chatId, convId, project);
  }

  claimCard(cardId: string, userId: number, decision: string): boolean {
    return this.db.prepare('UPDATE cards SET decided_by=?, decision=? WHERE card_id=? AND decided_by IS NULL').run(userId, decision, cardId).changes === 1;
  }

  unclaimCard(cardId: string): void {
    this.db.prepare('UPDATE cards SET decided_by=NULL, decision=NULL WHERE card_id=?').run(cardId);
  }

  getCard(cardId: string): {
    cardId: string; key: string; msgId: number; chatId: number;
    decidedBy: number | null; decision: string | null; convId: string | null; project: string | null;
  } | undefined {
    return this.db.prepare('SELECT card_id cardId, key, msg_id msgId, chat_id chatId, decided_by decidedBy, decision, conv_id convId, project FROM cards WHERE card_id=?').get(cardId) as {
      cardId: string; key: string; msgId: number; chatId: number;
      decidedBy: number | null; decision: string | null; convId: string | null; project: string | null;
    } | undefined;
  }

  getKv(k: string): string | undefined {
    return (this.db.prepare('SELECT v FROM kv WHERE k=?').get(k) as { v: string } | undefined)?.v;
  }

  setKv(k: string, v: string): void {
    this.db.prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, v);
  }

  delKv(k: string): void {
    this.db.prepare('DELETE FROM kv WHERE k=?').run(k);
  }

  /** All kv entries whose key starts with `prefix` (literal match, ordered by key). */
  kvPrefix(prefix: string): [string, string][] {
    const rows = this.db.prepare('SELECT k, v FROM kv WHERE substr(k, 1, ?) = ? ORDER BY k').all(prefix.length, prefix) as { k: string; v: string }[];
    return rows.map(r => [r.k, r.v]);
  }

  /** Session keys that have queued input. */
  queuedKeys(): string[] {
    return (this.db.prepare('SELECT DISTINCT key FROM queue ORDER BY key').all() as { key: string }[]).map(r => r.key);
  }

  close(): void { this.db.close(); }

  audit(userId: number, action: string, detail: string): void {
    this.db.prepare('INSERT INTO audit VALUES(?,?,?,?)').run(Date.now(), userId, action, detail);
  }
}
