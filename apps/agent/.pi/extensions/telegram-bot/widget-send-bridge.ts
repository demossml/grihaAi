/**
 * Мост доставки HTML-виджетов из Telegram-субсессий в контроллер бота.
 *
 * Инструмент `send_widget` исполняется внутри изолированной субсессии, а
 * фактический `sendWidget` должен идти через текущий bot instance. Контроллер
 * регистрирует сюда getter активного raw API; инструмент читает его в момент
 * вызова. Форма та же, что у file-send-bridge.ts.
 */
import type { TelegramRawCall } from "../../../src/services/telegram/TelegramApiExt.js";

let rawCallGetter: (() => TelegramRawCall | undefined) | null = null;

export function setTelegramWidgetRawCall(getter: (() => TelegramRawCall | undefined) | null): void {
  rawCallGetter = getter;
}

export function getTelegramWidgetRawCall(): TelegramRawCall | undefined {
  return rawCallGetter?.();
}
