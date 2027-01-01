import { esc, setInnerHtml } from "../lib/html.js";
import { focusFirst, prefersReducedMotion, restoreFocus } from "./a11y.js";

export type OverlayKind = "dialog" | "sheet";

export interface OverlayOptions {
  id: string;
  title: string;
  content: string;
  kind?: OverlayKind;
  className?: string;
  trigger?: HTMLElement | null;
  onClose?: () => void;
}

interface OverlayEntry {
  dialog: HTMLDialogElement;
  trigger: HTMLElement | null;
  onClose?: () => void;
  native: boolean;
}

const openStack: OverlayEntry[] = [];

function closeEntry(entry: OverlayEntry, reason: string): void {
  const index = openStack.findIndex((item) => item.dialog === entry.dialog);
  if (index >= 0) openStack.splice(index, 1);
  entry.dialog.dataset.closeReason = reason;
  if (entry.native && entry.dialog.open) entry.dialog.close(reason);
  else entry.dialog.remove();
  entry.onClose?.();
  restoreFocus(entry.trigger);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || openStack.length === 0) return;
  const top = openStack[openStack.length - 1]!;
  event.preventDefault();
  closeEntry(top, "escape");
}

function ensureGlobalListener(): void {
  if (typeof document === "undefined") return;
  document.removeEventListener("keydown", onKeyDown);
  document.addEventListener("keydown", onKeyDown);
}

export function openOverlay(options: OverlayOptions): HTMLDialogElement {
  ensureGlobalListener();
  const existing = document.querySelector<HTMLDialogElement>(`dialog[data-ui-overlay="${CSS.escape(options.id)}"]`);
  if (existing) {
    existing.remove();
    const stale = openStack.findIndex((item) => item.dialog === existing);
    if (stale >= 0) openStack.splice(stale, 1);
  }
  const dialog = document.createElement("dialog");
  const kind = options.kind ?? "dialog";
  dialog.className = `ui-${kind} ${options.className ?? ""}`.trim();
  dialog.dataset.uiOverlay = options.id;
  dialog.setAttribute("aria-labelledby", `ui-overlay-title-${options.id}`);
  // AUD-06: модальный оверлей объявляется диалогом для скринридеров.
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", String(kind === "dialog"));
  dialog.setAttribute("closedby", "any");
  setInnerHtml(dialog, `
    <div class="ui-overlay-head">
      <h2 id="ui-overlay-title-${esc(options.id)}" class="ui-overlay-title">${esc(options.title)}</h2>
      <button class="ui-btn ui-btn-ghost ui-btn-icon" type="button" data-ui-overlay-close aria-label="Закрыть">✕</button>
    </div>
    <div class="ui-overlay-body">${options.content}</div>
  `);
  const native = typeof dialog.showModal === "function";
  const trigger = options.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const entry: OverlayEntry = { dialog, trigger, ...(options.onClose ? { onClose: options.onClose } : {}), native };
  const closeButton = dialog.querySelector<HTMLButtonElement>("[data-ui-overlay-close]");
  closeButton?.addEventListener("click", () => closeEntry(entry, "button"));
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeEntry(entry, "cancel");
  });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) closeEntry(entry, "backdrop");
  });
  if (native) {
    dialog.addEventListener("close", () => {
      const index = openStack.findIndex((item) => item.dialog === dialog);
      if (index >= 0) openStack.splice(index, 1);
      options.onClose?.();
      restoreFocus(trigger);
      // AUD-06: закрытый оверлей убираем из DOM, чтобы [role=dialog] не оставался в дереве
      // и проверки «оверлей закрыт» / скринридеры не видели призрачный диалог.
      dialog.remove();
    });
  }
  document.body.appendChild(dialog);
  if (native) dialog.showModal();
  else dialog.setAttribute("open", "");
  dialog.dataset.motion = prefersReducedMotion() ? "reduced" : "full";
  openStack.push(entry);
  focusFirst(dialog, "[autofocus], input:not([type='hidden']), textarea, select, button:not([data-ui-overlay-close])");
  return dialog;
}

export function closeOverlay(id: string): void {
  const entry = openStack.find((item) => item.dialog.dataset.uiOverlay === id);
  if (entry) closeEntry(entry, "close");
}

export function closeTopOverlay(): void {
  const entry = openStack[openStack.length - 1];
  if (entry) closeEntry(entry, "close");
}

export function hasOpenOverlay(): boolean {
  return openStack.length > 0;
}
