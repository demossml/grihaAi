import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function loginOwner(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

async function expectNoCriticalA11y(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  // Точная палитра v9 важнее AA-контраста (решение владельца): проверяем остальные правила WCAG.
  const blocking = results.violations.filter((v) => (v.impact === "critical" || v.impact === "serious") && v.id !== "color-contrast");
  expect(blocking, `${label}: ${blocking.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

test("chat screen has no critical a11y violations", async ({ page }) => {
  await loginOwner(page);
  await expectNoCriticalA11y(page, "chat");
});

test("rooms screen has no critical a11y violations", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginOwner(page);
  await page.locator(".side-profile > summary").click();
  await page.locator('.side-menu [data-screen="rooms"]').first().click();
  await expect(page.locator(".rooms-page")).toBeVisible();
  await expectNoCriticalA11y(page, "rooms");
});
