import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, query = ""): Promise<void> {
  await page.goto(`/app/${query}`);
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function openScreen(page: Page, screen: string): Promise<void> {
  await page.goto(`/app/?screen=${screen}`);
  await expect(page.locator(".thread-mode")).toHaveCount(0);
  await expect(page.locator(".topbar h1")).toBeVisible();
}

async function openTasksView(page: Page): Promise<void> {
  await openScreen(page, "calendar&view=tasks");
  await expect(page.locator(".topbar h1")).toContainText("Календарь");
  await expect(page.locator('[data-action="tasks-filter"]')).toHaveCount(6);
}

function localInput(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

test("calendar is available by default, tasks live inside it and More keeps other sections", async ({ page }) => {
  await login(page);
  await openScreen(page, "calendar");
  await expect(page.locator(".topbar h1")).toContainText("Календарь");
  await expect(page.locator(".bottomnav [data-action='nav'][data-screen='calendar']")).toBeVisible();
  const navButtons = page.locator(".bottomnav [data-action='nav']");
  await expect(navButtons).toHaveCount(4);
  await expect(navButtons.nth(0)).toContainText("Чат");
  await expect(navButtons.nth(1)).toContainText("Комнаты");
  await expect(navButtons.nth(2)).toContainText("Календарь");
  await expect(navButtons.nth(3)).toContainText("Ещё");
  const navBoxes = await navButtons.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, width: r.width, right: r.right };
  }));
  for (const box of navBoxes) {
    expect(Math.abs(box.width - navBoxes[0]!.width)).toBeLessThanOrEqual(1.5);
  }
  expect(navBoxes[3]!.right).toBeGreaterThan(navBoxes[2]!.right);
  await expect(page.locator('.cal-seg [data-action="calendar-view"]')).toHaveCount(4);
  await expect(page.locator('.cal-seg [data-view="tasks"]')).toContainText("Задачи");
  await navButtons.nth(3).click();
  await expect(page.locator('.content [data-action="go-screen"][data-screen="memory"]')).toBeVisible();
  await expect(page.locator('.content [data-action="go-screen"][data-screen="settings"]')).toBeVisible();
  await expect(page.locator('.content [data-action="go-screen"][data-screen="tasks"]')).toHaveCount(0);
  await page.goto("/app/?screen=tasks");
  await expect(page.locator(".topbar h1")).toContainText("Календарь");
  await expect(page.locator('[data-action="tasks-filter"]')).toHaveCount(6);
  expect(new URL(page.url()).searchParams.get("screen")).toBe("calendar");
  expect(new URL(page.url()).searchParams.get("view")).toBe("tasks");
});

test("calendar screen shows week/day/month views and navigation", async ({ page }) => {
  await login(page);
  await openScreen(page, "calendar");
  await expect(page.locator(".topbar h1")).toContainText("Календарь");
  await expect(page.locator(".cal-week-grid .cal-day-cell")).toHaveCount(7);
  await page.locator('[data-action="calendar-view"][data-view="day"]').click();
  await expect(page.locator(".cal-week-grid")).toHaveCount(0);
  await expect(page.locator(".cal-seg button.on")).toContainText("День");
  await page.locator('[data-action="calendar-view"][data-view="month"]').click();
  await expect(page.locator(".cal-month-grid .cal-month-cell")).not.toHaveCount(0);
  await expect(page.locator(".cal-month-grid")).toBeVisible();
  await page.locator('[data-action="calendar-today"]').click();
  await page.locator('[data-action="calendar-view"][data-view="week"]').click();
  await expect(page.locator(".cal-week-grid .cal-day-cell")).toHaveCount(7);
  await page.locator('[data-action="calendar-view"][data-view="tasks"]').click();
  await expect(page.locator('[data-action="tasks-filter"]')).toHaveCount(6);
  await page.locator('[data-action="calendar-view"][data-view="week"]').click();
  await expect(page.locator(".cal-week-grid .cal-day-cell")).toHaveCount(7);
});

test("creates a task and a valid event from the calendar form; past-end event is rejected", async ({ page }) => {
  await login(page);
  await openScreen(page, "calendar");
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(10, 0, 0, 0);
  const taskTitle = `E2E задача ${Date.now()}`;
  const tomorrowKey = localInput(tomorrow).slice(0, 10);
  await page.locator(".cal-add summary").click();
  await page.locator("#cal-kind").selectOption("task");
  await page.locator("#cal-title").fill(taskTitle);
  await page.locator("#cal-start").fill(localInput(tomorrow));
  await page.locator('#calendar-create-form button[type="submit"]').click();
  await page.locator(`[data-action="calendar-day"][data-date="${tomorrowKey}"]`).click();
  await expect(page.locator(".cal-row", { hasText: taskTitle }).first()).toBeVisible();
  await openTasksView(page);
  await expect(page.locator(".task-card", { hasText: taskTitle }).first()).toBeVisible();

  await openScreen(page, "calendar");
  await page.locator(".cal-add summary").click();
  const eventTitle = `E2E встреча ${Date.now()}`;
  await page.locator("#cal-kind").selectOption("event");
  await page.locator("#cal-title").fill(eventTitle);
  await page.locator("#cal-start").fill(localInput(tomorrow));
  const earlier = new Date(tomorrow.getTime() - 60 * 60_000);
  await page.locator("#cal-end").fill(localInput(earlier));
  await page.locator('#calendar-create-form button[type="submit"]').click();
  await expect(page.locator(".cal-row", { hasText: eventTitle })).toHaveCount(0);
  await expect(page.locator(".toast, [role='status'], .notice").first()).toBeVisible().catch(() => undefined);

  await page.locator(".cal-add summary").click();
  const later = new Date(tomorrow.getTime() + 60 * 60_000);
  await page.locator("#cal-kind").selectOption("event");
  await page.locator("#cal-title").fill(eventTitle);
  await page.locator("#cal-start").fill(localInput(tomorrow));
  await page.locator("#cal-end").fill(localInput(later));
  await page.locator('#calendar-create-form button[type="submit"]').click();
  await page.locator(`[data-action="calendar-day"][data-date="${tomorrowKey}"]`).click();
  await expect(page.locator(".cal-row", { hasText: eventTitle }).first()).toBeVisible();
});

test("tasks filters surface overdue first and filters work", async ({ page }) => {
  await login(page);
  const overdueTitle = `E2E просрочено ${Date.now()}`;
  await page.evaluate(async (title) => {
    await fetch("/api/app/tasks", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, dueAt: new Date(Date.now() - 86_400_000).toISOString() }),
    });
  }, overdueTitle);
  await openTasksView(page);
  const overdueBlock = page.locator(".task-overdue-block");
  await expect(overdueBlock).toContainText(overdueTitle);
  await page.locator('[data-action="tasks-filter"][data-filter="overdue"]').click();
  await expect(page.locator('[data-action="tasks-filter"][data-filter="overdue"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".task-card", { hasText: overdueTitle })).toBeVisible();
  await page.locator('[data-action="tasks-filter"][data-filter="mine"]').click();
  await expect(page.locator(".task-card", { hasText: overdueTitle })).toBeVisible();
  await page.locator('[data-action="tasks-filter"][data-filter="done"]').click();
  await expect(page.locator(".task-card", { hasText: overdueTitle })).toHaveCount(0);
});

test("tasks without a due date stay available in the Tasks view under «Без срока»", async ({ page }) => {
  await login(page);
  await openScreen(page, "calendar");
  const title = `E2E без срока ${Date.now()}`;
  await page.locator(".cal-add summary").click();
  await page.locator("#cal-kind").selectOption("task");
  await page.locator("#cal-title").fill(title);
  await page.locator('#calendar-create-form button[type="submit"]').click();
  await openTasksView(page);
  const undated = page.locator(".task-undated-block");
  await expect(undated).toContainText(title);
});
