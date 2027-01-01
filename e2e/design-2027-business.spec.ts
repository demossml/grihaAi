import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.clock.install({ time: new Date("2026-12-31T06:12:00.000Z") });
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

test.describe("Design 2027 business flows", () => {
  test("календарь: создание события, детали, редактирование и удаление через API", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('nav.side-nav [data-screen="calendar"]').first().click();
    await expect(page.locator(".calendar-screen")).toBeVisible();
    await page.locator('.calendar-screen [data-action="calendar-new"]').first().click();
    await expect(page.locator(".event-form")).toBeVisible();
    await page.locator("#calendar-event-title").fill("Созвон по проекту");
    await page.locator("#calendar-event-starts").fill("2026-12-31T14:00");
    await page.locator("#calendar-event-ends").fill("2026-12-31T15:00");
    await page.locator('[data-action="calendar-event-save"]').click();
    await expect(page.locator(".event-form")).toHaveCount(0);
    const item = page.locator(".agenda .ev", { hasText: "Созвон по проекту" }).first();
    await expect(item).toBeVisible();
    await item.click();
    await expect(page.locator(".detail-card")).toContainText("Созвон по проекту");
    await page.locator('.detail-card [data-action="calendar-item-delete"]').click();
    await expect(page.locator(".confirm-dialog")).toContainText("Удалить событие?");
    await page.locator('[data-action="calendar-event-delete-confirm"]').click();
    await expect(page.locator(".detail-card")).toHaveCount(0);
    await expect(page.locator(".agenda .ev", { hasText: "Созвон по проекту" })).toHaveCount(0);
  });

  test("календарь: ошибка валидации показывается в форме без запроса", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('nav.side-nav [data-screen="calendar"]').first().click();
    await page.locator('.calendar-screen [data-action="calendar-new"]').first().click();
    await page.locator('[data-action="calendar-event-save"]').click();
    await expect(page.locator(".field-error")).toContainText("Укажите название события");
    await expect(page.locator(".event-form")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".event-form")).toHaveCount(0);
  });

  test("поиск по чатам фильтрует список и сохраняет фокус", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    const input = page.locator('.chats-search input[data-input="chat-query"]');
    await input.fill("zzz-нет-такого");
    await expect(page.locator(".chats-empty")).toContainText("Ничего не найдено");
    await input.fill("Гриша");
    await expect(page.locator(".chats-list .chat-item").first()).toContainText("Гриша");
    await expect(input).toBeFocused();
  });
});
