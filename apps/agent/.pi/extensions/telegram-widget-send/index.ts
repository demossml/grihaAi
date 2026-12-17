/**
 * Инструмент send_widget — отправка HTML-виджета (Bot API 10.4 `sendWidget`)
 * в текущий Telegram-чат. Доступен только в Telegram-субсессиях и только в
 * личке: в production Telegram разрешает виджеты только в private chat.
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
  TelegramWidgetError,
} from "../../../src/services/telegram/TelegramWidgetService.js";
import { TelegramApiExt } from "../../../src/services/telegram/TelegramApiExt.js";
import { getTelegramWidgetRawCall } from "../telegram-bot/widget-send-bridge.js";

const SendWidgetSchema = Type.Object({
  html: Type.String({ minLength: 1, maxLength: 32768 }),
  caption: Type.Optional(Type.String({ maxLength: 1024 })),
});
type SendWidgetParams = Static<typeof SendWidgetSchema>;

function fail(text: string): AgentToolResult<{ error?: string }> {
  return { content: [{ type: "text", text }], details: { error: text } };
}

export default function telegramWidgetSend(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "send_widget",
    label: "Отправить HTML-виджет в Telegram",
    description:
      "Отправить сообщение-HTML-виджет (Telegram Bot API 10.4 sendWidget) в текущую личку с ботом. " +
      "Используй, когда пользователь просит веб-страницу, интерактивную карточку, дашборд или мини-страницу " +
      "прямо в Telegram. HTML должен быть самодостаточным (без внешних ресурсов и сетевых запросов), " +
      "до 32 КБ. В production виджеты работают только в private chat; в группах используй текст/PDF/файл.",
    parameters: SendWidgetSchema,
    async execute(
      _toolCallId: string,
      params: SendWidgetParams,
      _signal: unknown,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<{ messageId?: number; widgetId?: string; error?: string }>> {
      if (!isTelegramWidgetsEnabled(process.env)) {
        return fail("HTML-виджеты отключены: включите GRIHA_TG_WIDGETS=1 на сервере.");
      }
      const sessionCtx = getSessionContext(ctx.sessionManager.getSessionId());
      if (!sessionCtx?.chatId) {
        return fail("send_widget доступен только в Telegram-чате.");
      }
      if (sessionCtx.chatId.startsWith("-")) {
        return fail(
          "HTML-виджеты в production доступны только в личке с ботом. В группе используй текст, PDF или файл.",
        );
      }
      try {
        assertWidgetHtml(params.html);
      } catch (err: unknown) {
        const code = err instanceof TelegramWidgetError ? err.code : "WIDGET_INVALID";
        return fail(`HTML-виджет не прошёл проверку (${code}): ${err instanceof Error ? err.message : String(err)}`);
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
          content: [{ type: "text", text: `HTML-виджет отправлен (message_id=${result.messageId}).` }],
          details: {
            messageId: result.messageId,
            ...(result.widgetId ? { widgetId: result.widgetId } : {}),
          },
        };
      } catch (err: unknown) {
        return fail(`Не удалось отправить HTML-виджет: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  });
}
