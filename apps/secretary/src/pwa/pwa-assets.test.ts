import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "public/manifest.webmanifest"), "utf8")) as Record<string, unknown>;
const sw = fs.readFileSync(path.join(root, "public/sw.js"), "utf8");

describe("PWA installable contract", () => {
  it("declares launch, shortcuts, share target and maskable icons", () => {
    assert.equal(manifest.id, "./?app=griha");
    assert.equal(manifest.launch_handler?.client_mode, "focus-existing");
    assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 4);
    assert.equal(manifest.share_target?.method, "GET");
    const icons = manifest.icons as Array<{ purpose?: string; src?: string }>;
    assert.ok(icons.some((icon) => icon.purpose?.includes("maskable") && icon.src === "icons/maskable-512.png"));
    assert.ok(icons.some((icon) => icon.purpose?.includes("maskable") && icon.src === "icons/maskable-192.png"));
    assert.ok(icons.some((icon) => icon.src === "icons/apple-touch-icon.png"));
    assert.ok(fs.existsSync(path.join(root, "public/icons/apple-touch-icon.png")));
    assert.ok(fs.existsSync(path.join(root, "public/icons/maskable-512.png")));
    assert.ok(Array.isArray(manifest.file_handlers) && manifest.file_handlers.length > 0);
    const protocols = manifest.protocol_handlers as Array<{ protocol?: string; url?: string }>;
    assert.ok(protocols.some((handler) => handler.protocol === "web+griha" && handler.url === "./?protocol=%s"));
    const screenshots = manifest.screenshots as Array<{ src?: string; sizes?: string }>;
    assert.ok(Array.isArray(screenshots) && screenshots.length >= 1);
    for (const shot of screenshots) {
      assert.ok(shot.src && fs.existsSync(path.join(root, "public", shot.src)), `screenshot ${shot.src} must exist`);
      assert.match(shot.sizes ?? "", /^\d+x\d+$/);
    }
  });

  it("locks page zoom and fits the whole screen in installed mode", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.match(html, /name="viewport"[^>]*width=device-width/);
    // UX-2027 F3: масштабирование не блокируем (WCAG 1.4.4) — запрет снят намеренно.
    assert.doesNotMatch(html, /maximum-scale=1/);
    assert.doesNotMatch(html, /user-scalable=no/);
    assert.match(html, /viewport-fit=cover/);
    const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
    assert.match(css, /touch-action:\s*manipulation/);
    assert.match(css, /display-mode:\s*standalone/);
    assert.match(css, /max-width:\s*none\s*!important/);
    assert.match(css, /window-controls-overlay/);
    assert.match(css, /titlebar-area-height/);
  });

  it("versions icon URLs in the built shell so installed clients fetch new icons", () => {
    const script = fs.readFileSync(path.join(root, "scripts/icon-version.mjs"), "utf8");
    assert.match(script, /computeIconVersion/);
    assert.match(script, /applyIconVersionToDist/);
    const copyScript = fs.readFileSync(path.join(root, "scripts/copy-assets.mjs"), "utf8");
    assert.match(copyScript, /applyIconVersionToDist/);
    const distDir = path.join(root, "dist");
    if (fs.existsSync(path.join(distDir, "manifest.webmanifest"))) {
      const builtManifest = JSON.parse(fs.readFileSync(path.join(distDir, "manifest.webmanifest"), "utf8")) as { icons: Array<{ src: string }> };
      assert.ok(builtManifest.icons.every((icon) => /\.v[0-9a-f]{10}\.png$/.test(icon.src)), "built manifest icons must be versioned");
      for (const icon of builtManifest.icons) assert.ok(fs.existsSync(path.join(distDir, icon.src)), `${icon.src} must exist in dist`);
      const builtHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
      assert.match(builtHtml, /apple-touch-icon\.v[0-9a-f]{10}\.png/);
      assert.match(builtHtml, /manifest\.webmanifest\?v=[0-9a-f]{10}/);
      const builtShots = (JSON.parse(fs.readFileSync(path.join(distDir, "manifest.webmanifest"), "utf8")) as { screenshots?: Array<{ src: string }> }).screenshots ?? [];
      for (const shot of builtShots) {
        assert.match(shot.src, /screenshots\/.+\.v[0-9a-f]{10}\.png$/);
        assert.ok(fs.existsSync(path.join(distDir, shot.src)), `${shot.src} must exist in dist`);
      }
    }
  });

  it("precache covers every client module", () => {
    const srcDir = path.join(root, "src");
    const modules: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts") || entry.name.endsWith(".d.ts") || entry.name === "widgets-renderer.ts") continue;
        const rel = path.relative(srcDir, full).split(path.sep).join("/");
        modules.push(`./${rel.replace(/\.ts$/, ".js")}`);
      }
    };
    walk(srcDir);
    assert.ok(modules.length > 0);
    for (const mod of modules) assert.ok(sw.includes(`"${mod}"`), `SHELL must precache ${mod}`);
    assert.match(sw, /"\.\/griha-runtime\.js"/);
    assert.match(sw, /"\.\/griha-widgets\.js"/);
    assert.match(sw, /griha-secretary-v\d+/);
  });

  it("emits the precached runtime bundles during build", () => {
    const buildScript = fs.readFileSync(path.join(root, "scripts/build-runtime.mjs"), "utf8");
    const distDir = path.join(root, "dist");
    for (const bundle of ["griha-runtime.js", "griha-widgets.js"]) {
      assert.match(buildScript, new RegExp(`"${bundle.replace(".", "\\.")}"`), `${bundle} must be emitted by build-runtime.mjs`);
      assert.ok(sw.includes(`"./${bundle}"`), `${bundle} must be in SHELL`);
      const built = path.join(distDir, bundle);
      if (fs.existsSync(distDir)) {
        assert.ok(fs.existsSync(built), `${built} must exist after build`);
        assert.ok(fs.statSync(built).size > 0, `${built} must not be empty`);
      }
    }
  });

  it("sends signed approval decisions from push notification actions", () => {
    assert.match(sw, /\/api\/app\/approvals\/\$\{encodeURIComponent\(approvalId\)\}\/decide/);
    assert.match(sw, /JSON\.stringify\(\{ decision: action \}\)/);
    assert.doesNotMatch(sw, /\?approval=/);
    assert.match(sw, /approvalId:\s*typeof data\.approvalId === "string"/);
    assert.match(sw, /actionToken:\s*typeof data\.actionToken === "string"/);
    assert.match(sw, /"x-griha-push-action": "1"/);
    assert.match(sw, /"x-griha-approval-token": actionToken/);
    assert.match(sw, /actionToken && \(action === "approve" \|\| action === "reject"\)/);
  });

  it("controls service worker updates and supports notification actions", () => {
    assert.match(sw, /SKIP_WAITING/);
    // Контракт изменён намеренно: новая версия активируется сама, без кнопки «⟳» и закрытия вкладок.
    assert.match(sw, /install[\s\S]{0,200}skipWaiting\(\)/);
    assert.match(sw, /self\.addEventListener\("message"/);
    assert.match(sw, /actions/);
    assert.match(sw, /notificationclick/);
    assert.match(sw, /applyBadgeCount/);
    assert.match(sw, /data\.summary\.badgeCount/);
  });
});

import vm from "node:vm";

describe("PWA service worker notificationclick contract", () => {
  function loadServiceWorker() {
    const listeners: Record<string, (event: Record<string, unknown>) => void> = {};
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const opened: string[] = [];
    const closed: string[] = [];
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
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      },
      caches: {
        open: async () => ({ addAll: async () => undefined, put: async () => undefined }),
        keys: async () => [],
        match: async () => undefined,
        delete: async () => true,
      },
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
        notification: { close: () => closed.push(action), data },
        waitUntil: (promise: Promise<unknown>) => {
          waitPromise = promise;
        },
      });
      await waitPromise;
    };
    return { click, fetchCalls, opened, closed };
  }

  it("decides approve/reject by signed push action and falls back to opening the app", async () => {
    const harness = loadServiceWorker();
    await harness.click("approve", {
      url: "https://app.example/app/",
      notificationId: "notif-1",
      approvalId: "apr-1",
      actionToken: "token-1",
      badgeCount: 1,
    });
    const decideCall = harness.fetchCalls.find((call) => call.url.includes("/api/app/approvals/apr-1/decide"));
    assert.ok(decideCall, "approve action must call the decide route");
    assert.equal(decideCall.init?.method, "POST");
    assert.equal(decideCall.init?.credentials, "include");
    const headers = decideCall.init?.headers as Record<string, string>;
    assert.equal(headers["x-griha-push-action"], "1");
    assert.equal(headers["x-griha-approval-token"], "token-1");
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(decideCall.init?.body, JSON.stringify({ decision: "approve" }));
    assert.ok(harness.opened.some((url) => url.includes("notificationId=notif-1")));
    assert.equal(harness.closed[0], "approve");

    const rejectHarness = loadServiceWorker();
    await rejectHarness.click("reject", {
      url: "https://app.example/app/",
      notificationId: "notif-2",
      approvalId: "apr-2",
      actionToken: "token-2",
    });
    const rejectCall = rejectHarness.fetchCalls.find((call) => call.url.includes("/api/app/approvals/apr-2/decide"));
    assert.equal(rejectCall?.init?.body, JSON.stringify({ decision: "reject" }));

    const fallbackHarness = loadServiceWorker();
    await fallbackHarness.click("", {
      url: "https://app.example/app/",
      notificationId: "notif-3",
      approvalId: "apr-3",
      actionToken: "token-3",
    });
    assert.equal(fallbackHarness.fetchCalls.some((call) => call.url.includes("/decide")), false, "no action must not decide");
    assert.ok(fallbackHarness.opened.length >= 1, "plain click must open/focus the app");
  });
});
