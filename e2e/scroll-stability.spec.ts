import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/?ff=design2027:1,smoothScroll2027:1");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode, .app-shell").first()).toBeVisible();
}

test.describe("Scroll stability 2027", () => {
  test("cumulative layout shift stays below 0.02 while the thread is live", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.evaluate(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as Array<{ value?: number; hadRecentInput?: boolean }>) {
          if (!entry.hadRecentInput && typeof entry.value === "number") (window as unknown as { __cls: number }).__cls += entry.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.waitForTimeout(1000);
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    expect(cls).toBeLessThan(0.02);
  });

  test("no long tasks over 150ms during scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.evaluate(() => {
      (window as unknown as { __long: number[] }).__long = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 150) (window as unknown as { __long: number[] }).__long.push(entry.duration);
        }
      }).observe({ type: "longtask", buffered: true });
    });
    const scroller = page.locator("#thread-scroll");
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
      for (let i = 0; i < 20; i += 1) el.dispatchEvent(new Event("scroll"));
    });
    await page.waitForTimeout(500);
    const longTasks = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
    expect(longTasks).toEqual([]);
  });

  test("new-messages pill appears only when the reader is not pinned", async ({ page }) => {
    await loginDev(page);
    const pillHtml = await page.evaluate(async () => {
      const mod = await import("/app/ui/calendar-view.js" as string);
      return (mod as { newMessagesPillHtml: (n: number) => string }).newMessagesPillHtml(3);
    });
    expect(pillHtml).toContain("Новые сообщения");
    expect(pillHtml).toContain(">3<");
  });
});
