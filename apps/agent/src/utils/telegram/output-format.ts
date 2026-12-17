/**
 * Per-session output-format contract, установленный пулом перед prompt.
 *
 * Инструменты, создающие файлы (generate_report, send_file), проверяют этот
 * контракт: запрещено подменять запрошенный формат PDF-ом и прикреплять файлы,
 * если пользователь попросил ответ в чате.
 */
import {
  isFormatAllowed,
  shouldGeneratePdf,
  type FormatIntent,
  type RequestedFormat,
} from "../../runtime/routing/format-intent.js";

const registry = new Map<string, FormatIntent>();

export function setRequestedFormat(sessionId: string, intent: FormatIntent): void {
  registry.set(sessionId, intent);
}

export function getRequestedFormat(sessionId: string): FormatIntent | undefined {
  return registry.get(sessionId);
}

export function clearRequestedFormat(sessionId: string): void {
  registry.delete(sessionId);
}

export interface DeliveryGuard {
  allowed: boolean;
  reason?: "chat_only" | "format_mismatch" | "widget_requested";
}

/** Можно ли прикреплять файл этого формата в текущем ходе. */
export function checkFileDelivery(
  sessionId: string,
  format: RequestedFormat | "other",
): DeliveryGuard {
  const intent = registry.get(sessionId);
  if (!intent) return { allowed: true };
  if (intent.chatOnly) return { allowed: false, reason: "chat_only" };
  if (intent.widgetRequested) return { allowed: false, reason: "widget_requested" };
  if (format === "other") return { allowed: true };
  // PDF — только по явному запросу PDF/документа (не «по умолчанию»).
  if (format === "pdf") {
    return shouldGeneratePdf(intent)
      ? { allowed: true }
      : { allowed: false, reason: "format_mismatch" };
  }
  return isFormatAllowed(intent, format)
    ? { allowed: true }
    : { allowed: false, reason: "format_mismatch" };
}

/** Текст отказа для инструмента (модель видит его и не повторяет подмену). */
export function formatGuardMessage(reason: DeliveryGuard["reason"], requested: string): string {
  if (reason === "chat_only") {
    return "Отправка файла заблокирована: пользователь попросил ответить в чате без файлов.";
  }
  if (reason === "widget_requested") {
    return "Отправка файла заблокирована: пользователь попросил веб-страницу/дашборд. Используй send_mini_app, а не PDF/файл.";
  }
  return `Генерация ${requested} заблокирована: пользователь запросил другой формат. Подменять формат нельзя.`;
}

/** Короткая пометка пользователю, если файл был подавлен контрактом формата. */
export function formatGuardUserNote(sessionId: string): string | null {
  const intent = registry.get(sessionId);
  if (!intent) return null;
  if (intent.chatOnly) return "Файл не приложен: вы просили ответить в чате.";
  if (intent.widgetRequested) return "Файл не приложен: вы просили веб-страницу/виджет.";
  if (intent.explicitFormats.length > 0) {
    return `Файл не приложен: вы просили формат ${intent.explicitFormats.join(", ")}.`;
  }
  if (!intent.documentRequested) {
    return "Файл не приложен: PDF не запрашивался. Ответ — в чате.";
  }
  return null;
}
