/**
 * W-P5: диалог подтверждения 1-к-1 с концептом («Подтвердить действие? … Отмена / Отправить»).
 * Кнопка подтверждения несёт data-action исходного действия — обработчик не нужен.
 */
import { esc } from "../lib/html.js";

export interface ConfirmRequest {
  title: string;
  text: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Действие, которое выполнится по «Подтвердить» (обычно *-confirm). */
  action: string;
  payload?: Record<string, string>;
  tone?: "danger" | "normal";
}

const DATA_KEY_RE = /^[a-z][a-z0-9-]{0,30}$/;

function payloadAttrs(payload: Record<string, string> | undefined): string {
  if (!payload) return "";
  return Object.entries(payload)
    .filter(([key]) => DATA_KEY_RE.test(key))
    .map(([key, value]) => ` data-${key}="${esc(value)}"`)
    .join("");
}

export function confirmDialogHtml(request: ConfirmRequest | null): string {
  if (!request) return "";
  const tone = request.tone === "danger" ? " danger" : "";
  return `<div class="confirm-overlay" role="presentation">
    <div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-text">
      <h2 id="confirm-title">${esc(request.title)}</h2>
      <p id="confirm-text" class="tiny">${esc(request.text)}</p>
      <div class="row-actions confirm-actions">
        <button class="btn sec" type="button" data-action="confirm-cancel">${esc(request.cancelLabel ?? "Отмена")}</button>
        <button class="btn pri${tone}" type="button" data-action="${esc(request.action)}"${payloadAttrs(request.payload)}>${esc(request.confirmLabel)}</button>
      </div>
    </div>
  </div>`;
}
