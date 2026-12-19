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
  await expect(page.locator(".thread-mode")).toBeVisible();
}

for (const viewport of VIEWPORTS) {
  test(`PWA has no horizontal overflow at ${viewport.name}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await loginDev(page);

    const screens: Array<{ screen: string; ready: string }> = [
      { screen: "chat", ready: ".thread-mode" },
      { screen: "more", ready: '.content [data-screen="settings"]' },
      { screen: "settings", ready: ".card" },
    ];
    for (const screen of screens) {
      if (screen.screen !== "chat") {
        const navButton = page.locator(`.bottomnav [data-screen="${screen.screen}"]`);
        if (await navButton.count()) await navButton.first().click();
        else {
          // "more" is reachable via the bottom nav; settings is inside it.
          await page.locator('.bottomnav [data-screen="more"]').first().click();
          await page.locator(`.content [data-screen="${screen.screen}"]`).first().click();
        }
        await expect(page.locator(screen.ready).first()).toBeVisible();
      }
      const size = await noHorizontalOverflow(page);
      expect(size.scrollWidth, `${screen.screen} @ ${viewport.name}px`).toBeLessThanOrEqual(size.innerWidth + 1);
    }
    expect(pageErrors).toEqual([]);
  });
}
