import { TMUX_PREFIX as P } from '../src/engine/names.js';
import { describe, it, expect, vi } from 'vitest';
import { EngineClient, EngineError } from '../src/engine/client.js';
import { ReconnectingWs } from '../src/engine/ws.js';
import { Tmux } from '../src/engine/tmux.js';
const okJson = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
describe('EngineClient', () => {
  it('lists tasks', async () => {
    const f = vi.fn(() => okJson([{ id: 't1' }])); const c = new EngineClient('http://x', f as any);
    expect(await c.listTasks()).toEqual([{ id: 't1' }]); expect(f).toHaveBeenCalledWith('http://x/api/tasks?include=workers', expect.anything());
  });
  it('posts task worker messages', async () => {
    const f = vi.fn(() => okJson({})); await new EngineClient('http://x', f as any).sendTaskMessage('t', 'w', 'hi');
    expect(f).toHaveBeenCalledWith('http://x/api/tasks/t/workers/w/message', expect.objectContaining({ method: 'POST', body: JSON.stringify({ message: 'hi' }) }));
  });
  it('throws EngineError on 500', async () => {
    const f = vi.fn(() => Promise.resolve(new Response('boom', { status: 500 })));
    await expect(new EngineClient('http://x', f as any).listAgents()).rejects.toBeInstanceOf(EngineError);
  });
  it('closeTask uses PATCH /api/tasks/:id {runtime_state:idle} like the CLI close-task', async () => {
    const f = vi.fn(() => okJson({ id: 't' })); await new EngineClient('http://x', f as any).closeTask('t');
    expect(f).toHaveBeenCalledWith('http://x/api/tasks/t', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ runtime_state: 'idle' }) }));
  });
  it('times out a hung request as EngineError status 0', async () => {
    const f = vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal!.addEventListener('abort', () => rej(init.signal!.reason));
    }));
    const err = await new EngineClient('http://x', f as any, 20).listTasks().catch(e => e);
    expect(err).toBeInstanceOf(EngineError);
    expect(err.status).toBe(0);
    expect(f.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
  it('passes a 10 s timeout signal by default', async () => {
    const f = vi.fn(() => okJson([])); await new EngineClient('http://x', f as any).listTasks();
    expect((f.mock.calls[0] as any)[1].signal).toBeInstanceOf(AbortSignal);
  });
  it('getTask requests workers+worktree includes', async () => {
    const f = vi.fn(() => okJson({ id: 't' })); await new EngineClient('http://x', f as any).getTask('t');
    expect(f).toHaveBeenCalledWith('http://x/api/tasks/t?include=workers,worktree', expect.anything());
  });
});
describe('ReconnectingWs', () => {
  it('parses frames and reconnects after close', async () => {
    const sockets: any[] = [];
    class FakeWs { onopen: any; onmessage: any; onclose: any; onerror: any; readyState = 1; sent: string[] = []; constructor() { sockets.push(this); setTimeout(() => this.onopen?.(), 0); } send(s: string) { this.sent.push(s); } close() { this.onclose?.(); } }
    const got: unknown[] = []; const w = new ReconnectingWs('ws://x', d => got.push(d), { minDelayMs: 5, maxDelayMs: 5, WebSocketImpl: FakeWs as any });
    w.start(); await new Promise(r => setTimeout(r, 10));
    sockets[0].onmessage({ data: '{"type":"task:updated"}' }); expect(got).toEqual([{ type: 'task:updated' }]);
    sockets[0].onclose(); await new Promise(r => setTimeout(r, 20)); expect(sockets.length).toBe(2); w.close();
  });
});
describe('ReconnectingWs resilience', () => {
  it('retries when construction throws', async () => {
    let n = 0; const sockets: any[] = [];
    class FlakyWs { onopen: any; onmessage: any; onclose: any; onerror: any; readyState = 1; constructor() { if (n++ === 0) throw new Error('boom'); sockets.push(this); } send() {} close() {} }
    const w = new ReconnectingWs('ws://x', () => {}, { minDelayMs: 5, maxDelayMs: 5, WebSocketImpl: FlakyWs as any });
    w.start(); await new Promise(r => setTimeout(r, 40)); expect(sockets.length).toBe(1); w.close();
  });
});
describe('EngineClient non-JSON', () => {
  it('throws EngineError on non-JSON 200', async () => {
    const f = vi.fn(() => Promise.resolve(new Response('<html>', { status: 200 })));
    await expect(new EngineClient('http://x', f as any).listAgents()).rejects.toBeInstanceOf(EngineError);
  });
});
describe('Tmux', () => {
  it('pastes literal text then Enter', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' })); const t = new Tmux('tmux', '/s', run as any);
    await t.paste(P + '-chat-x:0', 'hello <b>');
    expect(run.mock.calls[0]).toEqual(['tmux', ['-S', '/s', 'send-keys', '-t', P + '-chat-x:0', '-l', '--', 'hello <b>']]);
    expect(run.mock.calls[1]).toEqual(['tmux', ['-S', '/s', 'send-keys', '-t', P + '-chat-x:0', 'Enter']]);
  });
});
