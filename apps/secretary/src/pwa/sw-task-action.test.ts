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
      addEventListener(type: string, fn: (event: Record<string, unknown>) => void) { listeners[type] = fn; },
      registration: {
        scope: "https://app.example/app/",
        showNotification: async (title: string, options?: Record<string, unknown>) => { notifications.push({ title, ...(options ? { options } : {}) }); },
        getNotifications: async () => [],
      },
      clients: {
        matchAll: async () => [],
        openWindow: async (url: string) => { opened.push(url); return null; },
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
    URL, URLSearchParams, Response, Request, Headers, console, setTimeout, clearTimeout, encodeURIComponent, Promise, JSON,
  };
  vm.runInNewContext(sw, context);
  const click = async (action: string, data: Record<string, unknown>) => {
    let waitPromise: Promise<unknown> | undefined;
    listeners["notificationclick"]!({
      action,
      notification: { close: () => closed.push(true), data },
      waitUntil: (promise: Promise<unknown>) => { waitPromise = promise; },
    });
    await waitPromise;
  };
  return { click, notifications, fetchCalls, opened, closed };
}

describe("Calendar & Tasks v2 service worker task actions", () => {
  it("completes a task from a notification button with the signed action token", async () => {
    const harness = loadServiceWorker(async () => ({ ok: true, status: 200 }));
    await harness.click("done", { url: "https://app.example/app/", notificationId: "n1", taskId: "task_1", reminderId: "rem_1", actionToken: "token-tt" });
    assert.equal(harness.notifications.length, 0);
    const call = harness.fetchCalls.find((item) => item.url.includes("/api/app/tasks/task_1/complete"));
    assert.ok(call);
    assert.equal(call.init?.method, "POST");
    assert.equal((call.init?.headers as Record<string, string>)["x-griha-action-token"], "token-tt");
    assert.equal(harness.closed.length, 1);
  });

  it("snoozes the reminder by 15 minutes when reminderId is present", async () => {
    const harness = loadServiceWorker(async () => ({ ok: true, status: 200 }));
    await harness.click("snooze", { url: "https://app.example/app/", notificationId: "n2", taskId: "task_1", reminderId: "rem_1", actionToken: "token-2" });
    const call = harness.fetchCalls.find((item) => item.url.includes("/api/app/reminders/rem_1/snooze"));
    assert.ok(call);
    assert.equal(call.init?.method, "POST");
    assert.equal(call.init?.body, JSON.stringify({ minutes: 15 }));
    const headers = call.init?.headers as Record<string, string>;
    assert.equal(headers["x-griha-action-token"], "token-2");
    assert.match(headers["Content-Type"], /application\/json/);
    assert.equal(harness.closed.length, 1);
  });

  it("marks a standalone reminder done and falls back to task snooze when no reminder exists", async () => {
    const harness = loadServiceWorker(async () => ({ ok: true, status: 200 }));
    await harness.click("done", { url: "https://app.example/app/", notificationId: "n3", reminderId: "rem_9", actionToken: "token-3" });
    assert.ok(harness.fetchCalls.some((item) => item.url.includes("/api/app/reminders/rem_9/done")));
    await harness.click("snooze", { url: "https://app.example/app/", notificationId: "n4", taskId: "task_9", actionToken: "token-4" });
    const call = harness.fetchCalls.find((item) => item.url.includes("/api/app/tasks/task_9/snooze"));
    assert.ok(call);
    assert.equal(call.init?.body, JSON.stringify({ minutes: 15 }));
  });

  it("reports failure and opens the app when the server rejects the action", async () => {
    const harness = loadServiceWorker(async (url) => {
      if (url.includes("/complete")) return { ok: false, status: 409 };
      return { ok: true, status: 200 };
    });
    await harness.click("done", { url: "https://app.example/app/", notificationId: "n5", taskId: "task_5", actionToken: "token-5" });
    assert.equal(harness.notifications.length, 1);
    assert.match(harness.notifications[0]!.title, /Не удалось выполнить действие/);
    assert.match(String(harness.notifications[0]!.options?.body ?? ""), /Откройте приложение/);
    assert.ok(harness.opened.length >= 1);
    assert.equal(harness.fetchCalls.filter((item) => item.url.includes("/complete")).length, 1, "no auto-retry");
  });
});
