/**
 * Telegram Mini App (6.7 Coffee control panel) helpers for Griha.
 *
 * Telegram restrictions:
 *   - inline `web_app` buttons are allowed only in private chats;
 *   - in groups/channels a URL button on `https://t.me/<bot>/<app>?startapp=...`
 *     or a plain link is used instead.
 */
import type { InlineButton } from "../../utils/telegram/session-files.js";

export interface TelegramMiniAppConfig {
  /** Public HTTPS base URL of the Mini App, without trailing slash. */
  url: string;
  /** Telegram Mini App short name (BotFather / Direct Link `t.me/<bot>/<app>`). */
  shortName: string;
  /** Bot username without leading @, when known. */
  botUsername?: string;
  /** Default startapp code (hash route). */
  defaultStartapp: string;
}

const VALID_STARTAPP = /^[A-Za-z0-9_-]+$/;
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,}$/;

/** Normalize startapp/hash route; empty string when invalid. */
export function normalizeMiniAppRoute(route?: string): string {
  const cleaned = (route ?? "")
    .trim()
    .replace(/^#/, "")
    .replace(/^\/+/, "");
  return VALID_STARTAPP.test(cleaned) ? cleaned : "";
}

/** Resolve Mini App configuration from env. Disabled when URL is missing or flag is 0. */
export function resolveTelegramMiniAppConfig(opts?: {
  botUsername?: string;
  env?: NodeJS.ProcessEnv;
}): TelegramMiniAppConfig | null {
  const env = opts?.env ?? process.env;
  if (env.GRIHA_MINI_APP === "0") return null;
  const rawUrl = env.GRIHA_MINI_APP_URL?.trim();
  if (!rawUrl) return null;
  const shortName = env.GRIHA_MINI_APP_SHORT_NAME?.trim() || "app";
  const candidateUsername = (
    opts?.botUsername ??
    env.GRIHA_BOT_USERNAME ??
    env.TELEGRAM_BOT_USERNAME ??
    ""
  )
    .trim()
    .replace(/^@/, "");
  const botUsername = USERNAME_PATTERN.test(candidateUsername)
    ? candidateUsername
    : undefined;
  const defaultStartapp =
    normalizeMiniAppRoute(env.GRIHA_MINI_APP_STARTAPP) || "griha";
  return {
    url: rawUrl.replace(/\/+$/, ""),
    shortName,
    ...(botUsername ? { botUsername } : {}),
    defaultStartapp,
  };
}

/** Direct Mini App URL for a web_app button in a private chat. */
export function buildMiniAppDirectUrl(
  config: TelegramMiniAppConfig,
  route?: string,
): string {
  const code = normalizeMiniAppRoute(route) || config.defaultStartapp;
  return `${config.url}/#/${code}`;
}

/** Deep link usable in groups/channels: https://t.me/<bot>/<app>?startapp=<code>. */
export function buildMiniAppTelegramLink(
  config: TelegramMiniAppConfig,
  route?: string,
): string | null {
  if (!config.botUsername) return null;
  const code = normalizeMiniAppRoute(route) || config.defaultStartapp;
  return `https://t.me/${config.botUsername}/${config.shortName}?startapp=${encodeURIComponent(code)}`;
}

/**
 * Build an inline button for the chat type. Private → web_app; group/channel →
 * URL button (t.me deep link). Returns null when a group link cannot be built
 * (bot username unknown) — caller should send the direct URL as text.
 */
export function buildMiniAppButton(input: {
  chatType: string;
  config: TelegramMiniAppConfig;
  route?: string;
  text?: string;
}): InlineButton | null {
  const text = input.text?.trim() || "Открыть Пульт Гриши";
  if (input.chatType === "private") {
    return { text, webAppUrl: buildMiniAppDirectUrl(input.config, input.route) };
  }
  const link = buildMiniAppTelegramLink(input.config, input.route);
  return link ? { text, url: link } : null;
}

/** Human-readable hint when Mini App is not configured. */
export function miniAppNotConfiguredMessage(): string {
  return "Mini App не настроен: задайте GRIHA_MINI_APP_URL (например, https://mini.67coffee.ru) и перезапустите бота.";
}

/** Normalize chat type for a raw Telegram chat id when only the id is available. */
export function chatTypeFromChatId(chatId: string): string {
  return chatId.startsWith("-") ? "group" : "private";
}
