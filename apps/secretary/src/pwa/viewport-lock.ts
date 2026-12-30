/**
 * Stops mobile pinch/double-tap zoom so the installed PWA behaves like a native app
 * and always fits the viewport. Single-finger scrolling/panning is preserved.
 */
export interface ViewportLockTarget {
  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions | boolean): void;
  removeEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions | boolean): void;
}

export function installViewportLock(targets?: { document?: ViewportLockTarget; window?: ViewportLockTarget }): () => void {
  if (typeof document === "undefined" && !targets?.document) return () => undefined;
  const doc = targets?.document ?? (document as unknown as ViewportLockTarget);
  const win = targets?.window ?? (typeof window !== "undefined" ? (window as unknown as ViewportLockTarget) : doc);
  const preventIfCancelable = (event: Event): void => {
    if (event.cancelable) event.preventDefault();
  };
  const onTouchStart = (event: Event): void => {
    const touchEvent = event as unknown as { touches?: ArrayLike<unknown> };
    if ((touchEvent.touches?.length ?? 0) > 1) preventIfCancelable(event);
  };
  const onTouchMove = (event: Event): void => {
    const touchEvent = event as unknown as { touches?: ArrayLike<unknown> };
    if ((touchEvent.touches?.length ?? 0) > 1) preventIfCancelable(event);
  };
  const onWheel = (event: Event): void => {
    if ((event as unknown as { ctrlKey?: boolean }).ctrlKey) preventIfCancelable(event);
  };
  const listeners: Array<[ViewportLockTarget, string, EventListener, AddEventListenerOptions | boolean]> = [
    [doc, "gesturestart", preventIfCancelable, { passive: false }],
    [doc, "gesturechange", preventIfCancelable, { passive: false }],
    [doc, "gestureend", preventIfCancelable, { passive: false }],
    [doc, "touchstart", onTouchStart, { passive: false }],
    [doc, "touchmove", onTouchMove, { passive: false }],
    [doc, "dblclick", preventIfCancelable, { passive: false }],
    [win, "wheel", onWheel, { passive: false }],
  ];
  for (const [target, type, listener, options] of listeners) target.addEventListener(type, listener, options);
  return () => {
    for (const [target, type, listener, options] of listeners) target.removeEventListener(type, listener, options);
  };
}
