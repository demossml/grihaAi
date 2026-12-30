import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setupServiceWorkerUpdates } from "./update.js";

function harness() {
  const swListeners = new Map<string, EventListener[]>();
  const winListeners = new Map<string, EventListener[]>();
  const docListeners = new Map<string, EventListener[]>();
  let updateCalls = 0;
  let registrations = 0;
  const registration = {
    waiting: null as unknown,
    installing: null as unknown,
    addEventListener: (type: string, listener: EventListener) => {
      if (type === "updatefound") swListeners.set("updatefound", [...(swListeners.get("updatefound") ?? []), listener]);
    },
    update: async () => {
      updateCalls += 1;
    },
  };
  const serviceWorker = {
    controller: {} as unknown,
    addEventListener: (type: string, listener: EventListener) => {
      swListeners.set(type, [...(swListeners.get(type) ?? []), listener]);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      swListeners.set(type, (swListeners.get(type) ?? []).filter((item) => item !== listener));
    },
    register: async () => {
      registrations += 1;
      return registration as unknown as ServiceWorkerRegistration;
    },
  };
  return {
    options: {
      onChange: () => undefined,
      navigator: { serviceWorker },
      window: {
        location: { reload: () => undefined },
        addEventListener: (type: string, listener: EventListener) => {
          winListeners.set(type, [...(winListeners.get(type) ?? []), listener]);
        },
        removeEventListener: (type: string, listener: EventListener) => {
          winListeners.set(type, (winListeners.get(type) ?? []).filter((item) => item !== listener));
        },
      },
      document: {
        visibilityState: "visible",
        addEventListener: (type: string, listener: EventListener) => {
          docListeners.set(type, [...(docListeners.get(type) ?? []), listener]);
        },
        removeEventListener: (type: string, listener: EventListener) => {
          docListeners.set(type, (docListeners.get(type) ?? []).filter((item) => item !== listener));
        },
      },
      checkCooldownMs: 0,
    },
    fire: (map: Map<string, EventListener[]>, type: string) => {
      for (const listener of map.get(type) ?? []) listener({ type } as Event);
    },
    swListeners,
    winListeners,
    docListeners,
    counts: () => ({ updateCalls, registrations }),
  };
}

describe("Service Worker auto update checks", () => {
  it("checks for updates on visibilitychange and online, and cleans up listeners", async () => {
    const h = harness();
    const handle = setupServiceWorkerUpdates(h.options);
    assert.ok(handle);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(h.counts().registrations, 1);
    h.fire(h.docListeners, "visibilitychange");
    await Promise.resolve();
    assert.equal(h.counts().updateCalls, 1);
    h.fire(h.winListeners, "online");
    await Promise.resolve();
    assert.equal(h.counts().updateCalls, 2);
    handle.checkForUpdate(true);
    await Promise.resolve();
    assert.equal(h.counts().updateCalls, 3);
    handle.dispose();
    assert.equal(h.docListeners.get("visibilitychange")?.length ?? 0, 0);
    assert.equal(h.winListeners.get("online")?.length ?? 0, 0);
  });

  it("returns null when Service Worker API is unavailable", () => {
    assert.equal(setupServiceWorkerUpdates({ onChange: () => undefined, navigator: {} }), null);
  });
});
