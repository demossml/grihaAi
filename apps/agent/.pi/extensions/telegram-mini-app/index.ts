/**
 * Инструмент send_mini_app — отправка кнопки Mini App (Пульт Гриши / 6.7 Coffee)
 * в текущий Telegram-чат: в личке — web_app-кнопка, в группе — URL-кнопка
 * t.me/<bot>/<app>?startapp=... . Это штатная замена send_widget для
 * веб-страниц/дашбордов/интерактивных карточек.
 */
import { Type, type Static } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import {
  buildMiniAppDirectUrl,
  buildMiniAppTelegramLink,
  chatTypeFromChatId,
  miniAppNotConfiguredMessage,
  resolveTelegramMiniAppConfig,
} from "../../../src/services/telegram/TelegramMiniAppService.js";
import { getTelegramMiniAppSender } from "../telegram-bot/mini-app-bridge.js";

const SendMiniAppSchema = Type.Object({
  route: Type.Optional(Type.String({ maxLength: 64 })),
  text: Type.Optional(Type.String({ maxLength: 1024 })),
});
type SendMiniAppParams = Static<typeof SendMiniAppSchema>;

function fail(text: string): AgentToolResult<{ error?: string }> {
  return { content: [{ type: "text", text }], details: { error: text } };
}

export default function telegramMiniAppTool(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "send_mini_app",
    label: "Отправить Mini App (кнопку/ссылку)",
    description:
      "Отправить пользователю кнопку Mini App «Пульт Гриши» (6.7 Coffee control panel). " +
      "В личке — inline web_app-кнопка, в группе — URL-кнопка t.me/<bot>/<app>?startapp=... . " +
      "Используй, когда пользователь просит веб-страницу, дашборд, интерактивную карточку, " +
      "мини-приложение или «Пульт Гриши». Не используй send_widget.",
    parameters: SendMiniAppSchema,
    async execute(
      _toolCallId: string,
      params: SendMiniAppParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ url?: string; error?: string }>> {
      const sessionCtx = getSessionContext(ctx.sessionManager.getSessionId());
      if (!sessionCtx?.chatId) {
        return fail("send_mini_app доступен только в Telegram-чате.");
      }
      const config = resolveTelegramMiniAppConfig();
      if (!config) return fail(miniAppNotConfiguredMessage());

      const chatType = chatTypeFromChatId(sessionCtx.chatId);
      const sender = getTelegramMiniAppSender();
      if (!sender) {
        const fallback =
          chatType === "private"
            ? buildMiniAppDirectUrl(config, params.route)
            : buildMiniAppTelegramLink(config, params.route) ??
              buildMiniAppDirectUrl(config, params.route);
        return fail(`Telegram-бот сейчас не запущен. Ссылка на Mini App: ${fallback}`);
      }

      const result = await sender({
        chatId: Number(sessionCtx.chatId),
        chatType,
        ...(sessionCtx.threadId ? { threadId: sessionCtx.threadId } : {}),
        ...(params.route !== undefined ? { route: params.route } : {}),
        ...(params.text !== undefined ? { text: params.text } : {}),
      });
      if (!result.ok) {
        return fail(`Не удалось отправить Mini App: ${result.error ?? "неизвестная ошибка"}`);
      }
      const url = result.url ?? buildMiniAppDirectUrl(config, params.route);
      return {
        content: [{ type: "text", text: `Mini App отправлен: ${url}` }],
        details: { url },
      };
    },
  });
}
