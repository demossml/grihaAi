/**
 * Typed wrappers for Telegram Bot API 10.x methods used by Stage 3.
 * The raw caller is injected so tests run without network and production can
 * fall back to legacy sendMessage when a method is unavailable.
 */
export type TelegramRawCall = (
  method: string,
  payload: Record<string, unknown>,
) => Promise<unknown>;

export interface TelegramDraftOptions {
  messageThreadId?: number;
  canStop?: boolean;
  keepOnStop?: boolean;
}

export interface TelegramEphemeralOptions {
  messageThreadId?: number;
  parseMode?: "HTML";
  inlineButtons?: unknown;
}

export class TelegramApiExt {
  constructor(private readonly rawCall?: TelegramRawCall) {}

  get available(): boolean {
    return Boolean(this.rawCall);
  }

  private async call(method: string, payload: Record<string, unknown>): Promise<unknown> {
    if (!this.rawCall) throw new Error("raw Telegram API unavailable");
    return this.rawCall(method, payload);
  }

  /** Streaming draft (Bot API 10.x); the same draft_id replaces the previous text. */
  async sendMessageDraft(
    chatId: number,
    draftId: number,
    text: string,
    extra: TelegramDraftOptions = {},
  ): Promise<void> {
    await this.call("sendMessageDraft", {
      chat_id: chatId,
      draft_id: draftId,
      text,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.canStop !== undefined ? { can_stop: extra.canStop } : {}),
      ...(extra.keepOnStop !== undefined ? { keep_on_stop: extra.keepOnStop } : {}),
    });
  }

  /** Rich message (tables/cards/checklists) with plain-text fallback in the caller. */
  async sendRichMessage(
    chatId: number,
    rich: Record<string, unknown>,
    extra: { messageThreadId?: number } = {},
  ): Promise<void> {
    await this.call("sendRichMessage", {
      chat_id: chatId,
      rich_message: rich,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
    });
  }

  /** Ephemeral group message visible only to receiver_user_id. */
  async sendEphemeralMessage(
    chatId: number,
    receiverUserId: number,
    text: string,
    extra: TelegramEphemeralOptions = {},
  ): Promise<void> {
    await this.call("sendMessage", {
      chat_id: chatId,
      text,
      receiver_user_id: receiverUserId,
      ...(extra.messageThreadId !== undefined ? { message_thread_id: extra.messageThreadId } : {}),
      ...(extra.parseMode ? { parse_mode: extra.parseMode } : {}),
      ...(extra.inlineButtons !== undefined ? { inline_keyboard: extra.inlineButtons } : {}),
    });
  }

  /** Owner-consented bot settings (privacy/topic/callback modes). */
  async setMySettings(settings: Record<string, unknown>): Promise<void> {
    await this.call("setMySettings", settings);
  }
}
