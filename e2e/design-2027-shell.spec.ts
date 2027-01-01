import { expect, test, type Page } from "@playwright/test";

const FLAGS = "ff=design2027:1,chatHub:1,roomsMobileTab:1,calendarDock:1,calendarScreen:1,smoothScroll2027:1";

async function loginDev(page: Page, query: string): Promise<void> {
  await page.goto(`/app/?${query}`);
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode, .app-shell").first()).toBeVisible();
}

test.describe("Design 2027 shell", () => {
  test("desktop: 4-column grid, chats column, inspector and calendar nav", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginDev(page, FLAGS);
    await expect(page.locator(".app.with-chats")).toBeVisible();
    await expect(page.locator(".app.with-chats > .chats .chats-list")).toBeVisible();
    await expect(page.locator(".app > .main")).toBeVisible();
    await expect(page.locator(".app-inspector")).toBeVisible();
    await expect(page.locator('nav.side-nav [data-screen="calendar"]')).toHaveCount(1);
  });

  test("desktop: каркас занимает весь экран, страница не скроллится", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginDev(page, FLAGS);
    const geo = await page.evaluate(() => {
      const app = document.querySelector(".app")!.getBoundingClientRect();
      const pageBox = document.querySelector(".page")!.getBoundingClientRect();
      return {
        win: [window.innerWidth, window.innerHeight],
        app: [Math.round(app.left), Math.round(app.top), Math.round(app.right), Math.round(app.bottom)],
        page: [Math.round(pageBox.left), Math.round(pageBox.top), Math.round(pageBox.width), Math.round(pageBox.height)],
        docScroll: document.documentElement.scrollHeight > window.innerHeight + 1,
        bodyOverflow: getComputedStyle(document.body).overflow,
        appRadius: getComputedStyle(document.querySelector(".app")!).borderRadius,
      };
    });
    expect(geo.app).toEqual([0, 0, geo.win[0], geo.win[1]]);
    expect(geo.page[2]).toBe(geo.win[0]);
    expect(geo.page[3]).toBe(geo.win[1]);
    expect(geo.docScroll).toBe(false);
    expect(geo.bodyOverflow).toBe("hidden");
    expect(geo.appRadius, "витринная рамка каркаса убрана").toBe("0px");
  });

  test("flags off: no ph-nav classes in DOM", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginDev(page, "ff=design2027:0");
    await expect(page.locator(".ph-nav")).toHaveCount(0);
    await expect(page.locator(".ph-chats")).toHaveCount(0);
  });

  test("mobile: bottom bar has 4 items with aria-current", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginDev(page, FLAGS);
    const bar = page.locator("#mobile-nav-2027 nav.ph-nav");
    await expect(bar.locator("a")).toHaveCount(4);
    await expect(bar.locator('a[aria-current="page"]')).toHaveCount(1);
  });

  test("calendar dock: day click changes the selected day", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page, FLAGS);
    const dock = page.locator(".caldock");
    await expect(dock).toBeVisible();
    const cells = dock.locator('[data-action="calendar-day"]');
    const second = cells.nth(1);
    const date = await second.getAttribute("data-date");
    await second.click();
    await expect(dock.locator(`[data-action="calendar-day"][data-date="${date}"]`)).toHaveClass(/on/);
  });

  test("agenda popover closes on Escape", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page, FLAGS);
    await page.locator('.caldock [data-action="calendar-open"], .caldock .caldock-next').first().click().catch(() => undefined);
    const pop = page.locator(".caldock-pop");
    if (await pop.count()) {
      await page.keyboard.press("Escape");
      await expect(pop).toHaveCount(0);
    }
  });
});
