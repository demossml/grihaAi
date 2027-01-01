import { expect, test, type Page } from "@playwright/test";

/**
 * W-P8 / Q-1:1: паритет с визуальным концептом 2027 (Breezy v9).
 * Матрица: 5 десктоп-экранов × 2 темы + 3 мобильных × 2 темы + галерея × 2 темы = 18 снапшотов.
 * Допуск 0.5% пикселей; время/даты/аватары маскируются; часы зафиксированы.
 */

const THEMES = ["light", "dark"] as const;
const DESKTOP_SCREENS = ["chat", "rooms", "calendar", "thread", "settings"] as const;
const MOBILE_SCREENS = ["rooms", "thread", "calendar"] as const;

async function loginDev(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.clock.install({ time: new Date("2026-12-31T06:12:00.000Z") });
  await page.goto("/app/");
  await page.evaluate((t) => localStorage.setItem("griha_secretary_theme", t), theme);
  await page.reload();
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

/** Идемпотентно создаёт комнату для снапшотов «Комнаты»/«Тред». */
async function ensureRoom(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const spacesRes = await fetch("/api/app/spaces", { credentials: "include" });
    if (!spacesRes.ok) return;
    const spaces = (await spacesRes.json()) as { spaces?: Array<{ id: string }> };
    const space = spaces.spaces?.[0];
    if (!space) return;
    const roomsRes = await fetch(`/api/app/spaces/${space.id}/rooms`, { credentials: "include" });
    if (roomsRes.ok) {
      const data = (await roomsRes.json()) as { rooms?: Array<{ title?: string }> };
      if ((data.rooms ?? []).some((room) => room.title === "Атлас · запуск")) return;
    }
    await fetch(`/api/app/spaces/${space.id}/rooms`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Атлас · запуск", icon: "🛡", description: "Рабочая комната · 4 участника", visibility: "space", postingMode: "all_members", aiMode: "always" }),
    });
  });
}

async function openNav(page: Page, screen: string): Promise<void> {
  if (["chat", "calendar", "tasks", "memory"].includes(screen)) {
    await page.locator(`nav.side-nav [data-screen="${screen}"]`).first().click();
    return;
  }
  await page.locator(".side-profile > summary").click();
  await page.locator(`.side-menu [data-screen="${screen}"]`).first().click();
}

async function openDesktopScreen(page: Page, screen: (typeof DESKTOP_SCREENS)[number]): Promise<void> {
  if (screen === "chat") {
    await openNav(page, "chat");
    await expect(page.locator(".app.with-chats .thread")).toBeVisible();
    return;
  }
  if (screen === "rooms") {
    await openNav(page, "rooms");
    // Решение владельца: «Комнаты» как в макете — сразу открывают комнату (room view).
    // ensureRoom() гарантирует комнату; справочник остаётся фолбэком, только если комнат нет.
    await expect(page.locator(".room-head")).toBeVisible();
    return;
  }
  if (screen === "calendar") {
    await openNav(page, "calendar");
    await expect(page.locator(".calendar-screen")).toBeVisible();
    return;
  }
  if (screen === "thread") {
    await openNav(page, "chat");
    const roomItem = page.locator('.chats-list [data-kind="room"]').first();
    if (await roomItem.count()) {
      await roomItem.click();
      await expect(page.locator(".room-head")).toBeVisible();
    } else {
      await expect(page.locator(".thread")).toBeVisible();
    }
    return;
  }
  await openNav(page, "settings");
  await expect(page.locator(".appbar")).toBeVisible();
}

async function openMobileScreen(page: Page, screen: (typeof MOBILE_SCREENS)[number]): Promise<void> {
  if (screen === "rooms") {
    // Нижний бар 2027 = Чат · Календарь · Задачи · Память; «Ещё» → плитка «Комнаты».
    await page.locator('.ph-top [data-screen="more"]').first().click();
    await page.locator('.content [data-screen="rooms"]').first().click();
    await expect(page.locator(".ph-search")).toBeVisible();
    return;
  }
  if (screen === "calendar") {
    await page.locator('nav.ph-nav a[href="/calendar"]').click();
    await expect(page.locator(".ph-calhead")).toBeVisible();
    return;
  }
  await page.locator('nav.ph-nav a[href="/chat"]').click();
  await expect(page.locator(".ph-thread")).toBeVisible();
}

function masks(page: Page) {
  return [page.locator("time"), page.locator(".meta"), page.locator(".msg-meta"), page.locator(".side-meta time"), page.locator(".unread"), page.locator(".caldock-next")];
}

test.describe("Concept parity 2027", () => {
  test.describe.configure({ mode: "serial" });

  for (const theme of THEMES) {
    for (const screen of DESKTOP_SCREENS) {
      test(`${screen} · ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await loginDev(page, theme);
        await ensureRoom(page);
        await page.reload();
        await expect(page.locator(".app-shell")).toBeVisible();
        await openDesktopScreen(page, screen);
        await page.mouse.move(0, 0);
        await expect(page.locator(".app-shell")).toHaveScreenshot(`concept-2027-${screen}-${theme}.png`, {
          maxDiffPixelRatio: 0.005,
          mask: masks(page),
        });
      });
    }
  }

  for (const theme of THEMES) {
    for (const screen of MOBILE_SCREENS) {
      test(`mobile ${screen} · ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await loginDev(page, theme);
        await ensureRoom(page);
        await page.reload();
        await expect(page.locator(".app-shell")).toBeVisible();
        await openMobileScreen(page, screen);
        await page.mouse.move(0, 0);
        await expect(page.locator(".app-shell")).toHaveScreenshot(`concept-2027-mobile-${screen}-${theme}.png`, {
          maxDiffPixelRatio: 0.005,
          mask: masks(page),
        });
      });
    }
  }

  for (const theme of THEMES) {
    test(`gallery · ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await loginDev(page, theme);
      await openNav(page, "more");
      await page.locator('[data-action="go-screen"][data-screen="design"]').first().click();
      await expect(page.locator(".design-screen .board")).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page.locator(".page.design-page")).toHaveScreenshot(`concept-2027-gallery-${theme}.png`, {
        maxDiffPixelRatio: 0.005,
        mask: masks(page),
      });
    });
  }
});
