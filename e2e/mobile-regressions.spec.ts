import { expect, test, type Page } from "@playwright/test";

/**
 * Регрессии мобильного аудита 2027-01:
 * 1) deep links (корневые маршруты SPA и /app/<экран>) отдают приложение, а не 404;
 * 2) под CSP require-trusted-types-for 'script' нет ошибок TrustedScriptURL;
 * 3) service worker регистрируется, и вкладка не падает (BadgeService в SW).
 */

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-scroll")).toBeVisible();
}

for (const path of ["/rooms", "/calendar", "/more", "/settings", "/app/calendar", "/app/settings"]) {
  test(`deep link ${path} открывает приложение, а не 404`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status(), `status ${path}`).toBe(200);
    await expect(page.locator("#app")).toBeVisible();
    // Shell с <base href="/app/">: стили реально загрузились, а не отдался голый текст.
    const styled = await page.evaluate(() => getComputedStyle(document.body).margin === "0px" || document.styleSheets.length > 0);
    expect(styled, `styles ${path}`).toBe(true);
    const size = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth }));
    expect(size.sw, `overflow ${path}`).toBeLessThanOrEqual(size.vw + 1);
  });
}

test("нет ошибок TrustedScriptURL при входе и работе приложения", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  await loginDev(page);
  await page.waitForTimeout(1500);
  expect(errors.filter((text) => /TrustedScriptURL|TrustedHTML|Trusted Type/i.test(text))).toEqual([]);
});

test("service worker регистрируется и вкладка не падает", async ({ page }) => {
  let crashed = false;
  page.on("crash", () => {
    crashed = true;
  });
  await loginDev(page);
  const state = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const controller = Boolean(navigator.serviceWorker.controller);
    return { registered: Boolean(reg), controller, active: Boolean(reg?.active), installing: Boolean(reg?.installing) || Boolean(reg?.waiting) };
  });
  expect(state.registered).toBe(true);
  await page.waitForTimeout(1500);
  // После регистрации SW вкладка должна оставаться живой (раньше падала на setAppBadge в SW).
  await page.locator("#composer-input").fill("проверка после регистрации SW");
  await expect(page.locator("#composer-input")).toHaveValue("проверка после регистрации SW");
  expect(crashed).toBe(false);
});

test("альбомная ориентация телефона: мобильный каркас и видимый композер", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await loginDev(page);
  // Раньше на 844px включался десктопный каркас с min-height:760px и композер уезжал под экран.
  await expect(page.locator(".scr")).toBeVisible();
  const composer = await page.evaluate(() => {
    const el = document.querySelector("#composer-form, .composer");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, vh: window.innerHeight };
  });
  expect(composer, "композер найден").not.toBeNull();
  expect(composer!.bottom).toBeLessThanOrEqual(composer!.vh + 1);
  expect(composer!.top).toBeGreaterThanOrEqual(0);
  const size = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: window.innerWidth }));
  expect(size.sw).toBeLessThanOrEqual(size.vw + 1);
});

test("на мобильном текстовые поля не меньше 16px (iOS не приближает экран)", async ({ page }) => {
  await loginDev(page);
  const small = await page.evaluate(() =>
    [...document.querySelectorAll("input, textarea, select")]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .filter((el) => !["checkbox", "radio", "range", "hidden"].includes((el as HTMLInputElement).type || ""))
      .map((el) => ({ id: el.id || el.className.toString().slice(0, 30), fs: parseFloat(getComputedStyle(el).fontSize) }))
      .filter((item) => item.fs < 16),
  );
  expect(small).toEqual([]);
});
