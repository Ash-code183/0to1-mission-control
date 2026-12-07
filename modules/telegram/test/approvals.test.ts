import { describe, it, expect, vi } from 'vitest';
import { Approvals } from '../src/approvals.js';
import { ConvHub } from '../src/conv.js';
import { Store } from '../src/store.js';

function mk(o: { groupId?: number | null; decide?: boolean } = {}) {
  const store = new Store(':memory:'); store.setRole(3, 'agent:a1', 'viewer'); store.setUsername(1, 'owner');
  let n = 100;
  const port = { send: vi.fn(async () => ++n), edit: vi.fn(async () => {}) };
  const hub = { decide: vi.fn(() => o.decide ?? true) };
  const ap = new Approvals({ store, port: port as any, hub: hub as any, ownerId: 1, groupId: o.groupId === undefined ? -1 : o.groupId, dmChatId: 1 });
  return { store, port, hub, ap };
}
const card = { type: 'card' as const, id: 'k1', command: 'task.create', args: { title: 'x' }, tier: 'ask' as const, kind: 'action' as const };
const q = { ...card, id: 'q1', kind: 'question' as const, question: 'Which repo?' };

describe('Approvals', () => {
  it('posts a card once with buttons (topic + DM)', async () => {
    const { ap, port } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(port.send).toHaveBeenCalledTimes(2);
    const s = JSON.stringify(port.send.mock.calls[0]);
    expect(s).toContain('ap:k1'); expect(s).toContain('rj:k1'); expect(s).toContain('aa:k1');
    expect(port.send.mock.calls[0][0]).toBe(1); expect(port.send.mock.calls[1][2]).toMatchObject({ threadId: 7 });
  });
  it('no Always button for always-ask tier', async () => {
    const { ap, port } = mk(); await ap.onCard('c', 'k', 'p', 7, { ...card, tier: 'always-ask' });
    expect(JSON.stringify(port.send.mock.calls[0])).not.toContain('aa:k1');
  });
  it('DM only when groupId null', async () => {
    const { ap, port } = mk({ groupId: null }); await ap.onCard('c', 'k', 'p', 7, card);
    expect(port.send).toHaveBeenCalledTimes(1); expect(port.send.mock.calls[0][0]).toBe(1);
  });
  it('first approver wins, double tap ignored, both messages edited', async () => {
    const { ap, hub, port } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(await ap.onButton(1, 'ap:k1', 'cb')).toMatch(/Approved/); expect(await ap.onButton(1, 'ap:k1', 'cb')).toMatch(/Already/);
    expect(hub.decide).toHaveBeenCalledTimes(1); expect(hub.decide).toHaveBeenCalledWith('conv1', 'k1', 'approve', undefined, false);
    expect(port.edit).toHaveBeenCalledTimes(2);
    expect(port.edit.mock.calls[0][2]).toContain('✅ Approved by @owner');
  });
  it('reject and always variants', async () => {
    const a = mk(); await a.ap.onCard('c', 'k', 'p', 7, card);
    expect(await a.ap.onButton(1, 'rj:k1', 'cb')).toMatch(/Rejected/); expect(a.hub.decide).toHaveBeenCalledWith('c', 'k1', 'reject', undefined, false);
    const b = mk(); await b.ap.onCard('c', 'k', 'p', 7, card);
    await b.ap.onButton(1, 'aa:k1', 'cb'); expect(b.hub.decide).toHaveBeenCalledWith('c', 'k1', 'approve', undefined, true);
  });
  it('viewer cannot approve and card stays pending', async () => {
    const { ap, hub, store } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(await ap.onButton(3, 'ap:k1', 'cb')).toMatch(/Not allowed/); expect(hub.decide).not.toHaveBeenCalled(); expect(store.getCard('k1')?.decidedBy).toBeNull();
  });
  it('unknown and expired', async () => {
    const { ap } = mk();
    expect(await ap.onButton(1, 'zz:k1', 'cb')).toBe('Unknown action'); expect(await ap.onButton(1, 'garbage', 'cb')).toBe('Unknown action');
    expect(await ap.onButton(1, 'ap:nope', 'cb')).toBe('Expired');
  });
  it('decide false -> offline, card still claimable later', async () => {
    const { ap, hub, store } = mk({ decide: false }); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(await ap.onButton(1, 'ap:k1', 'cb')).toMatch(/offline/); expect(store.getCard('k1')?.decidedBy).toBeNull();
    hub.decide.mockReturnValue(true as never);
    expect(await ap.onButton(1, 'ap:k1', 'cb')).toMatch(/Approved/);
  });
  it('answer button only toasts, no claim', async () => {
    const { ap, hub, store } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    expect(await ap.onButton(1, 'an:q1', 'cb')).toMatch(/Reply/); expect(hub.decide).not.toHaveBeenCalled(); expect(store.getCard('q1')?.decidedBy).toBeNull();
  });
  it('answers a question via reply (topic and DM copies)', async () => {
    const { ap, hub, port } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    expect(await ap.onReplyAnswer(1, -1, 102, 'acme')).toBe('answered'); expect(hub.decide).toHaveBeenCalledWith('conv1', 'q1', 'approve', 'acme', false);
    expect(port.edit.mock.calls[0][2]).toContain('💬 Answered by @owner');
  });
  it('reply to the DM copy resolves the card', async () => {
    const { ap, hub } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    expect(await ap.onReplyAnswer(1, 1, 101, 'x')).toBe('answered'); expect(hub.decide).toHaveBeenCalledTimes(1);
  });
  it('viewer reply-answer refused; non-question refused', async () => {
    const { ap, hub, store } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(await ap.onReplyAnswer(3, -1, 102, 'no')).toBe('denied'); expect(store.getCard('q1')?.decidedBy).toBeNull();
    expect(await ap.onReplyAnswer(1, 1, 103, 'no')).toBe('not_question'); expect(await ap.onReplyAnswer(1, 1, 999, 'no')).toBe('not_card'); expect(hub.decide).not.toHaveBeenCalled();
  });
});

describe('Approvals hardening', () => {
  const sends = (port: any) => port.send.mock.calls.map((c: any[]) => c[0]);
  it('DM is sent first; topic failure still records via DM', async () => {
    const { ap, port, store } = mk(); const onErr = vi.fn(); (ap as any).d.onError = onErr;
    port.send.mockImplementation(async (chat: number) => { if (chat === -1) throw new Error('topic'); return 5; });
    await ap.onCard('c', 'k', 'p', 7, card);
    expect(sends(port)[0]).toBe(1); expect(store.getCard('k1')).toMatchObject({ chatId: 1, msgId: 5 }); expect(onErr).toHaveBeenCalledTimes(1);
  });
  it('DM failure still records via topic and reports', async () => {
    const { ap, port, store } = mk(); const onErr = vi.fn(); (ap as any).d.onError = onErr;
    port.send.mockImplementation(async (chat: number) => { if (chat === 1) throw new Error('dm'); return 6; });
    await ap.onCard('c', 'k', 'p', 7, card);
    expect(store.getCard('k1')).toMatchObject({ chatId: -1, msgId: 6 }); expect(onErr).toHaveBeenCalledTimes(1);
  });
  it('both failing records nothing; replay posts again', async () => {
    const { ap, port, store } = mk(); (ap as any).d.onError = vi.fn();
    port.send.mockRejectedValue(new Error('x'));
    await ap.onCard('c', 'k', 'p', 7, card); expect(store.getCard('k1')).toBeUndefined();
    port.send.mockImplementation(async () => 9);
    await ap.onCard('c', 'k', 'p', 7, card); expect(store.getCard('k1')).toBeDefined();
  });
  it('escapes HTML and redacts fake secrets', async () => {
    const { ap, port } = mk(); const fake = 'ghp_' + 'a'.repeat(36);
    await ap.onCard('c', 'k', 'p', 7, { ...card, command: '<b>x</b>', args: { t: fake } });
    await ap.onCard('c', 'k', 'p', 7, { ...q, question: '<i>?</i>' });
    const all = JSON.stringify(port.send.mock.calls);
    expect(all).toContain('&lt;b&gt;x&lt;/b&gt;'); expect(all).toContain('&lt;i&gt;?&lt;/i&gt;'); expect(all).not.toContain(fake); expect(all).toContain('[redacted]');
  });
  it('overlong id posts without buttons', async () => {
    const { ap, port } = mk(); await ap.onCard('c', 'k', 'p', 7, { ...card, id: 'x'.repeat(70) });
    const c = port.send.mock.calls[0]; expect(c[2].buttons).toBeUndefined(); expect(c[1]).toContain('Decide in the dashboard');
  });
  it('fails closed without cardmeta', async () => {
    const { ap, store } = mk(); store.recordCard('m1', 'k', 1, 1, 'c', 'agent:a1');
    expect(await ap.onButton(1, 'ap:m1', 'cb')).toBe('Expired'); expect(await ap.onButton(1, 'an:m1', 'cb')).toBe('Expired');
    store.setKv('cardmsg:1:77', 'm1'); expect(await ap.onReplyAnswer(1, 1, 77, 'x')).toBe('not_question');
  });
  it('ap on a question card refused; viewer an refused; second reply is already', async () => {
    const { ap, hub, store } = mk(); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    expect(await ap.onButton(1, 'ap:q1', 'cb')).toBe('Unknown action'); expect(store.getCard('q1')?.decidedBy).toBeNull();
    expect(await ap.onButton(3, 'an:q1', 'cb')).toBe('Not allowed');
    expect(await ap.onReplyAnswer(1, 1, 101, 'a')).toBe('answered'); expect(await ap.onReplyAnswer(1, 1, 101, 'b')).toBe('already');
    expect(hub.decide).toHaveBeenCalledTimes(1);
  });
  it('offline reply releases the claim', async () => {
    const { ap, hub } = mk({ decide: false }); await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    expect(await ap.onReplyAnswer(1, 1, 101, 'a')).toBe('offline'); hub.decide.mockReturnValue(true as never);
    expect(await ap.onReplyAnswer(1, 1, 101, 'a')).toBe('answered');
  });
});

class FakeWs {
  static inst: FakeWs[] = []; readyState = 1; sent: string[] = []; closed = false;
  onopen?: () => void; onmessage?: (e: any) => void; onclose?: () => void; onerror?: () => void;
  constructor(public url: string) { FakeWs.inst.push(this); }
  send(s: string) { this.sent.push(s); } close() { this.closed = true; }
}
describe('ConvHub', () => {
  it('watch idempotent, send/decide, unwatch closes, replays events', () => {
    FakeWs.inst = []; const ev = vi.fn();
    const hub = new ConvHub('ws://h', ev, FakeWs as any);
    expect(hub.sendTurn('c1', 'hi')).toBe(false);
    hub.watch('c1'); hub.watch('c1');
    expect(FakeWs.inst).toHaveLength(1); expect(FakeWs.inst[0].url).toBe('ws://h/ws/orchestrator/c1');
    expect(hub.sendTurn('c1', 'hi')).toBe(true); expect(JSON.parse(FakeWs.inst[0].sent[0])).toEqual({ type: 'user_turn', text: 'hi' });
    expect(hub.decide('c1', 'k', 'approve', 't', true)).toBe(true);
    expect(JSON.parse(FakeWs.inst[0].sent[1])).toEqual({ type: 'card_decision', card_id: 'k', decision: 'approve', respond_text: 't', always_allow: true });
    FakeWs.inst[0].onmessage!({ data: JSON.stringify({ type: 'status', status: 'x' }) });
    expect(ev).toHaveBeenCalledWith('c1', { type: 'status', status: 'x' });
    hub.unwatch('c1'); expect(FakeWs.inst[0].closed).toBe(true); expect(hub.decide('c1', 'k', 'approve')).toBe(false);
  });
});

describe('replayed card already decided', () => {
  it('re-sends the stored decision once via hub.decide, without re-posting buttons', async () => {
    const { ap, port, hub } = mk();
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    await ap.onButton(1, 'aa:k1', 'cb');
    expect(hub.decide).toHaveBeenCalledTimes(1);
    const sends = port.send.mock.calls.length;
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card); // the engine replays it: decision was lost
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(hub.decide).toHaveBeenCalledTimes(2);
    expect(hub.decide).toHaveBeenLastCalledWith('conv1', 'k1', 'approve', undefined, true);
    expect(port.send.mock.calls.length).toBe(sends);
  });
  it('re-sends an answer with its text', async () => {
    const { ap, port, hub } = mk();
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    const qMsg = await port.send.mock.results[0].value;
    expect(await ap.onReplyAnswer(1, 1, qMsg, 'acme')).toBe('answered');
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, q);
    expect(hub.decide).toHaveBeenLastCalledWith('conv1', 'q1', 'approve', 'acme', false);
    expect(hub.decide).toHaveBeenCalledTimes(2);
  });
  it('an undecided replayed card is ignored', async () => {
    const { ap, hub, port } = mk();
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    await ap.onCard('conv1', 'agent:a1', 'agent:a1', 7, card);
    expect(hub.decide).not.toHaveBeenCalled(); expect(port.send).toHaveBeenCalledTimes(2);
  });
});
