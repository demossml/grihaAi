const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

export function focusableElements(root: ParentNode = document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") return false;
    return el.offsetParent !== null || el === document.activeElement;
  });
}

export function focusFirst(root: ParentNode, preferred?: string | null): void {
  const preferredEl = preferred ? root.querySelector<HTMLElement>(preferred) : null;
  const target = preferredEl ?? focusableElements(root)[0];
  target?.focus({ preventScroll: true });
}

export function restoreFocus(element: HTMLElement | null | undefined): void {
  if (!element || !element.isConnected) return;
  try {
    element.focus({ preventScroll: true });
  } catch {
    // detached/disabled trigger is harmless
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function announce(message: string, politeness: "polite" | "assertive" = "polite"): void {
  if (typeof document === "undefined") return;
  let region = document.getElementById("ui-live-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "ui-live-region";
    region.className = "sr-only";
    region.setAttribute("aria-live", politeness);
    region.setAttribute("aria-atomic", "true");
    document.body.appendChild(region);
  }
  region.setAttribute("aria-live", politeness);
  region.textContent = "";
  const text = document.createTextNode(message);
  region.replaceChildren(text);
}
