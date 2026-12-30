import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { installViewportLock, type ViewportLockTarget } from "./viewport-lock.js";

function fakeTarget() {
  const listeners = new Map<string, EventListener[]>();
  const target: ViewportLockTarget & { dispatch: (type: string, event: Event) => void } = {
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== listener));
    },
    dispatch(type, event) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
  return { target, listeners };
}

function fakeEvent(cancelable = true, extra: Record<string, unknown> = {}): Event & { defaultPrevented: boolean; preventDefault: () => void } {
  return {
    cancelable,
    defaultPrevented: false,
    preventDefault() {
      if (cancelable) this.defaultPrevented = true;
    },
    ...extra,
  } as unknown as Event & { defaultPrevented: boolean; preventDefault: () => void };
}

describe("PWA viewport lock (no page zoom)", () => {
  it("blocks iOS gesture events and multi-touch pinch while keeping single-finger scroll", () => {
    const doc = fakeTarget();
    const win = fakeTarget();
    const dispose = installViewportLock({ document: doc.target, window: win.target });
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      const event = fakeEvent(true);
      doc.target.dispatch(type, event as unknown as Event);
      assert.equal((event as unknown as { defaultPrevented: boolean }).defaultPrevented, true, `${type} must be prevented`);
    }
    const pinchStart = fakeEvent(true, { touches: [{}, {}] });
    doc.target.dispatch("touchstart", pinchStart as unknown as Event);
    assert.equal((pinchStart as unknown as { defaultPrevented: boolean }).defaultPrevented, true);
    const pinchMove = fakeEvent(true, { touches: [{}, {}] });
    doc.target.dispatch("touchmove", pinchMove as unknown as Event);
    assert.equal((pinchMove as unknown as { defaultPrevented: boolean }).defaultPrevented, true);
    const scrollMove = fakeEvent(true, { touches: [{}] });
    doc.target.dispatch("touchmove", scrollMove as unknown as Event);
    assert.equal((scrollMove as unknown as { defaultPrevented: boolean }).defaultPrevented, false);
    const dbl = fakeEvent(true);
    doc.target.dispatch("dblclick", dbl as unknown as Event);
    assert.equal((dbl as unknown as { defaultPrevented: boolean }).defaultPrevented, true);
    const ctrlWheel = fakeEvent(true, { ctrlKey: true });
    win.target.dispatch("wheel", ctrlWheel as unknown as Event);
    assert.equal((ctrlWheel as unknown as { defaultPrevented: boolean }).defaultPrevented, true);
    const plainWheel = fakeEvent(true, { ctrlKey: false });
    win.target.dispatch("wheel", plainWheel as unknown as Event);
    assert.equal((plainWheel as unknown as { defaultPrevented: boolean }).defaultPrevented, false);
    dispose();
    assert.equal(doc.listeners.get("gesturestart")?.length ?? 0, 0);
  });
});
