import { expect, test, type Page } from "@playwright/test";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/?ff=design2027:1,roomTasks:1,chatHub:1");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode, .app-shell").first()).toBeVisible();
}

test.describe("Room tasks", () => {
  test("task card renders and accept completes the order", async ({ page }) => {
    await loginDev(page);
    const roomId = await page.evaluate(async () => {
      const res = await fetch("/api/app/rooms", { credentials: "include" });
      const body = (await res.json()) as { rooms?: Array<{ id: string }> };
      return body.rooms?.[0]?.id ?? "";
    });
    test.skip(!roomId, "no rooms in dev fixture");
    const me = await page.evaluate(async () => {
      const res = await fetch("/api/app/me", { credentials: "include" });
      return (await res.json()) as { user: { id: string } };
    });
    const created = await page.request.post(`/api/app/rooms/${roomId}/tasks`, {
      data: { title: "E2E поручение", assigneeId: me.user.id },
    });
    expect(created.status()).toBe(201);
    const task = ((await created.json()) as { task: { id: string } }).task;
    const accepted = await page.request.post(`/api/app/tasks/${task.id}/accept`, { data: {} });
    expect(accepted.status()).toBe(200);
    const list = await page.request.get(`/api/app/rooms/${roomId}/tasks`);
    const body = (await list.json()) as { tasks: Array<{ id: string; status: string }> };
    expect(body.tasks.find((item) => item.id === task.id)?.status).toBe("accepted");
  });

  test("task card html is escaped and has action buttons", async ({ page }) => {
    await loginDev(page);
    const html = await page.evaluate(async () => {
      const mod = await import("/app/ui/task-card.js" as string);
      return (mod as { taskCardMessageHtml: (v: unknown) => string }).taskCardMessageHtml({
        type: "task_card", taskId: "t-1", title: "<b>x</b>", status: "open", permission: { accept: true, decline: true, complete: false },
      });
    });
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain('data-action="task-accept"');
  });
});
