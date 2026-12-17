/**
 * Telegram bot capabilities: privacy mode, admin status, permissions.
 * Fail-closed for authorization decisions; diagnostics explain blockers.
 */
import type { TelegramChatCapabilities } from "@griha/shared-types";
import { emit } from "@griha/observability";

export interface TelegramMeInfo {
  id: number;
  username?: string;
  can_join_groups?: boolean;
  can_read_all_group_messages?: boolean;
  privacy_mode?: string;
  privacyMode?: string;
  active_usernames?: string[];
}

export interface TelegramChatInfo {
  id: number;
  type?: string;
  title?: string;
  username?: string;
  is_forum?: boolean;
}

export interface TelegramMemberInfo {
  status?: string;
  can_delete_messages?: boolean;
  can_restrict_members?: boolean;
  can_pin_messages?: boolean;
}

export interface TelegramAdminInfo {
  status?: string;
  user?: { id?: number; is_bot?: boolean; username?: string };
}

export interface TelegramCapabilitiesApi {
  getMe(): Promise<TelegramMeInfo>;
  getChat(chatId: number): Promise<TelegramChatInfo>;
  getChatAdministrators(chatId: number): Promise<TelegramAdminInfo[]>;
  getChatMember(chatId: number, userId: number): Promise<TelegramMemberInfo>;
  rawCall?<T = unknown>(method: string, params: Record<string, unknown>): Promise<T>;
}

export interface CapabilitiesDiagnostics {
  chatId: string;
  capabilities: TelegramChatCapabilities;
  botUsername?: string;
  chatTitle?: string;
  blockers: string[];
  summary: string;
}

export interface TelegramCapabilitiesServiceOptions {
  api: TelegramCapabilitiesApi;
  cacheTtlMs?: number;
  now?: () => number;
}

interface CacheEntry {
  capabilities: TelegramChatCapabilities;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 60_000;

function privacyModeOf(me: TelegramMeInfo): string | undefined {
  const raw = me.privacy_mode ?? me.privacyMode;
  return typeof raw === "string" ? raw : undefined;
}

function isAdminStatus(status: string | undefined): boolean {
  return status === "administrator" || status === "creator";
}

export class TelegramCapabilitiesService {
  private readonly api: TelegramCapabilitiesApi;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private selfInfo: TelegramMeInfo | null = null;

  constructor(options: TelegramCapabilitiesServiceOptions) {
    this.api = options.api;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  invalidate(chatId?: string): void {
    if (chatId) this.cache.delete(chatId);
    else this.cache.clear();
  }

  async getSelf(force = false): Promise<TelegramMeInfo> {
    if (!force && this.selfInfo) return this.selfInfo;
    this.selfInfo = await this.api.getMe();
    return this.selfInfo;
  }

  getCached(chatId: string): TelegramChatCapabilities | undefined {
    const entry = this.cache.get(chatId);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(chatId);
      return undefined;
    }
    return { ...entry.capabilities };
  }

  async getCapabilities(chatId: string, force = false): Promise<TelegramChatCapabilities> {
    if (!force) {
      const cached = this.getCached(chatId);
      if (cached) return cached;
    }
    return this.refresh(chatId);
  }

  /**
   * Fetch fresh capabilities. Throws when Telegram API cannot be reached so
   * callers can distinguish unknown state from confirmed non-admin.
   */
  async refresh(chatId: string): Promise<TelegramChatCapabilities> {
    const me = await this.getSelf();
    const capabilities = await this.fetchCapabilities(chatId, me);
    this.cache.set(chatId, {
      capabilities,
      expiresAt: this.now() + this.cacheTtlMs,
    });
    emit({
      component: "telegram.group",
      event: "telegram.capability.refreshed",
      chatId,
      data: {
        botIsAdmin: capabilities.botIsAdmin,
        botCanReadAll: capabilities.botCanReadAll,
        privacyMode: capabilities.privacyMode,
      },
    });
    return { ...capabilities };
  }

  async refreshSafe(chatId: string): Promise<TelegramChatCapabilities | undefined> {
    try {
      return await this.refresh(chatId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[telegram-capabilities] refresh failed chat=${chatId}: ${msg}`);
      return this.getCached(chatId);
    }
  }

  private async fetchCapabilities(
    chatId: string,
    me: TelegramMeInfo,
  ): Promise<TelegramChatCapabilities> {
    const numericChatId = Number(chatId);
    const member = await this.api.getChatMember(numericChatId, me.id);
    const isAdmin = isAdminStatus(member.status);
    const canReadAll = isAdmin || me.can_read_all_group_messages === true;
    return {
      botIsAdmin: isAdmin,
      botCanReadAll: canReadAll,
      canDeleteMessages: member.can_delete_messages === true || member.status === "creator",
      canRestrictMembers: member.can_restrict_members === true || member.status === "creator",
      canPinMessages: member.can_pin_messages === true || member.status === "creator",
      privacyMode: privacyModeOf(me),
      checkedAt: new Date(this.now()).toISOString(),
    };
  }

  /** Fetch chat metadata and admin list (used by onboarding/diagnostics). */
  async describeChat(chatId: string): Promise<{
    chat: TelegramChatInfo;
    me: TelegramMeInfo;
    admins: TelegramAdminInfo[];
    capabilities: TelegramChatCapabilities;
  }> {
    const me = await this.getSelf();
    const chat = await this.api.getChat(Number(chatId));
    const admins = this.api.rawCall
      ? await (this.api.rawCall("getChatAdministrators", {
          chat_id: Number(chatId),
          return_bots: true,
        }) as Promise<TelegramAdminInfo[]>)
      : await this.api.getChatAdministrators(Number(chatId));
    const capabilities = await this.refresh(chatId);
    return { chat, me, admins, capabilities };
  }

  async diagnose(chatId: string): Promise<CapabilitiesDiagnostics> {
    let me: TelegramMeInfo;
    let capabilities: TelegramChatCapabilities;
    let chatTitle: string | undefined;
    try {
      me = await this.getSelf();
      capabilities = await this.refresh(chatId);
      const chat = await this.api.getChat(Number(chatId));
      chatTitle = chat.title;
    } catch (err: unknown) {
      const blockers = ["api-error"];
      const summary = `Не удалось получить права бота: ${err instanceof Error ? err.message : String(err)}`;
      return {
        chatId,
        capabilities: {
          botIsAdmin: false,
          botCanReadAll: false,
          canDeleteMessages: false,
          canRestrictMembers: false,
          canPinMessages: false,
          checkedAt: new Date(this.now()).toISOString(),
        },
        blockers,
        summary,
      };
    }

    const blockers: string[] = [];
    if (!capabilities.botCanReadAll) {
      blockers.push("privacy-mode");
    }
    if (!capabilities.botIsAdmin) {
      blockers.push("not-admin");
    }
    if (!capabilities.canDeleteMessages) blockers.push("cannot-delete");
    if (!capabilities.canRestrictMembers) blockers.push("cannot-restrict");
    if (!capabilities.canPinMessages) blockers.push("cannot-pin");

    const lines: string[] = [];
    if (chatTitle) lines.push(`Чат: ${chatTitle} (${chatId})`);
    lines.push(
      `Бот: ${me.username ? `@${me.username}` : me.id}; админ: ${capabilities.botIsAdmin ? "да" : "нет"}; ` +
        `read-all: ${capabilities.botCanReadAll ? "да" : "нет"}`,
    );
    if (capabilities.privacyMode) lines.push(`Privacy mode: ${capabilities.privacyMode}`);
    if (blockers.includes("privacy-mode") && !capabilities.botIsAdmin) {
      lines.push(
        "Бот видит только команды/упоминания. Сделайте бота администратором или отключите privacy mode; " +
          "после смены privacy mode может потребоваться пере-добавить бота в группу.",
      );
    }
    if (blockers.includes("not-admin")) {
      lines.push("Бот не администратор: модерация и чтение всех сообщений недоступны.");
    }
    return {
      chatId,
      capabilities,
      botUsername: me.username,
      chatTitle,
      blockers,
      summary: lines.join("\n"),
    };
  }
}

/** Wrap a grammY-like Bot API with a raw fallback for methods with new params. */
export function capabilitiesApiFromBot(botApi: {
  getMe(): Promise<TelegramMeInfo>;
  getChat(chatId: number): Promise<TelegramChatInfo>;
  getChatAdministrators(chatId: number): Promise<TelegramAdminInfo[]>;
  getChatMember(chatId: number, userId: number): Promise<TelegramMemberInfo>;
  raw?: { call?: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T> };
}): TelegramCapabilitiesApi {
  const raw = botApi.raw?.call;
  return {
    getMe: () => botApi.getMe(),
    getChat: (chatId) => botApi.getChat(chatId),
    getChatAdministrators: (chatId) => botApi.getChatAdministrators(chatId),
    getChatMember: (chatId, userId) => botApi.getChatMember(chatId, userId),
    ...(raw
      ? {
          rawCall: <T = unknown>(method: string, params: Record<string, unknown>) =>
            raw.call(botApi.raw, method, params) as Promise<T>,
        }
      : {}),
  };
}
