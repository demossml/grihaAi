/**
 * Throttled Telegram progress message: one placeholder per chat/thread that is
 * edited at most every `throttleMs`, and deleted when the final reply arrives.
 */
export interface ProgressTransport {
  send(chatId: number, text: string, threadId?: string): Promise<number | undefined>;
  edit(chatId: number, messageId: number, text: string): Promise<void>;
  delete(chatId: number, messageId: number): Promise<void>;
}

interface ProgressState {
  messageId?: number;
  lastText: string;
  lastAt: number;
  pendingText?: string;
  timer?: ReturnType<typeof setTimeout>;
}

export class TelegramProgressReporter {
  private readonly states = new Map<string, ProgressState>();
  private readonly throttleMs: number;
  private readonly now: () => number;

  constructor(
    private readonly transport: ProgressTransport,
    options: { throttleMs?: number; now?: () => number } = {},
  ) {
    this.throttleMs = options.throttleMs ?? 800;
    this.now = options.now ?? (() => Date.now());
  }

  private key(chatId: number, threadId?: string): string {
    return `${chatId}:${threadId ?? ""}`;
  }

  async update(chatId: number, threadId: string | undefined, text: string): Promise<void> {
    const key = this.key(chatId, threadId);
    const state = this.states.get(key);
    if (!state) {
      let messageId: number | undefined;
      try {
        messageId = await this.transport.send(chatId, text, threadId);
      } catch {
        return;
      }
      this.states.set(key, {
        messageId,
        lastText: text,
        lastAt: this.now(),
      });
      return;
    }
    if (text === state.lastText) return;
    const elapsed = this.now() - state.lastAt;
    if (elapsed < this.throttleMs) {
      state.pendingText = text;
      if (!state.timer) {
        state.timer = setTimeout(() => {
          state.timer = undefined;
          const pending = state.pendingText;
          state.pendingText = undefined;
          if (!pending || state.messageId === undefined) return;
          void this.flushEdit(chatId, state.messageId, state, pending);
        }, this.throttleMs - elapsed);
      }
      return;
    }
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    state.lastText = text;
    state.lastAt = this.now();
    state.pendingText = undefined;
    if (state.messageId !== undefined) {
      await this.flushEdit(chatId, state.messageId, state, text);
    }
  }

  private async flushEdit(
    chatId: number,
    messageId: number,
    state: ProgressState,
    text: string,
  ): Promise<void> {
    try {
      await this.transport.edit(chatId, messageId, text);
      state.lastText = text;
    } catch {
      // progress is best-effort; the final reply must still be delivered
    }
  }

  async finish(chatId: number, threadId?: string): Promise<void> {
    const key = this.key(chatId, threadId);
    const state = this.states.get(key);
    if (!state) return;
    clearTimeout(state.timer);
    this.states.delete(key);
    if (state.messageId !== undefined) {
      try {
        await this.transport.delete(chatId, state.messageId);
      } catch {
        // message may already be gone/too old to delete — ignore
      }
    }
  }
}
