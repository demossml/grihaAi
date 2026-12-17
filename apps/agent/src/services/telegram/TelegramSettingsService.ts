/**
 * Bot settings (Bot API 10.5): getMe -> BotFullInfo, setMySettings, topics,
 * callback_query_mode and owner invite link. Changes must be explicit and
 * owner-only (enforced by the command handler).
 */
import { TelegramApiExt, type TelegramBotSettings, type TelegramRawCall } from "./TelegramApiExt.js";

export interface TelegramBotInfo {
  id?: number;
  username?: string;
  activeUsernames: string[];
  hasTopicSidebar: boolean;
  hasTopicsEnabled: boolean;
  privacyModeDisabled: boolean;
  canJoinGroups: boolean;
  supportsGuestQueries: boolean;
}

export interface TelegramSettingsResult {
  ok: boolean;
  message: string;
  info?: TelegramBotInfo;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function booleanField(value: unknown): boolean {
  return value === true;
}

export class TelegramSettingsService {
  constructor(private readonly getRawCall: () => TelegramRawCall | undefined) {}

  private api(): TelegramApiExt {
    const raw = this.getRawCall();
    if (!raw) throw new Error("raw Telegram API unavailable");
    return new TelegramApiExt(raw);
  }

  async getInfo(): Promise<TelegramBotInfo> {
    const raw = await this.api().getBotFullInfo();
    const active = Array.isArray(raw.active_usernames)
      ? raw.active_usernames.filter((item): item is string => typeof item === "string")
      : [];
    return {
      ...(typeof raw.id === "number" ? { id: raw.id } : {}),
      ...(stringField(raw.username) ? { username: stringField(raw.username) } : {}),
      activeUsernames: active,
      hasTopicSidebar: booleanField(raw.has_topic_sidebar),
      hasTopicsEnabled: booleanField(raw.has_topics_enabled),
      privacyModeDisabled: booleanField(raw.can_read_all_group_messages),
      canJoinGroups: booleanField(raw.can_join_groups),
      supportsGuestQueries: booleanField(raw.supports_guest_queries),
    };
  }

  async apply(settings: TelegramBotSettings): Promise<TelegramSettingsResult> {
    await this.api().setMySettings(settings);
    const info = await this.getInfo();
    return { ok: true, message: "Настройки применены.", info };
  }

  async inviteLink(): Promise<string> {
    const info = await this.getInfo();
    const username = info.username ?? info.activeUsernames[0];
    if (!username) throw new Error("bot username unavailable");
    return `https://t.me/botinvite/${username.replace(/^@/, "")}`;
  }
}

export interface TelegramSettingsCommandResult {
  reply: string;
  changed?: boolean;
}

export async function runTelegramSettingsCommand(
  service: TelegramSettingsService,
  args: string,
): Promise<TelegramSettingsCommandResult> {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const [sub, value] = parts;
  if (!sub || sub === "show") {
    const info = await service.getInfo();
    const lines = [
      "Настройки Telegram-бота:",
      `username: ${info.username ?? info.activeUsernames[0] ?? "—"}`,
      `topics: ${info.hasTopicsEnabled ? "on" : "off"} (sidebar: ${info.hasTopicSidebar ? "on" : "off"})`,
      `privacy_mode_off (read all group messages): ${info.privacyModeDisabled ? "on" : "off"}`,
      `can_join_groups: ${info.canJoinGroups ? "on" : "off"}`,
      `guest_queries: ${info.supportsGuestQueries ? "on" : "off"}`,
    ];
    return { reply: lines.join("\n") };
  }
  if (sub === "topics") {
    if (value !== "on" && value !== "off") return { reply: "Формат: /settings topics on|off" };
    const enabled = value === "on";
    const res = await service.apply({
      hasTopicsEnabled: enabled,
      hasTopicSidebar: enabled,
      allowsUsersToCreateTopics: enabled,
    });
    return {
      reply: `Темы в личке: ${res.info?.hasTopicsEnabled ? "on" : "off"}.`,
      changed: true,
    };
  }
  if (sub === "privacy") {
    if (value !== "on" && value !== "off") return { reply: "Формат: /settings privacy on|off" };
    const disablePrivacy = value === "on";
    const res = await service.apply({ canReadAllGroupMessages: disablePrivacy });
    return {
      reply: `Read-all group messages: ${res.info?.privacyModeDisabled ? "on" : "off"}.`,
      changed: true,
    };
  }
  if (sub === "callback") {
    if (value !== "default" && value !== "auto" && value !== "inline") {
      return { reply: "Формат: /settings callback default|auto|inline" };
    }
    await service.apply({ callbackQueryMode: value });
    return { reply: `callback_query_mode: ${value}.`, changed: true };
  }
  if (sub === "guest") {
    if (value !== "on" && value !== "off") return { reply: "Формат: /settings guest on|off" };
    const res = await service.apply({ supportsGuestQueries: value === "on" });
    return { reply: `Guest queries: ${res.info?.supportsGuestQueries ? "on" : "off"}.`, changed: true };
  }
  if (sub === "business") {
    if (value !== "on" && value !== "off") return { reply: "Формат: /settings business on|off" };
    await service.apply({ canConnectToBusiness: value === "on" });
    return { reply: `Business connections: ${value}.`, changed: true };
  }
  if (sub === "managed") {
    if (value !== "on" && value !== "off") return { reply: "Формат: /settings managed on|off" };
    await service.apply({ canManageBots: value === "on" });
    return { reply: `Managed bots: ${value}.`, changed: true };
  }
  return {
    reply:
      "Команды: /settings show | topics on|off | callback default|auto|inline | privacy on|off | guest on|off | business on|off | managed on|off",
  };
}
