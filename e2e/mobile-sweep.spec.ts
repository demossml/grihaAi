import { expect, test, type Page } from "@playwright/test";

/**
 * Аудит 2027-01-01: системный обход мобильных экранов.
 * Проверяет на 320/390/430: отсутствие горизонтального перелива, элементы-нарушители,
 * тач-цели меньше 44px и ошибки консоли. Найденные нарушения печатает в лог.
 */
const VIEWPORTS = [
  { name: "320", width: 320, height: 568 },
  { name: "390", width: 390, height: 844 },
  { name: "430", width: 430, height: 932 },
];

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-scroll")).toBeVisible();
}

async function offenders(page: Page): Promise<Array<{ sel: string; right: number }>> {
  return page.evaluate(() => {
    const out: Array<{ sel: string; right: number }> = [];
    const vw = window.innerWidth;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (r.right > vw + 1) {
        const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
        out.push({ sel: el.tagName.toLowerCase() + cls, right: Math.round(r.right) });
      }
    }
    return out.slice(0, 8);
  });
}

async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("button, a[href], [role=button]"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < 44 || r.height < 44) {
        const label = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24);
        out.push(`${label || el.tagName} (${Math.round(r.width)}×${Math.round(r.height)})`);
      }
    }
    return out.slice(0, 10);
  });
}

for (const vp of VIEWPORTS) {
  test(`sweep @ ${vp.name}px`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await loginDev(page);
    const routes = ["/app/", "/app/rooms", "/app/calendar", "/app/more", "/app/tasks", "/app/memory", "/app/settings"];
    for (const route of routes) {
      await page.goto(route);
      await page.waitForTimeout(400);
      const size = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      const bad = await offenders(page);
      const small = await smallTargets(page);
      console.log(`[sweep ${vp.name}] ${route} sw=${size.sw} iw=${size.iw} offenders=${JSON.stringify(bad)} small=${JSON.stringify(small.slice(0, 5))}`);
      expect(size.sw, `${route} @ ${vp.name}px overflow by ${size.sw - size.iw}px: ${JSON.stringify(bad)}`).toBeLessThanOrEqual(size.iw + 1);
    }
    expect(errors, `console errors @ ${vp.name}px`).toEqual([]);
  });
}
