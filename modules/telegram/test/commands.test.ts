import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Commands } from '../src/commands.js';
import { Store } from '../src/store.js';

function mk(extra: Record<string, unknown> = {}) {
  const store = new Store(':memory:');
  for (const [key, project] of [['task:t1', 'repo:/a'], ['task:t2', 'repo:/b']]) store.upsertSession({ key, kind: 'task', refId: key.slice(5), project, title: key, status: 'running', topicId: null, cardMsgId: null, transcriptPath: null, offset: 0, convId: null, tmuxTarget: null, workerId: 'w', updatedAt: 0 });
  store.upsertSession({ key: 'agent:a1', kind: 'agent', refId: 'a1', project: 'agent:a1', title: 'Atlas', status: 'idle', topicId: null, cardMsgId: null, transcriptPath: null, offset: 0, convId: 'c1', tmuxTarget: null, workerId: null, updatedAt: 0 });
  store.upsertSession({ key: 'chat:c9', kind: 'chat', refId: 'c9', project: 'chats', title: 'scratch', status: 'idle', topicId: null, cardMsgId: null, transcriptPath: null, offset: 0, convId: null, tmuxTarget: 't:0', workerId: null, updatedAt: 0 });
  store.setRole(3, 'repo:/a', 'viewer');
  store.setRole(4, 'repo:/a', 'operator');
  store.setUsername(3, 'Carol');
  const om = { createTask: vi.fn(async () => ({ id: 'n1' })), createChat: vi.fn(async () => ({ id: 'ch1' })), closeTask: vi.fn(), stopChat: vi.fn(), listTasks: vi.fn(async () => [{ repo_path: '/a' }, { repo_path: '/b' }]), usage: vi.fn(async () => ({ total_tokens: 100, cost_usd: 0.5, note: 'x' })) };
  const input = { submit: vi.fn(async () => 'sent') };
  const root = mkdtempSync(join(tmpdir(), 'mc-cmd-'));
  const c = new Commands({ store, ownerId: 1, om: om as any, input: input as any, sessions: { sync: vi.fn(async () => store.listSessions()) } as any, projectsRoot: root, modelUsageLog: join(root, 'nolog'), ...extra });
  return { store, om, input, c, root };
}

describe('Commands', () => {
  it('/whoami lists roles', async () => { const { c } = mk(); expect((await c.handle(3, 3, null, '/whoami'))!.html).toContain('repo:/a · viewer'); });
  it('viewer sees only their project in /tasks', async () => { const { c } = mk(); const r = (await c.handle(3, 3, null, '/tasks'))!; expect(r.html).toContain('task:t1'); expect(r.html).not.toContain('task:t2'); });
  it('only owner can grant', async () => { const { c } = mk(); expect((await c.handle(3, 3, null, '/grant @bob operator repo:/a'))!.html).toBe('Only the owner can grant roles.'); });
  it('/switch then plain DM text goes to the active session', async () => {
    const { c, input } = mk(); await c.handleButton(1, 'sw:task:t1'); await c.handleText(1, 1, null, 'hello');
    expect(input.submit).toHaveBeenCalledWith(1, 'task:t1', 'hello');
  });
  it('mesh model needs confirmation before createTask', async () => {
    const { c, om } = mk(); await c.handle(1, 1, null, '/new'); await c.handleButton(1, 'nw:kind:task'); await c.handleButton(1, 'nw:repo:0'); const r = await c.handleButton(1, 'nw:model:mesh:flash');
    expect(r.html).toMatch(/pay-per-token/); expect(om.createTask).not.toHaveBeenCalled();
    await c.handleButton(1, 'nw:confirm:yes'); await c.handleText(1, 1, null, 'Fix the footer'); expect(om.createTask).toHaveBeenCalledWith(expect.objectContaining({ repo_path: '/a', model: 'mesh:flash', initial_prompt: 'Fix the footer' }));
  });

  it('/grant: owner role only with *, bad role/project give usage', async () => {
    const { c, store } = mk();
    expect((await c.handle(1, 1, null, '/grant @carol owner repo:/a'))!.html).toContain('Usage');
    expect((await c.handle(1, 1, null, '/grant @carol operator *'))!.html).toContain('Usage');
    expect((await c.handle(1, 1, null, '/grant @carol god repo:/a'))!.html).toContain('Usage');
    expect((await c.handle(1, 1, null, '/grant @carol owner *'))!.html).toContain('Granted');
    expect(store.rolesOf(3)).toContainEqual({ project: '*', role: 'owner' });
    expect((await c.handle(1, 1, null, '/grant CAROL operator repo:/b'))!.html).toContain('Granted');
    expect(store.rolesOf(3)).toContainEqual({ project: 'repo:/b', role: 'operator' });
  });
  it('/grant unknown username', async () => {
    const { c } = mk(); expect((await c.handle(1, 1, null, '/grant @<x> viewer repo:/a'))!.html).toBe("I don't know @&lt;x&gt; yet — ask them to message the bot once.");
    expect((await c.handle(1, 1, null, '/grant @zed viewer repo:/a'))!.html).toBe("I don't know @zed yet — ask them to message the bot once.");
  });
  it('/revoke owner only and removes the role', async () => {
    const { c, store } = mk();
    expect((await c.handle(3, 3, null, '/revoke @carol repo:/a'))!.html).toBe('Only the owner can revoke roles.');
    expect((await c.handle(1, 1, null, '/revoke @carol repo:/a'))!.html).toContain('Revoked');
    expect(store.rolesOf(3)).toEqual([]);
  });
  it('/stop requires write', async () => {
    const { c, om } = mk();
    expect((await c.handle(3, 3, null, '/stop'))!.html).toBe('Nothing you can stop.');
    expect((await c.handleButton(3, 'st:task:t1')).toast).toBe('Not allowed.');
    expect(om.closeTask).not.toHaveBeenCalled();
    const r = (await c.handle(4, 4, null, '/stop'))!; expect(r.buttons).toEqual([[{ text: '⏹ task:t1', data: 'st:task:t1' }]]);
    await c.handleButton(4, 'st:task:t1'); expect(om.closeTask).toHaveBeenCalledWith('t1');
    await c.handleButton(1, 'st:chat:c9'); expect(om.stopChat).toHaveBeenCalledWith('c9');
  });
  it('/cost sums usage and counts mesh launches from the log', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mc-log-')); const log = join(root, 'm.log');
    const now = Date.parse('2026-10-14T12:00:00Z');
    writeFileSync(log, [`2026-10-14T10:00:00Z\tmodel=mesh:flash\tx`, `2026-10-14T11:00:00Z\tmodel=opus`, `2026-10-12T10:00:00Z\tmodel=mesh:flash`, `garbage`].join('\n'));
    const { c, om } = mk({ modelUsageLog: log, now: () => now });
    const r = (await c.handle(1, 1, null, '/cost'))!;
    expect(om.usage).toHaveBeenCalledWith('c1'); expect(r.html).toContain('total_tokens=100'); expect(r.html).toContain('Mesh launches (24h): 1');
    expect((await mk().c.handle(1, 1, null, '/cost'))!.html).toContain('Mesh launches (24h): 0');
  });
  it('/model shows, sets, validates, and the wizard preselects it', async () => {
    const { c, store } = mk();
    expect((await c.handle(1, 1, null, '/model'))!.html).toContain('opus');
    expect((await c.handle(1, 1, null, '/model gpt'))!.html).toContain('Unknown model');
    await c.handle(1, 1, null, '/model cursor'); expect(store.getKv('model:1')).toBe('cursor');
    await c.handle(1, 1, null, '/new'); await c.handleButton(1, 'nw:kind:task'); const r = await c.handleButton(1, 'nw:repo:0');
    expect(r.html).toContain('cursor'); expect(r.buttons!.flat().find(b => b.data === 'nw:model:cursor')!.text).toBe('✓ cursor');
  });
  it('repo picker uses short callback data via kv; cursor maps to harness_id', async () => {
    const { c, om, store, root } = mk();
    const long = '/very/long/' + 'x'.repeat(100) + '/repo';
    om.listTasks.mockResolvedValue([{ repo_path: long }, { repo_path: long }] as any);
    await c.handle(1, 1, null, '/new'); const r = await c.handleButton(1, 'nw:kind:task');
    const b = r.buttons!.flat().find(x => x.text === 'repo')!;
    expect(Buffer.byteLength(b.data)).toBeLessThanOrEqual(64); expect(r.buttons!.flat().length).toBe(2);
    expect(store.getKv('pick:1:0')).toBe(long);
    await c.handleButton(1, b.data); await c.handleButton(1, 'nw:model:cursor'); await c.handleText(1, 1, null, 'Do it');
    expect(om.createTask).toHaveBeenCalledWith(expect.objectContaining({ repo_path: long, harness_id: 'cursor' }));
    expect(om.createTask.mock.calls[0][0]).not.toHaveProperty('model'); void root;
  });
  it('base branch: parsed from runner, falls back to main on failure', async () => {
    for (const [runner, want] of [[async () => '{"branch":"develop"}', 'develop'], [async () => '"trunk"', 'trunk'], [async () => { throw new Error('nope'); }, 'main']] as const) {
      const { c, om } = mk({ runner });
      await c.handle(1, 1, null, '/new'); await c.handleButton(1, 'nw:kind:task'); await c.handleButton(1, 'nw:repo:0'); await c.handleButton(1, 'nw:model:opus'); await c.handleText(1, 1, null, 'go');
      expect(om.createTask).toHaveBeenCalledWith(expect.objectContaining({ base_branch: want }));
    }
  });
  it('/new: viewers cannot create, chats are owner-only, operator limited to own repo', async () => {
    const { c, om } = mk();
    await c.handle(3, 3, null, '/new'); expect((await c.handleButton(3, 'nw:kind:chat')).toast).toBe('Chats are owner-only.');
    expect((await c.handleButton(3, 'nw:kind:task')).html).toBe('No repos available to you.');
    await c.handle(4, 4, null, '/new'); await c.handleButton(4, 'nw:kind:task');
    expect((await c.handleButton(4, 'nw:repo:/b')).toast).toMatch(/expired/); expect((await c.handleButton(4, 'nw:repo:1')).toast).toMatch(/expired/);
    expect((await c.handleButton(4, 'nw:repo:0')).html).toContain('Which model');
    expect(om.createTask).not.toHaveBeenCalled();
  });
  it('/new chat as owner calls createChat', async () => {
    const { c, om } = mk(); await c.handle(1, 1, null, '/new'); await c.handleButton(1, 'nw:kind:chat'); await c.handleButton(1, 'nw:model:opus'); await c.handleText(1, 1, null, 'hi there');
    expect(om.createChat).toHaveBeenCalledWith({ label: 'hi there', prompt: 'hi there' });
  });
  it('DM text with no active session; group text never routed', async () => {
    const { c, input } = mk();
    expect((await c.handleText(1, 1, null, 'hello'))!.html).toBe('Pick a session with /switch first.');
    await c.handleButton(1, 'sw:task:t1');
    expect(await c.handleText(1, -100, null, 'x')).toBeNull(); expect(await c.handleText(1, 1, 5, 'x')).toBeNull();
    expect(input.submit).not.toHaveBeenCalled();
  });
  it('/switch refuses sessions the user cannot see', async () => {
    const { c, store } = mk(); expect((await c.handleButton(3, 'sw:task:t2')).toast).toBe('Not available.'); expect(store.getKv('active:3')).toBeUndefined();
  });

  it('wizard expires after 10 minutes: no task created, DM text routes to active session', async () => {
    let now = 1_000_000; const { c, om, input, store } = mk({ now: () => now });
    await c.handleButton(1, 'sw:task:t1');
    await c.handle(1, 1, null, '/new'); await c.handleButton(1, 'nw:kind:task'); await c.handleButton(1, 'nw:repo:0'); await c.handleButton(1, 'nw:model:opus');
    now += 11 * 60_000;
    await c.handleText(1, 1, null, 'late text');
    expect(om.createTask).not.toHaveBeenCalled(); expect(input.submit).toHaveBeenCalledWith(1, 'task:t1', 'late text');
    expect(store.getKv('wizard:1')).toBe('');
  });
  it('/cancel and cancel button clear the wizard; every step has a cancel button', async () => {
    const { c, om, input } = mk(); await c.handleButton(1, 'sw:task:t1');
    const r0 = await c.handle(1, 1, null, '/new'); expect(r0!.buttons!.flat().some(b => b.data === 'nw:cancel')).toBe(true);
    const r1 = await c.handleButton(1, 'nw:kind:task'); expect(r1.buttons!.flat().some(b => b.data === 'nw:cancel')).toBe(true);
    const r2 = await c.handleButton(1, 'nw:repo:0'); expect(r2.buttons!.flat().some(b => b.data === 'nw:cancel')).toBe(true);
    const r3 = await c.handleButton(1, 'nw:model:opus'); expect(r3.buttons!.flat().some(b => b.data === 'nw:cancel')).toBe(true);
    expect((await c.handle(1, 1, null, '/cancel'))!.html).toBe('Cancelled.');
    await c.handleText(1, 1, null, 'hello'); expect(om.createTask).not.toHaveBeenCalled(); expect(input.submit).toHaveBeenCalledWith(1, 'task:t1', 'hello');
    await c.handle(1, 1, null, '/new'); expect((await c.handleButton(1, 'nw:cancel')).html).toBe('Cancelled.');
    expect((await c.handleButton(1, 'nw:kind:task')).toast).toMatch(/expired/);
  });
  it('a slash command at the prompt step is not used as the prompt', async () => {
    const { c, om } = mk(); await c.handle(1, 1, null, '/new'); await c.handleButton(1, 'nw:kind:task'); await c.handleButton(1, 'nw:repo:0'); await c.handleButton(1, 'nw:model:opus');
    await c.handleText(1, 1, null, '/whoami'); expect(om.createTask).not.toHaveBeenCalled();
    await c.handleText(1, 1, null, 'real'); expect(om.createTask).toHaveBeenCalledTimes(1);
  });
  it('out-of-order wizard buttons are rejected and leave state unchanged', async () => {
    const { c, om, store } = mk(); await c.handle(1, 1, null, '/new');
    for (const d of ['nw:model:mesh:flash', 'nw:confirm:yes', 'nw:repo:0']) expect((await c.handleButton(1, d)).toast).toMatch(/expired/);
    expect(JSON.parse(store.getKv('wizard:1')!).step).toBe('kind');
    await c.handleButton(1, 'nw:kind:task'); expect((await c.handleButton(1, 'nw:kind:chat')).toast).toMatch(/expired/);
    await c.handleButton(1, 'nw:repo:0'); await c.handleButton(1, 'nw:model:mesh:flash');
    expect((await c.handleButton(1, 'nw:model:opus')).toast).toMatch(/expired/);
    await c.handleText(1, 1, null, 'x'); expect(om.createTask).not.toHaveBeenCalled();
  });
  it('username resolution: ambiguous refused, numeric id accepted; revoke of missing role', async () => {
    const { c, store } = mk(); store.setUsername(7, 'dup'); store.setUsername(8, 'DUP');
    expect((await c.handle(1, 1, null, '/grant @dup viewer repo:/a'))!.html).toBe('@dup matches more than one user — use their numeric id');
    expect((await c.handle(1, 1, null, '/grant 7 viewer repo:/a'))!.html).toContain('Granted'); expect(store.rolesOf(7)).toEqual([{ project: 'repo:/a', role: 'viewer' }]);
    expect((await c.handle(1, 1, null, '/revoke 7 repo:/a'))!.html).toContain('Revoked');
    expect((await c.handle(1, 1, null, '/revoke 7 repo:/a'))!.html).toBe('No such role.');
  });
});

describe('Commands never block on the engine', () => {
  it('/tasks answers from the store while a sync hangs, and triggers a background sync', async () => {
    const sync = vi.fn(() => new Promise<never>(() => {}));
    const { c } = mk({ sessions: { sync } });
    const r = await c.handle(1, 1, null, '/tasks');
    expect(r!.html).toContain('task:t1');
    await Promise.resolve(); await Promise.resolve();
    expect(sync).toHaveBeenCalled();
  });
  it('a failing background sync does not fail the command', async () => {
    const { c } = mk({ sessions: { sync: vi.fn(async () => { throw new Error('engine 0: timeout'); }) } });
    expect((await c.handle(1, 1, null, '/status'))!.html).toContain('running');
  });
});

describe('final review fixes', () => {
  it('#4 /new started in the Control topic completes from the Control topic', async () => {
    const { c, om } = mk(); const G = -100777, CTRL = 9;
    await c.handle(1, G, CTRL, '/new'); await c.handleButton(1, 'nw:kind:task'); await c.handleButton(1, 'nw:repo:0'); await c.handleButton(1, 'nw:model:opus');
    expect(await c.handleText(1, G, null, 'wrong thread')).toBeNull();
    expect(om.createTask).not.toHaveBeenCalled();
    const r = await c.handleText(1, G, CTRL, 'Fix the footer');
    expect(r!.html).toContain('Created task');
    expect(om.createTask).toHaveBeenCalledWith(expect.objectContaining({ repo_path: '/a', initial_prompt: 'Fix the footer' }));
  });
  it('DM /tasks and /switch hide done sessions and cap at 30 buttons with +N more', async () => {
    const { c, store } = mk();
    for (let i = 0; i < 40; i++) store.upsertSession({ key: `task:x${i}`, kind: 'task', refId: `x${i}`, project: 'repo:/a', title: `x${i}`, status: i < 5 ? 'done' : 'idle', topicId: null, cardMsgId: null, transcriptPath: null, offset: 0, convId: null, tmuxTarget: null, workerId: 'w', updatedAt: 0 });
    for (const cmd of ['/tasks', '/switch']) {
      const r = (await c.handle(1, 1, null, cmd))!;
      expect(r.buttons).toHaveLength(30);
      expect(r.buttons!.flat().some(b => /^✅/.test(b.text))).toBe(false);
      expect(r.html).toMatch(/\+\d+ more$/);
    }
    expect((await c.handle(1, 1, null, '/tasks'))!.html).toContain('+7 more'); // 2 + 35 not-done tasks
    expect((await c.handle(1, -5, null, '/tasks'))!.html).toContain('✅'); // group list unchanged
  });
});

describe('/limits (mc-route status)', () => {
  it('runs `mc-route status` through the injected runner with a 5 s timeout and replies in <pre>, escaped', async () => {
    const runner = vi.fn(async () => 'window  marks <opus>\nmain -> cursor & co\n');
    const { c } = mk({ runner });
    const r = (await c.handle(1, 1, null, '/limits'))!;
    expect(runner).toHaveBeenCalledWith('mc-route', ['status'], { timeoutMs: 5_000 });
    expect(r.html).toBe('<pre>window  marks &lt;opus&gt;\nmain -&gt; cursor &amp; co</pre>');
    expect(r.buttons).toBeUndefined();
  });
  it('uses the configured router binary', async () => {
    const runner = vi.fn(async () => 'ok');
    const { c } = mk({ runner, routerBin: '/opt/bin/mc-route' });
    await c.handle(1, 1, null, '/limits');
    expect(runner).toHaveBeenCalledWith('/opt/bin/mc-route', ['status'], { timeoutMs: 5_000 });
  });
  it('same authz as /status: any known user may ask; replies are not role-filtered', async () => {
    const runner = vi.fn(async () => 'all good');
    const { c } = mk({ runner });
    expect((await c.handle(3, 3, null, '/limits'))!.html).toBe('<pre>all good</pre>'); // viewer
    expect((await c.handle(4, -100, 9, '/limits'))!.html).toBe('<pre>all good</pre>'); // operator, in a group topic
  });
  it('on error replies with a one-line error (first line only, escaped, redacted)', async () => {
    const runner = vi.fn(async () => { throw new Error('spawn mc-route ENOENT <x>\nsecond line sk-ant-' + 'a'.repeat(30)); });
    const { c } = mk({ runner });
    const r = (await c.handle(1, 1, null, '/limits'))!;
    expect(r.html).toBe('⚠️ router status failed: spawn mc-route ENOENT &lt;x&gt;');
    expect(r.html).not.toContain('\n');
    const timeout = vi.fn(async () => { throw Object.assign(new Error('Command failed: mc-route status'), { killed: true, signal: 'SIGTERM' }); });
    expect((await mk({ runner: timeout }).c.handle(1, 1, null, '/limits'))!.html).toBe('⚠️ router status failed: timed out after 5 s');
    const exit1 = vi.fn(async () => { throw Object.assign(new Error('Command failed: mc-route status\nconfig.json: invalid JSON\nmore'), { code: 1, killed: false, signal: null }); });
    expect((await mk({ runner: exit1 }).c.handle(1, 1, null, '/limits'))!.html).toBe('⚠️ router status failed: config.json: invalid JSON');
    const bare = vi.fn(async () => { throw Object.assign(new Error('Command failed: mc-route status'), { code: 2, killed: false, signal: null }); });
    expect((await mk({ runner: bare }).c.handle(1, 1, null, '/limits'))!.html).toBe('⚠️ router status failed: Command failed: mc-route status');
  });
  it('empty output and oversized output are handled', async () => {
    expect((await mk({ runner: vi.fn(async () => '  \n') }).c.handle(1, 1, null, '/limits'))!.html).toBe('<pre>(no output)</pre>');
    const r = (await mk({ runner: vi.fn(async () => '&'.repeat(5000)) }).c.handle(1, 1, null, '/limits'))!;
    expect(r.html.length).toBeLessThanOrEqual(3500 + '<pre></pre>'.length);
    expect(r.html.startsWith('<pre>&amp;')).toBe(true);
  });
  it('/help lists /limits', async () => {
    expect((await mk().c.handle(1, 1, null, '/help'))!.html).toContain('/limits');
  });
});
