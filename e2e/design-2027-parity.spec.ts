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
    await page.locator(".side-profile > summary").click();
    await page.locator('.side-menu [data-screen="more"]').first().click();
    await page.locator('[data-action="go-screen"][data-screen="design"]').first().click();
    await expect(page.locator(".design-screen")).toBeVisible();
    await expect(page.locator(".design-screen .board .bcard.c6")).toHaveCount(4);
    await expect(page.locator(".design-screen .btn.ink")).toHaveCount(1);
    await expect(page.locator(".design-screen .bcard .tabs a.on")).toHaveText("Обзор");
    await expect(page.locator(".design-screen")).toContainText("Подтвердить действие?");
  });

  test("Q4: календарь — период, вид «Месяц» с легендой типов", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('.side-nav [data-screen="calendar"]').first().click();
    await expect(page.locator(".calendar-screen")).toBeVisible();
    await expect(page.locator(".calendar-screen .appbar h1")).toContainText("Календарь");
    await expect(page.locator(".calendar-screen .appbar h1 small")).toContainText("задачи, встречи и напоминания");
    await expect(page.locator(".calendar-screen .calwrap")).not.toContainText("Unauthorized");
    await page.locator('[data-action="calendar-view"][data-view="month"]').click();
    await expect(page.locator(".month-legend")).toBeVisible();
  });

  test("каркас: сайдбар с ws-head, профилем и порядком Чат · Календарь · Задачи · Память", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await expect(page.locator(".app-sidebar .ws-head b")).toHaveText("Рабочее пространство");
    await expect(page.locator(".app-sidebar .ws-head small")).toHaveText("Principal · Гриша");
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
    await expect(page.locator(".screen.tasks-screen")).toBeVisible();
    await page.locator("#task-title").fill("Проверить панель задачи");
    await page.locator('[data-action="create-task"]').click();
    const open = page.locator('.tasks-list [data-action="task-open"]').first();
    await expect(open).toBeVisible();
    await open.click();
    await expect(page.locator(".task-detail")).toBeVisible();
    await expect(page.locator(".task-detail .tabs [role=tab]")).toHaveCount(3);
    await page.locator('.task-detail [data-action="task-detail-tab"][data-tab="activity"]').click();
    await expect(page.locator(".task-detail")).toContainText("Текущий статус");
    await page.locator('.task-detail [data-action="task-detail-close"]').first().click();
    await expect(page.locator(".task-detail")).toHaveCount(0);
  });

  test("Q6: мобильный экран комнат — поиск и «Недавние»", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginDev(page);
    await expect(page.locator("nav.ph-nav a")).toHaveCount(4);
    await expect(page.locator("nav.ph-nav a")).toHaveText([/Чат/, /Календарь/, /Задачи/, /Память/]);
    // «Комнаты» в 2027 открываются из «Ещё» (плитка), а не из нижнего бара.
    await page.locator('.ph-top [data-screen="more"]').first().click();
    await page.locator('.content [data-screen="rooms"]').first().click();
    await expect(page.locator(".rooms-mobile .ph-listhead h1")).toHaveText("Комнаты");
    await expect(page.locator(".ph-search")).toBeVisible();
    await expect(page.locator(".ph-search input")).toHaveAttribute("placeholder", "Поиск по комнатам");
    await expect(page.locator(".ph-chats .ph-sec")).toHaveText("Недавние");
    await expect(page).not.toHaveURL(/\/rooms$/);
    for (const link of ["/chat", "/calendar", "/tasks", "/memory"]) {
      await page.locator(`nav.ph-nav a[href="${link}"]`).click();
      await expect(page).toHaveURL(/\/app\//);
    }
  });

  test("подзаголовок поиска с ⌘K и подсказка композера видны в треде", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await expect(page.locator(".appbar-search-btn kbd")).toHaveText("⌘K");
    await expect(page.locator(".composer-hint")).toContainText("Enter — отправить");
  });

  for (const [label, width, height] of [["desktop", 1280, 900], ["mobile", 390, 844]] as const) {
    test(`прикрепление файла к Грише (${label}): кнопка «+» открывает выбор файла`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await loginDev(page);
      const button = page.locator(".composer .attach-btn").first();
      await expect(button).toBeVisible();
      const chooserPromise = page.waitForEvent("filechooser");
      await button.click();
      const chooser = await chooserPromise;
      await chooser.setFiles({ name: "grisha-note.txt", mimeType: "text/plain", buffer: Buffer.from("hello Grisha") });
      await expect(page.locator(".composer .attachment-chip").filter({ hasText: "grisha-note.txt" })).toBeVisible();
      await page.locator('.composer .attachment-chip [data-action="remove-attachment"]').click();
      await expect(page.locator(".composer .attachment-chip")).toHaveCount(0);
    });
  }
});
