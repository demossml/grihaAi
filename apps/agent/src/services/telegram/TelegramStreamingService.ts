/**
 * Stage 3 streaming progress service.
 *
 * Native path: throttled sendMessageDraft calls with a stable draft id per
 * chat/thread. If the raw API is unavailable or fails, it falls back to the
 * existing TelegramProgressReporter (send + edit + delete) without breaking
 * the final reply.
 */
import { createHash } from "node:crypto";

export interface TelegramDraftTransport {
  sendDraft(chatId: number, draftId: number, text: string, threadId?: string): Promise<void>;
}

export interface TelegramStreamingFallback {
  update(chatId: number, threadId: string | undefined, text: string): Promise<void>;
  finish(chatId: number, threadId?: string): Promise<void>;
}

interface StreamingState {
  draftId: number;
  lastSent: string;
  lastAt: number;
  pending?: string;
  timer?: ReturnType<typeof setTimeout>;
  nativeBroken: boolean;
}

export interface TelegramStreamingOptions {
  native?: TelegramDraftTransport;
  fallback: TelegramStreamingFallback;
  throttleMs?: number;
  now?: () => number;
  onStop?: (chatId: number, threadId?: string) => void | Promise<void>;
}

function draftIdFor(chatId: number, threadId?: string): number {
  const digest = createHash("sha1").update(`${chatId}:${threadId ?? ""}`).digest();
  return digest.readUInt32BE(0) || 1;
}

export class TelegramStreamingService {
  private readonly states = new Map<string, StreamingState>();
  private readonly throttleMs: number;
  private readonly now: () => number;

  constructor(private readonly options: TelegramStreamingOptions) {
    this.throttleMs = options.throttleMs ?? 400;
    this.now = options.now ?? (() => Date.now());
  }

  private key(chatId: number, threadId?: string): string {
    return `${chatId}:${threadId ?? ""}`;
  }

  private getState(chatId: number, threadId?: string): StreamingState {
    const key = this.key(chatId, threadId);
    let state = this.states.get(key);
    if (!state) {
      state = {
        draftId: draftIdFor(chatId, threadId),
        lastSent: "",
        lastAt: 0,
        nativeBroken: !this.options.native,
      };
      this.states.set(key, state);
    }
    return state;
  }

  async update(chatId: number, threadId: string | undefined, text: string): Promise<void> {
    const state = this.getState(chatId, threadId);
    if (text === state.lastSent) return;
    if (state.nativeBroken) {
      await this.options.fallback.update(chatId, threadId, text);
      state.lastSent = text;
      state.lastAt = this.now();
      return;
    }
    const elapsed = this.now() - state.lastAt;
    if (state.lastAt === 0 || elapsed >= this.throttleMs) {
      await this.flushNative(chatId, threadId, state, text);
      return;
    }
    state.pending = text;
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      const pending = state.pending;
      state.pending = undefined;
      if (pending) void this.flushNative(chatId, threadId, state, pending);
    }, this.throttleMs - elapsed);
  }

  private async flushNative(
    chatId: number,
    threadId: string | undefined,
    state: StreamingState,
    text: string,
  ): Promise<void> {
    const native = this.options.native;
    if (!native || state.nativeBroken) {
      await this.options.fallback.update(chatId, threadId, text);
      state.lastSent = text;
      state.lastAt = this.now();
      return;
    }
    try {
      await native.sendDraft(chatId, state.draftId, text, threadId);
      state.lastSent = text;
      state.lastAt = this.now();
    } catch {
      state.nativeBroken = true;
      state.pending = undefined;
      await this.options.fallback.update(chatId, threadId, text);
      state.lastSent = text;
      state.lastAt = this.now();
    }
  }

  async finish(chatId: number, threadId?: string): Promise<void> {
    const key = this.key(chatId, threadId);
    const state = this.states.get(key);
    if (state?.timer) clearTimeout(state.timer);
    this.states.delete(key);
    await this.options.fallback.finish(chatId, threadId);
  }

  /** Called when the user presses Stop / message_generation_stopped arrives. */
  async stop(chatId: number, threadId?: string): Promise<void> {
    await this.finish(chatId, threadId);
    await this.options.onStop?.(chatId, threadId);
  }

  isActive(chatId: number, threadId?: string): boolean {
    return this.states.has(this.key(chatId, threadId));
  }
}
