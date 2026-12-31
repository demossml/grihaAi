import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/?ff=design2027:1,chatHub:1,calendarScreen:1,calendarDock:1");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode, .app-shell").first()).toBeVisible();
}

test.describe("Design 2027 visual", () => {
  test("chat light + dark snapshots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await expect(page.locator(".app-shell")).toHaveScreenshot("design-2027-chat-light.png", { maxDiffPixelRatio: 0.01, mask: [page.locator(".msg-meta")] });
    await page.locator('[data-action="toggle-theme"]').first().click().catch(() => undefined);
    await expect(page.locator(".app-shell")).toHaveScreenshot("design-2027-chat-dark.png", { maxDiffPixelRatio: 0.01, mask: [page.locator(".msg-meta")] });
  });

  test("calendar screen snapshot", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('.side-nav [data-screen="calendar"]').click();
    await expect(page.locator(".calendar-screen")).toHaveScreenshot("design-2027-calendar.png", { maxDiffPixelRatio: 0.01 });
  });
});
