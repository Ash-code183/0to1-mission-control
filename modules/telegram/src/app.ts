import { execFile } from 'node:child_process';
import { Bot } from 'grammy';
import type { Update, Message, CallbackQuery } from 'grammy/types';
import type { Config } from './config.js';
import { Store, type SessionRow } from './store.js';
import { can } from './authz.js';
import { escapeHtml, redact } from './format.js';
import { EngineClient } from './engine/client.js';
import { Tmux } from './engine/tmux.js';
import { ReconnectingWs } from './engine/ws.js';
import type { ConvEvent } from './engine/types.js';
import { readNewLines, type TLine } from './progress/transcript.js';
import { applyLine, emptyProgress, isInterruptMarker, renderCard, type Progress } from './progress/model.js';
import type { TelegramPort, Button } from './telegram/port.js';
import { GrammyPort } from './telegram/grammy-port.js';
import { CardEditor } from './telegram/cards.js';
import { Sessions } from './sessions.js';
import { InputRouter } from './input.js';
import { ConvHub } from './conv.js';
import { Approvals, type ReplyResult } from './approvals.js';
import { Commands, type Runner } from './commands.js';
import { Notifier, projectLabel } from './notify.js';
import { RouteTail, type RouteFs } from './route.js';

/** The subset of grammY's Bot the app drives (lets tests run without Telegram). */
export interface BotLike {
  use(fn: (ctx: { update: Update }) => Promise<void>): unknown;
  catch(fn: (err: unknown) => void): unknown;
  start(o: { drop_pending_updates: boolean; allowed_updates: ('message' | 'callback_query')[] }): Promise<void>;
  stop(): Promise<void>;
}

export interface AppDeps {
  port?: TelegramPort;
  om?: EngineClient;
  tmux?: Pick<Tmux, 'paste' | 'interrupt'>;
  store?: Store;
  WsImpl?: typeof WebSocket;
  /** null = no Telegram long polling (tests feed handleUpdate directly). Default: grammY Bot(cfg.token). */
  bot?: BotLike | null;
  runner?: Runner;
  engineHome?: string;
  syncMs?: number;
  pollMs?: number;
  debounceMs?: number;
  /** route.log poll interval (default 5 s) and file access (tests inject a fake so the real home is never read). */
  routeMs?: number;
  routeFs?: RouteFs;
  log?: (line: string) => void;
  /** Bot @username (without @) for ignoring /cmd@otherbot; default: grammY botInfo once initialized. */
  botUsername?: string;
  now?: () => number;
  /** Called when long polling dies (e.g. 409 conflict); main.ts exits so systemd restarts us. */
  onFatal?: (err: unknown) => void;
}

/**
 * Per-session turn bookkeeping, persisted in kv `turn:<key>` together with the row offset BEFORE any
 * network send, so a restart neither reposts nor duplicates cards (R13). `startedAt` is the turn's
 * identity: the transcript line's own `timestamp` (ms), or its byte offset when absent — stable across
 * re-reads. `wallStart` is wall-clock time, used only for the elapsed display.
 */
/**
 * A durable outbound message (kv `outbox:<id>:<chatId>:<thread|dm>`). Written synchronously before any
 * send; deleted once Telegram accepts it; on error retried with backoff on later polls (up to 24 h).
 * `inflight` is persisted before the send: an entry still marked inflight when a new drain starts was
 * interrupted by a crash mid-send, so it is dropped rather than risk a duplicate (R13: at most once).
 */
interface OutItem { chatId: number; threadId?: number; html: string; createdAt: number; attempts: number; nextAt: number; inflight?: boolean }

interface TurnState { startedAt: number | null; wallStart?: number | null; endedAt: number | null; cardMsgId: number | null; finalPosted: boolean }

/** Stable turn identity for a line: its ISO `timestamp`, else its byte offset in the transcript. */
const lineId = (x: TLine): number => {
  const t = typeof x.v?.timestamp === 'string' ? Date.parse(x.v.timestamp) : NaN;
  return Number.isFinite(t) ? t : x.start;
};
const ACTIVE = new Set(['running', 'needs_you']);
const INTERRUPT_GRACE_MS = 15_000;

const UNREACHABLE_AFTER = 3;
const DUP_WINDOW_MS = 5 * 60_000;
const OUTBOX_MAX_AGE_MS = 24 * 3600_000;
const OUTBOX_MAX_BACKOFF_MS = 5 * 60_000;
const AGENT_SEEN_MAX = 500;
const CARD_EDIT_MS_PER_RUNNING = 3_000;
const DUP_MAX = 500;
const UPDATE_RESET_GAP = 1000;
const AGENT_IDLE = new Set(['idle', 'done', 'stopped', 'error', 'failed']);
const SAFE_REF = /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/;
const DIFF_MAX = 3500;
const REPLY_NOTICE: Record<Exclude<ReplyResult, 'not_card'>, string> = {
  answered: '✓ Answer sent.',
  denied: '🚫 Not allowed to answer this question.',
  already: 'This question was already answered.',
  offline: 'Mission Control offline — try again.',
  not_question: 'That card takes buttons, not replies.',
};
const errText = (e: unknown) => redact(e instanceof Error ? e.message : String(e));
const defaultRunner: Runner = (cmd, args, o) => new Promise((res, rej) =>
  execFile(cmd, args, { timeout: o?.timeoutMs ?? 10_000, maxBuffer: 1 << 20 }, (e, out) => (e ? rej(e) : res(String(out)))));
const ROUTE_POLL_MS = 5_000;

export class App {
  readonly store: Store;
  readonly port: TelegramPort;
  readonly om: EngineClient;
  readonly hub: ConvHub;
  readonly sessions: Sessions;
  readonly input: InputRouter;
  readonly approvals: Approvals;
  readonly commands: Commands;
  readonly cards: CardEditor;
  readonly route: RouteTail;
  notifier: Notifier;

  private bot: BotLike | null;
  private controlThreadId: number | null = null;
  private progress = new Map<string, Progress>();
  private agentBusy = new Map<string, boolean>();
  private convKey = new Map<string, string>();        // convId -> session key
  private timers: ReturnType<typeof setInterval>[] = [];
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private events: ReconnectingWs | null = null;
  private chain: Promise<unknown> = Promise.resolve(); // serializes sync and transcript polling
  private syncing: Promise<SessionRow[]> | null = null;
  private polling = false;
  private failures = 0;
  private stopped = false;
  private lastLineAt = new Map<string, number>();        // wall-clock time of the last transcript line per key
  private oneShots = new Set<ReturnType<typeof setTimeout>>();
  private seenUpdates: Map<number, number> | null = null;
  private agentSeen: string[] | null = null;
  private draining = false;
  private redrain = false;
  private outSeq = 0;
  private ownsStore: boolean;
  private runner: Runner;
  private log: (line: string) => void;

  constructor(private cfg: Config, private deps: AppDeps = {}) {
    this.log = deps.log ?? (l => console.warn(l));
    this.ownsStore = !deps.store;
    this.store = deps.store ?? new Store(cfg.dbPath);
    this.bot = deps.bot === undefined ? (new Bot(cfg.token) as unknown as BotLike) : deps.bot;
    this.port = deps.port ?? new GrammyPort((this.bot as unknown as Bot).api);
    this.om = deps.om ?? new EngineClient(cfg.engineUrl);
    this.runner = deps.runner ?? defaultRunner;
    const tmux = deps.tmux ?? new Tmux(cfg.tmuxBin, cfg.tmuxSock);
    const wsBase = cfg.engineUrl.replace(/^http/, 'ws'); // R6: http→ws, https→wss
    this.hub = new ConvHub(wsBase, (convId, e) => { this.onConvEvent(convId, e).catch(err => this.warn('conv event', err)); }, deps.WsImpl);
    const onError = (what: string, e: unknown) => this.warn(what, e);
    this.sessions = new Sessions({
      om: this.om, store: this.store, port: this.port, groupId: cfg.groupId, projectsDir: cfg.claudeProjectsDir,
      engineHome: deps.engineHome ?? cfg.engineHome, onError,
    });
    this.input = new InputRouter({
      store: this.store, ownerId: cfg.ownerId, om: this.om, tmux, conv: this.hub, onError,
      busy: key => this.busy(key),
      notify: async (uid, html) => { try { await this.port.send(uid, html); } catch (e) { this.warn(`notice to ${uid}`, e); } },
    });
    this.approvals = new Approvals({ store: this.store, port: this.port, hub: this.hub, ownerId: cfg.ownerId, groupId: cfg.groupId, dmChatId: cfg.ownerId, onError, log: l => this.log(l) });
    this.commands = new Commands({ store: this.store, ownerId: cfg.ownerId, om: this.om, input: this.input, sessions: { sync: () => this.sync() }, runner: this.runner, routerBin: cfg.routerBin, engineBin: cfg.engineBin, modelUsageLog: cfg.modelUsageLog });
    // Router switch notes go through the durable outbox (keyed by byte offset: retried, never duplicated).
    this.route = new RouteTail({
      path: cfg.routeLog, store: this.store, fs: deps.routeFs,
      post: async (id, html) => { this.enqueueOut(`route:${id}`, [{ ...this.noticeTarget(), html }]); await this.drainOutbox(); },
    });
    // Edit budget: the per-card interval grows with the number of sessions mid-turn (all share one group).
    this.cards = new CardEditor(this.port, () => this.cardIntervalMs(), Date.now, (key, e) => this.warn(`card ${key}`, e));
    this.notifier = this.mkNotifier();
    if (this.bot) {
      this.bot.use(async ctx => { await this.handleUpdate(ctx.update); });
      this.bot.catch(e => this.warn('bot', e));
    }
  }

  private warn(what: string, e: unknown) { this.log(`[telegram] ${what}: ${errText(e)}`); }

  /** Sessions currently mid-turn (tasks/chats from transcripts, agents from WS status). */
  runningCount(): number {
    let n = 0;
    for (const p of this.progress.values()) if (p.running) n++;
    for (const b of this.agentBusy.values()) if (b) n++;
    return n;
  }
  cardIntervalMs(): number { return Math.max(this.cfg.editIntervalMs, CARD_EDIT_MS_PER_RUNNING * this.runningCount()); }

  // ---------------------------------------------------------------- outbound delivery (durable)

  /** Where a session's replies go: its topic (if any) and the DM of every reader whose active session it is. */
  private replyTargets(row: SessionRow, text: string): { chatId: number; threadId?: number; html: string }[] {
    const body = escapeHtml(redact(text)); // R10: escaped plain text, the port splits
    const out: { chatId: number; threadId?: number; html: string }[] = [];
    if (this.cfg.groupId !== null && row.topicId !== null) out.push({ chatId: this.cfg.groupId, threadId: row.topicId, html: body });
    const prefix = `[${escapeHtml(redact(`${projectLabel(row.project)} · ${row.title}`))}]`;
    const users = new Set<number>([this.cfg.ownerId, ...this.store.users().map(u => u.userId)]);
    for (const uid of users) {
      if (this.store.getKv(`active:${uid}`) !== row.key) continue;
      if (!can(this.store, this.cfg.ownerId, uid, 'read', row.project)) continue;
      out.push({ chatId: uid, html: `${prefix}\n${body}` });
    }
    return out;
  }

  /** Synchronously records the messages in the outbox (idempotent per id+target). */
  private enqueueOut(id: string, targets: { chatId: number; threadId?: number; html: string }[]) {
    const now = this.now();
    for (const t of targets) {
      const k = `outbox:${id}:${t.chatId}:${t.threadId ?? 'dm'}`;
      if (this.store.getKv(k)) continue;
      const item: OutItem = { chatId: t.chatId, threadId: t.threadId, html: t.html, createdAt: now, attempts: 0, nextAt: 0 };
      this.store.setKv(k, JSON.stringify(item));
    }
  }

  /** Sends due outbox entries in creation order; a failing chat/thread blocks its later entries (keeps order). */
  async drainOutbox(): Promise<void> {
    if (this.draining) { this.redrain = true; return; }
    this.draining = true;
    try {
      do {
        this.redrain = false;
        const items: [string, OutItem][] = [];
        for (const [k, v] of this.store.kvPrefix('outbox:')) {
          try { items.push([k, JSON.parse(v) as OutItem]); } catch { this.store.delKv(k); }
        }
        items.sort((a, b) => a[1].createdAt - b[1].createdAt || (a[0] < b[0] ? -1 : 1));
        const blocked = new Set<string>();
        for (const [k, it] of items) {
          if (this.stopped) return;
          const dest = `${it.chatId}:${it.threadId ?? 'dm'}`;
          if (it.inflight) { // a previous process died mid-send: it may have been delivered
            this.store.delKv(k); this.log(`[telegram] outbox: dropped ${k} (interrupted mid-send)`); continue;
          }
          const now = this.now();
          if (blocked.has(dest) || it.nextAt > now) { blocked.add(dest); continue; }
          this.store.setKv(k, JSON.stringify({ ...it, inflight: true }));
          try {
            await this.port.send(it.chatId, it.html, { threadId: it.threadId });
            this.store.delKv(k);
          } catch (e) {
            blocked.add(dest);
            const attempts = it.attempts + 1;
            if (now - it.createdAt > OUTBOX_MAX_AGE_MS) { this.store.delKv(k); this.warn(`outbox: gave up on ${k}`, e); continue; }
            this.store.setKv(k, JSON.stringify({ ...it, attempts, inflight: false, nextAt: now + Math.min(OUTBOX_MAX_BACKOFF_MS, 2_000 * 2 ** (attempts - 1)) }));
            this.warn(`outbox: send ${k} failed (attempt ${attempts}), will retry`, e);
          }
        }
      } while (this.redrain && !this.stopped);
    } finally { this.draining = false; }
  }
  private mkNotifier() {
    return new Notifier({ store: this.store, port: this.port, ownerId: this.cfg.ownerId, groupId: this.cfg.groupId, controlThreadId: this.controlThreadId, onError: e => this.warn('notify', e) });
  }

  // ---------------------------------------------------------------- lifecycle

  async start(): Promise<void> {
    this.stopped = false;
    await this.ensureControlTopic();
    this.notifier = this.mkNotifier();
    const wsBase = this.cfg.engineUrl.replace(/^http/, 'ws');
    this.events = new ReconnectingWs(`${wsBase}/ws/events`, () => { try { this.scheduleSync(); } catch (e) { this.warn('events', e); } }, this.deps.WsImpl ? { WebSocketImpl: this.deps.WsImpl } : {});
    this.events.start();
    this.timers.push(setInterval(() => { void this.sync().catch(() => {}); }, this.deps.syncMs ?? 10_000));
    this.timers.push(setInterval(() => { this.poll().catch(e => this.warn('poll', e)); }, this.deps.pollMs ?? 1_000));
    this.timers.push(setInterval(() => { this.route.tick().catch(e => this.warn('route log', e)); }, this.deps.routeMs ?? ROUTE_POLL_MS));
    void this.sync().catch(() => {});
    void this.route.tick().catch(e => this.warn('route log', e)); // first run: records the current end of file (no backfill)
    if (this.bot) {
      this.bot.start({ drop_pending_updates: false, allowed_updates: ['message', 'callback_query'] })
        .catch(e => { this.warn('long polling stopped', e); if (!this.stopped) this.deps.onFatal?.(e); });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
    for (const t of this.oneShots) clearTimeout(t);
    this.oneShots.clear();
    try { await this.bot?.stop(); } catch (e) { this.warn('bot stop', e); }
    this.events?.close(); this.events = null;
    for (const convId of [...this.convKey.keys()]) this.hub.unwatch(convId);
    this.convKey.clear();
    this.cards.stop();
    // let an in-flight sync/poll finish (bounded) instead of cutting it mid-write
    await Promise.race([this.chain, new Promise(r => { const t = setTimeout(r, 5_000); t.unref?.(); })]);
    if (this.ownsStore) { try { this.store.close(); } catch (e) { this.warn('store close', e); } }
  }

  private async ensureControlTopic() {
    const { groupId } = this.cfg;
    if (groupId === null) return;
    const saved = Number(this.store.getKv('control:topic'));
    if (Number.isInteger(saved) && saved > 0) { this.controlThreadId = saved; return; }
    try {
      this.controlThreadId = await this.port.createTopic(groupId, '📌 Control');
      this.store.setKv('control:topic', String(this.controlThreadId));
    } catch (e) { this.warn('create Control topic', e); }
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  // ---------------------------------------------------------------- sync loop

  private scheduleSync() {
    if (this.stopped) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => { this.debounce = null; void this.sync().catch(() => {}); }, this.deps.debounceMs ?? 1_000);
  }

  /** Sessions.sync with overlap protection (concurrent callers share one run) plus the side effects. */
  sync(): Promise<SessionRow[]> {
    if (this.syncing) return this.syncing;
    const run = this.exclusive(() => this.doSync()).finally(() => { if (this.syncing === run) this.syncing = null; });
    this.syncing = run;
    return run;
  }

  private async doSync(): Promise<SessionRow[]> {
    if (this.stopped) return this.store.listSessions();
    const before = this.store.listSessions();
    const prev = new Map(before.map(r => [r.key, r.status]));
    const beforePath = new Map(before.map(r => [r.key, r.transcriptPath]));
    let rows: SessionRow[];
    try {
      rows = await this.sessions.sync();
    } catch (e) {
      this.failures++;
      this.warn(`engine sync failed (${this.failures})`, e);
      if (this.failures >= UNREACHABLE_AFTER) await this.markUnreachable(); // retried until it is posted once
      throw e;
    }
    this.failures = 0;
    // A real transcript change (a different non-null path: new Claude session) starts a fresh history.
    // Drop the old turn state so the first-sight pass replays it silently instead of posting every turn.
    for (const r of rows) {
      const old = beforePath.get(r.key);
      if (old && r.transcriptPath && old !== r.transcriptPath) this.resetTranscript(r.key);
    }
    await this.markReachable();
    // First sync on an empty store is a bootstrap: don't notify about historical sessions.
    if (before.length) {
      for (const r of rows) if (prev.get(r.key) !== r.status) await this.notifier.onStatusChange(prev.get(r.key), r);
    }
    // A task/chat that the engine no longer reports as active cannot still be in a turn: end it so busy()
    // never wedges (Claude crashed, worker killed, task closed). Consume pending lines first so a real
    // turn end still posts its final message.
    for (const r of rows) {
      if (this.stopped) break;
      if ((r.kind === 'task' || r.kind === 'chat') && !ACTIVE.has(r.status) && this.turnOpen(r.key)) {
        try { await this.pollOne(r.key); await this.forceEndTurn(r.key); } catch (e) { this.warn(`end turn ${r.key}`, e); }
      }
    }
    this.reconcileWatches(rows);
    if (!this.stopped) await this.input.retryPending(); // undelivered queued input (#10)
    await this.notifier.updateBoard();
    return rows;
  }

  private resetTranscript(key: string) {
    this.store.setKv(`turn:${key}`, '');
    this.progress.delete(key);
    this.lastLineAt.delete(key);
    this.log(`[telegram] transcript changed for ${key}: history replayed silently`);
  }

  private reconcileWatches(rows: SessionRow[]) {
    if (this.stopped) return;
    const want = new Map<string, string>();
    for (const r of rows) if (r.kind === 'agent' && r.convId && r.status !== 'done') want.set(r.convId, r.key);
    for (const convId of [...this.convKey.keys()]) if (!want.has(convId)) { this.hub.unwatch(convId); this.convKey.delete(convId); }
    for (const [convId, key] of want) { this.convKey.set(convId, key); this.hub.watch(convId); }
  }

  private noticeTarget(): { chatId: number; threadId?: number } {
    return this.cfg.groupId !== null && this.controlThreadId !== null
      ? { chatId: this.cfg.groupId, threadId: this.controlThreadId }
      : { chatId: this.cfg.ownerId };
  }

  private async markUnreachable() {
    if (this.store.getKv('unreachable:msg')) return; // already posted (also across restarts)
    const t = this.noticeTarget();
    try {
      const id = await this.port.send(t.chatId, '⚠️ Mission Control unreachable', { threadId: t.threadId });
      this.store.setKv('unreachable:msg', `${t.chatId}:${id}`);
      if (t.threadId !== undefined) await this.port.pin(t.chatId, id);
    } catch (e) { this.warn('unreachable notice', e); }
  }

  private async markReachable() {
    const v = this.store.getKv('unreachable:msg');
    if (!v) return;
    this.store.setKv('unreachable:msg', '');
    const [chatId, msgId] = v.split(':').map(Number);
    try { await this.port.edit(chatId, msgId, '✅ Mission Control reachable again'); } catch (e) { this.warn('reachable notice', e); }
    if (this.port.unpin) await this.port.unpin(chatId, msgId);
  }

  // ---------------------------------------------------------------- transcript polling (tasks + chats)

  private busy(key: string): boolean {
    return key.startsWith('agent:') ? this.agentBusy.get(key) ?? false : this.progress.get(key)?.running ?? false;
  }

  private shouldPoll(r: SessionRow) {
    return (r.kind === 'task' || r.kind === 'chat') && !!r.transcriptPath
      && (r.status === 'running' || r.status === 'needs_you' || !!this.progress.get(r.key)?.running);
  }

  /** One pass over all running task/chat transcripts. Skips if the previous pass is still running. */
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.exclusive(async () => {
        await this.drainOutbox(); // retry undelivered replies before reading more
        for (const r of this.store.listSessions()) {
          if (this.stopped) break;
          if (!this.shouldPoll(r)) continue;
          try { await this.pollOne(r.key); } catch (e) { this.warn(`poll ${r.key}`, e); }
        }
      });
    } finally { this.polling = false; }
  }

  private getTurn(key: string): TurnState | undefined {
    const v = this.store.getKv(`turn:${key}`);
    if (!v) return undefined;
    try { return JSON.parse(v) as TurnState; } catch { return undefined; }
  }
  private setTurn(key: string, st: TurnState) { this.store.setKv(`turn:${key}`, JSON.stringify(st)); }

  private cardButtons(key: string, ended: boolean): Button[][] {
    const diff = { text: '📋 Diff', data: `diff:${key}` };
    return ended ? [[diff]] : [[{ text: '⏸ Interrupt', data: `int:${key}` }, diff]];
  }

  private renderFor(p: Progress, st: TurnState) {
    const start = st.wallStart ?? null;
    const end = st.endedAt ?? Date.now();
    return renderCard(p, { elapsedS: start ? Math.max(0, Math.round((end - start) / 1000)) : 0 });
  }

  private async createCard(row: SessionRow, p: Progress, st: TurnState) {
    const { groupId } = this.cfg;
    if (groupId === null || row.topicId === null) return;
    try {
      st.cardMsgId = await this.port.send(groupId, this.renderFor(p, st), { threadId: row.topicId, buttons: this.cardButtons(row.key, false) }) || null;
    } catch (e) { this.warn(`card ${row.key}`, e); }
  }

  /** Persist turn state and the transcript offset together (both synchronous SQLite writes, no await between). */
  private persist(row: SessionRow, offset: number, st: TurnState) {
    this.setTurn(row.key, st);
    this.store.upsertSession({ ...row, offset, cardMsgId: st.cardMsgId ?? row.cardMsgId });
  }

  private turnOpen(key: string) {
    const st = this.getTurn(key);
    return !!this.progress.get(key)?.running || (!!st && !st.finalPosted);
  }

  private async pollOne(key: string) {
    const row = this.store.getSession(key);
    if (!row?.transcriptPath) return;
    const { lines, offset } = readNewLines(row.transcriptPath, row.offset);
    if (lines.length) this.lastLineAt.set(key, Date.now());
    let st = this.getTurn(key);
    // After a restart, resume from the persisted turn: keeping its id means lines re-read from a stale
    // offset (or later lines of that same turn) are recognised as the same turn, not a new one.
    let p = this.progress.get(key)
      ?? (st ? { ...emptyProgress(), startedAt: st.startedAt, running: !st.finalPosted && st.startedAt !== null, turnEnded: st.finalPosted } : emptyProgress());

    if (!st) {
      // First sight of this session: replay history silently; only a turn still in progress gets a card.
      for (const x of lines) p = applyLine(p, x.v, lineId(x));
      st = { startedAt: p.running ? p.startedAt : null, wallStart: p.running ? Date.now() : null, endedAt: null, cardMsgId: null, finalPosted: !p.running };
      this.progress.set(key, p);
      this.persist(row, offset, st);
      if (p.running) { await this.createCard(row, p, st); this.persist(row, offset, st); }
    } else {
      for (const x of lines) {
        const interrupted = isInterruptMarker(x.v);
        const wasRunning = p.running;
        p = applyLine(p, x.v, lineId(x));
        this.progress.set(key, p); // busy(key) reads this
        if (p.running && p.startedAt !== st.startedAt) {
          st = { startedAt: p.startedAt, wallStart: Date.now(), endedAt: null, cardMsgId: null, finalPosted: false };
          this.persist(row, x.end, st);             // before the send: a crash here never re-creates the card
          await this.createCard(row, p, st);
          this.persist(row, x.end, st);
        }
        if (p.turnEnded && !st.finalPosted && st.startedAt !== null) await this.finishTurn(row, p, st, x.end, !interrupted);
        else if (p.turnEnded && wasRunning) await this.input.onTurnEnd(key).catch(e => this.warn(`turn end ${key}`, e)); // already-final turn re-ended: just drain
      }
      this.persist(row, offset, st);
    }
    if (lines.length && st.cardMsgId && this.cfg.groupId !== null) {
      this.cards.update(key, this.cfg.groupId, st.cardMsgId, this.renderFor(p, st), this.cardButtons(key, !p.running));
    }
  }

  private async finishTurn(row: SessionRow, p: Progress, st: TurnState, offsetAfter: number, post: boolean) {
    st.finalPosted = true; st.endedAt = Date.now();
    const text = p.finalText ?? p.lastText; // R13
    // finalPosted = "final reply durably queued": the outbox entry (keyed by turn id) and the turn state
    // are written together with no await between, so a turn is never queued twice; the outbox retries
    // the send until Telegram accepts it.
    if (post && text?.trim()) this.enqueueOut(`final:${row.key}:${st.startedAt}`, this.replyTargets(row, text));
    this.persist(row, offsetAfter, st);
    await this.drainOutbox();
    // progress for this key already says running=false (R16/R17: busy cleared before onTurnEnd)
    try { await this.input.onTurnEnd(row.key); } catch (e) { this.warn(`turn end ${row.key}`, e); }
  }

  /** Ends an open turn that will never write its own end line (no final message is posted). */
  private async forceEndTurn(key: string) {
    if (!this.turnOpen(key)) return;
    const p = { ...(this.progress.get(key) ?? emptyProgress()), running: false, turnEnded: true };
    this.progress.set(key, p);
    const st = this.getTurn(key);
    if (st && !st.finalPosted) {
      st.finalPosted = true; st.endedAt = Date.now();
      this.setTurn(key, st);
      if (st.cardMsgId && this.cfg.groupId !== null) this.cards.update(key, this.cfg.groupId, st.cardMsgId, this.renderFor(p, st), this.cardButtons(key, true));
    }
    try { await this.input.onTurnEnd(key); } catch (e) { this.warn(`turn end ${key}`, e); }
  }

  /** After ⏸ Interrupt: if no transcript line arrives within the grace period and the engine reports the session idle, end the turn. */
  private scheduleInterruptCheck(key: string) {
    const at = Date.now();
    const t = setTimeout(() => {
      this.oneShots.delete(t);
      void (async () => {
        if (this.stopped) return;
        await this.sync().catch(() => {});
        await this.exclusive(async () => {
          if (this.stopped || (this.lastLineAt.get(key) ?? 0) > at) return;
          const row = this.store.getSession(key);
          if (!row || ACTIVE.has(row.status)) return;
          await this.forceEndTurn(key);
        });
      })().catch(e => this.warn(`interrupt check ${key}`, e));
    }, INTERRUPT_GRACE_MS);
    t.unref?.();
    this.oneShots.add(t);
  }

  // ---------------------------------------------------------------- agents (orchestrator conversations)

  private async onConvEvent(convId: string, e: ConvEvent) {
    if (this.stopped) return;
    const key = this.convKey.get(convId);
    const row = key ? this.store.getSession(key) : undefined;
    if (!key || !row) return;
    const { groupId } = this.cfg;
    try {
      if (e.type === 'message') {
        if (e.role === 'assistant' && e.text?.trim() && !this.agentMsgSeen(e.id)) {
          this.enqueueOut(`agent:${key}:${e.id ?? `t${this.now()}-${++this.outSeq}`}`, this.replyTargets(row, e.text));
          await this.drainOutbox();
        }
      } else if (e.type === 'card') {
        await this.approvals.onCard(convId, key, row.project, groupId !== null ? row.topicId : null, e);
      } else if (e.type === 'status') {
        const busy = !AGENT_IDLE.has(e.status);
        this.agentBusy.set(key, busy);
        await this.agentCard(row, busy);
        if (!busy) await this.input.onTurnEnd(key);
      }
    } catch (err) { this.warn(`conv ${key}`, err); }
  }

  /** True if this agent message id was already handled; otherwise records it (last 500 ids, persisted). */
  private agentMsgSeen(id: string | undefined): boolean {
    if (!id) return false;
    if (!this.agentSeen) {
      try { this.agentSeen = JSON.parse(this.store.getKv('agentmsg:seen') || '[]') as string[]; } catch { this.agentSeen = []; }
    }
    if (this.agentSeen.includes(id)) return true;
    this.agentSeen.push(id);
    if (this.agentSeen.length > AGENT_SEEN_MAX) this.agentSeen.splice(0, this.agentSeen.length - AGENT_SEEN_MAX);
    this.store.setKv('agentmsg:seen', JSON.stringify(this.agentSeen));
    return false;
  }

  private async agentCard(row: SessionRow, busy: boolean) {
    const { groupId } = this.cfg;
    if (groupId === null || row.topicId === null) return;
    const html = busy ? '⚙️ <b>Working</b>' : '⏸ <b>Idle</b>';
    const buttons = [[{ text: '⏸ Interrupt', data: `int:${row.key}` }]];
    const id = Number(this.store.getKv(`agentcard:${row.key}`));
    if (Number.isInteger(id) && id > 0) { this.cards.update(row.key, groupId, id, html, buttons); return; }
    const msgId = await this.port.send(groupId, html, { threadId: row.topicId, buttons });
    if (msgId) this.store.setKv(`agentcard:${row.key}`, String(msgId));
  }

  // ---------------------------------------------------------------- Telegram updates

  private authorized(userId: number) {
    return userId === this.cfg.ownerId || this.store.rolesOf(userId).length > 0;
  }

  private now() { return (this.deps.now ?? Date.now)(); }

  /** update_id -> time seen, persisted in kv so a re-delivery right after a restart is still dropped. */
  private recentUpdates(): Map<number, number> {
    if (!this.seenUpdates) {
      this.seenUpdates = new Map();
      try { for (const [id, at] of JSON.parse(this.store.getKv('recent_updates') || '[]') as [number, number][]) this.seenUpdates.set(id, at); } catch { /* fresh */ }
    }
    return this.seenUpdates;
  }

  /**
   * Processes every update grammY delivers except an exact duplicate seen in the last 5 minutes.
   * Telegram may restart update ids at a random lower value after ~7 idle days, so a lower id is
   * never dropped for being lower (it is logged as a reset).
   */
  async handleUpdate(u: Update): Promise<void> {
    const now = this.now();
    const seen = this.recentUpdates();
    for (const [id, at] of seen) if (now - at > DUP_WINDOW_MS) seen.delete(id);
    if (seen.has(u.update_id)) return; // re-delivered (e.g. after a restart)
    const last = Number(this.store.getKv('last_update_id') ?? 0);
    if (Number.isFinite(last) && last > 0 && u.update_id < last - UPDATE_RESET_GAP) {
      this.log(`[telegram] update_id reset detected (${last} -> ${u.update_id}); processing`);
    }
    seen.set(u.update_id, now);
    while (seen.size > DUP_MAX) seen.delete(seen.keys().next().value!);
    this.store.setKv('recent_updates', JSON.stringify([...seen]));
    this.store.setKv('last_update_id', String(u.update_id));
    try {
      if (u.message) await this.onMessage(u.message);
      else if (u.callback_query) await this.onCallback(u.callback_query);
    } catch (e) { this.warn(`update ${u.update_id}`, e); }
  }

  private async reply(chatId: number, threadId: number | null, html: string, o: { buttons?: Button[][]; replyTo?: number } = {}) {
    try { await this.port.send(chatId, html, { threadId: threadId ?? undefined, ...o }); } catch (e) { this.warn('reply', e); }
  }

  private async onMessage(m: Message) {
    const from = m.from;
    if (!from || from.is_bot) return;
    this.store.setUsername(from.id, from.username ?? null); // before the role check, so /grant can find them
    if (!this.authorized(from.id)) return;
    const text = m.text;
    if (!text) return;
    if (this.forOtherBot(text)) return; // /cmd@otherbot is not ours (nor session input)
    const chatId = m.chat.id;
    const uid = from.id;

    if (m.chat.type === 'private') {
      if (m.reply_to_message && await this.tryAnswer(uid, chatId, null, m, text)) return;
      return this.runCommand(uid, chatId, null, text);
    }
    if (this.cfg.groupId === null || chatId !== this.cfg.groupId) return;
    const threadId = m.is_topic_message ? m.message_thread_id ?? null : null;
    const row = threadId === null ? undefined : this.store.listSessions().find(r => r.topicId === threadId);
    if (!row) {
      // Control topic (and General): commands and wizard only. Unknown topics are ignored.
      if (threadId !== null && threadId !== this.controlThreadId) return;
      return this.runCommand(uid, chatId, threadId, text);
    }
    if (text.startsWith('/')) {
      const r = await this.safeCommand(() => this.commands.handle(uid, chatId, threadId, text));
      if (r) { await this.reply(chatId, threadId, r.html, { buttons: r.buttons }); return; }
    }
    if (m.reply_to_message && await this.tryAnswer(uid, chatId, threadId, m, text)) return;
    const res = await this.input.submit(uid, row.key, text);
    await this.ack(chatId, threadId, m.message_id, res);
  }

  private botName(): string | undefined {
    if (this.deps.botUsername) return this.deps.botUsername;
    try { return (this.bot as unknown as { botInfo?: { username?: string } } | null)?.botInfo?.username; } catch { return undefined; } // throws before init
  }

  private forOtherBot(text: string): boolean {
    const m = /^\/[A-Za-z0-9_]+@([A-Za-z0-9_]+)/.exec(text);
    if (!m) return false;
    const me = this.botName();
    return !me || m[1].toLowerCase() !== me.toLowerCase(); // unknown own name: treat addressed commands as foreign
  }

  /** R19: 'not_card' → normal input (false); anything else is consumed with a short notice. */
  private async tryAnswer(uid: number, chatId: number, threadId: number | null, m: Message, text: string): Promise<boolean> {
    const res = await this.approvals.onReplyAnswer(uid, chatId, m.reply_to_message!.message_id, text);
    if (res === 'not_card') return false;
    await this.reply(chatId, threadId, escapeHtml(REPLY_NOTICE[res]), { replyTo: m.message_id });
    return true;
  }

  private async safeCommand<T>(fn: () => Promise<T>): Promise<T | { html: string; buttons?: Button[][] }> {
    try { return await fn(); } catch (e) {
      this.warn('command', e);
      return { html: `⚠️ Failed: ${escapeHtml(errText(e))}` };
    }
  }

  private async runCommand(uid: number, chatId: number, threadId: number | null, text: string) {
    const r = await this.safeCommand(async () =>
      (text.startsWith('/') ? await this.commands.handle(uid, chatId, threadId, text) : null)
      ?? await this.commands.handleText(uid, chatId, threadId, text));
    if (r?.html) await this.reply(chatId, threadId, r.html, { buttons: 'buttons' in r ? (r.buttons as Button[][] | undefined) : undefined });
  }

  private async ack(chatId: number, threadId: number | null, msgId: number, res: 'sent' | 'queued' | 'denied') {
    if (res === 'sent' && this.port.react && await this.port.react(chatId, msgId, '👍')) return;
    const text = res === 'sent' ? '✓ sent' : res === 'queued' ? '⏳ queued — sent when the current turn ends' : '🚫 not allowed';
    await this.reply(chatId, threadId, text, { replyTo: msgId });
  }

  private async onCallback(cb: CallbackQuery) {
    const uid = cb.from.id;
    this.store.setUsername(uid, cb.from.username ?? null);
    if (!this.authorized(uid)) { await this.port.answerCallback(cb.id); return; } // silent drop
    const data = cb.data ?? '';
    let toast: string | undefined;
    try {
      if (/^(ap|rj|aa|an):/.test(data)) toast = await this.approvals.onButton(uid, data, cb.id);
      else if (/^(sw|st|nw):/.test(data)) {
        const r = await this.commands.handleButton(uid, data);
        toast = r.toast;
        if (r.html) await this.replaceOrSend(cb, r.html, r.buttons);
      } else if (data.startsWith('int:')) {
        const key = data.slice(4);
        const ok = await this.input.interrupt(uid, key);
        if (ok && !key.startsWith('agent:')) this.scheduleInterruptCheck(key);
        toast = ok ? 'Interrupt sent.' : 'Could not interrupt.';
      }
      else if (data.startsWith('diff:')) toast = await this.diff(uid, data.slice(5), cb);
      else toast = 'Unknown action.';
    } catch (e) {
      this.warn(`callback ${data.slice(0, 3)}`, e);
      toast = 'Failed — try again.';
    } finally {
      await this.port.answerCallback(cb.id, toast);
    }
  }

  private async replaceOrSend(cb: CallbackQuery, html: string, buttons?: Button[][]) {
    const m = cb.message;
    if (m) {
      try { await this.port.edit(m.chat.id, m.message_id, html, buttons ?? []); return; } catch (e) { this.warn('edit', e); }
    }
    await this.reply(m?.chat.id ?? uidChat(cb), m && 'message_thread_id' in m ? m.message_thread_id ?? null : null, html, { buttons });
  }

  /** Read-only: `git -C <worktree> diff --stat <base>...HEAD`, ≤ 3500 chars, escaped, in <pre>. */
  private async diff(uid: number, key: string, cb: CallbackQuery): Promise<string> {
    const s = this.store.getSession(key);
    if (!s) return 'Not available.';
    if (!can(this.store, this.cfg.ownerId, uid, 'read', s.project)) return 'Not allowed.';
    if (s.kind !== 'task') return 'No diff for this session.';
    const t = await this.om.getTask(s.refId) as { worktree?: string | null; base_branch?: unknown };
    const wt = t.worktree;
    if (!wt || !wt.startsWith('/')) return 'No worktree.';
    const base = typeof t.base_branch === 'string' && SAFE_REF.test(t.base_branch) ? t.base_branch : 'main';
    let raw = redact(await this.runner('git', ['-C', wt, 'diff', '--stat', `${base}...HEAD`])).trim() || '(no changes)';
    raw = raw.slice(0, DIFF_MAX);
    while (escapeHtml(raw).length > DIFF_MAX) raw = raw.slice(0, Math.floor(raw.length * 0.8));
    const m = cb.message;
    const chatId = m?.chat.id ?? uidChat(cb);
    const threadId = m && 'message_thread_id' in m ? m.message_thread_id ?? null : null;
    await this.reply(chatId, threadId, `<pre>${escapeHtml(raw)}</pre>`);
    return 'Diff posted.';
  }
}

const uidChat = (cb: CallbackQuery) => cb.from.id;
