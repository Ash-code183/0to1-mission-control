import { Api, GrammyError, InlineKeyboard } from 'grammy'; import type { ReactionTypeEmoji } from 'grammy/types'; import { redact, splitMessage } from '../format.js'; import type { TelegramPort, Button } from './port.js';
/** Log-safe error text: message only (never the raw error object, which can carry the bot URL), redacted. */
const errMsg = (e: unknown) => redact(e instanceof Error ? e.message : String(e));
const kb = (b?: Button[][]) => b ? { reply_markup: InlineKeyboard.from(b.map(r => r.map(x => InlineKeyboard.text(x.text, x.data)))) } : {};
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) { try { return await fn(); } catch (e) {
    if (e instanceof GrammyError && e.error_code === 429 && i < 5) { await new Promise(r => setTimeout(r, ((e.parameters?.retry_after ?? 1) + 0.5) * 1000)); continue; }
    if (e instanceof GrammyError && /message is not modified/.test(e.description)) return undefined as T; throw e; } }
}
/** Telegram rejects HTML it cannot parse; fall back once to the same text as plain text (tags removed, entities unescaped). */
const isParseError = (e: unknown) => e instanceof GrammyError && e.error_code === 400 && /can't parse entities/i.test(e.description);
export const plainText = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
async function withParseFallback<T>(html: string, call: (text: string, parseMode: 'HTML' | undefined) => Promise<T>): Promise<T> {
  try { return await call(html, 'HTML'); } catch (e) { if (!isParseError(e)) throw e; return call(plainText(html), undefined); }
}
export class GrammyPort implements TelegramPort {
  constructor(private api: Api) {}
  async send(chatId: number, html: string, o: { threadId?: number; buttons?: Button[][]; replyTo?: number } = {}) {
    const parts = splitMessage(html); let id = 0;
    const sendable = parts.map((p, i) => ({ p, i })).filter(({ p }) => p.trim().length > 0);
    const lastIdx = sendable.length ? sendable[sendable.length - 1].i : -1;
    const firstIdx = sendable.length ? sendable[0].i : -1;
    for (const { p, i } of sendable) {
      const last = i === lastIdx;
      const m = await withParseFallback(p, (text, parseMode) => retry(() => this.api.sendMessage(chatId, text, { ...(parseMode ? { parse_mode: parseMode } : {}), message_thread_id: o.threadId, ...(last ? kb(o.buttons) : {}), ...(o.replyTo && i === firstIdx ? { reply_parameters: { message_id: o.replyTo } } : {}), link_preview_options: { is_disabled: true } })));
      id = m.message_id;
    }
    return id;
  }
  async edit(chatId: number, msgId: number, html: string, buttons?: Button[][]) {
    await withParseFallback(html, (text, parseMode) => retry(() => this.api.editMessageText(chatId, msgId, text, { ...(parseMode ? { parse_mode: parseMode } : {}), ...kb(buttons) })));
  }
  async createTopic(chatId: number, name: string) { return (await retry(() => this.api.createForumTopic(chatId, name))).message_thread_id; }
  async renameTopic(chatId: number, threadId: number, name: string) { await retry(() => this.api.editForumTopic(chatId, threadId, { name })); }
  async closeTopic(chatId: number, threadId: number) { await retry(() => this.api.closeForumTopic(chatId, threadId)).catch(() => {}); }
  async reopenTopic(chatId: number, threadId: number) { await retry(() => this.api.reopenForumTopic(chatId, threadId)).catch(() => {}); }
  async pin(chatId: number, msgId: number) { try { await retry(() => this.api.pinChatMessage(chatId, msgId, { disable_notification: true })); } catch (e) { console.error(`pinChatMessage failed: ${errMsg(e)}`); } }
  async unpin(chatId: number, msgId: number) { try { await retry(() => this.api.unpinChatMessage(chatId, msgId)); } catch (e) { console.error(`unpinChatMessage failed: ${errMsg(e)}`); } }
  async react(chatId: number, msgId: number, emoji: string) {
    try { await this.api.setMessageReaction(chatId, msgId, [{ type: 'emoji', emoji: emoji as ReactionTypeEmoji['emoji'] }]); return true; } catch { return false; }
  }
  async answerCallback(id: string, text?: string) { await this.api.answerCallbackQuery(id, text ? { text } : {}).catch(() => {}); }
}
