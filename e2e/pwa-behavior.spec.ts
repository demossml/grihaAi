import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function api<T = Record<string, unknown>>(page: Page, pathname: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ pathname, init }) => {
    const response = await fetch(pathname, {
      method: init.method ?? "GET",
      credentials: "include",
      ...(init.body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : {}),
    });
    const text = await response.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
    return { status: response.status, body: body as Record<string, unknown> };
  }, { pathname, init }) as Promise<{ status: number; body: T }>;
}

test("PWA disables page zoom and fills the mobile screen", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewport).toContain("width=device-width");
  expect(viewport).toContain("maximum-scale=1");
  expect(viewport).toContain("user-scalable=no");
  const lock = await page.evaluate(() => {
    const gesture = new Event("gesturestart", { cancelable: true });
    document.dispatchEvent(gesture);
    const pinch = new Event("touchmove", { cancelable: true });
    Object.defineProperty(pinch, "touches", { value: [{}, {}] });
    document.dispatchEvent(pinch);
    const scroll = new Event("touchmove", { cancelable: true });
    Object.defineProperty(scroll, "touches", { value: [{}] });
    document.dispatchEvent(scroll);
    const dbl = new Event("dblclick", { cancelable: true });
    document.dispatchEvent(dbl);
    return {
      gesturePrevented: gesture.defaultPrevented,
      pinchPrevented: pinch.defaultPrevented,
      scrollPrevented: scroll.defaultPrevented,
      dblPrevented: dbl.defaultPrevented,
      touchAction: getComputedStyle(document.body).touchAction,
    };
  });
  expect(lock.gesturePrevented).toBe(true);
  expect(lock.pinchPrevented).toBe(true);
  expect(lock.scrollPrevented).toBe(false);
  expect(lock.dblPrevented).toBe(true);
  expect(lock.touchAction).toBe("manipulation");
  const box = await page.locator(".mini-shell").boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(390);
  const css = await page.evaluate(async () => (await fetch("/app/styles.css")).text());
  expect(css).toContain("display-mode:standalone");
  expect(css).toMatch(/max-width:none!important/);
  expect(pageErrors).toEqual([]);
});

test("reading a personal chat clears the app badge and marks its notification read", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { __grihaBadgeCalls?: string[] }).__grihaBadgeCalls = calls;
    Object.defineProperty(navigator, "setAppBadge", {
      configurable: true,
      value: async (value?: number) => { calls.push(`set:${value ?? 0}`); },
    });
    Object.defineProperty(navigator, "clearAppBadge", {
      configurable: true,
      value: async () => { calls.push("clear"); },
    });
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await api(page, "/api/app/push/notifications/read-all", { method: "POST", body: {} });
  const prefs = await api(page, "/api/app/push/preferences", { method: "PUT", body: { personalMessages: true } });
  expect(prefs.status).toBe(200);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('[data-action="new-chat"]').click();
  const marker = `Бейдж прочитан ${Date.now()}`;
  await page.locator("#composer-input").fill(marker);
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant", { hasText: marker }).last()).toContainText("Mock-ответ", { timeout: 15_000 });
  await expect.poll(async () => {
    const summary = await api<{ badgeCount: number }>(page, "/api/app/push/summary");
    const notifications = await api<{ notifications: Array<{ kind: string; payload: { body?: string; data?: Record<string, unknown> }; readAt?: string | null }> }>(page, "/api/app/push/notifications");
    const matching = notifications.body.notifications.find((item) => item.kind === "chat" && typeof item.payload.body === "string" && item.payload.body.includes(marker));
    return { badge: summary.body.badgeCount, personalRead: matching ? Boolean(matching.readAt) : false, matched: Boolean(matching) };
  }, { timeout: 15_000 }).toEqual({ badge: 0, personalRead: true, matched: true });
  const badgeCalls = await page.evaluate(() => (window as unknown as { __grihaBadgeCalls?: string[] }).__grihaBadgeCalls ?? []);
  expect(badgeCalls.some((call) => call === "clear" || call === "set:0")).toBe(true);
  expect(pageErrors).toEqual([]);
});

test("installed icon URLs are content-versioned and cache-busted", async ({ request }) => {
  const manifestResponse = await request.get("/app/manifest.webmanifest");
  expect(manifestResponse.status()).toBe(200);
  const manifest = await manifestResponse.json() as {
    icons: Array<{ src: string; purpose?: string }>;
    shortcuts: Array<{ icons?: Array<{ src: string }> }>;
    screenshots: Array<{ src: string; sizes?: string }>;
    file_handlers: Array<{ action: string }>;
    protocol_handlers: Array<{ protocol: string; url: string }>;
  };
  expect(manifest.icons.length).toBeGreaterThan(0);
  for (const icon of manifest.icons) expect(icon.src).toMatch(/\.v[0-9a-f]{10}\.png$/);
  expect(manifest.icons.some((icon) => icon.purpose === "maskable" && icon.src.includes("maskable-512"))).toBe(true);
  expect(manifest.icons.some((icon) => icon.purpose === "maskable" && icon.src.includes("maskable-192"))).toBe(true);
  const version = /\.v([0-9a-f]{10})\.png$/.exec(manifest.icons[0]!.src)?.[1];
  expect(version).toBeTruthy();
  const iconResponse = await request.get(`/app/${manifest.icons[0]!.src}`);
  expect(iconResponse.status()).toBe(200);
  expect(iconResponse.headers()["content-type"]).toContain("image/png");
  const shortcutIcons = manifest.shortcuts.flatMap((shortcut) => shortcut.icons ?? []);
  for (const icon of shortcutIcons) expect(icon.src).toBe(`icons/icon-192.v${version}.png`);
  expect(manifest.screenshots.length).toBeGreaterThan(0);
  for (const shot of manifest.screenshots) {
    expect(shot.src).toMatch(new RegExp(`screenshots/.+\\.v${version}\\.png$`));
    const shotResponse = await request.get(`/app/${shot.src}`);
    expect(shotResponse.status()).toBe(200);
    expect(shotResponse.headers()["content-type"]).toContain("image/png");
  }
  expect(manifest.file_handlers[0]?.action).toBe("./?file=1");
  expect(manifest.protocol_handlers[0]).toEqual({ protocol: "web+griha", url: "./?protocol=%s", name: "Гриша: открыть текст или ссылку" });
  const html = await (await request.get("/app/")).text();
  expect(html).toContain(`./icons/apple-touch-icon.v${version}.png`);
  expect(html).toContain(`./manifest.webmanifest?v=${version}`);
  const sw = await (await request.get("/app/sw.js")).text();
  expect(sw).toContain(`griha-secretary-v36-${version}`);
  expect(sw).toContain(`./icons/icon-192.v${version}.png`);
});


test("outbound Web Share and protocol handler prefill chat", async ({ page }) => {
  await page.addInitScript(() => {
    const shared: unknown[] = [];
    (window as unknown as { __grihaShared?: unknown[] }).__grihaShared = shared;
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => { shared.push(data); },
    });
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('[data-action="new-chat"]').click();
  const marker = `Поделиться ${Date.now()}`;
  await page.locator("#composer-input").fill(marker);
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant", { hasText: marker }).last()).toContainText("Mock-ответ", { timeout: 15_000 });
  await page.locator('.msg.assistant [data-action="share-message"]').last().click();
  await expect.poll(async () => page.evaluate(() => (window as unknown as { __grihaShared?: Array<{ text?: string }> }).__grihaShared?.length ?? 0)).toBe(1);
  const shared = await page.evaluate(() => (window as unknown as { __grihaShared?: Array<{ title?: string; text?: string }> }).__grihaShared ?? []);
  expect(shared[0]?.title).toBe("Гриша");
  expect(shared[0]?.text).toContain(marker);

  await page.goto(`/app/?protocol=${encodeURIComponent("web+griha://open?text=Привет из ОС")}`);
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator("#composer-input")).toHaveValue("web+griha://open?text=Привет из ОС");
  expect(pageErrors).toEqual([]);
});
