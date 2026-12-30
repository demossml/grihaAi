import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const sw = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/sw.js"), "utf8");

function loadServiceWorker(fetchImpl: (url: string, init?: RequestInit) => Promise<unknown>) {
  const listeners: Record<string, (event: Record<string, unknown>) => void> = {};
  const badges: Array<number | "clear"> = [];
  const context = {
    self: {
      addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
        listeners[type] = fn;
      },
      registration: {
        scope: "https://app.example/app/",
        showNotification: async () => undefined,
        getNotifications: async () => [],
      },
      clients: { matchAll: async () => [], openWindow: async () => null },
      navigator: {
        setAppBadge: (value?: number) => {
          badges.push(typeof value === "number" ? value : 0);
          return Promise.resolve();
        },
        clearAppBadge: () => {
          badges.push("clear");
          return Promise.resolve();
        },
      },
      location: { origin: "https://app.example", href: "https://app.example/app/" },
      skipWaiting: () => undefined,
    },
    fetch: (url: string | URL | Request, init?: RequestInit) => fetchImpl(String(url), init),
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
  const click = async (data: Record<string, unknown>) => {
    let waitPromise: Promise<unknown> | undefined;
    listeners["notificationclick"]!({
      action: "",
      notification: { close: () => undefined, data },
      waitUntil: (promise: Promise<unknown>) => {
        waitPromise = promise;
      },
    });
    await waitPromise;
  };
  return { click, badges };
}

describe("PWA badge sync on notification click", () => {
  it("uses the canonical summary badgeCount from the read response", async () => {
    const harness = loadServiceWorker(async (url) => {
      if (url.includes("/read")) return { ok: true, status: 200, json: async () => ({ ok: true, badgeCount: 2, summary: { badgeCount: 2 } }) };
      return { ok: true, status: 200 };
    });
    await harness.click({ url: "https://app.example/app/", notificationId: "n1", badgeCount: 5 });
    assert.deepEqual(harness.badges, [2]);
  });

  it("clears the badge when summary reports zero", async () => {
    const harness = loadServiceWorker(async (url) => {
      if (url.includes("/read")) return { ok: true, status: 200, json: async () => ({ ok: true, badgeCount: 0 }) };
      return { ok: true, status: 200 };
    });
    await harness.click({ url: "https://app.example/app/", notificationId: "n2", badgeCount: 1 });
    assert.deepEqual(harness.badges, ["clear"]);
  });

  it("falls back to decrementing the pushed badgeCount when summary is unavailable", async () => {
    const harness = loadServiceWorker(async () => ({ ok: false, status: 500 }));
    await harness.click({ url: "https://app.example/app/", notificationId: "n3", badgeCount: 3 });
    assert.deepEqual(harness.badges, [2]);
  });

  it("applies badge updates from the page message", async () => {
    const listeners: Record<string, (event: Record<string, unknown>) => void> = {};
    const badges: Array<number | "clear"> = [];
    const context = {
      self: {
        addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
          listeners[type] = fn;
        },
        registration: { scope: "https://app.example/app/", getNotifications: async () => [] },
        navigator: {
          setAppBadge: (value?: number) => { badges.push(value ?? 0); return Promise.resolve(); },
          clearAppBadge: () => { badges.push("clear"); return Promise.resolve(); },
        },
      },
      caches: { open: async () => ({ addAll: async () => undefined }), keys: async () => [], delete: async () => true },
      URL, Response, Promise, JSON, console,
    };
    vm.runInNewContext(sw, context);
    let waited: Promise<unknown> | undefined;
    listeners.message!({ data: { type: "griha-badge-update", badgeCount: 0 }, waitUntil: (p: Promise<unknown>) => { waited = p; } });
    if (waited) await waited;
    assert.deepEqual(badges, ["clear"]);
  });
});
