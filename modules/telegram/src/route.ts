import { openSync, readSync, fstatSync, closeSync, statSync } from 'node:fs';
import type { Store } from './store.js';
import { escapeHtml } from './format.js';

/** A complete text line and the byte offset just after its newline. */
export type RouteLine = { text: string; end: number };

/** File access for the route.log tail (injected in tests so they never touch the real home). */
export interface RouteFs {
  /** Current size in bytes; 0 when the file does not exist. */
  size(path: string): number;
  /** Complete lines after `offset`. A file smaller than `offset` is read from 0 (rotated/truncated); a missing file counts as empty (offset 0, no lines). */
  read(path: string, offset: number): { lines: RouteLine[]; offset: number };
}

const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

export const nodeRouteFs: RouteFs = {
  size(path) {
    try { return statSync(path).size; } catch (e) { if (isEnoent(e)) return 0; throw e; }
  },
  read(path, offset) {
    let fd: number;
    try { fd = openSync(path, 'r'); } catch (e) { if (isEnoent(e)) return { lines: [], offset: 0 }; throw e; }
    try {
      const size = fstatSync(fd).size;
      const start = size < offset ? 0 : offset;
      if (size <= start) return { lines: [], offset: start };
      const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start);
      const lines: RouteLine[] = []; let pos = 0;
      for (;;) {
        const nl = buf.indexOf(0x0a, pos); if (nl === -1) break;
        lines.push({ text: buf.subarray(pos, nl).toString('utf8'), end: start + nl + 1 });
        pos = nl + 1;
      }
      return { lines, offset: start + pos };
    } finally { closeSync(fd); }
  },
};

export interface RouteEvent { cls: string; harness: string; model: string; degraded: boolean; reason: string }

/** `ISO\tclass=…\tharness=…\tmodel=…\tswitched=…\tdegraded=…\treason=…` → fields, or null when class/harness/model are missing. */
export function parseRouteLine(line: string): RouteEvent | null {
  const kv = new Map<string, string>();
  for (const f of line.split('\t').slice(1)) { const i = f.indexOf('='); if (i > 0) kv.set(f.slice(0, i), f.slice(i + 1)); }
  const cls = kv.get('class'), harness = kv.get('harness'), model = kv.get('model');
  if (!cls || !harness || !model) return null;
  return { cls, harness, model, degraded: kv.get('degraded') === '1', reason: kv.get('reason') ?? '' };
}

const RAW_MAX = 300;

/** One-line HTML note for the Control topic; unparsable lines are posted raw (trimmed, ≤ 300 chars). Everything is escaped. */
export function formatRouteLine(line: string): string {
  const e = parseRouteLine(line);
  if (!e) return escapeHtml(line.trim().slice(0, RAW_MAX));
  return `🔀 ${escapeHtml(e.cls)} → ${escapeHtml(e.harness)}/${escapeHtml(e.model)} (${escapeHtml(e.reason)})${e.degraded ? ' ⚠ degraded' : ''}`;
}

const OFFSET_KEY = 'route:offset';

export interface RouteTailDeps {
  path: string;
  store: Pick<Store, 'getKv' | 'setKv'>;
  /** Posts one note. `id` is unique per line (its byte offset) so a durable poster can dedupe. Expected not to throw for transient delivery errors. */
  post: (id: string, html: string) => Promise<void>;
  fs?: RouteFs;
}

/**
 * Tails the router's route.log by byte offset (kv `route:offset`). With no stored offset the tail starts at the
 * current end of file (no backfill). The offset is persisted BEFORE each post, so a crash mid-post never
 * reposts a line (same at-most-once rule as the outbox, R13).
 */
export class RouteTail {
  private fs: RouteFs;
  private busy = false;
  constructor(private d: RouteTailDeps) { this.fs = d.fs ?? nodeRouteFs; }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const stored = this.d.store.getKv(OFFSET_KEY);
      if (stored === undefined) { this.d.store.setKv(OFFSET_KEY, String(this.fs.size(this.d.path))); return; }
      const n = Number(stored);
      const offset = Number.isFinite(n) && n >= 0 ? n : 0;
      const { lines, offset: next } = this.fs.read(this.d.path, offset);
      for (const l of lines) {
        this.d.store.setKv(OFFSET_KEY, String(l.end));
        if (!l.text.trim()) continue;
        await this.d.post(String(l.end), formatRouteLine(l.text));
      }
      if (next !== offset) this.d.store.setKv(OFFSET_KEY, String(next));
    } finally { this.busy = false; }
  }
}
