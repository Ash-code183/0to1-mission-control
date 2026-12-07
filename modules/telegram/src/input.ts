import type { Store, SessionRow } from './store.js';
import type { EngineClient } from './engine/client.js';
import type { Tmux } from './engine/tmux.js';
import { TMUX_PREFIX } from './engine/names.js';
import { can } from './authz.js';
import { escapeHtml, redact } from './format.js';

export interface ConvSender { sendTurn(convId: string, text: string): boolean }

export interface InputDeps {
  store: Store;
  ownerId: number;
  om: Pick<EngineClient, 'sendTaskMessage'>;
  tmux: Pick<Tmux, 'paste' | 'interrupt'>;
  conv: ConvSender;
  busy: (key: string) => boolean;
  onError?: (key: string, err: unknown) => void;
  /** Short notice to a user (their DM). Must not throw. */
  notify?: (userId: number, html: string) => Promise<void>;
}

export class InputRouter {
  constructor(private d: InputDeps) {}

  private async deliver(s: SessionRow, text: string): Promise<void> {
    if (s.kind === 'task') {
      if (!s.workerId) throw new Error('task session has no workerId');
      await this.d.om.sendTaskMessage(s.refId, s.workerId, text);
    } else if (s.kind === 'chat') {
      if (!s.tmuxTarget) throw new Error('chat session has no tmuxTarget');
      await this.d.tmux.paste(s.tmuxTarget, text);
    } else {
      if (!s.convId || !this.d.conv.sendTurn(s.convId, text)) throw new Error('agent turn not accepted');
    }
  }

  private locks = new Map<string, Promise<unknown>>();

  /** Serialize all work for a key; the chain never stalls on a throw. */
  private locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.locks.set(key, tail);
    void tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key); });
    return run;
  }

  /** Drain the whole queue and deliver once; on failure restore it at the front in order. Returns count delivered. */
  private async flush(s: SessionRow): Promise<{ n: number; ok: boolean }> {
    const rows = this.d.store.dequeueAll(s.key);
    if (!rows.length) return { n: 0, ok: true };
    try {
      await this.deliver(s, rows.map(r => r.text).join('\n\n'));
      if (this.d.store.getKv(`qfail:${s.key}`)) this.d.store.setKv(`qfail:${s.key}`, '');
      return { n: rows.length, ok: true };
    } catch (err) {
      for (const r of [...rows].reverse()) this.d.store.requeueFront(s.key, r.text, r.fromUser);
      this.d.onError?.(s.key, err);
      // Tell the senders once per failure streak; retryPending() keeps trying on every sync.
      if (!this.d.store.getKv(`qfail:${s.key}`)) {
        this.d.store.setKv(`qfail:${s.key}`, '1');
        await this.tell(rows, `⚠️ Couldn't deliver your message to <b>${escapeHtml(redact(s.title))}</b> yet — I'll keep retrying.`);
      }
      return { n: 0, ok: false };
    }
  }

  private async tell(rows: { fromUser: number }[], html: string) {
    for (const uid of new Set(rows.map(r => r.fromUser))) {
      try { await this.d.notify?.(uid, html); } catch (e) { this.d.onError?.(`notify ${uid}`, e); }
    }
  }

  /**
   * Called on every sync: retries queued input for idle sessions; drops (and tells the senders) input
   * for sessions that are gone (no row, or done).
   */
  async retryPending(): Promise<void> {
    for (const key of this.d.store.queuedKeys()) {
      await this.locked(key, async () => {
        const s = this.d.store.getSession(key);
        if (!s || s.status === 'done') {
          const rows = this.d.store.dequeueAll(key);
          this.d.store.setKv(`qfail:${key}`, '');
          if (rows.length) await this.tell(rows, `🗑 Dropped ${rows.length} queued message(s): <b>${escapeHtml(redact(s?.title ?? key))}</b> has ended.`);
          return;
        }
        if (this.d.busy(key)) return;
        await this.flush(s);
      }).catch(e => this.d.onError?.(key, e));
    }
  }

  submit(userId: number, key: string, text: string): Promise<'sent' | 'queued' | 'denied'> {
    return this.locked(key, async () => {
      const s = this.d.store.getSession(key);
      if (!s || !can(this.d.store, this.d.ownerId, userId, 'write', s.project)) return 'denied' as const;
      this.d.store.audit(userId, 'input', key);
      this.d.store.enqueue(key, text, userId);
      if (this.d.busy(key)) return 'queued' as const;
      return (await this.flush(s)).ok ? ('sent' as const) : ('queued' as const);
    });
  }

  onTurnEnd(key: string): Promise<number> {
    return this.locked(key, async () => {
      const s = this.d.store.getSession(key);
      if (!s) return 0;
      return (await this.flush(s)).n;
    });
  }

  async interrupt(userId: number, key: string): Promise<boolean> {
    const s = this.d.store.getSession(key);
    if (!s || !can(this.d.store, this.d.ownerId, userId, 'write', s.project)) return false;
    const target = s.kind === 'agent' ? (s.convId ? `${TMUX_PREFIX}-orch-${s.convId}:0` : null) : s.tmuxTarget;
    if (!target) return false;
    try {
      await this.d.tmux.interrupt(target);
      return true;
    } catch (err) {
      this.d.onError?.(key, err);
      return false;
    }
  }
}
