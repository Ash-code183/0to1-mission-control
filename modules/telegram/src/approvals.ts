import type { Store } from './store.js';
import type { TelegramPort, Button } from './telegram/port.js';
import type { ConvHub } from './conv.js';
import type { ConvEvent } from './engine/types.js';
import { can } from './authz.js';
import { escapeHtml, redact } from './format.js';

type CardEvent = Extract<ConvEvent, { type: 'card' }>;
interface Meta { text: string; kind: 'action' | 'question'; msgs: [number, number][] }

export interface ApprovalsDeps {
  store: Store;
  port: TelegramPort;
  hub: Pick<ConvHub, 'decide'>;
  ownerId: number;
  groupId: number | null;
  dmChatId: number;
  onError?: (what: string, err: unknown) => void;
  log?: (line: string) => void;
}
/** What was sent to the engine for a card, kept so a lost decision can be re-sent once on replay. */
interface Sent { decision: 'approve' | 'reject'; respond_text?: string; always_allow: boolean }

export type ReplyResult = 'not_card' | 'answered' | 'denied' | 'already' | 'offline' | 'not_question';
const cap = (s: string, n = 1500) => (s.length > n ? s.slice(0, n) + '…' : s);

export class Approvals {
  private inflight = new Set<string>();
  constructor(private d: ApprovalsDeps) {}

  private meta(id: string): Meta | undefined {
    const raw = this.d.store.getKv(`cardmeta:${id}`);
    return raw ? (JSON.parse(raw) as Meta) : undefined;
  }

  private name(userId: number): string {
    const u = this.d.store.users().find(x => x.userId === userId);
    return u?.username ? `@${u.username}` : String(userId);
  }

  async onCard(convId: string, key: string, project: string, threadId: number | null, card: CardEvent): Promise<void> {
    const { store, port } = this.d;
    const known = store.getCard(card.id);
    if (known) {
      // the engine replays only pending cards: a replayed card we already decided means the decision was
      // lost (e.g. socket dropped right after sending). Re-send the stored decision once; no new buttons.
      if (known.decidedBy !== null && known.convId && !store.getKv(`cardresent:${card.id}`)) {
        const raw = store.getKv(`carddecision:${card.id}`);
        const sent = raw ? JSON.parse(raw) as Sent : undefined;
        if (sent && this.d.hub.decide(known.convId, card.id, sent.decision, sent.respond_text, sent.always_allow)) {
          store.setKv(`cardresent:${card.id}`, '1');
          (this.d.log ?? (l => console.warn(l)))(`[telegram] card ${card.id} replayed after decision; re-sent ${sent.decision}`);
        }
      }
      return;
    }
    if (this.inflight.has(card.id)) return;
    this.inflight.add(card.id);
    try {
      const isQ = card.kind === 'question';
      let text: string;
      let buttons: Button[][] | undefined;
      if (isQ) {
        text = `❓ <b>Question</b>\n${escapeHtml(cap(redact(card.question ?? '')))}\n<i>Reply to this message with your answer.</i>`;
        buttons = [[{ text: '💬 Answer', data: `an:${card.id}` }]];
      } else {
        let args = redact(JSON.stringify(card.args ?? {}, null, 2));
        if (args.length > 800) args = args.slice(0, 800) + '…';
        text = `⚠️ <b>Approval needed</b> · ${escapeHtml(cap(redact(card.command)))}\n<pre>${escapeHtml(args)}</pre>`;
        const row: Button[] = [{ text: '✅ Approve', data: `ap:${card.id}` }, { text: '❌ Reject', data: `rj:${card.id}` }];
        if (card.tier === 'ask') row.push({ text: '✅ Always', data: `aa:${card.id}` });
        buttons = [row];
      }
      if (Buffer.byteLength(`aa:${card.id}`) > 64) {
        buttons = undefined;
        text += '\n<i>Decide in the dashboard</i>';
      }
      const targets: { chatId: number; threadId?: number }[] = [{ chatId: this.d.dmChatId }];
      if (this.d.groupId != null && threadId != null) targets.push({ chatId: this.d.groupId, threadId });
      const msgs: [number, number][] = [];
      for (const t of targets) {
        try {
          const msgId = await port.send(t.chatId, text, { threadId: t.threadId, buttons });
          msgs.push([t.chatId, msgId]);
          store.setKv(`cardmsg:${t.chatId}:${msgId}`, card.id);
          store.setKv(`cardmeta:${card.id}`, JSON.stringify({ text, kind: isQ ? 'question' : 'action', msgs } satisfies Meta));
        } catch (err) {
          (this.d.onError ?? ((w, e) => console.warn(w, e)))(`card ${card.id} send to ${t.chatId}`, err);
        }
      }
      if (!msgs.length) return;
      const [chatId, msgId] = msgs[msgs.length - 1]; // topic copy if posted, else DM
      store.recordCard(card.id, key, msgId, chatId, convId, project);
    } finally {
      this.inflight.delete(card.id);
    }
  }

  private async finish(id: string, suffix: string): Promise<void> {
    const m = this.meta(id);
    if (!m) return;
    for (const [chatId, msgId] of m.msgs) {
      try { await this.d.port.edit(chatId, msgId, `${m.text}\n\n${suffix}`, []); } catch { /* message gone */ }
    }
  }

  async onButton(userId: number, data: string, _callbackId: string): Promise<string> {
    const mt = /^(ap|rj|aa|an):(.+)$/.exec(data);
    if (!mt) return 'Unknown action';
    const [, op, id] = mt;
    const { store, hub } = this.d;
    const card = store.getCard(id);
    if (!card || !card.convId) return 'Expired';
    if (!can(store, this.d.ownerId, userId, 'approve', card.project ?? '')) return 'Not allowed';
    if (op === 'an') return this.meta(id)?.kind === 'question' ? 'Reply to the question message with your answer.' : 'Expired';
    const kind = this.meta(id)?.kind;
    if (!kind) return 'Expired';
    if (kind === 'question') return 'Unknown action';
    const decision = op === 'rj' ? 'reject' : 'approve';
    if (!store.claimCard(id, userId, decision)) return 'Already decided';
    if (!hub.decide(card.convId, id, decision, undefined, op === 'aa')) {
      store.unclaimCard(id);
      return 'Mission Control offline — try again';
    }
    store.setKv(`carddecision:${id}`, JSON.stringify({ decision, always_allow: op === 'aa' } satisfies Sent));
    store.audit(userId, 'decision', `${id}:${decision}`);
    const who = this.name(userId);
    await this.finish(id, decision === 'approve' ? `✅ Approved by ${escapeHtml(who)}` : `❌ Rejected by ${escapeHtml(who)}`);
    return decision === 'approve' ? (op === 'aa' ? 'Approved (always)' : 'Approved') : 'Rejected';
  }

  async onReplyAnswer(userId: number, chatId: number, replyToMsgId: number, text: string): Promise<ReplyResult> {
    const { store, hub } = this.d;
    const id = store.getKv(`cardmsg:${chatId}:${replyToMsgId}`);
    if (!id) return 'not_card';
    const card = store.getCard(id);
    if (!card || !card.convId) return 'not_card';
    if (this.meta(id)?.kind !== 'question') return 'not_question';
    if (!can(store, this.d.ownerId, userId, 'approve', card.project ?? '')) return 'denied';
    if (!store.claimCard(id, userId, 'answer')) return 'already';
    if (!hub.decide(card.convId, id, 'approve', text, false)) {
      store.unclaimCard(id);
      return 'offline';
    }
    store.setKv(`carddecision:${id}`, JSON.stringify({ decision: 'approve', respond_text: text, always_allow: false } satisfies Sent));
    store.audit(userId, 'decision', `${id}:answer`);
    await this.finish(id, `💬 Answered by ${escapeHtml(this.name(userId))}`);
    return 'answered';
  }
}
