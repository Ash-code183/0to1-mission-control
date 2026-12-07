import { describe, it, expect, beforeEach } from 'vitest';
import { Store } from '../src/store.js';
let st: Store;
beforeEach(() => { st = new Store(':memory:'); });
describe('Store', () => {
  it('upserts and reads sessions', () => {
    st.upsertSession({ key: 'task:a', kind: 'task', refId: 'a', project: 'repo:/p', title: 't', status: 'running', topicId: null, cardMsgId: null, transcriptPath: null, offset: 0, convId: null, tmuxTarget: null, workerId: null, updatedAt: 1 });
    st.upsertSession({ ...st.getSession('task:a')!, topicId: 42, status: 'done' });
    expect(st.getSession('task:a')).toMatchObject({ topicId: 42, status: 'done' });
    expect(st.listSessions()).toHaveLength(1);
  });
  it('queues FIFO and drains once', () => {
    st.enqueue('k', 'one', 1); st.enqueue('k', 'two', 1);
    expect(st.queueLength('k')).toBe(2);
    expect(st.dequeueAll('k').map(r => r.text)).toEqual(['one', 'two']);
    expect(st.dequeueAll('k')).toEqual([]);
  });
  it('requeueFront puts items ahead of the queue', () => {
    st.enqueue('k', 'b', 1); st.requeueFront('k', 'a', 2);
    expect(st.dequeueAll('k').map(r => [r.text, r.fromUser])).toEqual([['a', 2], ['b', 1]]);
    st.requeueFront('k', 'x', 1);
    expect(st.dequeueAll('k').map(r => r.text)).toEqual(['x']);
  });
  it('claims a card only once', () => {
    st.recordCard('c1', 'agent:x', 5, -100);
    expect(st.claimCard('c1', 1, 'approve')).toBe(true);
    expect(st.claimCard('c1', 2, 'reject')).toBe(false);
    expect(st.getCard('c1')).toMatchObject({ decidedBy: 1, decision: 'approve' });
  });
  it('round-trips convId and project on cards', () => {
    st.recordCard('c2', 'agent:y', 6, -100, 'conv-123', 'repo:/q');
    expect(st.getCard('c2')).toMatchObject({ convId: 'conv-123', project: 'repo:/q' });
    st.recordCard('c3', 'agent:z', 7, -100);
    expect(st.getCard('c3')).toMatchObject({ convId: null, project: null });
  });
  it('unclaimCard releases a claim', () => {
    st.recordCard('c9', 'k', 1, 1);
    expect(st.claimCard('c9', 1, 'approve')).toBe(true);
    st.unclaimCard('c9');
    expect(st.getCard('c9')).toMatchObject({ decidedBy: null, decision: null });
    expect(st.claimCard('c9', 2, 'reject')).toBe(true);
  });
  it('stores roles', () => {
    st.setRole(7, 'repo:/a', 'operator'); st.setRole(7, 'repo:/a', 'viewer');
    expect(st.rolesOf(7)).toEqual([{ project: 'repo:/a', role: 'viewer' }]);
    st.removeRole(7, 'repo:/a'); expect(st.rolesOf(7)).toEqual([]);
  });
  it('kv round-trips', () => { st.setKv('a', '1'); expect(st.getKv('a')).toBe('1'); });
});

describe('Store kv helpers', () => {
  it('kvPrefix matches literally (no LIKE wildcards), delKv removes, queuedKeys lists keys with input', () => {
    const st = new Store(':memory:');
    st.setKv('outbox:a', '1'); st.setKv('outbox:b', '2'); st.setKv('outboxX', '3'); st.setKv('out_box:c', '4');
    expect(st.kvPrefix('outbox:')).toEqual([['outbox:a', '1'], ['outbox:b', '2']]);
    st.delKv('outbox:a');
    expect(st.kvPrefix('outbox:')).toEqual([['outbox:b', '2']]);
    st.enqueue('k2', 'x', 1); st.enqueue('k1', 'y', 1); st.enqueue('k2', 'z', 1);
    expect(st.queuedKeys()).toEqual(['k1', 'k2']);
  });
});
