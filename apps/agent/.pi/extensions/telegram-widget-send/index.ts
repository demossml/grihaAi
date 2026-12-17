/**
 * Инструмент send_widget — отправка HTML-виджета (Bot API 10.4 `sendWidget`)
 * в текущую Telegram-личку.
 *
 * Внимание: с 13.11.2026 Telegram отключил `sendWidget` для обычных ботов в
 * production (даже в личке). Инструмент остаётся для совместимости и явных
 * запросов «HTML-виджет», но при отказе Telegram возвращает финальный ответ
 * без ретраев и направляет в `send_mini_app`.
 */
import { Type, type Static } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getSessionContext } from "../user-rules/context.js";
import { isTelegramWidgetsEnabled } from "../../../src/services/telegram/flags.js";
import {
  assertWidgetHtml,
  isWidgetNotAllowedError,
  recordTelegramWidgetBlocked,
  TelegramWidgetError,
} from "../../../src/services/telegram/TelegramWidgetService.js";
import { TelegramApiExt } from "../../../src/services/telegram/TelegramApiExt.js";
import {
  buildMiniAppDirectUrl,
  buildMiniAppTelegramLink,
  chatTypeFromChatId,
  resolveTelegramMiniAppConfig,
} from "../../../src/services/telegram/TelegramMiniAppService.js";
import { getTelegramWidgetRawCall } from "../telegram-bot/widget-send-bridge.js";
import { logTelegramEvent } from "../telegram-bot/telegram-diagnostics.js";

const SendWidgetSchema = Type.Object({
  html: Type.String({ minLength: 1, maxLength: 32768 }),
  caption: Type.Optional(Type.String({ maxLength: 1024 })),
});
type SendWidgetParams = Static<typeof SendWidgetSchema>;

function fail(text: string): AgentToolResult<{ error?: string }> {
  return { content: [{ type: "text", text }], details: { error: text } };
}

function miniAppHint(chatId: string): string {
  const config = resolveTelegramMiniAppConfig();
  if (!config) return "Mini App не настроен (GRIHA_MINI_APP_URL).";
  if (chatTypeFromChatId(chatId) === "private") {
    return `Открой Mini App: ${buildMiniAppDirectUrl(config)}`;
  }
  return `Ссылка на Mini App: ${buildMiniAppTelegramLink(config) ?? buildMiniAppDirectUrl(config)}`;
}

export default function telegramWidgetSend(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "send_widget",
    label: "Отправить HTML-виджет в Telegram",
    description:
      "Отправить сообщение-HTML-виджет (Telegram Bot API 10.4 sendWidget) в текущую личку с ботом. " +
      "Используй ТОЛЬКО когда пользователь явно просит «HTML-виджет». " +
      "Для веб-страницы, интерактивной карточки, дашборда, мини-приложения или «Пульта Гриши» " +
      "используй send_mini_app — Telegram отключил sendWidget для обычных ботов в production. " +
      "HTML должен быть самодостаточным (без внешних ресурсов), до 32 КБ. В группах send_widget недоступен.",
    parameters: SendWidgetSchema,
    async execute(
      _toolCallId: string,
      params: SendWidgetParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ messageId?: number; widgetId?: string; error?: string }>> {
      if (!isTelegramWidgetsEnabled(process.env)) {
        return fail(
          "HTML-виджеты отключены: включите GRIHA_TG_WIDGETS=1 на сервере. " +
            "Для веб-страниц/дашбордов используй send_mini_app.",
        );
      }
      const sessionCtx = getSessionContext(ctx.sessionManager.getSessionId());
      if (!sessionCtx?.chatId) {
        return fail("send_widget доступен только в Telegram-чате.");
      }
      if (sessionCtx.chatId.startsWith("-")) {
        return fail(
          "HTML-виджеты в production доступны только в личке с ботом. " +
            `В группе используй send_mini_app. ${miniAppHint(sessionCtx.chatId)}`,
        );
      }
      try {
        assertWidgetHtml(params.html);
      } catch (err: unknown) {
        const code = err instanceof TelegramWidgetError ? err.code : "WIDGET_INVALID";
        return fail(
          `HTML-виджет не прошёл проверку (${code}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const raw = getTelegramWidgetRawCall();
      if (!raw) return fail("Telegram-бот сейчас не запущен — виджет отправить некуда.");

      try {
        const result = await new TelegramApiExt(raw).sendWidget(
          Number(sessionCtx.chatId),
          params.html,
          {
            ...(params.caption !== undefined ? { caption: params.caption } : {}),
            ...(sessionCtx.threadId ? { messageThreadId: Number(sessionCtx.threadId) } : {}),
            allowQueries: false,
            isShared: false,
          },
        );
        return {
          content: [
            { type: "text", text: `HTML-виджет отправлен (message_id=${result.messageId}).` },
          ],
          details: {
            messageId: result.messageId,
            ...(result.widgetId ? { widgetId: result.widgetId } : {}),
          },
        };
      } catch (err: unknown) {
        if (isWidgetNotAllowedError(err)) {
          recordTelegramWidgetBlocked("INPUT_MEDIA_WIDGET_NOT_ALLOWED");
          logTelegramEvent({
            event: "telegram.widget.blocked",
            toolName: "send_widget",
            chatId: sessionCtx.chatId,
            sessionId: ctx.sessionManager.getSessionId(),
            reason: "INPUT_MEDIA_WIDGET_NOT_ALLOWED",
          });
          return fail(
            "Telegram отключил HTML-виджеты в production (INPUT_MEDIA_WIDGET_NOT_ALLOWED). " +
              "Не повторяй send_widget — используй send_mini_app. " +
              miniAppHint(sessionCtx.chatId),
          );
        }
        return fail(
          `Не удалось отправить HTML-виджет: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  });
}
