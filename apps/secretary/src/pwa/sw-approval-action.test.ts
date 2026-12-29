import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const sw = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/sw.js"), "utf8");

function loadServiceWorker(fetchImpl: (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number }>) {
  const listeners: Record<string, (event: Record<string, unknown>) => void> = {};
  const notifications: Array<{ title: string; options?: Record<string, unknown> }> = [];
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const opened: string[] = [];
  const closed: boolean[] = [];
  const context = {
    self: {
      addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
        listeners[type] = fn;
      },
      registration: {
        scope: "https://app.example/app/",
        showNotification: async (title: string, options?: Record<string, unknown>) => {
          notifications.push({ title, ...(options ? { options } : {}) });
        },
        getNotifications: async () => [],
      },
      clients: {
        matchAll: async () => [],
        openWindow: async (url: string) => {
          opened.push(url);
          return null;
        },
      },
      navigator: { setAppBadge: () => undefined, clearAppBadge: () => undefined },
      location: { origin: "https://app.example", href: "https://app.example/app/" },
      skipWaiting: () => undefined,
    },
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      fetchCalls.push({ url: String(url), ...(init ? { init } : {}) });
      return fetchImpl(String(url), init);
    },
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
  };
  vm.runInNewContext(sw, context);
  const click = async (action: string, data: Record<string, unknown>) => {
    let waitPromise: Promise<unknown> | undefined;
    listeners["notificationclick"]!({
      action,
      notification: { close: () => closed.push(true), data },
      waitUntil: (promise: Promise<unknown>) => {
        waitPromise = promise;
      },
    });
    await waitPromise;
  };
  return { click, notifications, fetchCalls, opened, closed };
}

describe("V4-13 / D26 service worker approval action result handling", () => {
  it("awaits the response and reports failure on 401 without retries", async () => {
    const harness = loadServiceWorker(async (url, init) => {
      if (url.includes("/decide")) return { ok: false, status: 401 };
      return { ok: true, status: 200 };
    });
    await harness.click("approve", {
      url: "https://app.example/app/",
      notificationId: "notif-1",
      approvalId: "apr-1",
      actionToken: "token-1",
    });
    assert.equal(harness.notifications.length, 1);
    assert.match(harness.notifications[0]!.title, /Не удалось/);
    assert.match(String(harness.notifications[0]!.options?.body ?? ""), /Откройте приложение/);
    assert.ok(harness.opened.length >= 1, "app opens on failure");
    const decideCalls = harness.fetchCalls.filter((call) => call.url.includes("/decide"));
    assert.equal(decideCalls.length, 1, "no auto-retry");
    assert.equal(decideCalls[0]!.init?.method, "POST");
    assert.equal(decideCalls[0]!.init?.body, JSON.stringify({ decision: "approve" }));
    assert.equal(harness.closed.length, 1);
  });

  it("closes the notification on success and keeps the same request contract", async () => {
    const harness = loadServiceWorker(async () => ({ ok: true, status: 200 }));
    await harness.click("reject", {
      url: "https://app.example/app/",
      notificationId: "notif-2",
      approvalId: "apr-2",
      actionToken: "token-2",
    });
    assert.equal(harness.notifications.length, 0, "no error notification on success");
    const decideCall = harness.fetchCalls.find((call) => call.url.includes("/api/app/approvals/apr-2/decide"));
    assert.ok(decideCall);
    assert.equal(decideCall.init?.method, "POST");
    const headers = decideCall.init?.headers as Record<string, string>;
    assert.equal(headers["x-griha-push-action"], "1");
    assert.equal(headers["x-griha-approval-token"], "token-2");
    assert.equal(decideCall.init?.body, JSON.stringify({ decision: "reject" }));
    assert.equal(harness.closed.length, 1);
  });
});
