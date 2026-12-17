/**
 * Native Telegram streaming service (Bot API 10.x).
 *
 * - Private chats: throttled sendMessageDraft / sendRichMessageDraft with a
 *   stable draft id. Drafts are private-chat only in Bot API; groups always use
 *   the legacy progress transport.
 * - Stop button: can_stop/keep_on_stop are sent; stopped_message_generation
 *   updates are mapped back to the active stream and cancel the agent turn.
 */
import { createHash } from "node:crypto";
import {
  renderRichHtml,
  renderRichToText,
  type TelegramRichMessage,
} from "./TelegramRichRenderer.js";

export interface TelegramDraftTransport {
  sendDraft(
    chatId: number,
    draftId: number,
    text: string,
    threadId?: string,
    opts?: { canStop?: boolean; keepOnStop?: boolean },
  ): Promise<void>;
  sendRichDraft?(
    chatId: number,
    draftId: number,
    rich: Record<string, unknown>,
    threadId?: string,
    opts?: { canStop?: boolean; keepOnStop?: boolean },
  ): Promise<void>;
}

export interface TelegramStreamingFallback {
  update(chatId: number, threadId: string | undefined, text: string): Promise<void>;
  finish(chatId: number, threadId?: string): Promise<void>;
  sendPartial?: (
    chatId: number,
    threadId: string | undefined,
    text: string,
    rich?: Record<string, unknown>,
  ) => Promise<void>;
}

interface StreamingState {
  draftId: number;
  lastSent: string;
  lastAt: number;
  pending?: string;
  pendingRich?: Record<string, unknown>;
  timer?: ReturnType<typeof setTimeout>;
  nativeBroken: boolean;
  chatType?: string;
  keepOnStop: boolean;
  partialText: string;
  partialRich?: Record<string, unknown>;
}

export interface TelegramStreamingOptions {
  native?: TelegramDraftTransport;
  fallback: TelegramStreamingFallback;
  throttleMs?: number;
  now?: () => number;
  onStop?: (chatId: number, threadId?: string) => void | Promise<void>;
  keepOnStop?: boolean;
}

export interface StoppedGenerationInput {
  chatId: number;
  threadId?: string;
  draftId: number;
}

function draftIdFor(chatId: number, threadId?: string): number {
  const digest = createHash("sha1").update(`${chatId}:${threadId ?? ""}`).digest();
  return digest.readUInt32BE(0) || 1;
}

export class TelegramStreamingService {
  private readonly states = new Map<string, StreamingState>();
  private readonly draftIndex = new Map<number, string>();
  private readonly throttleMs: number;
  private readonly now: () => number;

  constructor(private readonly options: TelegramStreamingOptions) {
    this.throttleMs = options.throttleMs ?? 400;
    this.now = options.now ?? (() => Date.now());
  }

  private key(chatId: number, threadId?: string): string {
    return `${chatId}:${threadId ?? ""}`;
  }

  private getState(chatId: number, threadId?: string, chatType?: string): StreamingState {
    const key = this.key(chatId, threadId);
    let state = this.states.get(key);
    if (!state) {
      const draftId = draftIdFor(chatId, threadId);
      state = {
        draftId,
        lastSent: "",
        lastAt: 0,
        nativeBroken: !this.options.native || (chatType !== undefined && chatType !== "private"),
        chatType,
        keepOnStop: this.options.keepOnStop ?? true,
        partialText: "",
      };
      this.states.set(key, state);
      this.draftIndex.set(draftId, key);
    }
    if (chatType !== undefined) {
      state.chatType = chatType;
      if (chatType !== "private") state.nativeBroken = true;
    }
    return state;
  }

  async update(
    chatId: number,
    threadId: string | undefined,
    text: string,
    chatType?: string,
  ): Promise<void> {
    const state = this.getState(chatId, threadId, chatType);
    if (text === state.lastSent) return;
    state.partialText = text;
    if (state.nativeBroken || (state.chatType !== undefined && state.chatType !== "private")) {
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

  async updateRich(
    chatId: number,
    threadId: string | undefined,
    rich: TelegramRichMessage,
    chatType?: string,
  ): Promise<void> {
    const state = this.getState(chatId, threadId, chatType);
    // Keep the structured rich object for native calls and the fallback string.
    const nativeRich = { html: renderRichHtml(rich) };
    const fallbackText = renderRichToText(rich);
    state.partialRich = nativeRich;
    state.partialText = fallbackText;
    if (
      state.nativeBroken ||
      (state.chatType !== undefined && state.chatType !== "private") ||
      !this.options.native?.sendRichDraft
    ) {
      await this.options.fallback.update(chatId, threadId, fallbackText);
      state.lastSent = fallbackText;
      state.lastAt = this.now();
      return;
    }
    state.pendingRich = nativeRich;
    state.pending = fallbackText;
    await this.flushNative(chatId, threadId, state, fallbackText, nativeRich);
  }

  private async flushNative(
    chatId: number,
    threadId: string | undefined,
    state: StreamingState,
    text: string,
    rich?: Record<string, unknown>,
  ): Promise<void> {
    const native = this.options.native;
    if (!native || state.nativeBroken) {
      await this.options.fallback.update(chatId, threadId, text);
      state.lastSent = text;
      state.lastAt = this.now();
      return;
    }
    try {
      if (rich && native.sendRichDraft) {
        await native.sendRichDraft(chatId, state.draftId, rich, threadId, {
          canStop: true,
          keepOnStop: state.keepOnStop,
        });
      } else {
        await native.sendDraft(chatId, state.draftId, text, threadId, {
          canStop: true,
          keepOnStop: state.keepOnStop,
        });
      }
      state.lastSent = text;
      state.lastAt = this.now();
    } catch {
      state.nativeBroken = true;
      state.pending = undefined;
      state.pendingRich = undefined;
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
    if (state) this.draftIndex.delete(state.draftId);
    await this.options.fallback.finish(chatId, threadId);
  }

  /** Called when the user presses Stop / stopped_message_generation arrives. */
  async stop(chatId: number, threadId?: string): Promise<void> {
    const state = this.states.get(this.key(chatId, threadId));
    if (state && state.keepOnStop && state.partialText.length > 0) {
      await this.options.fallback.sendPartial?.(chatId, threadId, state.partialText, state.partialRich);
    }
    await this.finish(chatId, threadId);
    await this.options.onStop?.(chatId, threadId);
  }

  /** Returns true when a matching active draft was stopped. */
  async handleStoppedGeneration(input: StoppedGenerationInput): Promise<boolean> {
    const key = `${input.chatId}:${input.threadId ?? ""}`;
    const state = this.states.get(key);
    if (state && state.draftId !== input.draftId) return false;
    if (!state) {
      const byDraft = this.draftIndex.get(input.draftId);
      if (!byDraft) return false;
      const [chatIdRaw, ...threadParts] = byDraft.split(":");
      const thread = threadParts.join(":");
      await this.stop(Number(chatIdRaw), thread.length > 0 ? thread : undefined);
      return true;
    }
    await this.stop(input.chatId, input.threadId);
    return true;
  }

  isActive(chatId: number, threadId?: string): boolean {
    return this.states.has(this.key(chatId, threadId));
  }
}

