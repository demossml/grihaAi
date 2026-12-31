/**
 * Popover API + Anchor Positioning контроллер (план Platform 2027, волна 1).
 * Декоративная обёртка: не требует CSS anchor для работы (position: fixed fallback).
 */

export type PopoverPlacement = "bottom-start" | "bottom-end" | "top-start" | "top-end" | "right-start" | "left-start";
export type PopoverRole = "menu" | "dialog" | "listbox" | "tooltip";

export interface PopoverSpec {
  readonly id: string;
  readonly anchorId: string;
  readonly placement: PopoverPlacement;
  readonly role?: PopoverRole;
  /** true → popover="auto" (light dismiss), false → "manual". */
  readonly lightDismiss?: boolean;
  readonly modal?: boolean;
}

export interface PopoverController {
  show(spec: PopoverSpec): void;
  hide(id: string): void;
  hideAll(except?: string): void;
  isOpen(id: string): boolean;
}

type PopoverElement = HTMLElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
  togglePopover?: (force?: boolean) => boolean;
};

export function popoverSupported(): boolean {
  return typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
}

export function anchorPositioningSupported(): boolean {
  try {
    return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("anchor-name: --a");
  } catch {
    return false;
  }
}

/** Якорное имя для CSS: `--<id>`. */
export function anchorNameFor(id: string): string {
  return `--${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

/**
 * Разметочные атрибуты для попапа (id/role/popover/data-placement).
 * Чистая функция — удобно тестировать и вставлять в шаблоны.
 */
export function popoverAttributes(spec: PopoverSpec): string {
  const light = spec.lightDismiss !== false;
  const role = spec.role ?? "menu";
  return [
    `id="${spec.id}"`,
    `popover="${light ? "auto" : "manual"}"`,
    `role="${role}"`,
    `data-placement="${spec.placement}"`,
    `style="position-anchor:${anchorNameFor(spec.anchorId)}"`,
  ].join(" ");
}

/** Атрибуты кнопки-якоря. */
export function anchorAttributes(spec: Pick<PopoverSpec, "anchorId" | "id" | "role">): string {
  const haspopup = spec.role === "dialog" ? "dialog" : spec.role === "listbox" ? "listbox" : "menu";
  return [
    `id="${spec.anchorId}"`,
    `aria-haspopup="${haspopup}"`,
    `aria-expanded="false"`,
    `aria-controls="${spec.id}"`,
    `style="anchor-name:${anchorNameFor(spec.anchorId)}"`,
  ].join(" ");
}

export function createPopoverController(root?: ParentNode | null): PopoverController {
  const resolveRoot = (): ParentNode | null => root ?? (typeof document !== "undefined" ? document : null);
  const find = (id: string): PopoverElement | null => {
    const scope = resolveRoot();
    if (!scope) return null;
    try {
      return scope.querySelector<PopoverElement>(`#${CSS.escape(id)}`);
    } catch {
      return null;
    }
  };

  const isOpen = (id: string): boolean => {
    const el = find(id);
    if (!el) return false;
    if (popoverSupported()) return el.matches(":popover-open");
    return el.classList.contains("is-open");
  };

  const hide = (id: string): void => {
    const el = find(id);
    if (!el) return;
    if (popoverSupported() && typeof el.hidePopover === "function") {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
        return;
      } catch {
        /* ниже фолбэк */
      }
    }
    el.classList.remove("is-open");
    el.setAttribute("aria-hidden", "true");
  };

  const hideAll = (except?: string): void => {
    const scope = resolveRoot();
    if (!scope) return;
    const nodes = scope.querySelectorAll<HTMLElement>("[popover], [data-popover].is-open");
    for (const node of nodes) {
      const id = node.id || node.dataset.popover || "";
      if (id && id !== except) hide(id);
    }
  };

  const show = (spec: PopoverSpec): void => {
    const el = find(spec.id) ?? find(spec.id === "chat-menu" ? "chat-menu" : spec.id);
    if (!el) return;
    if (!popoverSupported()) {
      el.classList.add("is-open");
      el.setAttribute("aria-hidden", "false");
      return;
    }
    el.setAttribute("popover", spec.lightDismiss === false ? "manual" : "auto");
    try {
      el.showPopover?.();
    } catch {
      el.classList.add("is-open");
    }
  };

  return { show, hide, hideAll, isOpen };
}
