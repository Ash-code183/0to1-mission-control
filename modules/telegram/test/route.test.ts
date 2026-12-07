import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouteTail, formatRouteLine, parseRouteLine, nodeRouteFs, type RouteFs } from '../src/route.js';
import { Store } from '../src/store.js';

const L = (o: Partial<Record<'class' | 'harness' | 'model' | 'switched' | 'degraded' | 'reason', string>> = {}) =>
  ['2026-10-15T10:00:00Z', `class=${o.class ?? 'main'}`, `harness=${o.harness ?? 'cursor'}`, `model=${o.model ?? 'claude-sonnet-5'}`,
    `switched=${o.switched ?? '1'}`, `degraded=${o.degraded ?? '0'}`, `reason=${o.reason ?? 'opus exhausted until 14:00'}`].join('\t');

describe('parseRouteLine / formatRouteLine', () => {
  it('parses a tab-separated route.log line', () => {
    expect(parseRouteLine(L())).toEqual({ cls: 'main', harness: 'cursor', model: 'claude-sonnet-5', degraded: false, reason: 'opus exhausted until 14:00' });
    expect(parseRouteLine(L({ degraded: '1' }))!.degraded).toBe(true);
  });
  it('returns null when class/harness/model are missing', () => {
    expect(parseRouteLine('2026-10-15T10:00:00Z\tclass=main\treason=x')).toBeNull();
    expect(parseRouteLine('garbage')).toBeNull();
    expect(parseRouteLine('')).toBeNull();
  });
  it('formats a one-line HTML note, with the degraded flag', () => {
    expect(formatRouteLine(L())).toBe('🔀 main → cursor/claude-sonnet-5 (opus exhausted until 14:00)');
    expect(formatRouteLine(L({ degraded: '1', class: 'sub' }))).toBe('🔀 sub → cursor/claude-sonnet-5 (opus exhausted until 14:00) ⚠ degraded');
  });
  it('HTML-escapes every field', () => {
    expect(formatRouteLine(L({ class: '<b>', harness: 'a&b', model: 'm>', reason: '<i>x</i>' }))).toBe('🔀 &lt;b&gt; → a&amp;b/m&gt; (&lt;i&gt;x&lt;/i&gt;)');
  });
  it('falls back to the raw line (escaped, max 300 chars) when parsing fails', () => {
    expect(formatRouteLine('oops <tag>')).toBe('oops &lt;tag&gt;');
    const long = 'x'.repeat(400);
    expect(formatRouteLine(long)).toBe('x'.repeat(300));
  });
  it('fallback does not count the trailing whitespace', () => {
    expect(formatRouteLine('  raw line \r')).toBe('raw line');
  });
});

/** In-memory RouteFs: `files` maps path -> content; `read` honours offsets like the real reader. */
function memFs(files: Record<string, string>): RouteFs & { files: Record<string, string> } {
  return {
    files,
    size: p => Buffer.byteLength(files[p] ?? ''),
    read: (p, offset) => {
      const buf = Buffer.from(files[p] ?? '');
      const start = buf.length < offset ? 0 : offset;
      const lines: { text: string; end: number }[] = []; let pos = start;
      for (;;) { const nl = buf.indexOf(0x0a, pos); if (nl === -1) break; lines.push({ text: buf.subarray(pos, nl).toString(), end: nl + 1 }); pos = nl + 1; }
      return { lines, offset: pos };
    },
  };
}

function mk(content: string | null, kv: Record<string, string> = {}) {
  const store = new Store(':memory:');
  for (const [k, v] of Object.entries(kv)) store.setKv(k, v);
  const fs = memFs(content === null ? {} : { '/log/route.log': content });
  const post = vi.fn(async (_id: string, _html: string) => {});
  const tail = new RouteTail({ path: '/log/route.log', store, fs, post });
  return { store, fs, post, tail };
}

describe('RouteTail', () => {
  it('first run with no stored offset: seeds the offset at the current end of file and posts nothing', async () => {
    const { store, post, tail } = mk(L() + '\n' + L() + '\n');
    await tail.tick();
    expect(post).not.toHaveBeenCalled();
    expect(store.getKv('route:offset')).toBe(String(Buffer.byteLength(L() + '\n' + L() + '\n')));
  });
  it('first run with no file: offset 0, then the first line written is posted', async () => {
    const { fs, store, post, tail } = mk(null);
    await tail.tick();
    expect(post).not.toHaveBeenCalled(); expect(store.getKv('route:offset')).toBe('0');
    fs.files['/log/route.log'] = L() + '\n';
    await tail.tick();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toBe('🔀 main → cursor/claude-sonnet-5 (opus exhausted until 14:00)');
  });
  it('posts each new complete line once; persists the offset so a restart does not repost', async () => {
    const { fs, store, post, tail } = mk('', { 'route:offset': '0' });
    fs.files['/log/route.log'] = L() + '\n' + L({ class: 'sub', degraded: '1' }) + '\n' + 'partial';
    await tail.tick();
    expect(post.mock.calls.map(c => c[1])).toEqual([
      '🔀 main → cursor/claude-sonnet-5 (opus exhausted until 14:00)',
      '🔀 sub → cursor/claude-sonnet-5 (opus exhausted until 14:00) ⚠ degraded',
    ]);
    expect(post.mock.calls[0][0]).not.toBe(post.mock.calls[1][0]); // distinct ids (byte offsets)
    const off = Number(store.getKv('route:offset'));
    expect(off).toBe(Buffer.byteLength(L() + '\n' + L({ class: 'sub', degraded: '1' }) + '\n'));
    await tail.tick(); expect(post).toHaveBeenCalledTimes(2); // partial line waits
    // "restart": a new tail on the same store
    const post2 = vi.fn(async () => {});
    const tail2 = new RouteTail({ path: '/log/route.log', store, fs, post: post2 });
    fs.files['/log/route.log'] += '\n';
    await tail2.tick();
    expect(post2).toHaveBeenCalledTimes(1); expect(post2.mock.calls[0][1]).toBe('partial');
  });
  it('a shrunken file (rotated) resets the offset to 0 and reads from the start', async () => {
    const { fs, store, post, tail } = mk(L() + '\n', { 'route:offset': String(Buffer.byteLength(L() + '\n')) });
    const rotated = L({ class: 'shell', reason: 'r' }) + '\n'; // shorter than the stored offset
    fs.files['/log/route.log'] = rotated;
    await tail.tick();
    expect(post).toHaveBeenCalledTimes(1); expect(post.mock.calls[0][1]).toContain('shell →');
    expect(store.getKv('route:offset')).toBe(String(Buffer.byteLength(rotated)));
  });
  it('a missing file after a stored offset is quiet and counts as empty: the offset resets to 0 so a recreated log is read from the start', async () => {
    const { fs, post, store, tail } = mk(null, { 'route:offset': '42' });
    await tail.tick(); expect(post).not.toHaveBeenCalled(); expect(store.getKv('route:offset')).toBe('0');
    fs.files['/log/route.log'] = L() + '\n';
    await tail.tick(); expect(post).toHaveBeenCalledTimes(1);
  });
  it('a corrupt stored offset is treated as 0', async () => {
    const { post, tail } = mk(L() + '\n', { 'route:offset': 'nope' });
    await tail.tick(); expect(post).toHaveBeenCalledTimes(1);
  });
  it('the offset is persisted before each post (at most once) and the fallback is used for unparsable lines', async () => {
    const { fs, store, post, tail } = mk('', { 'route:offset': '0' });
    fs.files['/log/route.log'] = 'bad <line>\n';
    post.mockImplementationOnce(async () => { expect(store.getKv('route:offset')).toBe(String(Buffer.byteLength('bad <line>\n'))); });
    await tail.tick();
    expect(post).toHaveBeenCalledWith(expect.any(String), 'bad &lt;line&gt;');
  });
  it('blank lines are skipped', async () => {
    const { fs, post, tail } = mk('', { 'route:offset': '0' });
    fs.files['/log/route.log'] = '\n   \n' + L() + '\n';
    await tail.tick(); expect(post).toHaveBeenCalledTimes(1);
  });
  it('overlapping ticks do not double-post', async () => {
    const { fs, post, tail } = mk('', { 'route:offset': '0' });
    let release!: () => void;
    post.mockImplementationOnce(() => new Promise<void>(r => { release = r; }));
    fs.files['/log/route.log'] = L() + '\n';
    const t1 = tail.tick(); const t2 = tail.tick();
    release(); await Promise.all([t1, t2]);
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('nodeRouteFs', () => {
  it('reads complete lines with byte offsets from a real file; missing file is size 0 / no lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-route-log-'));
    try {
      const p = join(dir, 'route.log');
      expect(nodeRouteFs.size(p)).toBe(0);
      expect(nodeRouteFs.read(p, 0)).toEqual({ lines: [], offset: 0 });
      expect(nodeRouteFs.read(p, 42)).toEqual({ lines: [], offset: 0 }); // missing = empty
      writeFileSync(p, 'é one\ntwo\nthr');
      expect(nodeRouteFs.size(p)).toBe(Buffer.byteLength('é one\ntwo\nthr'));
      const r = nodeRouteFs.read(p, 0);
      expect(r.lines).toEqual([{ text: 'é one', end: Buffer.byteLength('é one\n') }, { text: 'two', end: Buffer.byteLength('é one\ntwo\n') }]);
      expect(r.offset).toBe(Buffer.byteLength('é one\ntwo\n'));
      appendFileSync(p, 'ee\n');
      expect(nodeRouteFs.read(p, r.offset).lines).toEqual([{ text: 'three', end: Buffer.byteLength('é one\ntwo\nthree\n') }]);
      // shrink → start over
      writeFileSync(p, 'x\n');
      expect(nodeRouteFs.read(p, 100)).toEqual({ lines: [{ text: 'x', end: 2 }], offset: 2 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
