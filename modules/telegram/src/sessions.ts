import { basename } from 'node:path';
import type { EngineClient } from './engine/client.js';
import type { OmTask, OmWorker } from './engine/types.js';
import { TMUX_PREFIX } from './engine/names.js';
import type { Store, SessionRow } from './store.js';
import type { TelegramPort } from './telegram/port.js';
import { topicTitle, type SessionStatus } from './format.js';
import { transcriptPath } from './progress/transcript.js';

export interface SessionsDeps {
  om: EngineClient;
  store: Store;
  port: TelegramPort;
  groupId: number | null;
  projectsDir: string;
  engineHome: string;
  onError?: (key: string, err: unknown) => void;
  now?: () => number;
}

type TaskRow = OmTask & { workers?: OmWorker[]; worktree?: string | null };
type Detail = { workers?: OmWorker[]; worktree?: string | null };
const GET_TASK_TTL_MS = 60_000;
const isFinal = (s: SessionStatus) => s === 'done' || s === 'failed';

export class Sessions {
  private detailCache = new Map<string, { at: number; v: Detail }>();
  constructor(private d: SessionsDeps) {}

  // Precedence (R15): needs_you > running > failed > done > idle.
  statusOf(task: OmTask, needsYou: ReadonlySet<string>): SessionStatus {
    if (needsYou.has(task.id)) return 'needs_you';
    if (task.runtime_state === 'running') return 'running';
    if (task.runtime_state === 'error') return 'failed';
    if (task.workflow_status === 'done') return 'done';
    return 'idle';
  }

  private now() { return (this.d.now ?? Date.now)(); }

  private async detail(t: TaskRow): Promise<Detail> {
    if (t.workers?.length && t.worktree) return t;
    if (t.runtime_state !== 'running') return t;
    const hit = this.detailCache.get(t.id);
    if (hit && this.now() - hit.at < GET_TASK_TTL_MS) return hit.v;
    try {
      const v = await this.d.om.getTask(t.id);
      this.detailCache.set(t.id, { at: this.now(), v });
      return v;
    } catch (e) {
      this.d.onError?.(`task:${t.id}`, e);
      this.detailCache.set(t.id, { at: this.now(), v: t });
      return t;
    }
  }

  async sync(): Promise<SessionRow[]> {
    const { om, store } = this.d;
    const [tasks, inbox, chats, agents] = await Promise.all([om.listTasks(), om.inbox(), om.listChats(), om.listAgents()]);
    const needsYou = new Set(inbox.needs_you.map(t => t.id));
    const activity = new Set((inbox.activity ?? []).map(t => t.id));
    const now = this.now();
    const fresh: Array<Omit<SessionRow, 'topicId' | 'cardMsgId' | 'offset'> & { label: string }> = [];

    for (const t of tasks) {
      const det = await this.detail(t);
      const w = det.workers?.[0];
      const wt = det.worktree ?? null;
      fresh.push({
        key: `task:${t.id}`, kind: 'task', refId: t.id, project: `repo:${t.repo_path}`, label: basename(t.repo_path),
        title: t.title, status: this.statusOf(t, needsYou),
        transcriptPath: w?.harness_session_id && wt ? transcriptPath(this.d.projectsDir, wt, w.harness_session_id) : null,
        convId: null, tmuxTarget: t.tmux_session && w ? `${t.tmux_session}:${w.window_index}` : null,
        workerId: w?.id ?? null, updatedAt: now,
      });
    }
    for (const c of chats.filter(c => c.task_id === null)) {
      fresh.push({
        key: `chat:${c.id}`, kind: 'chat', refId: c.id, project: 'chats', label: '', title: c.label,
        status: c.status === 'running' ? 'running' : c.status === 'stopped' ? 'done' : 'idle',
        transcriptPath: c.harness_session_id ? transcriptPath(this.d.projectsDir, `${this.d.engineHome}/chats/${c.id}`, c.harness_session_id) : null,
        convId: null, tmuxTarget: `${TMUX_PREFIX}-chat-${c.id}:0`, workerId: c.id, updatedAt: now,
      });
    }
    for (const a of agents) {
      fresh.push({
        key: `agent:${a.id}`, kind: 'agent', refId: a.id, project: `agent:${a.id}`, label: a.name, title: a.name,
        status: a.status === 'running' ? 'running' : 'idle',
        transcriptPath: null, convId: a.session_id ?? null, tmuxTarget: null, workerId: null, updatedAt: now,
      });
    }

    const out: SessionRow[] = [];
    const seen = new Set<string>();
    for (const f of fresh) {
      seen.add(f.key);
      const { label, ...rest } = f;
      const prev = store.getSession(f.key);
      // A transcript path that flaps to null (worker detail briefly missing) keeps the last known path and
      // offset; only a different non-null path is a real change (new Claude session), which restarts at 0.
      const transcriptPath = f.transcriptPath ?? prev?.transcriptPath ?? null;
      const row: SessionRow = {
        ...rest, transcriptPath, topicId: prev?.topicId ?? null, cardMsgId: prev?.cardMsgId ?? null,
        offset: prev && prev.transcriptPath === transcriptPath ? prev.offset : 0,
      };
      // Topics are created lazily: never for history (done/failed or quiet idle sessions), only once a
      // session is active. Agents keep permanent topics.
      const active = row.kind === 'agent' || row.status === 'running' || row.status === 'needs_you'
        || (row.status === 'idle' && row.kind === 'task' && activity.has(row.refId));
      if (row.topicId === null && !active) { store.upsertSession(row); out.push(row); continue; }
      out.push(await this.applyTopic(row, prev, label));
    }
    // Sessions that vanished from the engine: mark done and close their topic; keep the row.
    for (const prev of store.listSessions()) {
      if (seen.has(prev.key) || prev.status === 'done') continue;
      if (prev.topicId === null) { // no topic to close: just record the final state
        const gone = { ...prev, status: 'done' as SessionStatus, updatedAt: now };
        store.upsertSession(gone); out.push(gone); continue;
      }
      out.push(await this.applyTopic({ ...prev, status: 'done', updatedAt: now }, prev, this.labelOf(prev)));
    }
    return out;
  }

  private labelOf(r: SessionRow): string {
    return r.kind === 'task' ? basename(r.project.replace(/^repo:/, '')) : r.kind === 'chat' ? '' : r.title;
  }

  /** Applies topic create/rename/close/reopen and persists. On port failure the row is stored with
   *  its previous title/status so the same change is retried on the next sync. */
  private async applyTopic(row: SessionRow, prev: SessionRow | undefined, label: string): Promise<SessionRow> {
    const { port, groupId, store } = this.d;
    if (groupId === null) { store.upsertSession(row); return row; }
    const name = topicTitle(row.status, label, row.title);
    const prevLabel = prev ? this.labelOf(prev) : label;
    try {
      if (row.topicId === null) {
        row.topicId = await port.createTopic(groupId, name);
        store.upsertSession(row); // persist topicId immediately so a later failure never duplicates it
        if (isFinal(row.status)) await port.closeTopic(groupId, row.topicId);
      } else {
        const prevStatus = prev?.status ?? row.status;
        if (prev && topicTitle(prev.status, prevLabel, prev.title) !== name) await port.renameTopic(groupId, row.topicId, name);
        if (isFinal(row.status) && !isFinal(prevStatus)) await port.closeTopic(groupId, row.topicId);
        else if (!isFinal(row.status) && isFinal(prevStatus)) await port.reopenTopic(groupId, row.topicId);
      }
      store.upsertSession(row);
      return row;
    } catch (e) {
      (this.d.onError ?? ((k, err) => console.warn(`[sessions] topic sync failed for ${k}:`, err)))(row.key, e);
      // Keep the previously-synced title/status (or a non-final placeholder for a just-created topic)
      // so the same transition is detected and retried on the next sync.
      const kept = row.topicId === null ? row : { ...row, title: prev?.title ?? row.title, status: prev?.status ?? 'idle' as SessionStatus };
      store.upsertSession(kept);
      return kept;
    }
  }
}
