import { expect, test } from "@playwright/test";

test("owner can enable and disable secretary cross-room access in settings", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  const loaded = page.waitForResponse((response) => response.url().includes("/api/app/settings/secretary-access") && response.request().method() === "GET" && response.status() === 200);
  await page.locator('.content [data-action="go-screen"][data-screen="settings"]').first().click();
  await loaded;
  const card = page.locator('[data-card="secretary-rooms"]');
  await expect(card).toBeVisible();
  const checkbox = page.locator("#secretary-cross-room-access");
  const initiallyChecked = await checkbox.isChecked();
  if (initiallyChecked) {
    // Ensure deterministic state even if a previous run left the flag enabled.
    const disable = page.waitForResponse((response) => response.url().includes("/api/app/settings/secretary-access") && response.request().method() === "PATCH" && response.status() === 200);
    await checkbox.uncheck();
    await page.locator('[data-action="save-secretary-cross-room-access"]').click();
    await disable;
  }
  const enable = page.waitForResponse((response) => response.url().includes("/api/app/settings/secretary-access") && response.request().method() === "PATCH" && response.status() === 200);
  await checkbox.check();
  await page.locator('[data-action="save-secretary-cross-room-access"]').click();
  await enable;
  await expect.poll(async () => page.evaluate(async () => {
    const response = await fetch("/api/app/settings/secretary-access", { credentials: "include" });
    return (await response.json() as { enabled?: boolean }).enabled;
  })).toBe(true);

  const disableAgain = page.waitForResponse((response) => response.url().includes("/api/app/settings/secretary-access") && response.request().method() === "PATCH" && response.status() === 200);
  await page.locator("#secretary-cross-room-access").uncheck();
  await page.locator('[data-action="save-secretary-cross-room-access"]').click();
  await disableAgain;
  await expect.poll(async () => page.evaluate(async () => {
    const response = await fetch("/api/app/settings/secretary-access", { credentials: "include" });
    return (await response.json() as { enabled?: boolean }).enabled;
  })).toBe(false);
  expect(pageErrors).toEqual([]);
});
