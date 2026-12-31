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
    await expect(page.locator('.caldock-pop[role="dialog"]')).toHaveAttribute("aria-modal", "false");
  });

  test("keyboard reaches the skip link first on the chat screen", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.keyboard.press("Tab");
    await expect(page.locator(".skip-link")).toBeFocused();
  });
});
