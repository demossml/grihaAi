import { expect, test, type Page } from "@playwright/test";

/**
 * W-P8: паритет с визуальным концептом 2027 (Breezy v9) — 5 экранов × 2 темы.
 * Флаги 2027 включены по умолчанию (W-P8); эталоны — e2e/visual/concept-2027/.
 * Допуск 0.5% пикселей; время и даты маскируются.
 */

const SCREENS = ["chat", "rooms", "calendar", "thread", "settings"] as const;
const THEMES = ["light", "dark"] as const;

async function loginDev(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.goto("/app/");
  await page.evaluate((t) => localStorage.setItem("griha_theme", t), theme);
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

async function openScreen(page: Page, screen: (typeof SCREENS)[number]): Promise<void> {
  if (screen === "chat") {
    await page.locator('.side-nav [data-screen="chat"], nav.ph-nav a[href="/chat"]').first().click().catch(() => undefined);
    return;
  }
  if (screen === "settings") {
    await page.locator('[data-screen="settings"]').first().click().catch(() => undefined);
    return;
  }
  await page.locator(`[data-screen="${screen}"]`).first().click();
  await expect(page.locator(`.screen`).first()).toBeVisible();
}

test.describe("Concept parity 2027", () => {
  for (const theme of THEMES) {
    for (const screen of SCREENS) {
      test(`${screen} · ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await loginDev(page, theme);
        await openScreen(page, screen);
        await expect(page.locator(".app-shell")).toHaveScreenshot(`concept-2027-${screen}-${theme}.png`, {
          maxDiffPixelRatio: 0.005,
          mask: [page.locator("time"), page.locator(".msg-meta"), page.locator(".chats-list time")],
        });
      });
    }
  }

  test("mobile rooms + calendar match concept", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginDev(page, "light");
    await page.locator('nav.ph-nav a[href="/rooms"]').click();
    await expect(page.locator(".rooms-search")).toBeVisible();
    await expect(page.locator(".app-shell")).toHaveScreenshot("concept-2027-mobile-rooms.png", { maxDiffPixelRatio: 0.005, mask: [page.locator("time")] });
    await page.locator('nav.ph-nav a[href="/calendar"]').click();
    await expect(page.locator(".app-shell")).toHaveScreenshot("concept-2027-mobile-calendar.png", { maxDiffPixelRatio: 0.005, mask: [page.locator("time")] });
  });
});
