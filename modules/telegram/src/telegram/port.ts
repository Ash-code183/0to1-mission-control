export type Button = { text: string; data: string }; // data must be <= 64 bytes (Telegram callback_data limit)

export interface TelegramPort {
  /**
   * Sends a message. `html` is already-escaped Telegram HTML and must NOT be wrapped in
   * multi-part tags: long text is split by the adapter (splitMessage). Blank or
   * whitespace-only parts are skipped, since Telegram rejects empty messages.
   * Buttons attach to the last part only; replyTo attaches to the first part only.
   * Returns the message_id of the last part sent (0 if nothing was sent).
   */
  send(chatId: number, html: string, o?: { threadId?: number; buttons?: Button[][]; replyTo?: number }): Promise<number>;
  edit(chatId: number, msgId: number, html: string, buttons?: Button[][]): Promise<void>;
  createTopic(chatId: number, name: string): Promise<number>;
  renameTopic(chatId: number, threadId: number, name: string): Promise<void>;
  closeTopic(chatId: number, threadId: number): Promise<void>;
  reopenTopic(chatId: number, threadId: number): Promise<void>;
  /** Pins a message silently. Failures are reported and swallowed. */
  pin(chatId: number, msgId: number): Promise<void>;
  answerCallback(id: string, text?: string): Promise<void>;
  /** Optional: unpins a message. Failures are reported and swallowed. */
  unpin?(chatId: number, msgId: number): Promise<void>;
  /** Optional: sets an emoji reaction on a message. Resolves false (never throws) if unsupported or rejected. */
  react?(chatId: number, msgId: number, emoji: string): Promise<boolean>;
}
