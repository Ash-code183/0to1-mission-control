import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { App } from '../src/app.js';
import { Store } from '../src/store.js';
import { transcriptPath } from '../src/progress/transcript.js';
import type { Config } from '../src/config.js';

const GROUP = -100777;
const OWNER = 1;

class FakeWs {
  static all: FakeWs[] = [];
  readyState = 0; sent: any[] = [];
  onopen: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}

function mkPort() {
  let n = 0;
  const msgs: { chatId: number; html: string; o: any; id: number }[] = [];
  return {
    msgs,
    send: vi.fn(async (chatId: number, html: string, o: any = {}) => { const id = ++n + 1000; msgs.push({ chatId, html, o, id }); return id; }),
    edit: vi.fn(async () => {}),
    createTopic: vi.fn(async () => ++n),
    renameTopic: vi.fn(async () => {}),
    closeTopic: vi.fn(async () => {}),
    reopenTopic: vi.fn(async () => {}),
    pin: vi.fn(async () => {}),
    answerCallback: vi.fn(async () => {}),
    react: vi.fn(async () => true),
  };
}

const worker = { id: 'w1', task_id: 't1', status: 'running', label: 'w', harness_session_id: 'sess1', harness_id: 'claude-code', tmux_session: 'eng-agent-t1', window_index: 0 };
function mkOm(o: { agents?: any[] } = {}) {
  return {
    listTasks: vi.fn(async () => [{ id: 't1', title: 'fix bug', runtime_state: 'running', workflow_status: 'in_progress', repo_path: '/r/app', tmux_session: 'eng-agent-t1', harness_id: 'claude-code', workers: [worker], worktree: '/wt/t1' }] as any[]),
    getTask: vi.fn(async () => ({ worktree: '/wt/t1', base_branch: 'main' })),
    inbox: vi.fn(async () => ({ needs_you: [], activity: [] })),
    listChats: vi.fn(async () => [] as any[]),
    listAgents: vi.fn(async () => o.agents ?? []),
    sendTaskMessage: vi.fn(async () => ({})),
    createTask: vi.fn(), createChat: vi.fn(), closeTask: vi.fn(), stopChat: vi.fn(), usage: vi.fn(),
  };
}

let dir: string;
const L = {
  user: (t: string) => ({ type: 'user', message: { role: 'user', content: t } }),
  tool: (id: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }] } }),
  result: (id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: 'ok' }] } }),
  end: (t: string) => ({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: t }] } }),
  dur: { type: 'system', subtype: 'turn_duration', durationMs: 10 },
  hook: { type: 'system', subtype: 'stop_hook_summary' },
};
const append = (p: string, ...lines: unknown[]) => appendFileSync(p, lines.map(l => JSON.stringify(l) + '\n').join(''));

function mk(o: { agents?: any[]; store?: Store; deps?: Record<string, unknown>; cfg?: Partial<Config> } = {}) {
  const port = mkPort(); const om = mkOm(o); const store = o.store ?? new Store(':memory:');
  const tmux = { paste: vi.fn(async () => {}), interrupt: vi.fn(async () => {}) };
  const cfg: Config = { token: 'FAKE:TOKEN', ownerId: OWNER, groupId: GROUP, engineUrl: 'http://127.0.0.1:1', tmuxSock: '/x.sock', tmuxBin: 'tmux', dbPath: ':memory:', claudeProjectsDir: join(dir, 'projects'), editIntervalMs: 0, routeLog: join(dir, 'route.log'), routerBin: 'mc-route', engineHome: join(dir, 'engine'), engineBin: 'mc-engine', modelUsageLog: join(dir, 'model-usage.log'), ...o.cfg };
  const app = new App(cfg, { port: port as any, om: om as any, tmux, store, WsImpl: FakeWs as any, bot: null, engineHome: join(dir, 'engine'), log: () => {}, runner: vi.fn(async () => ' a.ts | 2 +-\n'), ...o.deps });
  return { app, port, om, store, tmux, cfg };
}

const msg = (id: number, from: number, text: string, o: any = {}) => ({
  update_id: id,
  message: { message_id: 500 + id, date: 0, from: { id: from, is_bot: false, first_name: 'x', username: o.username }, chat: o.chat ?? { id: GROUP, type: 'supergroup' }, text,
    ...(o.thread ? { message_thread_id: o.thread, is_topic_message: true } : {}), ...(o.replyTo ? { reply_to_message: { message_id: o.replyTo, date: 0, chat: { id: GROUP, type: 'supergroup' } } } : {}) },
});

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mc-telegram-app-')); FakeWs.all = []; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

describe('App', () => {
  it('turn → one card, edits, one final message; queued input delivered after the turn ends', async () => {
    const { app, port, om, store, cfg } = mk();
    const tp = transcriptPath(cfg.claudeProjectsDir, '/wt/t1', 'sess1');
    mkdirSync(dirname(tp), { recursive: true }); writeFileSync(tp, '');
    await app.start();
    await app.sync();
    const row = store.getSession('task:t1')!;
    expect(row.topicId).toBeTypeOf('number');
    await app.poll(); // bootstrap on an empty transcript: nothing posted
    const topicMsgs = () => port.msgs.filter(m => m.chatId === GROUP && m.o?.threadId === row.topicId);
    expect(topicMsgs()).toHaveLength(0);

    append(tp, L.user('Run the tests'), L.tool('tu1'));
    await app.poll();
    const cards = () => topicMsgs().filter(m => JSON.stringify(m.o.buttons ?? []).includes('int:task:t1'));
    expect(cards()).toHaveLength(1);
    expect(JSON.stringify(cards()[0].o.buttons)).toContain('diff:task:t1');

    // input during the turn is queued
    await app.handleUpdate(msg(1, OWNER, 'also update the docs', { thread: row.topicId }) as any);
    expect(om.sendTaskMessage).not.toHaveBeenCalled();
    expect(port.msgs.some(m => m.html.includes('⏳'))).toBe(true);

    append(tp, L.result('tu1'), L.end('All tests pass & done.'), L.dur, L.hook);
    await app.poll();
    await vi.advanceTimersByTimeAsync(50);
    expect(cards()).toHaveLength(1);
    expect(port.edit.mock.calls.filter(c => c[1] === cards()[0].id).length).toBeGreaterThanOrEqual(1);
    const finals = () => topicMsgs().filter(m => m.html.includes('All tests pass &amp; done.'));
    expect(finals()).toHaveLength(1);
    expect(om.sendTaskMessage).toHaveBeenCalledTimes(1);
    expect(om.sendTaskMessage).toHaveBeenCalledWith('t1', 'w1', 'also update the docs');

    await app.poll();
    append(tp, L.hook); await app.poll();
    expect(finals()).toHaveLength(1);
    expect(store.getSession('task:t1')!.offset).toBeGreaterThan(0);
    await app.stop();

    // restart on the same store: no repost of the final message
    const b = mk({ store }); b.port.msgs.length = 0;
    await b.app.sync(); await b.app.poll();
    expect(b.port.msgs.filter(m => m.html.includes('All tests pass'))).toHaveLength(0);
    await b.app.stop();
  });

  it('posts lastText when the turn ends without end_turn', async () => {
    const { app, port, store, cfg } = mk();
    const tp = transcriptPath(cfg.claudeProjectsDir, '/wt/t1', 'sess1');
    mkdirSync(dirname(tp), { recursive: true }); writeFileSync(tp, '');
    await app.sync(); await app.poll();
    append(tp, L.user('go'), { type: 'assistant', message: { content: [{ type: 'text', text: 'partial <answer>' }] } }, L.dur);
    await app.poll();
    const t = store.getSession('task:t1')!.topicId;
    expect(port.msgs.filter(m => m.o?.threadId === t && m.html === 'partial &lt;answer&gt;')).toHaveLength(1);
    await app.stop();
  });

  it('drops a no-role user silently but records them', async () => {
    const { app, port, store } = mk();
    await app.handleUpdate(msg(1, 555, '/whoami', { username: 'eve', chat: { id: 555, type: 'private' } }) as any);
    await app.handleUpdate({ update_id: 2, callback_query: { id: 'cb1', from: { id: 555, is_bot: false, first_name: 'e', username: 'eve' }, chat_instance: 'x', data: 'st:task:t1' } } as any);
    expect(port.send).not.toHaveBeenCalled();
    expect(store.users()).toContainEqual({ userId: 555, username: 'eve' });
    await app.stop();
  });

  it('ignores a repeated update_id', async () => {
    const { app, port } = mk();
    const dm = { chat: { id: OWNER, type: 'private' } };
    await app.handleUpdate(msg(5, OWNER, '/whoami', dm) as any);
    await app.handleUpdate(msg(5, OWNER, '/whoami', dm) as any);
    expect(port.send).toHaveBeenCalledTimes(1);
    await app.stop();
  });

  it('a reply to a question card goes to Approvals, not to the agent as input', async () => {
    const { app, port, store } = mk({ agents: [{ id: 'a1', name: 'HQ', status: 'idle', session_id: 'conv1', channel: null }] });
    await app.start(); await app.sync();
    const ws = FakeWs.all.find(w => w.url.endsWith('/ws/orchestrator/conv1'))!;
    expect(ws).toBeDefined(); ws.open();
    ws.emit({ type: 'card', id: 'q1', command: 'ask', args: {}, kind: 'question', question: 'Which repo?' });
    await vi.advanceTimersByTimeAsync(10);
    const topic = store.getSession('agent:a1')!.topicId!;
    const card = port.msgs.find(m => m.chatId === GROUP && m.o?.threadId === topic && m.html.includes('Which repo?'))!;
    expect(card).toBeDefined();
    await app.handleUpdate(msg(9, OWNER, 'hello', { thread: topic, replyTo: card.id }) as any);
    expect(ws.sent).toContainEqual(expect.objectContaining({ type: 'card_decision', card_id: 'q1', decision: 'approve', respond_text: 'hello' }));
    expect(ws.sent.some(s => s.type === 'user_turn')).toBe(false);
    // a plain message (not a reply) is input
    await app.handleUpdate(msg(10, OWNER, 'hello', { thread: topic }) as any);
    expect(ws.sent).toContainEqual({ type: 'user_turn', text: 'hello' });
    await app.stop();
  });

  it('three consecutive sync failures produce exactly one unreachable notice; recovery edits it', async () => {
    const { app, port, om } = mk();
    await app.start();
    om.listTasks.mockRejectedValue(new Error('ECONNREFUSED'));
    for (let i = 0; i < 5; i++) await app.sync().catch(() => {});
    const notices = port.msgs.filter(m => m.html.includes('Mission Control unreachable'));
    expect(notices).toHaveLength(1);
    expect(port.pin).toHaveBeenCalledWith(GROUP, notices[0].id);
    om.listTasks.mockResolvedValue([]);
    await app.sync();
    expect(port.edit).toHaveBeenCalledWith(GROUP, notices[0].id, expect.stringContaining('reachable again'));
    await app.stop();
  });

  it('diff button posts a read-only diff stat; callback always answered', async () => {
    const { app, port } = mk();
    await app.sync();
    await app.handleUpdate({ update_id: 3, callback_query: { id: 'cb9', from: { id: OWNER, is_bot: false, first_name: 's' }, chat_instance: 'x', data: 'diff:task:t1', message: { message_id: 77, date: 0, chat: { id: GROUP, type: 'supergroup' }, message_thread_id: 4 } } } as any);
    expect(port.msgs.some(m => m.html.startsWith('<pre>') && m.html.includes('a.ts | 2 +-'))).toBe(true);
    expect(port.answerCallback).toHaveBeenCalledWith('cb9', expect.any(String));
    expect((app as any).runner).toHaveBeenCalledWith('git', ['-C', '/wt/t1', 'diff', '--stat', 'main...HEAD']);
    await app.stop();
  });

  describe('fix round 1', () => {
    const ts = (n: number) => ({ timestamp: new Date(Date.UTC(2026, 9, 14, 12, 0, n)).toISOString() });
    async function running(o: { store?: Store } = {}) {
      const ctx = mk(o);
      const tp = transcriptPath(ctx.cfg.claudeProjectsDir, '/wt/t1', 'sess1');
      mkdirSync(dirname(tp), { recursive: true });
      if (!o.store) writeFileSync(tp, '');
      await ctx.app.sync(); await ctx.app.poll();
      return { ...ctx, tp, topic: () => ctx.store.getSession('task:t1')!.topicId! };
    }
    const cardsIn = (port: ReturnType<typeof mkPort>) => port.msgs.filter(m => JSON.stringify(m.o?.buttons ?? []).includes('int:task:t1'));

    it('kill during the final send (even with a stale offset) → restart posts no second card or final', async () => {
      const a = await running();
      append(a.tp, { ...L.user('go'), ...ts(1) }, { ...L.tool('tu1'), ...ts(2) });
      await a.app.poll();
      const offBefore = a.store.getSession('task:t1')!.offset;
      a.port.send.mockImplementation((() => new Promise(() => {})) as any); // the final send never completes: process "killed" here
      append(a.tp, { ...L.result('tu1'), ...ts(3) }, { ...L.end('Answer one'), ...ts(4) }, { ...L.dur, ...ts(5) }, { ...L.hook, ...ts(6) });
      void a.app.poll();
      await vi.advanceTimersByTimeAsync(10);
      expect(a.port.send.mock.calls.filter(c => String(c[1]).includes('Answer one'))).toHaveLength(1);
      for (const offset of [a.store.getSession('task:t1')!.offset, offBefore]) {
        a.store.upsertSession({ ...a.store.getSession('task:t1')!, offset }); // worst case: offset from before the batch
        const b = mk({ store: a.store });
        await b.app.sync(); await b.app.poll();
        expect(cardsIn(b.port)).toHaveLength(0);
        expect(b.port.msgs.filter(m => m.html.includes('Answer one'))).toHaveLength(0);
      }
    });

    it('the engine reporting the task idle ends a wedged turn and delivers queued input', async () => {
      const a = await running();
      append(a.tp, L.user('go'), L.tool('tu1'));
      await a.app.poll();
      expect(await a.app.input.submit(OWNER, 'task:t1', 'next please')).toBe('queued');
      a.om.listTasks.mockResolvedValue([{ ...(await a.om.listTasks.getMockImplementation()!())[0], runtime_state: 'idle' }]);
      await a.app.sync();
      expect(a.om.sendTaskMessage).toHaveBeenCalledWith('t1', 'w1', 'next please');
      expect(await a.app.input.submit(OWNER, 'task:t1', 'more')).toBe('sent');
    });

    it('the interrupt marker ends the turn: queued input delivered, no final message, no new card', async () => {
      const a = await running();
      append(a.tp, L.user('go'), { type: 'assistant', message: { content: [{ type: 'text', text: 'working on it' }] } });
      await a.app.poll();
      await a.app.input.submit(OWNER, 'task:t1', 'queued msg');
      append(a.tp, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
      await a.app.poll();
      expect(a.om.sendTaskMessage).toHaveBeenCalledWith('t1', 'w1', 'queued msg');
      expect(cardsIn(a.port)).toHaveLength(1);
      expect(a.port.msgs.filter(m => m.html.includes('working on it') && !m.o?.buttons)).toHaveLength(0);
    });

    it('restart with a stale running turn and idle the engine status unwedges', async () => {
      const a = await running();
      append(a.tp, L.user('go'), L.tool('tu1'));
      await a.app.poll();
      await a.app.input.submit(OWNER, 'task:t1', 'left in queue');
      await a.app.stop();
      const b = mk({ store: a.store });
      b.om.listTasks.mockResolvedValue([{ ...(await b.om.listTasks.getMockImplementation()!())[0], runtime_state: 'idle' }]);
      await b.app.sync();
      expect(b.om.sendTaskMessage).toHaveBeenCalledWith('t1', 'w1', 'left in queue');
      expect(JSON.parse(b.store.getKv('turn:task:t1')!).finalPosted).toBe(true);
    });

    it('⏸ Interrupt with no new line in 15 s and an idle session ends the turn', async () => {
      const a = await running();
      append(a.tp, L.user('go'), L.tool('tu1'));
      await a.app.poll();
      await a.app.input.submit(OWNER, 'task:t1', 'after interrupt');
      await a.app.handleUpdate({ update_id: 40, callback_query: { id: 'cbi', from: { id: OWNER, is_bot: false, first_name: 's' }, chat_instance: 'x', data: 'int:task:t1' } } as any);
      expect(a.tmux.interrupt).toHaveBeenCalledWith('eng-agent-t1:0');
      a.om.listTasks.mockResolvedValue([{ ...(await a.om.listTasks.getMockImplementation()!())[0], runtime_state: 'idle' }]);
      await vi.advanceTimersByTimeAsync(14_000);
      expect(a.om.sendTaskMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(a.om.sendTaskMessage).toHaveBeenCalledWith('t1', 'w1', 'after interrupt');
    });

    it('unreachable notice is retried until sent once, and unpinned on recovery', async () => {
      const a = mk(); await a.app.start();
      (a.port as any).unpin = vi.fn(async () => {});
      a.om.listTasks.mockRejectedValue(new Error('down'));
      const orig = a.port.send.getMockImplementation()!;
      a.port.send.mockImplementation((async (c: number, h: string, o: any) => { if (h.includes('unreachable')) throw new Error('429'); return orig(c, h, o); }) as any);
      for (let i = 0; i < 3; i++) await a.app.sync().catch(() => {});
      a.port.send.mockImplementation(orig as any);
      for (let i = 0; i < 3; i++) await a.app.sync().catch(() => {});
      const n = a.port.msgs.filter(m => m.html.includes('Mission Control unreachable'));
      expect(n).toHaveLength(1);
      a.om.listTasks.mockResolvedValue([]);
      await a.app.sync();
      expect((a.port as any).unpin).toHaveBeenCalledWith(GROUP, n[0].id);
      await a.app.stop();
    });
  });

  describe('final review fixes', () => {
    const taskWith = (w: any) => [{ id: 't1', title: 'fix bug', runtime_state: 'running', workflow_status: 'in_progress', repo_path: '/r/app', tmux_session: 'eng-agent-t1', harness_id: 'claude-code', workers: [w], worktree: '/wt/t1' }];
    async function withHistory() {
      const ctx = mk();
      const tp = transcriptPath(ctx.cfg.claudeProjectsDir, '/wt/t1', 'sess1');
      mkdirSync(dirname(tp), { recursive: true }); writeFileSync(tp, '');
      await ctx.app.sync(); await ctx.app.poll();
      for (const t of ['one', 'two']) { append(tp, L.user(`q ${t}`), L.end(`Answer ${t}`), L.dur); await ctx.app.poll(); }
      expect(ctx.port.msgs.filter(m => m.html.startsWith('Answer'))).toHaveLength(2);
      return { ...ctx, tp };
    }

    it('#1 transcript path null and back → zero reposts', async () => {
      const a = await withHistory();
      const before = a.port.send.mock.calls.length;
      a.om.listTasks.mockResolvedValue(taskWith({ ...worker, harness_session_id: null }) as any);
      await a.app.sync(); await a.app.poll();
      expect(a.store.getSession('task:t1')!.transcriptPath).toBe(a.tp);
      a.om.listTasks.mockResolvedValue(taskWith(worker) as any);
      await a.app.sync(); await a.app.poll(); await a.app.poll();
      expect(a.port.send.mock.calls.slice(before).filter(c => String(c[1]).startsWith('Answer'))).toHaveLength(0);
      await a.app.stop();
    });

    it('#1 a real path change replays the new history silently, then follows new turns', async () => {
      const a = await withHistory();
      const tp2 = transcriptPath(a.cfg.claudeProjectsDir, '/wt/t1', 'sid2');
      append(tp2, L.user('old q'), L.end('Old answer in new file'), L.dur);
      const before = a.port.send.mock.calls.length;
      a.om.listTasks.mockResolvedValue(taskWith({ ...worker, harness_session_id: 'sid2' }) as any);
      await a.app.sync(); await a.app.poll();
      expect(a.store.getSession('task:t1')!.transcriptPath).toBe(tp2);
      expect(a.port.send.mock.calls.length).toBe(before);
      append(tp2, L.user('new q'), L.end('Fresh answer'), L.dur);
      await a.app.poll();
      expect(a.port.msgs.filter(m => m.html === 'Fresh answer')).toHaveLength(1);
      expect(a.port.msgs.filter(m => m.html.startsWith('Old answer') || m.html.startsWith('Answer one'))).toHaveLength(1); // only the original 'Answer one'
      await a.app.stop();
    });

    it('#2 duplicate update ids within 5 min are dropped (also across a restart); later re-use is processed', async () => {
      let t = 1_000_000;
      const a = mk({ deps: { now: () => t } });
      const dm = { chat: { id: OWNER, type: 'private' } };
      await a.app.handleUpdate(msg(5, OWNER, '/whoami', dm) as any);
      await a.app.handleUpdate(msg(5, OWNER, '/whoami', dm) as any);
      expect(a.port.send).toHaveBeenCalledTimes(1);
      const b = mk({ store: a.store, deps: { now: () => t } });
      await b.app.handleUpdate(msg(5, OWNER, '/whoami', dm) as any);
      expect(b.port.send).toHaveBeenCalledTimes(0);
      t += 5 * 60_000 + 1;
      await b.app.handleUpdate(msg(5, OWNER, '/whoami', dm) as any);
      expect(b.port.send).toHaveBeenCalledTimes(1);
    });

    it('#2 an update_id reset to a much lower value is processed and logged', async () => {
      const lines: string[] = [];
      const a = mk({ deps: { log: (l: string) => lines.push(l) } });
      const dm = { chat: { id: OWNER, type: 'private' } };
      await a.app.handleUpdate(msg(900_000, OWNER, '/whoami', dm) as any);
      await a.app.handleUpdate(msg(17, OWNER, '/whoami', dm) as any);
      await a.app.handleUpdate(msg(18, OWNER, '/whoami', dm) as any);
      expect(a.port.send).toHaveBeenCalledTimes(3);
      expect(lines.some(l => /update_id reset/.test(l))).toBe(true);
      expect(a.store.getKv('last_update_id')).toBe('18');
    });

    it('ignores /cmd@otherbot (not a command for us, not session input)', async () => {
      const a = mk({ deps: { botUsername: 'MyMission_bot' } });
      await a.app.sync();
      const topic = a.store.getSession('task:t1')!.topicId!;
      const dm = { chat: { id: OWNER, type: 'private' } };
      await a.app.handleUpdate(msg(1, OWNER, '/whoami@OtherBot', dm) as any);
      await a.app.handleUpdate(msg(2, OWNER, '/status@otherbot', { thread: topic }) as any);
      expect(a.port.send).toHaveBeenCalledTimes(0);
      expect(a.om.sendTaskMessage).not.toHaveBeenCalled();
      await a.app.handleUpdate(msg(3, OWNER, '/whoami@mymission_bot', dm) as any);
      expect(a.port.send).toHaveBeenCalledTimes(1);
    });

    it('#4 /new in the 📌 Control topic: buttons, then the prompt in Control creates the task', async () => {
      const a = mk(); await a.app.start();
      const ctrl = Number(a.store.getKv('control:topic'));
      a.om.createTask.mockResolvedValue({ id: 'n1' });
      await a.app.handleUpdate(msg(1, OWNER, '/new', { thread: ctrl }) as any);
      const cb = (id: number, data: string) => ({ update_id: id, callback_query: { id: `cb${id}`, from: { id: OWNER, is_bot: false, first_name: 's' }, chat_instance: 'x', data, message: { message_id: 1, date: 0, chat: { id: GROUP, type: 'supergroup' }, message_thread_id: ctrl } } });
      await a.app.handleUpdate(cb(2, 'nw:kind:task') as any);
      await a.app.handleUpdate(cb(3, 'nw:repo:0') as any);
      await a.app.handleUpdate(cb(4, 'nw:model:opus') as any);
      await a.app.handleUpdate(msg(5, OWNER, 'Fix the footer', { thread: ctrl }) as any);
      expect(a.om.createTask).toHaveBeenCalledWith(expect.objectContaining({ repo_path: '/r/app', initial_prompt: 'Fix the footer' }));
      await a.app.stop();
    });

    it('#8 final replies reach the DM of users whose active session it is (works without a group)', async () => {
      const a = mk({ cfg: { groupId: null } });
      a.store.setRole(7, 'repo:/r/app', 'viewer'); a.store.setUsername(7, 'v');
      a.store.setRole(8, 'repo:/other', 'operator'); a.store.setUsername(8, 'o');
      const tp = transcriptPath(a.cfg.claudeProjectsDir, '/wt/t1', 'sess1');
      mkdirSync(dirname(tp), { recursive: true }); writeFileSync(tp, '');
      await a.app.sync(); await a.app.poll();
      await a.app.commands.handleButton(OWNER, 'sw:task:t1');
      await a.app.commands.handleButton(7, 'sw:task:t1');
      a.store.setKv('active:8', 'task:t1'); // stale: no read access any more
      append(tp, L.user('go'), L.end('Done <ok>'), L.dur);
      await a.app.poll();
      const dm = (u: number) => a.port.msgs.filter(m => m.chatId === u && m.html.includes('Done &lt;ok&gt;'));
      expect(dm(OWNER)).toHaveLength(1);
      expect(dm(OWNER)[0].html).toBe('[app · fix bug]\nDone &lt;ok&gt;');
      expect(dm(7)).toHaveLength(1);
      expect(dm(8)).toHaveLength(0);
      await a.app.stop();
    });

    it('#8 agent messages reach the active DM too, deduped by event id (also across restarts)', async () => {
      const agents = [{ id: 'a1', name: 'HQ <1>', status: 'idle', session_id: 'conv1', channel: null }];
      const a = mk({ agents });
      await a.app.start(); await a.app.sync();
      a.store.setKv(`active:${OWNER}`, 'agent:a1');
      const ws = FakeWs.all.find(w => w.url.endsWith('/ws/orchestrator/conv1'))!; ws.open();
      ws.emit({ type: 'message', role: 'assistant', text: 'hi there', id: 'm1' });
      ws.emit({ type: 'message', role: 'assistant', text: 'hi there', id: 'm1' });
      await vi.advanceTimersByTimeAsync(10);
      expect(a.port.msgs.filter(m => m.chatId === OWNER && m.html === '[agent · HQ &lt;1&gt;]\nhi there')).toHaveLength(1);
      expect(a.port.msgs.filter(m => m.chatId === GROUP && m.html === 'hi there')).toHaveLength(1);
      await a.app.stop();
      const b = mk({ agents, store: a.store });
      await b.app.start(); await b.app.sync();
      const ws2 = FakeWs.all.filter(w => w.url.endsWith('/ws/orchestrator/conv1')).pop()!; ws2.open();
      ws2.emit({ type: 'message', role: 'assistant', text: 'hi there', id: 'm1' });
      ws2.emit({ type: 'message', role: 'assistant', text: 'new', id: 'm2' });
      await vi.advanceTimersByTimeAsync(10);
      expect(b.port.msgs.filter(m => m.html.includes('hi there'))).toHaveLength(0);
      expect(b.port.msgs.filter(m => m.html.endsWith('new'))).toHaveLength(2);
      await b.app.stop();
    });

    it('#9 a failed final send is kept in the outbox and retried on later polls, exactly once', async () => {
      const a = await (async () => { const c = mk(); const tp = transcriptPath(c.cfg.claudeProjectsDir, '/wt/t1', 'sess1'); mkdirSync(dirname(tp), { recursive: true }); writeFileSync(tp, ''); await c.app.sync(); await c.app.poll(); return { ...c, tp }; })();
      const orig = a.port.send.getMockImplementation()!;
      let fail = 2;
      a.port.send.mockImplementation((async (c: number, h: string, o: any) => { if (h.includes('Final!') && fail-- > 0) throw new Error('429 Too Many Requests'); return orig(c, h, o); }) as any);
      append(a.tp, L.user('go'), L.end('Final!'), L.dur);
      await a.app.poll();
      const finals = () => a.port.msgs.filter(m => m.html === 'Final!');
      expect(finals()).toHaveLength(0);
      expect(JSON.parse(a.store.getKv('turn:task:t1')!).finalPosted).toBe(true);
      expect(a.store.kvPrefix('outbox:')).toHaveLength(1);
      await a.app.poll(); // backoff not elapsed yet
      expect(a.port.send.mock.calls.filter(c => c[1] === 'Final!')).toHaveLength(1);
      (a.app as any).deps.now = () => Date.now() + 3_000;
      await a.app.poll(); // attempt 2 fails
      (a.app as any).deps.now = () => Date.now() + 60_000;
      await a.app.poll(); // attempt 3 succeeds
      await a.app.poll(); append(a.tp, L.hook); await a.app.poll();
      expect(finals()).toHaveLength(1);
      expect(a.store.kvPrefix('outbox:')).toHaveLength(0);
      await a.app.stop();
    });

    it('#9 card edit interval = max(editIntervalMs, 3000 x running sessions)', async () => {
      const a = mk({ cfg: { editIntervalMs: 1000 } });
      expect(a.app.cardIntervalMs()).toBe(1000);
      const prog = (a.app as any).progress as Map<string, any>;
      for (const k of ['a', 'b', 'c']) prog.set(k, { running: true });
      prog.set('d', { running: false });
      expect(a.app.cardIntervalMs()).toBe(9000);
      (a.app as any).agentBusy.set('agent:x', true);
      expect(a.app.cardIntervalMs()).toBe(12000);
    });

    it('#10 failed delivery: one notice, retried on each sync until delivered', async () => {
      const a = mk();
      await a.app.sync();
      const topic = a.store.getSession('task:t1')!.topicId!;
      a.om.sendTaskMessage.mockRejectedValue(new Error('engine 0: timeout'));
      await a.app.handleUpdate(msg(1, OWNER, 'please continue', { thread: topic }) as any);
      await a.app.sync(); await a.app.sync();
      const notices = a.port.msgs.filter(m => m.chatId === OWNER && m.html.includes("Couldn't deliver"));
      expect(notices).toHaveLength(1);
      expect(a.om.sendTaskMessage).toHaveBeenCalledTimes(3);
      a.om.sendTaskMessage.mockResolvedValue({});
      await a.app.sync();
      expect(a.om.sendTaskMessage).toHaveBeenLastCalledWith('t1', 'w1', 'please continue');
      expect(a.store.queueLength('task:t1')).toBe(0);
      await a.app.stop();
    });
  });

  describe('mc-route', () => {
    const RL = (cls: string, reason = 'opus exhausted') => `2026-10-15T10:00:00Z\tclass=${cls}\tharness=cursor\tmodel=claude-sonnet-5\tswitched=1\tdegraded=0\treason=${reason}\n`;
    const routeMsgs = (port: ReturnType<typeof mkPort>) => port.msgs.filter(m => m.html.startsWith('🔀'));

    it('tails route.log every 5 s and posts each new line to the 📌 Control topic; no backfill on first run', async () => {
      const a = mk();
      writeFileSync(a.cfg.routeLog, RL('old', 'before start'));
      await a.app.start();
      await vi.advanceTimersByTimeAsync(10);
      const control = Number(a.store.getKv('control:topic'));
      expect(control).toBeGreaterThan(0);
      expect(routeMsgs(a.port)).toHaveLength(0);
      appendFileSync(a.cfg.routeLog, RL('main') + RL('sub', 'a <b> & c'));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(routeMsgs(a.port)).toHaveLength(0); // not yet polled
      await vi.advanceTimersByTimeAsync(1_100);
      const posted = routeMsgs(a.port);
      expect(posted.map(m => m.html)).toEqual(['🔀 main → cursor/claude-sonnet-5 (opus exhausted)', '🔀 sub → cursor/claude-sonnet-5 (a &lt;b&gt; &amp; c)']);
      expect(posted.every(m => m.chatId === GROUP && m.o?.threadId === control)).toBe(true);
      await vi.advanceTimersByTimeAsync(5_100);
      expect(routeMsgs(a.port)).toHaveLength(2);
      await a.app.stop();
    });

    it('the log may not exist yet; a restart does not repost (offset persisted in the store)', async () => {
      const store = new Store(':memory:');
      const a = mk({ store });
      await a.app.start();
      await vi.advanceTimersByTimeAsync(10);
      expect(a.store.getKv('route:offset')).toBe('0');
      writeFileSync(a.cfg.routeLog, RL('main'));
      await vi.advanceTimersByTimeAsync(5_100);
      expect(routeMsgs(a.port)).toHaveLength(1);
      await a.app.stop();
      const b = mk({ store });
      await b.app.start();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(routeMsgs(b.port)).toHaveLength(0);
      appendFileSync(b.cfg.routeLog, RL('shell'));
      await vi.advanceTimersByTimeAsync(5_100);
      expect(routeMsgs(b.port).map(m => m.html)).toEqual(['🔀 shell → cursor/claude-sonnet-5 (opus exhausted)']);
      await b.app.stop();
    });

    it('uses the injected route reader (never the real home) and falls back to the owner DM without a group', async () => {
      const read = vi.fn((_p: string, offset: number) => ({ lines: offset === 0 ? [{ text: 'raw <line>', end: 11 }] : [], offset: 11 }));
      const a = mk({ cfg: { groupId: null }, deps: { routeFs: { size: () => 0, read } } });
      await a.app.start();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(read).toHaveBeenCalledWith(a.cfg.routeLog, 0);
      const dm = a.port.msgs.filter(m => m.chatId === OWNER && m.o?.threadId === undefined);
      expect(dm.map(m => m.html)).toEqual(['raw &lt;line&gt;']);
      await a.app.stop();
    });

    it('a failed Control post is kept in the outbox and retried, exactly once', async () => {
      let t = Date.now();
      const a = mk({ deps: { now: () => t } });
      await a.app.start();
      await vi.advanceTimersByTimeAsync(10);
      a.port.send.mockRejectedValueOnce(new Error('429'));
      writeFileSync(a.cfg.routeLog, RL('main'));
      await vi.advanceTimersByTimeAsync(5_100);
      expect(routeMsgs(a.port)).toHaveLength(0);
      expect(a.store.kvPrefix('outbox:route:')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000); // backoff not elapsed: still queued
      expect(routeMsgs(a.port)).toHaveLength(0);
      t += 60_000; // backoff elapsed; the poll loop drains the outbox
      await vi.advanceTimersByTimeAsync(1_100);
      expect(routeMsgs(a.port)).toHaveLength(1);
      expect(a.store.kvPrefix('outbox:route:')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(routeMsgs(a.port)).toHaveLength(1);
      await a.app.stop();
    });

    it('/limits in the Control topic runs mc-route status with a 5 s timeout', async () => {
      const runner = vi.fn(async (cmd: string) => cmd === 'mc-route' ? 'main: opus\nsub: sonnet' : '');
      const a = mk({ deps: { runner } });
      await a.app.start();
      await vi.advanceTimersByTimeAsync(10);
      const control = Number(a.store.getKv('control:topic'));
      await a.app.handleUpdate(msg(1, OWNER, '/limits', { thread: control }) as any);
      expect(runner).toHaveBeenCalledWith('mc-route', ['status'], { timeoutMs: 5_000 });
      expect(a.port.msgs.some(m => m.o?.threadId === control && m.html === '<pre>main: opus\nsub: sonnet</pre>')).toBe(true);
      await a.app.stop();
    });
  });
});
