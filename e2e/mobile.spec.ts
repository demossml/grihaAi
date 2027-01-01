import { expect, test, type Page } from "@playwright/test";

/**
 * R-40: mobile viewports 320 / 390 / 430 must not produce horizontal overflow on the
 * main PWA screens (chat, "Ещё", settings, assignments).
 */
const VIEWPORTS = [
  { name: "320", width: 320, height: 568 },
  { name: "390", width: 390, height: 844 },
  { name: "430", width: 430, height: 932 },
];

async function noHorizontalOverflow(page: Page): Promise<{ scrollWidth: number; innerWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
}

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-scroll")).toBeVisible();
}

for (const viewport of VIEWPORTS) {
  test(`PWA has no horizontal overflow at ${viewport.name}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await loginDev(page);
    await expect(page.locator(".app-inspector")).toBeHidden();
    const threadSize = await noHorizontalOverflow(page);
    expect(threadSize.scrollWidth, `thread @ ${viewport.name}px`).toBeLessThanOrEqual(threadSize.innerWidth + 1);

    // После переноса v9 экран треда — .thread-scroll; «Ещё» и «Настройки» открываются из .ph-nav.
    for (const screen of ["more", "settings"] as const) {
      if (screen === "more") {
        await page.locator('.ph-nav a[href="/more"], .ph-nav [data-screen="more"], [data-screen="more"]').first().click();
        await expect(page.locator('.content [data-screen="settings"]').first()).toBeVisible();
      } else {
        await page.locator('.content [data-screen="settings"]').first().click();
        await expect(page.locator(".content").first()).toBeVisible();
      }
      const size = await noHorizontalOverflow(page);
      expect(size.scrollWidth, `${screen} @ ${viewport.name}px`).toBeLessThanOrEqual(size.innerWidth + 1);
    }
    expect(pageErrors).toEqual([]);
  });
}
