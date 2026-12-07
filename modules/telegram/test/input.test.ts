import { TMUX_PREFIX as P } from '../src/engine/names.js';
import { describe, it, expect, vi } from 'vitest';
import { InputRouter } from '../src/input.js';
import { Store, type SessionRow } from '../src/store.js';

const base: SessionRow = { key: 'chat:c', kind: 'chat', refId: 'c', project: 'chats', title: 't', status: 'running', topicId: 1, cardMsgId: null, transcriptPath: null, offset: 0, convId: null, tmuxTarget: P + '-chat-c:0', workerId: null, updatedAt: 0 };

function setup(busy: boolean, extra: Partial<SessionRow>[] = []) {
  const store = new Store(':memory:');
  store.upsertSession(base);
  for (const e of extra) store.upsertSession({ ...base, ...e });
  const tmux = { paste: vi.fn(async (_t: string, _x: string) => {}), interrupt: vi.fn(async (_t: string) => {}) };
  const om = { sendTaskMessage: vi.fn(async (_a: string, _b: string, _c: string) => ({})) };
  const conv = { sendTurn: vi.fn((_c: string, _t: string) => true) };
  const onError = vi.fn();
  const state = { busy };
  const r = new InputRouter({ store, ownerId: 1, om: om as any, tmux: tmux as any, conv, busy: () => state.busy, onError });
  return { store, tmux, om, conv, onError, r, state };
}
const task = { key: 'task:t1', kind: 'task' as const, refId: 't1', workerId: 'w1', tmuxTarget: 'eng-t1:0', project: 'repo:/x' };
const agent = { key: 'agent:a', kind: 'agent' as const, refId: 'a', convId: 'cv1', tmuxTarget: null, project: 'agent:a' };

describe('InputRouter', () => {
  it('sends immediately when idle', async () => { const { r, tmux } = setup(false); expect(await r.submit(1, 'chat:c', 'hi')).toBe('sent'); expect(tmux.paste).toHaveBeenCalledWith(P + '-chat-c:0', 'hi'); });
  it('queues while busy and drains once in order', async () => {
    const { r, tmux } = setup(true); await r.submit(1, 'chat:c', 'one'); await r.submit(1, 'chat:c', 'two');
    expect(tmux.paste).not.toHaveBeenCalled(); expect(await r.onTurnEnd('chat:c')).toBe(2);
    expect(tmux.paste).toHaveBeenCalledTimes(1); expect(tmux.paste).toHaveBeenCalledWith(P + '-chat-c:0', 'one\n\ntwo'); expect(await r.onTurnEnd('chat:c')).toBe(0);
  });
  it('denies users without write', async () => { const { r } = setup(false); expect(await r.submit(99, 'chat:c', 'x')).toBe('denied'); });
  it('denies unknown key', async () => { const { r } = setup(false); expect(await r.submit(1, 'nope', 'x')).toBe('denied'); expect(await r.interrupt(1, 'nope')).toBe(false); });
  it('delivers tasks via sendTaskMessage', async () => {
    const { r, om } = setup(false, [task]); expect(await r.submit(1, 'task:t1', 'go')).toBe('sent'); expect(om.sendTaskMessage).toHaveBeenCalledWith('t1', 'w1', 'go');
  });
  it('task without workerId is a failure -> queued', async () => {
    const { r, store, onError } = setup(false, [{ ...task, workerId: null }]); expect(await r.submit(1, 'task:t1', 'go')).toBe('queued'); expect(store.queueLength('task:t1')).toBe(1); expect(onError).toHaveBeenCalled();
  });
  it('delivers agents via conv.sendTurn', async () => {
    const { r, conv } = setup(false, [agent]); expect(await r.submit(1, 'agent:a', 'yo')).toBe('sent'); expect(conv.sendTurn).toHaveBeenCalledWith('cv1', 'yo');
  });
  it('sendTurn false -> queued at the front', async () => {
    const { r, store, conv, onError } = setup(false, [agent]);
    store.enqueue('agent:a', 'later', 1);
    conv.sendTurn.mockReturnValueOnce(false);
    expect(await r.submit(1, 'agent:a', 'first')).toBe('queued');
    expect(onError).toHaveBeenCalledWith('agent:a', expect.any(Error));
    expect(store.dequeueAll('agent:a').map(x => x.text)).toEqual(['later', 'first']);
  });
  it('chat paste throwing -> re-queued', async () => {
    const { r, store, tmux } = setup(false); tmux.paste.mockRejectedValueOnce(new Error('boom'));
    expect(await r.submit(1, 'chat:c', 'x')).toBe('queued'); expect(store.queueLength('chat:c')).toBe(1);
  });
  it('failed drain restores queue in order', async () => {
    const { r, store, tmux } = setup(true); await r.submit(1, 'chat:c', 'one'); await r.submit(1, 'chat:c', 'two');
    tmux.paste.mockRejectedValueOnce(new Error('boom'));
    expect(await r.onTurnEnd('chat:c')).toBe(0);
    expect(store.dequeueAll('chat:c').map(x => x.text)).toEqual(['one', 'two']);
  });
  it('interrupt targets', async () => {
    const { r, tmux } = setup(false, [task, agent]);
    expect(await r.interrupt(1, 'chat:c')).toBe(true); expect(tmux.interrupt).toHaveBeenLastCalledWith(P + '-chat-c:0');
    await r.interrupt(1, 'task:t1'); expect(tmux.interrupt).toHaveBeenLastCalledWith('eng-t1:0');
    await r.interrupt(1, 'agent:a'); expect(tmux.interrupt).toHaveBeenLastCalledWith(P + '-orch-cv1:0');
  });
  it('viewer cannot interrupt', async () => {
    const { r, store, tmux } = setup(false); store.setRole(5, 'chats', 'viewer');
    expect(await r.interrupt(5, 'chat:c')).toBe(false); expect(tmux.interrupt).not.toHaveBeenCalled();
  });
  it('idle submit with non-empty queue delivers old then new in one batch', async () => {
    const { r, store, tmux } = setup(false); store.enqueue('chat:c', 'old', 1);
    expect(await r.submit(1, 'chat:c', 'new')).toBe('sent');
    expect(tmux.paste).toHaveBeenCalledTimes(1); expect(tmux.paste).toHaveBeenCalledWith(P + '-chat-c:0', 'old\n\nnew');
    expect(store.queueLength('chat:c')).toBe(0);
  });
  it('concurrent idle submits deliver sequentially in order', async () => {
    const { r, tmux } = setup(false);
    const log: string[] = []; let active = 0, maxActive = 0;
    tmux.paste.mockImplementation(async (_t: string, x: string) => { active++; maxActive = Math.max(maxActive, active); log.push('start:' + x); await new Promise(res => setTimeout(res, 20)); log.push('end:' + x); active--; });
    const [a, b] = await Promise.all([r.submit(1, 'chat:c', 'A'), r.submit(1, 'chat:c', 'B')]);
    expect([a, b]).toEqual(['sent', 'sent']); expect(maxActive).toBe(1);
    expect(log).toEqual(['start:A', 'end:A', 'start:B', 'end:B']);
  });
  it('submit during onTurnEnd delivery goes after the drained batch', async () => {
    const { r, tmux, state } = setup(true);
    await r.submit(1, 'chat:c', 'one');
    const log: string[] = [];
    tmux.paste.mockImplementation(async (_t: string, x: string) => { log.push('start:' + x); await new Promise(res => setTimeout(res, 20)); log.push('end:' + x); });
    const end = r.onTurnEnd('chat:c');
    state.busy = false;
    const sub = r.submit(1, 'chat:c', 'two');
    await Promise.all([end, sub]);
    expect(log).toEqual(['start:one', 'end:one', 'start:two', 'end:two']);
  });
  it('failed drain then new submit preserves order', async () => {
    const { r, tmux, state } = setup(true);
    await r.submit(1, 'chat:c', 'one');
    tmux.paste.mockRejectedValueOnce(new Error('boom'));
    const end = r.onTurnEnd('chat:c');
    state.busy = false;
    const sub = r.submit(1, 'chat:c', 'two');
    expect(await end).toBe(0); expect(await sub).toBe('sent');
    expect(tmux.paste).toHaveBeenLastCalledWith(P + '-chat-c:0', 'one\n\ntwo');
  });
  it('a throwing delivery does not stall later submits', async () => {
    const { r, tmux } = setup(false);
    tmux.paste.mockRejectedValueOnce(new Error('boom'));
    expect(await r.submit(1, 'chat:c', 'x')).toBe('queued');
    expect(await r.submit(1, 'chat:c', 'y')).toBe('sent');
    expect(tmux.paste).toHaveBeenLastCalledWith(P + '-chat-c:0', 'x\n\ny');
  });
});

describe('persistent delivery failure (#10)', () => {
  function failing() {
    const ctx = setup(false, [{ ...task, title: 'Fix <x>' }]);
    const notify = vi.fn(async (_u: number, _h: string) => {});
    const r = new InputRouter({ store: ctx.store, ownerId: 1, om: ctx.om as any, tmux: ctx.tmux as any, conv: ctx.conv, busy: () => ctx.state.busy, onError: ctx.onError, notify });
    ctx.om.sendTaskMessage.mockRejectedValue(new Error('engine 0: timeout'));
    return { ...ctx, r, notify };
  }
  it('tells the sender once, retries on each sync, clears after success', async () => {
    const { r, om, notify, store } = failing();
    expect(await r.submit(1, 'task:t1', 'a')).toBe('queued');
    expect(await r.submit(1, 'task:t1', 'b')).toBe('queued');
    await r.retryPending();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toContain('Fix &lt;x&gt;');
    expect(om.sendTaskMessage).toHaveBeenCalledTimes(3);
    om.sendTaskMessage.mockResolvedValue({});
    await r.retryPending();
    expect(om.sendTaskMessage).toHaveBeenLastCalledWith('t1', 'w1', 'a\n\nb');
    expect(store.queueLength('task:t1')).toBe(0);
    // a new failure streak notifies again
    om.sendTaskMessage.mockRejectedValue(new Error('down'));
    await r.submit(1, 'task:t1', 'c');
    expect(notify).toHaveBeenCalledTimes(2);
  });
  it('does not retry while the session is busy', async () => {
    const { r, om, state } = failing();
    await r.submit(1, 'task:t1', 'a'); state.busy = true;
    await r.retryPending();
    expect(om.sendTaskMessage).toHaveBeenCalledTimes(1);
  });
  it('drops and notifies when the session is gone', async () => {
    const { r, notify, store } = failing();
    await r.submit(1, 'task:t1', 'a');
    store.upsertSession({ ...store.getSession('task:t1')!, status: 'done' });
    await r.retryPending();
    expect(store.queueLength('task:t1')).toBe(0);
    expect(notify).toHaveBeenLastCalledWith(1, expect.stringContaining('Dropped 1 queued message'));
  });
});
