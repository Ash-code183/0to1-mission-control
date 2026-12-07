import type { TelegramPort, Button } from './port.js';
type Pending = { chatId: number; msgId: number; html: string; buttons?: Button[][] };
const MAX_FAILURES = 3;

/**
 * Throttles card edits: at most one edit per key per `interval`, serialized per key
 * (no overlapping edits), always sending the latest content. A failed edit keeps its
 * content pending and is retried on the next interval; after MAX_FAILURES consecutive
 * failures for a key the content is dropped (reported via onError).
 */
export class CardEditor {
  private last = new Map<string, number>();          // completion time of the last edit attempt per key
  private pending = new Map<string, Pending>();
  private timers = new Map<string, NodeJS.Timeout>();
  private lastSent = new Map<string, string>();      // signature of the last successfully applied content
  private inFlight = new Map<string, Promise<void>>();
  private failures = new Map<string, number>();
  private stopped = false;

  constructor(
    private port: TelegramPort,
    /** ms between edits per key; a function is re-read on every schedule (edit budget scales with load). */
    private interval: number | (() => number),
    private now = Date.now,
    private onError: (key: string, err: unknown) => void = (key, err) =>
      console.warn(`card edit failed for ${key}: ${err instanceof Error ? err.message : String(err)}`),
  ) {}

  update(key: string, chatId: number, msgId: number, html: string, buttons?: Button[][]) {
    if (this.stopped) return;
    this.pending.set(key, { chatId, msgId, html, buttons });
    this.schedule(key);
  }

  /** Sends the pending content for `key` now, unless an edit is already in flight (then the content stays pending and is sent after it completes). */
  async flush(key: string): Promise<void> {
    if (this.inFlight.has(key)) return;
    const p = this.pending.get(key); if (!p) return;
    this.pending.delete(key);
    const sig = p.html + JSON.stringify(p.buttons ?? null);
    if (this.lastSent.get(key) === sig) return;
    const run = (async () => {
      try {
        await this.port.edit(p.chatId, p.msgId, p.html, p.buttons);
        this.lastSent.set(key, sig);
        this.failures.delete(key);
      } catch (err) {
        const n = (this.failures.get(key) ?? 0) + 1;
        this.onError(key, err);
        if (n >= MAX_FAILURES) {
          this.failures.delete(key); // give up on this content; a later update starts fresh
        } else {
          this.failures.set(key, n);
          if (!this.pending.has(key)) this.pending.set(key, p); // keep for retry unless newer content arrived
        }
      } finally {
        this.last.set(key, this.now());
        this.inFlight.delete(key);
        this.schedule(key);
      }
    })();
    this.inFlight.set(key, run);
    await run;
  }

  /** Stops scheduling: clears timers, drops pending content, and makes later update() calls no-ops. */
  stop() {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear(); this.pending.clear();
  }

  private schedule(key: string) {
    if (this.stopped || this.timers.has(key) || this.inFlight.has(key) || !this.pending.has(key)) return;
    const interval = typeof this.interval === 'function' ? this.interval() : this.interval;
    const wait = Math.max(0, (this.last.get(key) ?? -Infinity) + interval - this.now());
    if (wait === 0) { void this.flush(key); return; } // leading edge: flush takes the pending value synchronously
    const t = setTimeout(() => { this.timers.delete(key); void this.flush(key); }, wait);
    t.unref();
    this.timers.set(key, t);
  }
}
