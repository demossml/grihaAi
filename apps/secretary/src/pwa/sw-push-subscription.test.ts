import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const sw = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/sw.js"), "utf8");

function loadServiceWorker() {
  const listeners: Record<string, (event: Record<string, unknown>) => void> = {};
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  let subscribedKey: unknown = null;
  const context = {
    self: {
      addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
        listeners[type] = fn;
      },
      registration: {
        scope: "https://app.example/app/",
        showNotification: async () => undefined,
        getNotifications: async () => [],
        pushManager: {
          subscribe: async (options: { applicationServerKey?: unknown }) => {
            subscribedKey = options.applicationServerKey;
            return {
              toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/rotated", keys: { p256dh: "p256dh-rotated", auth: "auth-rotated" } }),
            };
          },
        },
      },
      clients: { matchAll: async () => [], openWindow: async () => null },
      navigator: { userAgent: "TestAgent/1.0", setAppBadge: () => undefined, clearAppBadge: () => undefined },
      location: { origin: "https://app.example", href: "https://app.example/app/" },
      skipWaiting: () => undefined,
    },
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      fetchCalls.push({ url: String(url), ...(init ? { init } : {}) });
      if (String(url).includes("/push/vapid-public-key")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, publicKey: "AQIDBA" }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    atob: (value: string) => Buffer.from(value, "base64").toString("binary"),
    caches: { open: async () => ({ addAll: async () => undefined, put: async () => undefined }), keys: async () => [], match: async () => undefined, delete: async () => true },
    URL,
    URLSearchParams,
    Response,
    Request,
    Headers,
    console,
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    Promise,
    JSON,
    Uint8Array,
  };
  vm.runInNewContext(sw, context);
  return {
    async fire(type: string) {
      let waitPromise: Promise<unknown> | undefined;
      listeners[type]!({
        waitUntil: (promise: Promise<unknown>) => {
          waitPromise = promise;
        },
      });
      await waitPromise;
    },
    fetchCalls,
    subscribedKey: () => subscribedKey,
  };
}

describe("PWA pushsubscriptionchange", () => {
  it("re-subscribes with VAPID key, saves the subscription and reports telemetry", async () => {
    const harness = loadServiceWorker();
    await harness.fire("pushsubscriptionchange");
    const saved = harness.fetchCalls.find((call) => call.url.endsWith("/api/app/push/subscriptions"));
    assert.ok(saved, "must re-save the rotated subscription");
    assert.equal(saved.init?.method, "POST");
    assert.deepEqual(JSON.parse(String(saved.init?.body)), {
      endpoint: "https://fcm.googleapis.com/fcm/send/rotated",
      keys: { p256dh: "p256dh-rotated", auth: "auth-rotated" },
      userAgent: "TestAgent/1.0",
    });
    assert.ok(harness.subscribedKey() instanceof Uint8Array);
    const telemetry = harness.fetchCalls.find((call) => call.url.endsWith("/api/app/push/events"));
    assert.ok(telemetry);
    assert.deepEqual(JSON.parse(String(telemetry.init?.body)), { event: "subscription_change", ok: true });
  });
});
