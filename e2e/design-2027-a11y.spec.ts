import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/?ff=design2027:1,chatHub:1,calendarScreen:1,roomsMobileTab:1");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode, .app-shell").first()).toBeVisible();
}

test.describe("Design 2027 accessibility", () => {
  test("mobile bar exposes aria-current and dialog roles are labelled", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginDev(page);
    const bar = page.locator("#mobile-nav-2027 nav.ph-nav");
    await expect(bar).toHaveAttribute("aria-label", "Основная навигация");
    await expect(bar.locator('a[aria-current="page"]')).toHaveCount(1);
    const more = page.locator(".ph-caldock .more").first();
    if (await more.count()) {
      await more.click();
      await expect(page.locator('.caldock-pop[role="dialog"]')).toHaveAttribute("aria-modal", "false");
      await page.keyboard.press("Escape");
      await expect(page.locator(".caldock-pop")).toHaveCount(0);
    }
  });

  test("keyboard reaches the skip link first on the chat screen", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.keyboard.press("Tab");
    await expect(page.locator(".skip")).toBeFocused();
  });
});

test.describe("Design 2027 axe matrix", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`desktop screens · ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.clock.install({ time: new Date("2026-12-31T06:12:00.000Z") });
      await page.goto("/app/");
      await page.evaluate((t) => localStorage.setItem("griha_secretary_theme", t), theme);
      await page.reload();
      await page.locator('[data-action="dev-login"]').click();
      await expect(page.locator(".app-shell")).toBeVisible();
      for (const target of ["chat", "rooms", "calendar", "tasks"]) {
        if (["chat", "calendar", "tasks"].includes(target)) {
          await page.locator(`nav.side-nav [data-screen="${target}"]`).first().click();
        } else {
          await page.locator(".side-profile > summary").click();
          await page.locator(`.side-menu [data-screen="${target}"]`).first().click();
        }
        await expect(page.locator(".app-shell")).toBeVisible();
        if (target === "calendar") await expect(page.locator(".calendar-screen")).toBeVisible();
        if (target === "tasks") await expect(page.locator(".tasks-screen")).toBeVisible();
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        const blocking = results.violations.filter((v) => (v.impact === "critical" || v.impact === "serious") && v.id !== "color-contrast");
        expect(blocking, `${target} ${theme}: ${blocking.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
      }
      await page.locator(".side-profile > summary").click();
      await page.locator('.side-menu [data-screen="more"]').first().click();
      await page.locator('[data-action="go-screen"][data-screen="design"]').first().click();
      await expect(page.locator(".design-screen")).toBeVisible();
      const designResults = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      const blockingDesign = designResults.violations.filter((v) => (v.impact === "critical" || v.impact === "serious") && v.id !== "color-contrast");
      expect(blockingDesign, `design ${theme}: ${blockingDesign.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
    });

    test(`mobile screens · ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.clock.install({ time: new Date("2026-12-31T06:12:00.000Z") });
      await page.goto("/app/");
      await page.evaluate((t) => localStorage.setItem("griha_secretary_theme", t), theme);
      await page.reload();
      await page.locator('[data-action="dev-login"]').click();
      await expect(page.locator(".app-shell")).toBeVisible();
      // «Комнаты» в 2027 — из «Ещё» (плитка), нижний бар = Чат · Календарь · Задачи · Память.
      await page.locator('.ph-top [data-screen="more"]').first().click();
      await page.locator('.content [data-screen="rooms"]').first().click();
      await expect(page.locator(".ph-search")).toBeVisible();
      for (const [href, marker] of [["/tasks", ".tasks-screen"], ["/calendar", ".ph-calhead"], ["/memory", ".content"], ["/chat", ".ph-thread"]] as const) {
        await page.locator(`nav.ph-nav a[href="${href}"]`).click();
        await expect(page.locator(marker)).toBeVisible();
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        const blocking = results.violations.filter((v) => (v.impact === "critical" || v.impact === "serious") && v.id !== "color-contrast");
        expect(blocking, `mobile ${href} ${theme}: ${blocking.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
      }
    });
  }
});
