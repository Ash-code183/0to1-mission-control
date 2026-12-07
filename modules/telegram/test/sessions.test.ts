import { TMUX_PREFIX as P } from '../src/engine/names.js';
import { describe, it, expect, vi } from 'vitest';
import { Sessions } from '../src/sessions.js';
import { Store } from '../src/store.js';

const task = (o: any = {}) => ({ id: 't1', title: 'preview-deploy', runtime_state: 'running', workflow_status: 'in_progress', repo_path: '/srv/u/projects/acme-app', tmux_session: 'eng-agent-t1', harness_id: 'claude-code', worktree: '/wt', workers: [{ id: 'w1', task_id: 't1', harness_session_id: 's9', window_index: 2 }], ...o });
function mk(over: any = {}) {
  const om = {
    listTasks: vi.fn(async () => [task()]),
    inbox: vi.fn(async () => ({ needs_you: [] as any[], activity: [] })),
    listChats: vi.fn(async () => [
      { id: 'c1', task_id: null, status: 'running', label: 'research', harness_session_id: 's1', harness_id: 'claude-code', tmux_session: P + '-chat-c1', window_index: 0 },
      { id: 'w1', task_id: 't1', status: 'running', label: 'worker', harness_session_id: 's9', harness_id: 'claude-code', tmux_session: 'x', window_index: 0 },
    ]),
    listAgents: vi.fn(async () => [{ id: 'a1', name: 'HQ', status: 'idle', session_id: 'conv1', channel: 'telegram' }]),
    getTask: vi.fn(async () => ({ workers: [{ id: 'w1', harness_session_id: 's9', window_index: 0 }], worktree: '/wt' })),
  };
  let n = 100;
  const port = { createTopic: vi.fn(async () => ++n), renameTopic: vi.fn(async () => {}), closeTopic: vi.fn(async () => {}), reopenTopic: vi.fn(async () => {}) };
  const store = new Store(':memory:');
  const s = new Sessions({ om: om as any, store, port: port as any, groupId: -1, projectsDir: '/h/.claude/projects', engineHome: '/h/engine', onError: () => {}, ...over });
  return { om, port, store, s };
}

describe('Sessions.sync', () => {
  it('creates one topic per session and is idempotent, even after restart', async () => {
    const { om, port, store, s } = mk();
    const rows = await s.sync(); await s.sync();
    expect(rows.map(r => r.key).sort()).toEqual(['agent:a1', 'chat:c1', 'task:t1']);
    expect(port.createTopic).toHaveBeenCalledTimes(3);
    expect(port.createTopic).toHaveBeenCalledWith(-1, '🟢 acme-app · preview-deploy');
    expect(om.getTask).not.toHaveBeenCalled();
    const s2 = new Sessions({ om: om as any, store, port: port as any, groupId: -1, projectsDir: '/p', engineHome: '/h' });
    await s2.sync();
    expect(port.createTopic).toHaveBeenCalledTimes(3);
    expect(port.renameTopic).not.toHaveBeenCalled();
  });
  it('maps rows from listTasks, chats and agents', async () => {
    const { s } = mk(); const rows = await s.sync(); const by = (k: string) => rows.find(r => r.key === k)!;
    expect(by('task:t1')).toMatchObject({ project: 'repo:/srv/u/projects/acme-app', workerId: 'w1', tmuxTarget: 'eng-agent-t1:2', transcriptPath: '/h/.claude/projects/-wt/s9.jsonl' });
    expect(by('chat:c1')).toMatchObject({ project: 'chats', tmuxTarget: P + '-chat-c1:0', transcriptPath: '/h/.claude/projects/-h-engine-chats-c1/s1.jsonl' });
    expect(by('agent:a1')).toMatchObject({ project: 'agent:a1', convId: 'conv1', status: 'idle' });
  });
  it('falls back to getTask for a running task without workers, cached 60s', async () => {
    let t = 0; const { om, s } = mk({ now: () => t });
    om.listTasks.mockResolvedValue([task({ workers: undefined, worktree: null })] as any);
    await s.sync(); await s.sync(); expect(om.getTask).toHaveBeenCalledTimes(1);
    t = 61_000; await s.sync(); expect(om.getTask).toHaveBeenCalledTimes(2);
  });
  it('renames, closes on done and reopens on running', async () => {
    const { om, port, s } = mk();
    await s.sync();
    om.listTasks.mockResolvedValue([task({ runtime_state: 'idle', workflow_status: 'done' })] as any);
    await s.sync();
    expect(port.renameTopic).toHaveBeenCalledWith(-1, 101, '✅ acme-app · preview-deploy');
    expect(port.closeTopic).toHaveBeenCalledTimes(1);
    await s.sync(); expect(port.closeTopic).toHaveBeenCalledTimes(1);
    om.listTasks.mockResolvedValue([task()] as any);
    await s.sync(); expect(port.reopenTopic).toHaveBeenCalledWith(-1, 101);
  });
  it('needs_you in inbox wins over running', async () => {
    const { om, s } = mk();
    om.inbox.mockResolvedValue({ needs_you: [{ id: 't1' }], activity: [] });
    expect((await s.sync()).find(r => r.key === 'task:t1')!.status).toBe('needs_you');
  });
  it('error beats done: failed', async () => {
    const { om, s } = mk();
    om.listTasks.mockResolvedValue([task({ runtime_state: 'error', workflow_status: 'done' })] as any);
    expect((await s.sync()).find(r => r.key === 'task:t1')!.status).toBe('failed');
  });
  it('failed getTask fallback is cached 60s', async () => {
    let t = 0; const { om, s } = mk({ now: () => t });
    om.listTasks.mockResolvedValue([task({ workers: undefined, worktree: null })] as any);
    om.getTask.mockRejectedValue(new Error('down'));
    await s.sync(); await s.sync(); expect(om.getTask).toHaveBeenCalledTimes(1);
  });
  it('vanished session without a topic creates no topic', async () => {
    const { om, port, store, s } = mk({ groupId: null });
    await s.sync();
    om.listTasks.mockResolvedValue([] as any);
    const s2 = new Sessions({ om: om as any, store, port: port as any, groupId: -1, projectsDir: '/p', engineHome: '/h' });
    await s2.sync();
    expect(port.createTopic).toHaveBeenCalledTimes(2); // chat + agent only
    expect(port.closeTopic).not.toHaveBeenCalled();
    expect(store.getSession('task:t1')!.status).toBe('done');
  });
  it('rejected listTasks makes sync throw and closes nothing', async () => {
    const { om, port, s } = mk();
    await s.sync();
    om.listTasks.mockRejectedValue(new Error('down'));
    await expect(s.sync()).rejects.toThrow('down');
    expect(port.closeTopic).not.toHaveBeenCalled();
  });
  it('groupId null: no port calls, rows still stored', async () => {
    const { port, store, s } = mk({ groupId: null });
    await s.sync();
    expect(port.createTopic).not.toHaveBeenCalled();
    expect(store.listSessions()).toHaveLength(3);
  });
  it('deleted task: marked done, row kept, topic closed once', async () => {
    const { om, port, store, s } = mk();
    await s.sync();
    om.listTasks.mockResolvedValue([] as any);
    await s.sync(); await s.sync();
    expect(port.closeTopic).toHaveBeenCalledTimes(1);
    expect(port.closeTopic).toHaveBeenCalledWith(-1, 101);
    expect(store.getSession('task:t1')!.status).toBe('done');
  });
  it('createTopic failure for one session does not stop others and is retried', async () => {
    const { port, store, s } = mk();
    port.createTopic.mockRejectedValueOnce(new Error('boom'));
    const rows = await s.sync();
    expect(rows).toHaveLength(3);
    expect(store.getSession('task:t1')!.topicId).toBeNull();
    expect(store.listSessions().filter(r => r.topicId !== null)).toHaveLength(2);
    await s.sync();
    expect(store.getSession('task:t1')!.topicId).not.toBeNull();
    expect(port.createTopic).toHaveBeenCalledTimes(4);
  });
  it('rename failure is retried next sync', async () => {
    const { om, port, s } = mk();
    await s.sync();
    om.listTasks.mockResolvedValue([task({ runtime_state: 'idle' })] as any);
    port.renameTopic.mockRejectedValueOnce(new Error('x'));
    await s.sync(); await s.sync();
    expect(port.renameTopic).toHaveBeenCalledTimes(2);
  });
});

describe('lazy topics (#5)', () => {
  it('bootstrap with 50 done tasks creates no topics', async () => {
    const { om, port, store, s } = mk();
    om.listTasks.mockResolvedValue(Array.from({ length: 50 }, (_, i) => task({ id: `d${i}`, runtime_state: 'idle', workflow_status: 'done' })) as any);
    om.listChats.mockResolvedValue([]); om.listAgents.mockResolvedValue([]);
    const rows = await s.sync();
    expect(rows).toHaveLength(50);
    expect(port.createTopic).not.toHaveBeenCalled();
    expect(store.listSessions().every(r => r.topicId === null && r.status === 'done')).toBe(true);
  });
  it('a quiet idle task gets a topic only once it becomes active (running or inbox activity)', async () => {
    const { om, port, store, s } = mk();
    om.listChats.mockResolvedValue([]); om.listAgents.mockResolvedValue([]);
    om.listTasks.mockResolvedValue([task({ runtime_state: 'idle' })] as any);
    await s.sync();
    expect(port.createTopic).not.toHaveBeenCalled();
    om.inbox.mockResolvedValue({ needs_you: [], activity: [{ id: 't1' }] as any });
    await s.sync();
    expect(port.createTopic).toHaveBeenCalledTimes(1);
    expect(store.getSession('task:t1')!.topicId).toBe(101);
  });
  it('a stopped chat without a topic stays topic-less; a running one gets a topic', async () => {
    const { om, port, s } = mk();
    om.listTasks.mockResolvedValue([]); om.listAgents.mockResolvedValue([]);
    om.listChats.mockResolvedValue([{ id: 'c2', task_id: null, status: 'stopped', label: 'old', harness_session_id: null, harness_id: 'claude-code', tmux_session: null, window_index: 0 }] as any);
    await s.sync();
    expect(port.createTopic).not.toHaveBeenCalled();
    om.listChats.mockResolvedValue([{ id: 'c2', task_id: null, status: 'running', label: 'old', harness_session_id: null, harness_id: 'claude-code', tmux_session: null, window_index: 0 }] as any);
    await s.sync();
    expect(port.createTopic).toHaveBeenCalledWith(-1, '🟢 old');
  });
  it('renaming a chat in the engine renames its topic to the new chat name', async () => {
    const { om, port, s } = mk();
    om.listTasks.mockResolvedValue([]); om.listAgents.mockResolvedValue([]);
    const chat = (label: string) => [{ id: 'c3', task_id: null, status: 'running', label, harness_session_id: null, harness_id: 'claude-code', tmux_session: null, window_index: 0 }] as any;
    om.listChats.mockResolvedValue(chat('first name'));
    await s.sync();
    expect(port.createTopic).toHaveBeenCalledWith(-1, '🟢 first name');
    om.listChats.mockResolvedValue(chat('Acme DNS fix'));
    await s.sync();
    expect(port.renameTopic).toHaveBeenCalledTimes(1);
    expect(port.renameTopic.mock.calls[0].slice(-1)[0]).toBe('🟢 Acme DNS fix');
  });
});
