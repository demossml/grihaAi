import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { backgroundSyncSupported, createOutboxSyncRegistration, OUTBOX_SYNC_TAG } from "./background-sync.js";

describe("background sync for outbox", () => {
  it("is unsupported in Node", () => {
    assert.equal(backgroundSyncSupported(), false);
    assert.equal(OUTBOX_SYNC_TAG, "griha-outbox");
  });

  it("request returns unsupported without the API", async () => {
    const reg = createOutboxSyncRegistration();
    assert.equal(await reg.request(), "unsupported");
  });

  it("maps registration errors to denied", async () => {
    const original = globalThis.ServiceWorkerRegistration;
    class FakeRegistration {}
    Object.defineProperty(FakeRegistration.prototype, "sync", { value: {}, configurable: true });
    Object.defineProperty(FakeRegistration.prototype, "constructor", { value: FakeRegistration });
    // эмулируем наличие API
    (globalThis as unknown as { ServiceWorkerRegistration?: unknown }).ServiceWorkerRegistration = FakeRegistration;
    const nav = globalThis.navigator as unknown as { serviceWorker?: unknown };
    const hadServiceWorker = "serviceWorker" in nav;
    Object.defineProperty(globalThis.navigator, "serviceWorker", { value: {}, configurable: true });
    try {
      assert.equal(backgroundSyncSupported(), true);
      const reg = createOutboxSyncRegistration(async () => { throw new Error("denied"); });
      assert.equal(await reg.request(), "denied");
      let tag = "";
      const ok = createOutboxSyncRegistration(async (value) => { tag = value; });
      assert.equal(await ok.request(), "requested");
      assert.equal(tag, "griha-outbox");
    } finally {
      (globalThis as unknown as { ServiceWorkerRegistration?: unknown }).ServiceWorkerRegistration = original;
      if (!hadServiceWorker) {
        try { delete (globalThis.navigator as unknown as { serviceWorker?: unknown }).serviceWorker; } catch { /* ignore */ }
      }
    }
  });
});
