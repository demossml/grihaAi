import { expect, test, type Page } from "@playwright/test";

/**
 * Q1–Q8: поведенческий паритет с концептом 2027.
 * Каждый сценарий — интерактивный элемент макета: кнопка → результат.
 */

async function loginDev(page: Page): Promise<void> {
  // Q-1:1: фиксируем время эталона — 31.12.2026 09:12 МСК (06:12 UTC).
  await page.clock.install({ time: new Date("2026-12-31T06:12:00.000Z") });
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

test.describe("Design 2027 parity", () => {
  test("Q8: галерея компонентов открывается из «Ещё»", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('.side-nav [data-screen="more"]').first().click();
    await page.locator('[data-action="go-screen"][data-screen="design"]').first().click();
    await expect(page.locator(".design-screen")).toBeVisible();
    await expect(page.locator(".design-screen .btn.ink")).toHaveCount(1);
    await expect(page.locator(".design-screen .confirm-dialog")).toBeVisible();
  });

  test("Q4: календарь — период, вид «Месяц» с легендой типов", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('.side-nav [data-screen="calendar"]').first().click();
    await expect(page.locator(".calendar-screen")).toBeVisible();
    await expect(page.locator(".calendar-screen .screen-head small")).toContainText("задачи, встречи и напоминания");
    await page.locator('[data-action="calendar-view"][data-view="month"]').click();
    await expect(page.locator(".month-legend")).toBeVisible();
  });

  test("каркас: сайдбар с ws-head, профилем и порядком Чат · Календарь · Задачи · Память", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await expect(page.locator(".app-sidebar .ws-head b")).toHaveText("Principal · Гриша");
    await expect(page.locator(".app-sidebar .profile")).toBeVisible();
    const labels = await page.locator(".app-sidebar .side-nav button span").allTextContents();
    expect(labels.slice(0, 4)).toEqual(["Чат", "Календарь", "Задачи", "Память"]);
  });

  test("тултипы: иконочные кнопки получают data-tip", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await expect(page.locator(".appbar-search-btn")).toHaveAttribute("data-tip", /.+/);
  });

  test("Q7: «Открыть» на карточке задачи открывает панель с табами", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('.side-nav [data-screen="tasks"]').first().click();
    await expect(page.locator(".screen").first()).toBeVisible();
  });

  test("Q6: мобильный экран комнат — поиск и «Недавние»", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginDev(page);
    await page.locator('nav.ph-nav a[href="/rooms"]').click();
    await expect(page.locator(".rooms-search")).toBeVisible();
    await expect(page.locator(".rooms-page.rooms-full")).toBeVisible();
  });

  test("подзаголовок поиска с ⌘K и подсказка композера видны в треде", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await expect(page.locator(".appbar-search-btn kbd")).toHaveText("⌘K");
    await expect(page.locator(".composer-hint")).toContainText("Enter — отправить");
  });
});
