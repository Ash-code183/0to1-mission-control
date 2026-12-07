import { describe, it, expect } from 'vitest'; import { EngineClient } from '../../src/engine/client.js';
const c = new EngineClient(process.env.MC_ENGINE_URL ?? 'http://127.0.0.1:7777');
describe('the engine contract', () => {
  it('tasks have the fields we use', async () => { const t = await c.listTasks(); for (const x of t) expect(x).toEqual(expect.objectContaining({ id: expect.any(String), runtime_state: expect.any(String), repo_path: expect.anything(), workers: expect.any(Array) })); });
  it('inbox shape', async () => { expect(await c.inbox()).toEqual(expect.objectContaining({ needs_you: expect.any(Array), activity: expect.any(Array) })); });
  it('chats have harness_session_id', async () => { for (const w of await c.listChats()) expect(w).toHaveProperty('harness_session_id'); });
  it('agents list', async () => { const a = await c.listAgents(); expect(a.find(x => x.name === 'HQ')).toBeTruthy(); });
  it('getTask honours include=workers,worktree', async () => { const t = await c.listTasks(); if (!t.length) return; const g = await c.getTask(t[0].id); expect(g.id).toBe(t[0].id); expect(Array.isArray(g.workers)).toBe(true); });
  it('events websocket opens', async () => { const url = (process.env.MC_ENGINE_URL ?? 'http://127.0.0.1:7777').replace('http', 'ws') + '/ws/events'; await new Promise<void>((res, rej) => { const w = new WebSocket(url); w.onopen = () => { w.close(); res(); }; w.onerror = () => rej(new Error('ws failed')); }); });
});
