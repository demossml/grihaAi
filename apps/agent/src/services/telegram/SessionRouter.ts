import { buildTelegramSessionKey } from "../../../.pi/extensions/telegram-bot/session-key.js";

export type TelegramSessionScope = "per_user" | "shared_group";

export interface SessionKeyInput {
  userId: number | string;
  chatId?: number | string;
  threadId?: string;
  chatType?: string;
  scope?: TelegramSessionScope;
}

export interface SessionRouterOptions {
  /** Default scope for group chats; private chats are always per-user. */
  groupScope?: TelegramSessionScope;
}

export class TelegramSessionRouter {
  private readonly groupScope: TelegramSessionScope;

  constructor(options: SessionRouterOptions = {}) {
    this.groupScope = options.groupScope ?? "per_user";
  }

  key(input: SessionKeyInput): string {
    const isGroup = input.chatType === "group" || input.chatType === "supergroup";
    const scope = input.scope ?? (isGroup ? this.groupScope : "per_user");
    if (scope === "shared_group" && isGroup && input.chatId !== undefined) {
      const thread = input.threadId ? `:t:${input.threadId}` : "";
      return `tg:group:${String(input.chatId)}${thread}`;
    }
    return buildTelegramSessionKey({
      userId: input.userId,
      chatId: input.chatId,
      threadId: input.threadId,
    });
  }
}
