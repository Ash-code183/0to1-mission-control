import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Store, SessionRow } from './store.js';
import type { EngineClient } from './engine/client.js';
import type { InputRouter } from './input.js';
import type { Sessions } from './sessions.js';
import type { Button } from './telegram/port.js';
import { can, visibleProjects } from './authz.js';
import { escapeHtml, redact, statusEmoji } from './format.js';

export type Reply = { html: string; buttons?: Button[][] };
export type ButtonReply = { toast?: string; html?: string; buttons?: Button[][] };
export type Runner = (cmd: string, args: string[], o?: { timeoutMs?: number }) => Promise<string>;

export interface CommandsDeps {
  store: Store;
  ownerId: number;
  om: Pick<EngineClient, 'createTask' | 'createChat' | 'closeTask' | 'stopChat' | 'listTasks'> & Partial<Pick<EngineClient, 'usage'>>;
  input: Pick<InputRouter, 'submit'>;
  sessions: Pick<Sessions, 'sync'>;
  runner?: Runner;
  projectsRoot?: string;
  modelUsageLog?: string;
  /** Router status binary for /limits (default `mc-route`). */
  routerBin?: string;
  /** Engine CLI binary (default `mc-engine`). */
  engineBin?: string;
  now?: () => number;
}

const MODELS = ['opus', 'cursor', 'mesh:flash', 'mesh:deepseek'] as const;
const MODEL_USAGE = '/model <opus|cursor|mesh:flash|mesh:deepseek>';
const GRANT_USAGE = 'Usage: /grant @username operator|viewer repo:/path|agent:id|chats\nOwner role: /grant @username owner *';
const defaultRunner: Runner = (cmd, args, o) => new Promise((res, rej) => execFile(cmd, args, { timeout: o?.timeoutMs ?? 10_000 }, (e, out) => (e ? rej(e) : res(String(out)))));
const LIMITS_TIMEOUT_MS = 5_000;
const PRE_MAX = 3500; // one <pre> must fit in one Telegram message (the port splits longer text, which would break the tag)

const WIZ_TTL_MS = 600_000;
const DM_MAX = 30;
const CANCEL: Button[] = [{ text: '❌ Cancel', data: 'nw:cancel' }];
interface Wizard { startedAt: number; step: 'kind' | 'repo' | 'model' | 'confirm' | 'prompt'; chatId: number; threadId?: number | null; kind?: 'task' | 'chat'; repo?: string; model?: string }

export class Commands {
  constructor(private d: CommandsDeps) {}

  private get home() { return process.env.HOME ?? ''; }
  private isOwner(u: number) { return u === this.d.ownerId; }
  private btn = (text: string, data: string): Button[] => [{ text, data }];

  /** Reads the last synced rows (never awaits the engine) and kicks off a background refresh. */
  private async visible(userId: number): Promise<SessionRow[]> {
    void Promise.resolve().then(() => this.d.sessions.sync()).catch(() => { /* reported by the sync loop */ });
    const rows = this.d.store.listSessions();
    const v = visibleProjects(this.d.store, this.d.ownerId, userId);
    return v === '*' ? rows : rows.filter(r => v.includes(r.project));
  }

  private row(r: SessionRow) { return `${statusEmoji(r.status)} <code>${escapeHtml(r.key)}</code> ${escapeHtml(redact(r.title))}`; }

  /** In a DM: done sessions are hidden and at most DM_MAX rows/buttons are shown, then "+N more". */
  private list(rows: SessionRow[], empty: string, dm: boolean): Reply {
    if (dm) rows = rows.filter(r => r.status !== 'done');
    if (!rows.length) return { html: empty };
    const shown = dm ? rows.slice(0, DM_MAX) : rows;
    const more = rows.length - shown.length;
    const html = shown.map(r => this.row(r)).join('\n') + (more > 0 ? `\n+${more} more` : '');
    return { html, buttons: dm ? shown.map(r => this.btn(`${statusEmoji(r.status)} ${redact(r.title)}`.slice(0, 40), `sw:${r.key}`)) : undefined };
  }

  async handle(userId: number, chatId: number, threadId: number | null, text: string): Promise<Reply | null> {
    const m = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return null;
    const cmd = m[1].toLowerCase(); const arg = (m[2] ?? '').trim(); const dm = chatId === userId && threadId === null;
    switch (cmd) {
      case 'start': case 'help': return { html: '/whoami · /inbox · /tasks · /chats · /agents · /status\n/switch (DM) · /stop · /new · /cost · /limits · /model\n/grant @user role project · /revoke @user project (owner)' };
      case 'whoami': return this.whoami(userId);
      case 'inbox': return this.list((await this.visible(userId)).filter(r => r.status === 'needs_you' || r.status === 'failed'), 'Nothing needs you.', dm);
      case 'tasks': return this.list((await this.visible(userId)).filter(r => r.kind === 'task'), 'No tasks.', dm);
      case 'chats': return this.list((await this.visible(userId)).filter(r => r.kind === 'chat'), 'No chats.', dm);
      case 'agents': return this.list((await this.visible(userId)).filter(r => r.kind === 'agent'), 'No agents.', dm);
      case 'status': return this.status(userId);
      case 'switch': return dm ? this.list(await this.visible(userId), 'No sessions available.', true) : { html: 'Use /switch in a DM with me.' };
      case 'stop': return this.stopPicker(userId);
      case 'new': return this.newWizard(userId, chatId, threadId);
      case 'cancel': { const had = !!this.getWiz(userId); this.setWiz(userId, null); return { html: had ? 'Cancelled.' : 'Nothing to cancel.' }; }
      case 'cost': return this.cost(userId);
      case 'limits': return this.limits();
      case 'model': return this.model(userId, arg);
      case 'grant': return this.grant(userId, arg);
      case 'revoke': return this.revoke(userId, arg);
      default: return null;
    }
  }

  private whoami(userId: number): Reply {
    const roles = this.d.store.rolesOf(userId).map(r => `${escapeHtml(r.project)} · ${r.role}`);
    if (this.isOwner(userId)) roles.unshift('owner (global)');
    return { html: `You are <code>${userId}</code>\n${roles.length ? roles.join('\n') : 'No roles yet.'}` };
  }

  private async status(userId: number): Promise<Reply> {
    const rows = await this.visible(userId);
    const n = new Map<string, number>(); for (const r of rows) n.set(r.status, (n.get(r.status) ?? 0) + 1);
    return { html: rows.length ? [...n].map(([s, c]) => `${statusEmoji(s as SessionRow['status'])} ${s}: ${c}`).join('\n') : 'No sessions.' };
  }

  private async stopPicker(userId: number): Promise<Reply> {
    const rows = (await this.visible(userId)).filter(r => r.kind !== 'agent' && can(this.d.store, this.d.ownerId, userId, 'write', r.project) && r.status !== 'done');
    if (!rows.length) return { html: 'Nothing you can stop.' };
    return { html: 'Stop which session?', buttons: rows.map(r => this.btn(`⏹ ${redact(r.title)}`.slice(0, 40), `st:${r.key}`)) };
  }

  private async cost(userId: number): Promise<Reply> {
    const lines: string[] = []; const totals = new Map<string, number>();
    for (const r of (await this.visible(userId)).filter(x => x.kind === 'agent' && x.convId)) {
      try {
        const u = await this.d.om.usage?.(r.convId!);
        const nums = Object.entries((u && typeof u === 'object' ? u : {}) as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number');
        for (const [k, v] of nums) totals.set(k, (totals.get(k) ?? 0) + v);
        lines.push(`${escapeHtml(redact(r.title))}: ${nums.map(([k, v]) => `${escapeHtml(k)}=${v}`).join(' ') || 'n/a'}`);
      } catch { lines.push(`${escapeHtml(redact(r.title))}: usage unavailable`); }
    }
    if (totals.size) lines.push(`<b>Total</b>: ${[...totals].map(([k, v]) => `${escapeHtml(k)}=${+v.toFixed(4)}`).join(' ')}`);
    lines.push(`Mesh launches (24h): ${this.meshLaunches()}`);
    return { html: lines.join('\n') };
  }

  private meshLaunches(): number {
    const since = (this.d.now?.() ?? Date.now()) - 86_400_000;
    let txt: string; try { txt = readFileSync(this.d.modelUsageLog ?? `${this.home}/.0to1/logs/model-usage.log`, 'utf8'); } catch { return 0; }
    return txt.split('\n').filter(l => { const f = l.split('\t'); const t = Date.parse(f[0]); return !isNaN(t) && t >= since && f.slice(1).some(x => x.startsWith('model=mesh')); }).length;
  }

  /** Router status (no shell, 5 s timeout) in a <pre>; any failure is a one-line error. Same authz as /status: any known user. */
  private async limits(): Promise<Reply> {
    let raw: string;
    try { raw = await (this.d.runner ?? defaultRunner)(this.d.routerBin ?? 'mc-route', ['status'], { timeoutMs: LIMITS_TIMEOUT_MS }); }
    catch (e) {
      const err = e as Error & { killed?: boolean; signal?: string | null };
      // execFile's message is "Command failed: …\n<stderr>": prefer the stderr line, it carries the reason.
      const lines = redact(String(err?.message ?? e)).split('\n').map(s => s.trim()).filter(Boolean);
      const reason = err?.killed && err.signal ? `timed out after ${LIMITS_TIMEOUT_MS / 1000} s` : lines.find(l => !l.startsWith('Command failed:')) ?? lines[0] ?? 'unknown error';
      return { html: `⚠️ router status failed: ${escapeHtml(reason)}` };
    }
    raw = redact(raw).trim() || '(no output)';
    raw = raw.slice(0, PRE_MAX);
    while (escapeHtml(raw).length > PRE_MAX) raw = raw.slice(0, Math.floor(raw.length * 0.8));
    return { html: `<pre>${escapeHtml(raw)}</pre>` };
  }

  private model(userId: number, arg: string): Reply {
    const cur = this.d.store.getKv(`model:${userId}`) ?? 'opus';
    if (!arg) return { html: `Default model: <b>${escapeHtml(cur)}</b>\nChange: ${escapeHtml(MODEL_USAGE)}` };
    if (!(MODELS as readonly string[]).includes(arg)) return { html: `Unknown model. Usage: ${escapeHtml(MODEL_USAGE)}` };
    this.d.store.setKv(`model:${userId}`, arg);
    return { html: `Default model set to <b>${escapeHtml(arg)}</b>.` };
  }

  private resolveUser(name: string): number | 'ambiguous' | undefined {
    const n = name.replace(/^@/, '').toLowerCase();
    if (/^\d+$/.test(n)) return Number(n);
    const m = this.d.store.users().filter(u => u.username?.toLowerCase() === n);
    return m.length > 1 ? 'ambiguous' : m[0]?.userId;
  }
  private unresolved(name: string, uid: number | 'ambiguous' | undefined): string | null {
    const h = escapeHtml('@' + name.replace(/^@/, ''));
    if (uid === 'ambiguous') return `${h} matches more than one user — use their numeric id`;
    return uid === undefined ? `I don't know ${h} yet — ask them to message the bot once.` : null;
  }
  private validProject(p: string) { return p === '*' || p === 'chats' || /^(repo|agent):.+/.test(p); }

  private grant(userId: number, arg: string): Reply {
    if (!this.isOwner(userId)) return { html: 'Only the owner can grant roles.' };
    const [name, role, project, ...extra] = arg.split(/\s+/);
    const okRole = role === 'owner' ? project === '*' : (role === 'operator' || role === 'viewer') && !!project && project !== '*';
    if (!name || extra.length || !okRole || !this.validProject(project)) return { html: escapeHtml(GRANT_USAGE) };
    const uid = this.resolveUser(name);
    const bad = this.unresolved(name, uid); if (bad || typeof uid !== 'number') return { html: bad! };
    this.d.store.setRole(uid, project, role as 'owner' | 'operator' | 'viewer');
    this.d.store.audit(userId, 'grant', `${uid} ${project} ${role}`);
    return { html: `Granted ${role} on <code>${escapeHtml(project)}</code> to ${escapeHtml('@' + name.replace(/^@/, ''))}.` };
  }

  private revoke(userId: number, arg: string): Reply {
    if (!this.isOwner(userId)) return { html: 'Only the owner can revoke roles.' };
    const [name, project, ...extra] = arg.split(/\s+/);
    if (!name || !project || extra.length || !this.validProject(project)) return { html: 'Usage: /revoke @username project' };
    const uid = this.resolveUser(name);
    const bad = this.unresolved(name, uid); if (bad || typeof uid !== 'number') return { html: bad! };
    if (!this.d.store.rolesOf(uid).some(r => r.project === project)) return { html: 'No such role.' };
    this.d.store.removeRole(uid, project);
    this.d.store.audit(userId, 'revoke', `${uid} ${project}`);
    return { html: `Revoked <code>${escapeHtml(project)}</code> from ${escapeHtml('@' + name.replace(/^@/, ''))}.` };
  }

  // ---- /new wizard ----
  private getWiz(u: number): Wizard | undefined {
    let w: Wizard | undefined;
    try { const v = this.d.store.getKv(`wizard:${u}`); w = v ? JSON.parse(v) : undefined; } catch { return undefined; }
    if (w && (this.d.now?.() ?? Date.now()) - (w.startedAt ?? 0) > WIZ_TTL_MS) { this.setWiz(u, null); return undefined; }
    return w;
  }
  private setWiz(u: number, w: Wizard | null) { this.d.store.setKv(`wizard:${u}`, w ? JSON.stringify(w) : ''); }

  private newWizard(userId: number, chatId: number, threadId: number | null): Reply {
    this.setWiz(userId, { step: 'kind', chatId, threadId, startedAt: this.d.now?.() ?? Date.now() });
    return { html: 'New session — what kind?', buttons: [[{ text: 'Task', data: 'nw:kind:task' }, ...(this.isOwner(userId) ? [{ text: 'Chat', data: 'nw:kind:chat' }] : [])], CANCEL] };
  }

  private async repoChoices(userId: number): Promise<string[]> {
    const set = new Set<string>();
    try { for (const t of await this.d.om.listTasks()) if (t.repo_path) set.add(t.repo_path); } catch { /* the engine down: fall back to dirs */ }
    const root = this.d.projectsRoot ?? `${this.home}/projects`;
    try { for (const n of readdirSync(root)) { const p = join(root, n); if (statSync(p).isDirectory() && !n.startsWith('.')) set.add(p); } } catch { /* no projects dir */ }
    return [...set].filter(p => can(this.d.store, this.d.ownerId, userId, 'write', `repo:${p}`));
  }

  private modelButtons(userId: number, kind: 'task' | 'chat'): Button[][] {
    const cur = this.d.store.getKv(`model:${userId}`) ?? 'opus';
    const ms = kind === 'chat' ? MODELS.filter(m => !m.startsWith('mesh')) : MODELS;
    return [...ms.map(m => this.btn(`${m === cur ? '✓ ' : ''}${m}`, `nw:model:${m}`)), CANCEL];
  }

  async handleButton(userId: number, data: string): Promise<ButtonReply> {
    const { store } = this.d;
    if (data.startsWith('sw:')) {
      const key = data.slice(3); const s = store.getSession(key);
      if (!s || !can(store, this.d.ownerId, userId, 'read', s.project)) return { toast: 'Not available.' };
      store.setKv(`active:${userId}`, key);
      return { toast: 'Switched.', html: `Active session: <code>${escapeHtml(key)}</code> ${escapeHtml(redact(s.title))}\nPlain messages here now go to it.` };
    }
    if (data.startsWith('st:')) {
      const s = store.getSession(data.slice(3));
      if (!s || !can(store, this.d.ownerId, userId, 'write', s.project)) return { toast: 'Not allowed.' };
      try {
        if (s.kind === 'task') await this.d.om.closeTask(s.refId); else if (s.kind === 'chat') await this.d.om.stopChat(s.refId); else return { toast: 'Agents cannot be stopped here.' };
      } catch (e) { return { toast: 'Stop failed.', html: `Stop failed: ${escapeHtml(redact(String((e as Error).message)))}` }; }
      store.audit(userId, 'stop', s.key);
      return { toast: 'Stopped.', html: `Stopped <code>${escapeHtml(s.key)}</code>.` };
    }
    if (data.startsWith('nw:')) return this.wizardButton(userId, data.slice(3));
    return { toast: 'Unknown action.' };
  }

  private async wizardButton(userId: number, rest: string): Promise<ButtonReply> {
    const { store } = this.d; const w = this.getWiz(userId);
    if (rest === 'cancel') { this.setWiz(userId, null); return { toast: 'Cancelled.', html: 'Cancelled.' }; }
    if (!w) return { toast: 'Wizard expired. Use /new.' };
    const i = rest.indexOf(':'); const step = rest.slice(0, i); const value = rest.slice(i + 1);
    if (step !== w.step) return { toast: 'That step has expired — start again with /new.' };
    if (step === 'kind' && (value === 'task' || value === 'chat')) {
      if (value === 'chat' && !this.isOwner(userId)) return { toast: 'Chats are owner-only.' };
      if (value === 'chat') { this.setWiz(userId, { ...w, step: 'model', kind: 'chat' }); return { html: this.modelPrompt(userId), buttons: this.modelButtons(userId, 'chat') }; }
      const repos = await this.repoChoices(userId);
      repos.forEach((p, n) => store.setKv(`pick:${userId}:${n}`, p));
      this.setWiz(userId, { ...w, step: 'repo', kind: 'task' });
      if (!repos.length) return { html: 'No repos available to you.' };
      return { html: 'Which repo?', buttons: [...repos.map((p, n) => this.btn(basename(p), `nw:repo:${n}`)), CANCEL] };
    }
    if (step === 'repo' && w.kind === 'task') {
      const repo = /^\d+$/.test(value) ? store.getKv(`pick:${userId}:${value}`) : undefined;
      if (!repo) return { toast: 'That step has expired — start again with /new.' };
      if (!can(store, this.d.ownerId, userId, 'write', `repo:${repo}`)) return { toast: 'Not allowed on that repo.' };
      this.setWiz(userId, { ...w, step: 'model', repo });
      return { html: this.modelPrompt(userId), buttons: this.modelButtons(userId, 'task') };
    }
    if (step === 'model' && (MODELS as readonly string[]).includes(value) && w.kind) {
      if (w.kind === 'chat' && value.startsWith('mesh')) return { toast: 'Mesh is not available for chats.' };
      if (value.startsWith('mesh:')) {
        this.setWiz(userId, { ...w, step: 'confirm', model: value });
        return { html: `Mesh is pay-per-token. Continue?`, buttons: [[{ text: 'Yes', data: 'nw:confirm:yes' }], CANCEL] };
      }
      this.setWiz(userId, { ...w, step: 'prompt', model: value });
      return { html: 'Send the prompt as your next message (or /cancel).', buttons: [CANCEL] };
    }
    if (step === 'confirm') {
      if (value !== 'yes') { this.setWiz(userId, null); return { html: 'Cancelled.' }; }
      this.setWiz(userId, { ...w, step: 'prompt' });
      return { html: 'Send the prompt as your next message (or /cancel).', buttons: [CANCEL] };
    }
    return { toast: 'Unknown step.' };
  }

  private modelPrompt(userId: number) { return `Which model? Default: <b>${escapeHtml(this.d.store.getKv(`model:${userId}`) ?? 'opus')}</b>`; }

  private async baseBranch(repo: string): Promise<string> {
    try {
      const out = (await (this.d.runner ?? defaultRunner)(this.d.engineBin ?? 'mc-engine', ['default-branch', '--repo-path', repo, '--json'])).trim();
      let v: unknown = out; try { v = JSON.parse(out); } catch { /* bare string */ }
      const b = typeof v === 'string' ? v.trim() : (v as { branch?: unknown })?.branch;
      return typeof b === 'string' && b && !/\s/.test(b) ? b : 'main';
    } catch { return 'main'; }
  }

  async handleText(userId: number, chatId: number, threadId: number | null, text: string): Promise<{ html?: string } | null> {
    const { store } = this.d; const w = this.getWiz(userId);
    if (w?.step === 'prompt' && w.chatId === chatId && (w.threadId ?? null) === threadId && !text.startsWith('/')) {
      const model = w.model ?? 'opus'; const harness = model === 'cursor' ? { harness_id: 'cursor' } : {};
      try {
        if (w.kind === 'task' && w.repo) {
          if (!can(store, this.d.ownerId, userId, 'write', `repo:${w.repo}`)) { this.setWiz(userId, null); return { html: 'Not allowed on that repo.' }; }
          const title = text.split('\n')[0].slice(0, 60);
          const t = await this.d.om.createTask({ title, description: text, repo_path: w.repo, base_branch: await this.baseBranch(w.repo), initial_prompt: text, ...harness, ...(model.startsWith('mesh:') ? { model } : {}) });
          store.audit(userId, 'new_task', `${t?.id} ${w.repo} ${model}`);
          this.setWiz(userId, null);
          return { html: `Created task <code>${escapeHtml(String(t?.id ?? ''))}</code> in ${escapeHtml(basename(w.repo))}.` };
        }
        if (w.kind === 'chat') {
          if (!this.isOwner(userId)) { this.setWiz(userId, null); return { html: 'Chats are owner-only.' }; }
          const c = await this.d.om.createChat({ label: text.split('\n')[0].slice(0, 60), prompt: text, ...harness });
          store.audit(userId, 'new_chat', `${c?.id} ${model}`);
          this.setWiz(userId, null);
          return { html: `Created chat <code>${escapeHtml(String(c?.id ?? ''))}</code>.` };
        }
      } catch (e) { return { html: `Create failed: ${escapeHtml(redact(String((e as Error).message)))}\nSend the prompt again to retry.` }; }
      this.setWiz(userId, null);
      return null;
    }
    if (threadId !== null || chatId !== userId) return null;
    const key = store.getKv(`active:${userId}`);
    if (!key) return { html: 'Pick a session with /switch first.' };
    const r = await this.d.input.submit(userId, key, text);
    return { html: r === 'sent' ? 'Sent.' : r === 'queued' ? 'Queued until the current turn ends.' : 'Not allowed.' };
  }
}
