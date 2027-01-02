import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/?ff=design2027:1,calendarScreen:1,calendarDock:1");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode, .app-shell").first()).toBeVisible();
}

test.describe("Calendar 2027", () => {
  test("calendar screen shows a 7-day strip and switches the selected day", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginDev(page);
    await page.locator('.side-nav [data-screen="calendar"]').click();
    await expect(page.locator(".calendar-screen h1")).toContainText("Календарь");
    // Десктопный каркас рендерит ленту дней как .daystrip (мобильная .ph-days — только при mobile-раскладке).
    const cells = page.locator(".daystrip [data-action='calendar-day']");
    await expect(cells).toHaveCount(7);
    await cells.nth(2).click();
    await expect(cells.nth(2)).toHaveAttribute("aria-pressed", "true");
  });

  test("export.ics responds with text/calendar", async ({ page }) => {
    await loginDev(page);
    const response = await page.request.get("/api/app/calendar/export.ics");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"] ?? "").toContain("text/calendar");
    expect(await response.text()).toContain("BEGIN:VCALENDAR");
  });

  test("event create rejects an inverted range with an alert", async ({ page }) => {
    await loginDev(page);
    const response = await page.request.post("/api/app/calendar/events", {
      data: { title: "X", startsAt: "2027-02-02T12:00:00.000Z", endsAt: "2027-02-02T11:00:00.000Z" },
    });
    expect(response.status()).toBe(400);
  });
});
