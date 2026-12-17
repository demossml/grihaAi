/**
 * Мост доставки кнопки Mini App из Telegram-субсессий в контроллер бота.
 * Как и file-send-bridge/widget-send-bridge: инструмент исполняется в
 * субсессии, а фактическая отправка идёт через текущий bot instance.
 */

export interface TelegramMiniAppSendInput {
  chatId: number;
  chatType: string;
  threadId?: string;
  route?: string;
  text?: string;
  /** Текст сообщения-анонса (если нужен отдельно от текста кнопки). */
  caption?: string;
  /** Текст inline-кнопки (по умолчанию `text`). */
  buttonText?: string;
}

export interface TelegramMiniAppSendResult {
  ok: boolean;
  url?: string;
  messageId?: number;
  buttonKind?: "web_app" | "url";
  error?: string;
}

export type TelegramMiniAppSender = (
  input: TelegramMiniAppSendInput,
) => Promise<TelegramMiniAppSendResult>;

let sender: TelegramMiniAppSender | null = null;

export function setTelegramMiniAppSender(fn: TelegramMiniAppSender | null): void {
  sender = fn;
}

export function getTelegramMiniAppSender(): TelegramMiniAppSender | null {
  return sender;
}
