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
  // В альбомной ориентации нижний бар остаётся и прижат к нижнему краю экрана.
  const nav = page.locator(".ph-nav");
  await expect(nav).toBeVisible();
  const navGeo = await page.evaluate(() => {
    const r = document.querySelector(".ph-nav")!.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), vh: window.innerHeight };
  });
  expect(Math.abs(navGeo.bottom - navGeo.vh)).toBeLessThanOrEqual(1);
});

test("нижний бар прижат к нижнему краю экрана (высота от layout-viewport, не от visualViewport)", async ({ page }) => {
  await loginDev(page);
  const geo = await page.evaluate(() => {
    const nav = document.querySelector(".ph-nav")!.getBoundingClientRect();
    const shell = document.querySelector(".scr")!.getBoundingClientRect();
    return { navBottom: Math.round(nav.bottom), shellBottom: Math.round(shell.bottom), innerHeight: window.innerHeight, appHeight: getComputedStyle(document.documentElement).getPropertyValue("--app-height").trim() };
  });
  expect(geo.appHeight).toBe(`${geo.innerHeight}px`);
  expect(Math.abs(geo.shellBottom - geo.innerHeight)).toBeLessThanOrEqual(1);
  expect(Math.abs(geo.navBottom - geo.innerHeight)).toBeLessThanOrEqual(1);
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

test("iOS standalone: документ не скроллится, каркас по высоте окна, скролл только в ленте", async ({ page }) => {
  await loginDev(page);
  // Длинное сообщение, чтобы лента точно переполнилась.
  const long = "Что я могу сделать:\n\n- Пункт раз\n- Пункт два\n\n1. `ui_spec_invalid` — битые виджеты.\n2. `web_search_not_configured` — поиск не настроен.\n3. `provider_http_402` — провайдер вернул 402.\n\n" + "Текст для длины. ".repeat(30);
  await page.locator("#composer-input").fill(long);
  await page.locator('[data-action="send"], #send-btn').first().click();
  await expect.poll(async () => page.evaluate(() => document.querySelector(".thread-scroll")!.scrollHeight > document.querySelector(".thread-scroll")!.clientHeight + 20)).toBe(true);
  const metrics = await page.evaluate(() => {
    const shell = document.getElementById("app-shell")!;
    const thread = document.getElementById("thread-scroll")!;
    window.scrollTo(0, 200);
    const before = thread.scrollTop;
    thread.scrollTop = 0;
    thread.dispatchEvent(new Event("scroll"));
    return {
      scrollY: window.scrollY,
      docScrollable: document.documentElement.scrollHeight > window.innerHeight + 1,
      htmlOverflow: getComputedStyle(document.documentElement).overflowY,
      bodyOverflow: getComputedStyle(document.body).overflowY,
      shellHeight: Math.round(shell.getBoundingClientRect().height),
      innerHeight: window.innerHeight,
      docScrollHeight: document.documentElement.scrollHeight,
      threadScrollable: thread.scrollHeight > thread.clientHeight + 20,
      before,
    };
  });
  expect(metrics.scrollY, "окно не скроллится").toBe(0);
  expect(metrics.docScrollable, "документ не переполняется").toBe(false);
  expect(metrics.htmlOverflow).toBe("hidden");
  expect(metrics.bodyOverflow).toBe("hidden");
  expect(Math.abs(metrics.shellHeight - metrics.innerHeight), "каркас = высота окна").toBeLessThanOrEqual(1);
  expect(metrics.threadScrollable).toBe(true);
  // лента скроллится до самого низа
  const end = await page.evaluate(() => {
    const thread = document.getElementById("thread-scroll")!;
    thread.scrollTop = thread.scrollHeight;
    return { st: thread.scrollTop, max: thread.scrollHeight - thread.clientHeight };
  });
  expect(Math.abs(end.st - end.max)).toBeLessThanOrEqual(2);
});

test("кнопка «вниз» не перекрывает композер и отправку", async ({ page }) => {
  await loginDev(page);
  await page.locator("#composer-input").fill("Длинное сообщение для скролла.\n\n" + "Строка текста. ".repeat(60));
  await page.locator('[data-action="send"], #send-btn').first().click();
  await expect(page.locator(".thread-scroll")).toContainText("Mock-ответ");
  // Ждём завершения ответа: финальный рендер сам прижимает ленту к низу и прячет кнопку.
  await expect(page.locator("#composer-input")).toBeEnabled();
  await page.waitForTimeout(2500);
  await expect.poll(async () => page.evaluate(() => document.querySelector(".thread-scroll")!.scrollHeight > document.querySelector(".thread-scroll")!.clientHeight + 20)).toBe(true);
  await page.evaluate(() => {
    const thread = document.getElementById("thread-scroll")!;
    thread.scrollTop = 0;
    thread.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(300);
  const btn = page.locator("#scroll-bottom");
  await expect(btn).toBeVisible();
  const geo = await page.evaluate(() => {
    const br = document.getElementById("scroll-bottom")!.getBoundingClientRect();
    const composer = document.querySelector("#composer-form, .composer")!.getBoundingClientRect();
    const send = document.querySelector("#send-btn, .composer .send")!.getBoundingClientRect();
    const intersects = (a: DOMRect, b: DOMRect) => !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
    return { btn: br.toJSON(), intersectsComposer: intersects(br, composer), intersectsSend: intersects(br, send) };
  });
  expect(geo.intersectsComposer).toBe(false);
  expect(geo.intersectsSend).toBe(false);
});

test("десктоп: длинная лента не выталкивает композер, шапка в одну строку", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-scroll")).toBeVisible();
  await page.locator("#composer-input").fill("Длинная лента:\n\n1. Первый пункт\n2. Второй пункт\n\n" + "Текст для длины. ".repeat(60));
  await page.locator('[data-action="send"], #send-btn').first().click();
  await expect(page.locator(".thread-scroll")).toContainText("Mock-ответ");
  const geo = await page.evaluate(() => {
    const app = document.querySelector(".app")!.getBoundingClientRect();
    const composer = document.querySelector("#composer-form, .composer")!.getBoundingClientRect();
    const appbar = document.querySelector(".appbar") as HTMLElement;
    const h1 = document.querySelector(".appbar h1") as HTMLElement;
    return {
      vh: window.innerHeight,
      appBottom: Math.round(app.bottom),
      composerBottom: Math.round(composer.bottom),
      composerTop: Math.round(composer.top),
      appbarOverflow: appbar.scrollHeight > appbar.clientHeight + 1,
      h1Height: Math.round(h1.getBoundingClientRect().height),
      docScroll: document.documentElement.scrollHeight > window.innerHeight + 1,
    };
  });
  expect(geo.composerBottom, "композер в пределах экрана").toBeLessThanOrEqual(geo.vh);
  expect(geo.composerTop).toBeGreaterThanOrEqual(0);
  expect(geo.appbarOverflow).toBe(false);
  expect(geo.h1Height, "заголовок без переноса в три строки").toBeLessThanOrEqual(40);
  expect(geo.docScroll, "страница не получает лишний скролл").toBe(false);
});
