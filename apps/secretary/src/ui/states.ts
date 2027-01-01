/** F11: единые состояния экранов — скелетон, пусто, ошибка. Без инлайн-стилей. */
import { esc } from "../lib/html.js";

export function skeletonHtml(kind: "list" | "cards" | "thread" = "list", rows = 3): string {
  const lines = Array.from({ length: Math.max(1, rows) }, (_, index) => `<div class="skeleton sk${index === 0 ? "" : " short"}"></div>`).join("");
  return `<div class="ui-skeleton ui-skeleton-${kind}" aria-busy="true" aria-live="polite" aria-label="Загрузка">${lines}</div>`;
}

export interface EmptyStateOptions {
  readonly icon?: string;
  readonly title: string;
  readonly text?: string;
  readonly actionLabel?: string;
  readonly action?: string;
  readonly actionAttrs?: string;
}

export function emptyStateHtml(options: EmptyStateOptions): string {
  const icon = options.icon ? `<div class="ui-empty-icon" aria-hidden="true">${options.icon}</div>` : "";
  const text = options.text ? `<p class="ui-empty-text">${esc(options.text)}</p>` : "";
  const action = options.actionLabel && options.action
    ? `<button class="btn small sec" type="button" data-action="${esc(options.action)}" ${options.actionAttrs ?? ""}>${esc(options.actionLabel)}</button>`
    : "";
  return `<div class="ui-empty emptybox" role="status">${icon || `<span class="orb" aria-hidden="true"></span>`}<h2 class="ui-empty-title">${esc(options.title)}</h2>${text}${action}</div>`;
}

export interface ErrorStateOptions {
  readonly text?: string;
  readonly retryAction?: string;
  readonly retryLabel?: string;
}

export function errorStateHtml(options: ErrorStateOptions = {}): string {
  const text = options.text ?? "Не удалось загрузить данные";
  const retry = options.retryAction
    ? `<button class="btn small" type="button" data-action="${esc(options.retryAction)}">${esc(options.retryLabel ?? "Повторить")}</button>`
    : "";
  return `<div class="ui-error error-banner" role="alert"><h2 class="ui-error-title">Ошибка</h2><span class="ui-error-text">${esc(text)}</span>${retry}</div>`;
}
