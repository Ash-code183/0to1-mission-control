import { describe, it, expect, vi } from 'vitest';
import { Notifier } from '../src/notify.js';
import { Store, type SessionRow } from '../src/store.js';
import type { TelegramPort } from '../src/telegram/port.js';

const OWNER = 1, GROUP = -1001234567890, CTRL = 3;
const row = (o: Partial<SessionRow> = {}): SessionRow => ({
  key: 'task:a', kind: 'task', refId: 'a', project: 'repo:/srv/x/proj', title: 'Fix <bug>', status: 'done',
  topicId: 42, cardMsgId: null, transcriptPath: null, offset: 0, convId: null, tmuxTarget: null, workerId: null, updatedAt: 0, ...o,
});
function mk(opts: { groupId?: number | null; ctrl?: number | null; failFor?: number[] } = {}) {
  const store = new Store(':memory:');
  const sent: { chat: number; html: string; threadId?: number }[] = [];
  let next = 100;
  const port = {
    send: vi.fn(async (chat: number, html: string, o?: { threadId?: number }) => {
      if (opts.failFor?.includes(chat)) throw new Error('blocked');
      sent.push({ chat, html, threadId: o?.threadId }); return ++next;
    }),
    edit: vi.fn(async () => {}), pin: vi.fn(async () => {}),
  } as unknown as TelegramPort & { send: any; edit: any; pin: any };
  const onError = vi.fn();
  const n = new Notifier({ store, port, ownerId: OWNER, groupId: opts.groupId === undefined ? GROUP : opts.groupId, controlThreadId: opts.ctrl === undefined ? CTRL : opts.ctrl, onError });
  return { store, port, sent, n, onError };
}

describe('onStatusChange', () => {
  it('notifies owner once on running->done with escaped line and link', async () => {
    const { n, sent } = mk();
    await n.onStatusChange('running', row());
    expect(sent).toHaveLength(1);
    expect(sent[0].chat).toBe(OWNER);
    expect(sent[0].html).toContain('✅ proj · <a href="https://t.me/c/1234567890/42">Fix &lt;bug&gt;</a>');
  });
  it('sends nothing for repeated same status or non-notifiable statuses', async () => {
    const { n, sent } = mk();
    await n.onStatusChange('done', row());
    await n.onStatusChange('running', row({ status: 'running' }));
    await n.onStatusChange('running', row({ status: 'idle' }));
    expect(sent).toHaveLength(0);
  });
  it('operator gets DM; viewer gets done/failed but not needs_you; unrelated user gets nothing', async () => {
    const { n, sent, store } = mk();
    store.setRole(10, 'repo:/srv/x/proj', 'operator');
    store.setRole(11, 'repo:/srv/x/proj', 'viewer');
    store.setRole(12, 'repo:/other', 'operator');
    for (const u of [10, 11, 12]) store.setUsername(u, 'u' + u);
    await n.onStatusChange('running', row({ status: 'done' }));
    expect(sent.map(s => s.chat).sort()).toEqual([OWNER, 10, 11]);
    sent.length = 0;
    await n.onStatusChange('running', row({ status: 'needs_you' }));
    expect(sent.map(s => s.chat).sort()).toEqual([OWNER, 10]);
    expect(sent[0].html).toContain('⏳');
    sent.length = 0;
    await n.onStatusChange('running', row({ status: 'failed' }));
    expect(sent.map(s => s.chat).sort()).toEqual([OWNER, 10, 11]);
    expect(sent[0].html).toContain('❌');
  });
  it('sends owner at most once even if owner is also a registered user', async () => {
    const { n, sent, store } = mk();
    store.setUsername(OWNER, 'o'); store.setRole(OWNER, 'repo:/srv/x/proj', 'operator');
    await n.onStatusChange('running', row());
    expect(sent).toHaveLength(1);
  });
  it('one recipient failure does not block others', async () => {
    const { n, sent, store, onError } = mk({ failFor: [OWNER] });
    store.setUsername(10, 'a'); store.setRole(10, 'repo:/srv/x/proj', 'operator');
    await n.onStatusChange('running', row());
    expect(sent.map(s => s.chat)).toEqual([10]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
  it('omits link when groupId or topicId is null; labels agent/chat', async () => {
    const a = mk({ groupId: null });
    await a.n.onStatusChange('running', row());
    expect(a.sent[0].html).toBe('✅ proj · Fix &lt;bug&gt;');
    const b = mk();
    await b.n.onStatusChange('running', row({ topicId: null, project: 'agent:x', title: 'Zed' }));
    expect(b.sent[0].html).toBe('✅ agent · Zed');
    await b.n.onStatusChange('running', row({ topicId: null, project: 'chats', title: 'T' }));
    expect(b.sent[1].html).toBe('✅ chat · T');
  });
});

describe('renderBoard', () => {
  it('orders needs_you first then running, failed, idle, done', () => {
    const { n } = mk();
    const out = n.renderBoard(['done', 'idle', 'failed', 'running', 'needs_you'].map((s, i) => row({ key: 'k' + i, status: s as any, title: 'T-' + s })));
    const idx = ['needs_you', 'running', 'failed', 'idle', 'done'].map(s => out.indexOf('T-' + s));
    expect(idx.every(i => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
  it('caps at 30 rows with +N more, and empty message', () => {
    const { n } = mk();
    const rows = Array.from({ length: 35 }, (_, i) => row({ key: 'k' + i, title: 'T' + i }));
    const out = n.renderBoard(rows);
    expect(out).toContain('+5 more');
    expect((out.match(/🟢|✅/g) ?? []).length).toBe(30);
    expect(n.renderBoard([])).toBe('No sessions yet.');
  });
});

describe('renderBoard length', () => {
  it('stays under 4096 with long titles and ends with +N more', () => {
    const { n } = mk();
    const out = n.renderBoard(Array.from({ length: 30 }, (_, i) => row({ key: 'k' + i, title: 'x'.repeat(200) })));
    expect(out.length).toBeLessThan(4096);
    expect(out).toMatch(/\+\d+ more$/);
  });
});

describe('role precedence', () => {
  it('viewer on * plus operator on project still gets needs_you', async () => {
    const { n, sent, store } = mk();
    store.setUsername(10, 'a'); store.setRole(10, '*', 'viewer'); store.setRole(10, 'repo:/srv/x/proj', 'operator');
    await n.onStatusChange('running', row({ status: 'needs_you' }));
    expect(sent.map(s => s.chat).sort()).toEqual([OWNER, 10]);
  });
});

describe('updateBoard', () => {
  it('creates and pins once, then edits', async () => {
    const { n, port, store, sent } = mk();
    store.upsertSession(row());
    await n.updateBoard();
    expect(sent[0].chat).toBe(GROUP); expect(sent[0].threadId).toBe(CTRL);
    expect(port.pin).toHaveBeenCalledWith(GROUP, 101);
    expect(store.getKv('board:msg')).toBe('101');
    store.upsertSession(row({ status: 'running' }));
    await n.updateBoard();
    expect(port.send).toHaveBeenCalledTimes(1);
    expect(port.pin).toHaveBeenCalledTimes(1);
    expect(port.edit).toHaveBeenCalledWith(GROUP, 101, expect.any(String));
  });
  it('recreates when edit says message not found', async () => {
    const { n, port, store } = mk();
    store.upsertSession(row());
    await n.updateBoard();
    port.edit.mockRejectedValueOnce(Object.assign(new Error('x'), { description: 'Bad Request: message to edit not found' }));
    store.upsertSession(row({ status: 'running' }));
    await n.updateBoard();
    expect(port.send).toHaveBeenCalledTimes(2);
    expect(port.pin).toHaveBeenCalledTimes(2);
    expect(store.getKv('board:msg')).toBe('102');
  });
  it('never throws: reports edit errors via onError', async () => {
    const { n, port, store, onError } = mk();
    await n.updateBoard();
    port.edit.mockRejectedValueOnce(new Error('boom'));
    store.upsertSession(row());
    await expect(n.updateBoard()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(store.getKv('board:msg')).toBe('101');
  });
  it('unchanged board costs no edit (edit budget); a failed edit is retried; NaN board:msg creates', async () => {
    const { n, port, store, onError } = mk();
    await n.updateBoard(); await n.updateBoard(); await n.updateBoard();
    expect(port.edit).toHaveBeenCalledTimes(0);
    store.upsertSession(row());
    port.edit.mockRejectedValueOnce(new Error('429'));
    await n.updateBoard(); await n.updateBoard(); await n.updateBoard();
    expect(port.edit).toHaveBeenCalledTimes(2); // failed once, retried once, then unchanged
    onError.mockClear(); expect(onError).not.toHaveBeenCalled();
    store.setKv('board:msg', 'abc');
    await n.updateBoard();
    expect(port.send).toHaveBeenCalledTimes(2);
  });
  it('no-op when groupId or control thread is null', async () => {
    for (const o of [{ groupId: null }, { ctrl: null }]) {
      const { n, port } = mk(o);
      await n.updateBoard();
      expect(port.send).not.toHaveBeenCalled();
    }
  });
});

describe('redaction (FAKE secrets)', () => {
  it('redacts secret-shaped titles in notices and on the board', async () => {
    const { n, sent } = mk();
    const r = row({ title: 'use sk-' + 'ant-oat01-FAKEFAKEFAKEFAKEFAKEFAKE0000 now' });
    await n.onStatusChange('running', r);
    expect(sent[0].html).not.toContain('sk-ant');
    expect(sent[0].html).toContain('[redacted]');
    expect(n.renderBoard([r])).not.toContain('sk-ant');
  });
});
