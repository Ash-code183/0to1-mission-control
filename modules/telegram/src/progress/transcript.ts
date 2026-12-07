import { openSync, readSync, fstatSync, closeSync, existsSync } from 'node:fs'; import { join } from 'node:path';
export const transcriptPath = (dir: string, cwd: string, sessionId: string) => join(dir, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
/** A parsed line with its byte range in the file (start inclusive, end = offset just after its newline). */
export type TLine = { v: any; start: number; end: number };
/** Like readNew, but keeps each line's byte offsets so callers can persist progress line by line. */
export function readNewLines(path: string, offset: number): { lines: TLine[]; offset: number } {
  if (!existsSync(path)) return { lines: [], offset };
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    // File shrank (truncated or rotated): start over from the beginning.
    const start = size < offset ? 0 : offset;
    if (size <= start) return { lines: [], offset: start };
    const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start);
    const last = buf.lastIndexOf(0x0a); if (last === -1) return { lines: [], offset: start };
    const lines: TLine[] = []; let pos = 0;
    while (pos <= last) {
      const nl = buf.indexOf(0x0a, pos);
      const raw = buf.subarray(pos, nl).toString('utf8');
      if (raw.trim()) { try { lines.push({ v: JSON.parse(raw), start: start + pos, end: start + nl + 1 }); } catch { /* skip bad JSON */ } }
      pos = nl + 1;
    }
    return { lines, offset: start + last + 1 };
  } finally { closeSync(fd); }
}
export function readNew(path: string, offset: number): { lines: unknown[]; offset: number } {
  const r = readNewLines(path, offset);
  return { lines: r.lines.map(l => l.v), offset: r.offset };
}
