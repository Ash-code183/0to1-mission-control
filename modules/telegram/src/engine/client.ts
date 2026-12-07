import type { OmTask, OmWorker, OmAgent } from './types.js';
export class EngineError extends Error { constructor(public status: number, public body: string) { super(`engine ${status}: ${body.slice(0, 200)}`); } }
/** Every the engine request is bounded: a hung loopback call must never stall sync, commands or input. */
export const ENGINE_TIMEOUT_MS = 10_000;
export class EngineClient {
  constructor(private base: string, private f: typeof fetch = fetch, private timeoutMs = ENGINE_TIMEOUT_MS) {}
  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    let r: Response; let text: string;
    try {
      // the signal also bounds reading the body
      r = await this.f(`${this.base}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs), headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });
      text = await r.text();
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new EngineError(0, `timeout after ${this.timeoutMs} ms: ${path}`);
      throw e;
    }
    if (!r.ok) throw new EngineError(r.status, text);
    if (!text) return undefined as T;
    try { return JSON.parse(text) as T; } catch { throw new EngineError(r.status, text); }
  }
  listTasks() { return this.req<Array<OmTask & { workers?: OmWorker[]; worktree?: string | null; base_branch?: string }>>('/api/tasks?include=workers'); }
  getTask(id: string) { return this.req<OmTask & { workers?: OmWorker[]; worktree?: string }>(`/api/tasks/${encodeURIComponent(id)}?include=workers,worktree`); }
  inbox() { return this.req<{ needs_you: OmTask[]; activity: OmTask[] }>('/api/tasks/inbox'); }
  listChats() { return this.req<OmWorker[]>('/api/chats'); }
  createChat(b: { label: string; prompt?: string; harness_id?: string; cwd?: string }) { return this.req<OmWorker>('/api/chats', { method: 'POST', body: JSON.stringify(b) }); }
  stopChat(id: string) { return this.req<OmWorker>(`/api/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'stopped' }) }); }
  listAgents() { return this.req<OmAgent[]>('/api/agents'); }
  ensureAgentSession(id: string) { return this.req<{ id: string }>(`/api/agents/${encodeURIComponent(id)}/session`, { method: 'POST', body: '{}' }); }
  sendTaskMessage(taskId: string, workerId: string, text: string) { return this.req<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/workers/${encodeURIComponent(workerId)}/message`, { method: 'POST', body: JSON.stringify({ message: text }) }); }
  createTask(b: Record<string, unknown>) { return this.req<OmTask>('/api/tasks', { method: 'POST', body: JSON.stringify(b) }); }
  // Same call as the engine CLI close-task: PATCH /api/tasks/:id {runtime_state:'idle'}.
  closeTask(id: string) { return this.req<OmTask>(`/api/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ runtime_state: 'idle' }) }); }
  usage(convId: string) { return this.req<unknown>(`/api/orchestrator/conversations/${encodeURIComponent(convId)}/usage`); }
}
