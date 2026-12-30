import { expect, test, type Page } from "@playwright/test";

interface UsageSnapshot {
  ok: boolean;
  calls: number;
  totalTokens: number;
  toolSchemaTokens: number;
}

function makeTwoPagePdf(): string {
  const texts = ["Page one", "Page two"];
  const fontObj = 3 + texts.length * 2;
  const objects: string[] = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    `2 0 obj<</Type/Pages/Kids[${texts.map((_, index) => `${3 + index * 2} 0 R`).join(" ")}]/Count ${texts.length}>>endobj`,
  ];
  texts.forEach((text, index) => {
    const pageObj = 3 + index * 2;
    const contentObj = pageObj + 1;
    const content = `BT /F1 24 Tf 40 100 Td (${text}) Tj ET`;
    objects.push(`${pageObj} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents ${contentObj} 0 R/Resources<</Font<</F1 ${fontObj} 0 R>>>>>>endobj`);
    objects.push(`${contentObj} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj`);
  });
  objects.push(`${fontObj} 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj`);
  let body = "";
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body += `${object}\n`;
  }
  let pdf = `%PDF-1.4\n${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF`;
  return pdf;
}

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function openRooms(page: Page): Promise<void> {
  const back = page.locator('.thread-appbar [data-action="chat-back"]');
  if (await back.count()) await back.click();
  if (await page.locator(".rooms-page").count()) return;
  const roomsNav = page.locator('.bottomnav [data-action="nav"][data-screen="rooms"]');
  if (await roomsNav.count()) await roomsNav.click();
  await expect(page.locator(".rooms-page")).toBeVisible();
}

async function readUsage(page: Page): Promise<UsageSnapshot> {
  return page.evaluate(async () => {
    const response = await fetch("/api/app/usage", { credentials: "include" });
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") throw new Error("invalid usage response");
    if (!("ok" in data) || !("usage" in data) || !data.usage || typeof data.usage !== "object") {
      throw new Error("usage shape missing");
    }
    const usage = data.usage;
    if (!("today" in usage) || !usage.today || typeof usage.today !== "object") {
      throw new Error("usage.today missing");
    }
    if (!("breakdown" in usage) || !usage.breakdown || typeof usage.breakdown !== "object") {
      throw new Error("usage.breakdown missing");
    }
    const today = usage.today;
    const breakdown = usage.breakdown;
    const totalTokens = "totalTokens" in today && typeof today.totalTokens === "number" ? today.totalTokens : 0;
    const calls = "calls" in today && typeof today.calls === "number" ? today.calls : 0;
    const toolSchemaTokens =
      "toolSchemaTokens" in breakdown && typeof breakdown.toolSchemaTokens === "number"
        ? breakdown.toolSchemaTokens
        : 0;
    return { ok: data.ok === true, calls, totalTokens, toolSchemaTokens };
  });
}

async function readDailyBudget(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const response = await fetch("/api/app/usage", { credentials: "include" });
    const data: unknown = await response.json();
    if (data && typeof data === "object" && "dailyTokenBudget" in data && typeof data.dailyTokenBudget === "number") {
      return data.dailyTokenBudget;
    }
    return -1;
  });
}

test("command palette opens, filters and navigates", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-back"]').click();
  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  await page.locator('.ov-command-trigger').click();
  await expect(page.locator('dialog[data-ui-overlay="command-palette"]')).toBeVisible();
  await page.locator('#command-palette-input').fill("Задачи");
  await page.locator('#command-palette-input').press("Enter");
  await expect(page.locator(".content")).toContainText("Задачи", { timeout: 8000 });
  expect(pageErrors).toEqual([]);
});

test("control center screens render and create automation, goal and agent profile", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();

  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  const automationLoaded = Promise.all(
    ["/api/app/automations", "/api/app/goals", "/api/app/progress"].map((path) =>
      page.waitForResponse((response) => response.url().includes(path) && response.status() === 200),
    ),
  );
  await page.locator('[data-action="go-screen"][data-screen="automations"]').click();
  await automationLoaded;
  await expect(page.locator("#ctrl-auto-name")).toBeVisible();
  await page.locator("#ctrl-auto-name").fill("E2E Утренняя сводка");
  await page.locator("#ctrl-auto-cron").fill("0 9 * * *");
  await page.locator("#ctrl-auto-tz").fill("UTC");
  await page.locator("#ctrl-auto-prompt").fill("Собери сводку задач");
  await page.locator('[data-action="control-automation-create"]').click();
  await expect(page.locator(".content")).toContainText("E2E Утренняя сводка", { timeout: 8000 });

  await page.locator("#ctrl-goal-title").fill("E2E Цель");
  await page.locator("#ctrl-goal-objective").fill("Проверить контрольный центр");
  await page.locator('[data-action="control-goal-create"]').click();
  await expect(page.locator(".content")).toContainText("E2E Цель", { timeout: 8000 });

  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  const plansLoaded = Promise.all(
    ["/api/app/plans", "/api/app/agent-profiles", "/api/app/workspaces"].map((path) =>
      page.waitForResponse((response) => response.url().includes(path) && response.status() === 200),
    ),
  );
  await page.locator('[data-action="go-screen"][data-screen="plans"]').click();
  await plansLoaded;
  await expect(page.locator("#ctrl-profile-name")).toBeVisible();
  await page.locator("#ctrl-profile-name").fill("E2E Аналитик");
  await page.locator("#ctrl-profile-instructions").fill("Отвечай кратко и по делу");
  await page.locator('[data-action="control-profile-create"]').click();
  await expect(page.locator(".content")).toContainText("E2E Аналитик", { timeout: 8000 });

  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  const governanceLoaded = Promise.all(
    [
      "/api/app/hooks",
      "/api/app/plugins",
      "/api/app/permissions/profiles",
      "/api/app/permissions/guardian/reviews",
      "/api/app/runtime/profiles",
      "/api/app/policy/exec-policy/sets",
      "/api/app/policy/cache-policies",
    ].map((path) => page.waitForResponse((response) => response.url().includes(path) && response.status() === 200)),
  );
  await page.locator('[data-action="go-screen"][data-screen="governance"]').click();
  await governanceLoaded;
  await expect(page.locator("#ctrl-hook-name")).toBeVisible();
  await expect(page.locator("#ctrl-runtime-name")).toBeVisible();
  await expect(page.locator("#ctrl-policy-json")).toBeVisible();
  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  const workspaceLoaded = Promise.all(
    ["/api/app/workspaces", "/api/app/kanban/tasks", "/api/app/watch/rules", "/api/app/qa/runs"].map((path) =>
      page.waitForResponse((response) => response.url().includes(path) && response.status() === 200),
    ),
  );
  await page.locator('[data-action="go-screen"][data-screen="workspace-ops"]').click();
  await workspaceLoaded;
  await expect(page.locator("#ctrl-task-title")).toBeVisible();
  await expect(page.locator("#ctrl-watch-glob")).toBeVisible();
  await expect(page.locator("#ctrl-qa-target")).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("economy chat: mode, streaming response, usage and daily budget", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await loginDev(page);
  await expect(page.locator('[data-action="cycle-dialogue-mode"]')).toHaveText("Авто");
  await page.locator('[data-action="cycle-dialogue-mode"]').click();
  await expect(page.locator('[data-action="cycle-dialogue-mode"]')).toHaveText("Диалог");

  await page.locator("#composer-input").fill("Привет, экономный Гриша");
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant", { hasText: "Привет, экономный Гриша" }).last()).toContainText("Mock-ответ", { timeout: 15_000 });

  const usage = await readUsage(page);
  expect(usage.ok).toBe(true);
  expect(usage.calls).toBeGreaterThanOrEqual(1);
  expect(usage.totalTokens).toBeGreaterThan(0);
  expect(usage.toolSchemaTokens).toBe(0);

  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  const usageLoaded = page.waitForResponse((response) => response.url().includes("/api/app/usage") && response.status() === 200);
  await page.locator('[data-action="go-screen"][data-screen="settings"]').click();
  await usageLoaded;
  await expect(page.getByText("Расход токенов", { exact: false })).toBeVisible();
  await expect(page.locator(".kv-line").filter({ hasText: "Сегодня" }).first()).toBeVisible();

  await page.waitForLoadState("networkidle");
  await page.locator("#daily-budget").fill("12345");
  await page.locator('[data-action="save-budget"]').click();
  await expect.poll(async () => readDailyBudget(page)).toBe(12345);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(pageErrors).toEqual([]);
});

test("assistant feedback toggles and survives reload", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator("#composer-input").fill("Привет, оцени этот ответ");
  await page.locator("#send-btn").click();
  const bubble = page.locator(".msg.assistant", { hasText: "Привет, оцени этот ответ" }).last();
  await expect(bubble).toContainText("Mock-ответ", { timeout: 15_000 });
  const like = bubble.locator('[data-action="turn-feedback"][data-rating="1"]');
  await expect(like).toBeVisible();
  const feedbackSaved = page.waitForResponse((response) => response.url().includes("/api/app/chat/turns/") && response.url().endsWith("/feedback") && response.status() === 200);
  await like.click();
  await feedbackSaved;
  await expect(like).toHaveClass(/active/);
  await page.reload();
  const reloadedBubble = page.locator(".msg.assistant", { hasText: "Привет, оцени этот ответ" }).last();
  await expect(reloadedBubble).toContainText("Mock-ответ", { timeout: 15_000 });
  await expect(reloadedBubble.locator('[data-action="turn-feedback"][data-rating="1"]')).toHaveClass(/active/, { timeout: 10_000 });
  expect(pageErrors).toEqual([]);
});

test("working chats show PWA trace metadata and open the chat", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator("#composer-input").fill("Привет, покажи трейс PWA");
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant", { hasText: "Привет, покажи трейс PWA" }).last()).toContainText("Mock-ответ", { timeout: 15_000 });
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  await page.locator('[data-action="go-screen"][data-screen="traces"]').click();
  const card = page.locator(".content .card.flat").filter({ has: page.locator('[data-action="open-trace"]') }).first();
  await expect(card).toBeVisible();
  await expect(card.locator('[data-action="open-working-chat"]')).toBeVisible();
  await card.locator('[data-action="open-trace"]').click();
  await expect(page.locator(".content")).toContainText("Трейс pwa:", { timeout: 10_000 });
  const metadata = page.locator("details.trace-step-meta summary").first();
  await expect(metadata).toBeVisible();
  await metadata.click();
  await expect(page.locator("details.trace-step-meta pre").first()).toContainText("mode");
  await card.locator('[data-action="open-working-chat"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("thread layout stays fixed when composer is focused", async ({ page }) => {
  await loginDev(page);
  await page.locator("#composer-input").focus();
  const layout = await page.evaluate(() => {
    const shell = document.getElementById("app-shell")?.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      shellTop: shell?.top ?? -1,
      shellBottom: shell?.bottom ?? -1,
      innerHeight: window.innerHeight,
      pageOverflow: document.documentElement.scrollHeight - window.innerHeight,
    };
  });
  expect(layout.scrollY).toBe(0);
  expect(layout.shellTop).toBeGreaterThanOrEqual(0);
  expect(layout.shellBottom).toBeLessThanOrEqual(layout.innerHeight + 1);
  expect(layout.pageOverflow).toBeLessThanOrEqual(1);
});

test("paperclip control opens the native file chooser", async ({ page }) => {
  await loginDev(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".attach-btn").click(),
  ]);
  await chooser.setFiles({ name: "picked.txt", mimeType: "text/plain", buffer: Buffer.from("picked file") });
  await expect(page.locator(".composer-card .attachment-chip")).toContainText("picked.txt");
});

test("attaches a text file and opens the skills catalog", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);

  await page.locator("#attachment-input").setInputFiles({
    name: "note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello file"),
  });
  await expect(page.locator(".composer-card .attachment-chip")).toContainText("note.txt");
  await page.locator('[data-action="remove-attachment"]').click();
  await expect(page.locator(".composer-card .attachment-chip")).toHaveCount(0);

  await page.locator('[data-action="chat-back"]').click();
  await page.locator('[data-action="go-screen"][data-screen="skills"]').click();
  await expect(page.getByText("Доступные скиллы")).toBeVisible();
  await expect(page.locator(".card.flat").filter({ hasText: "core" })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("shows first-run onboarding, dismisses it and toggles the offline banner", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  const onboarding = page.locator(".thread-onboarding");
  await expect(onboarding).toBeVisible();
  await expect(onboarding).toContainText("С чего начать");
  await page.locator('[data-action="onboarding-dismiss"]').click();
  await expect(onboarding).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator(".offline-banner")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("queues an offline message and sends it on reconnect", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator(".offline-banner")).toBeVisible();
  await page.locator("#composer-input").fill("Сообщение в оффлайн");
  await page.locator("#send-btn").click();
  await expect(page.locator(".outbox-strip")).toContainText("1");
  await expect(page.locator("#composer-input")).toHaveValue("");

  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".outbox-strip")).toHaveCount(0);
  await expect(page.locator('.msg.user').filter({ hasText: "Сообщение в оффлайн" })).toBeVisible({ timeout: 10_000 });
  expect(pageErrors).toEqual([]);
});

test("does not carry pending attachments across chats", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);

  const roomId = await page.evaluate(async () => {
    const spacesRes = await fetch("/api/app/spaces", { credentials: "include" });
    const spaces = (await spacesRes.json()) as { spaces: Array<{ id: string; role?: string }> };
    const space = spaces.spaces.find((item) => item.role === "space_owner" || item.role === "space_admin") ?? spaces.spaces[0];
    if (!space) throw new Error("no space");
    const res = await fetch(`/api/app/spaces/${encodeURIComponent(space.id)}/rooms`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "E2E Attach Isolation", visibility: "members", postingMode: "all_members", aiMode: "mention_only" }),
    });
    const data = (await res.json()) as { room: { id: string } };
    return data.room.id;
  });

  await page.locator("#attachment-input").setInputFiles({
    name: "private.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("private file"),
  });
  await expect(page.locator(".composer-card .attachment-chip")).toContainText("private.txt");
  await openRooms(page);
  await page.locator(".room-card").filter({ hasText: "E2E Attach Isolation" }).click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator(".composer-card .attachment-chip")).toHaveCount(0);

  await page.evaluate(async (id) => {
    await fetch(`/api/app/rooms/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include" });
  }, roomId);
  expect(pageErrors).toEqual([]);
});

test("clears reply and attachments after queueing offline", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  await page.locator("#composer-input").fill("Reply target online");
  await page.locator("#send-btn").click();
  await expect(page.locator('.msg.user').filter({ hasText: "Reply target online" })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".msg.assistant")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#send-btn")).toHaveAttribute("data-mode", "send", { timeout: 10_000 });

  await page.locator('.msg.user').filter({ hasText: "Reply target online" }).locator('[data-action="reply"]').click();
  await expect(page.locator(".reply-banner")).toBeVisible();
  await page.locator("#attachment-input").setInputFiles({
    name: "offline.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("offline file"),
  });
  await expect(page.locator(".composer-card .attachment-chip")).toContainText("offline.txt");

  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.locator("#composer-input").fill("Offline with reply");
  await page.locator("#send-btn").click();
  await expect(page.locator(".outbox-strip")).toContainText("1");
  await expect(page.locator(".composer-card .attachment-chip")).toHaveCount(0);
  await expect(page.locator(".reply-banner")).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".outbox-strip")).toHaveCount(0, { timeout: 10_000 });
  const queued = page.locator('.msg.user').filter({ hasText: "Offline with reply" });
  await expect(queued).toBeVisible({ timeout: 10_000 });
  await expect(queued.locator(".reply-quote")).toContainText("Reply target online");
  expect(pageErrors).toEqual([]);
});

test("sends multiple queued messages from a new chat in order", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  for (const text of ["Offline first", "Offline second"]) {
    await page.locator("#composer-input").fill(text);
    await page.locator("#send-btn").click();
  }
  await expect(page.locator(".outbox-strip")).toContainText("2");

  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".outbox-strip")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.msg.user').filter({ hasText: "Offline first" })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.msg.user').filter({ hasText: "Offline second" })).toBeVisible({ timeout: 10_000 });
  expect(pageErrors).toEqual([]);
});

test("flushing offline queue preserves the current composer draft", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.locator("#composer-input").fill("Queued message");
  await page.locator("#send-btn").click();
  await expect(page.locator(".outbox-strip")).toContainText("1");
  await page.locator("#composer-input").fill("Current draft");

  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".outbox-strip")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("#composer-input")).toHaveValue("Current draft");
  expect(pageErrors).toEqual([]);
});

test("persists composer draft after a failed send", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);

  const convSelect = page.locator("#conv-select");
  const selected = (await convSelect.count()) > 0 ? await convSelect.inputValue() : null;
  await page.route("**/api/app/chat/*/messages", async (route) => {
    if (route.request().method() === "POST") {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.locator("#composer-input").fill("Failed draft");
  await page.locator("#send-btn").click();
  await expect(page.locator("#composer-input")).toHaveValue("Failed draft");
  await page.unroute("**/api/app/chat/*/messages");

  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible();
  if (selected && (await page.locator("#conv-select").count()) > 0) {
    const current = await page.locator("#conv-select").inputValue();
    if (current !== selected) await page.locator("#conv-select").selectOption(selected);
  }
  await expect(page.locator("#composer-input")).toHaveValue("Failed draft");
  expect(pageErrors).toEqual([]);
});

test("persists composer draft per chat across reload", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator("#composer-input").fill("Черновик e2e");
  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator("#composer-input")).toHaveValue("Черновик e2e");
  expect(pageErrors).toEqual([]);
});

test("shows uploaded photos inline with grid and lightbox", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xh3sAAAAAElFTkSuQmCC", "base64");
  await page.locator("#attachment-input").setInputFiles([
    { name: "one.png", mimeType: "image/png", buffer: png },
    { name: "two.png", mimeType: "image/png", buffer: png },
    { name: "icon.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>") },
  ]);
  await expect(page.locator(".pending-thumb")).toHaveCount(2);
  await expect(page.locator(".composer-card .attachment-chip").filter({ hasText: "icon.svg" })).toBeVisible();
  await expect(page.locator("#send-btn")).toBeEnabled();
  await page.locator("#send-btn").click();

  const images = page.locator(".msg-images .msg-image");
  await expect(images).toHaveCount(2, { timeout: 10_000 });
  await expect(page.locator(".msg-images.multi")).toBeVisible();
  await expect.poll(() => images.first().evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator(".msg-attachments .attachment-chip")).toContainText("icon.svg");
  const firstImageSrc = await images.first().getAttribute("src");
  expect(firstImageSrc).toContain("/api/app/attachments/");
  expect(firstImageSrc).toContain("variant=thumb");
  await page.locator(".msg-images .msg-image-btn").first().click();
  await expect(page.locator(".image-lightbox-panel img")).toBeVisible();
  await expect(page.locator("body")).toHaveClass(/lightbox-open/);
  await page.locator('.image-lightbox-actions [data-action="close-image-lightbox"]').click();
  await expect(page.locator(".image-lightbox")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveClass(/lightbox-open/);
  await expect(page.locator("#send-btn")).toHaveAttribute("data-mode", "send", { timeout: 15_000 });
  expect(pageErrors).toEqual([]);
});

test("sends a photo-only message and opens PDF pages", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xh3sAAAAAElFTkSuQmCC", "base64");
  await page.locator("#attachment-input").setInputFiles({ name: "only.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".pending-thumb")).toHaveCount(1);
  await expect(page.locator("#send-btn")).toBeEnabled();
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg-images .msg-image")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator("#send-btn")).toHaveAttribute("data-mode", "send", { timeout: 15_000 });

  const pdf = Buffer.from(makeTwoPagePdf(), "binary");
  await page.locator("#attachment-input").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(page.locator(".composer-card .attachment-chip", { hasText: "report.pdf" })).toBeVisible();
  await page.locator("#send-btn").click();
  const pdfPreview = page.locator(".pdf-preview-btn");
  await expect(pdfPreview).toBeVisible({ timeout: 10_000 });
  await expect(pdfPreview.locator(".pdf-thumb")).toBeVisible();
  await pdfPreview.click();
  await expect(page.locator(".pdf-viewer")).toBeVisible();
  await expect(page.locator(".pdf-viewer-bar")).toContainText("1 / 2");
  await page.locator('.pdf-viewer-actions [data-action="pdf-page"][data-delta="1"]').click();
  await expect(page.locator(".pdf-viewer-bar")).toContainText("2 / 2");
  expect(await page.locator(".pdf-viewer-stage img").getAttribute("src")).toContain("/pages/2");
  await page.locator('.pdf-viewer-actions [data-action="close-pdf"]').click();
  await expect(page.locator(".pdf-viewer")).toHaveCount(0);
  await expect(page.locator("#send-btn")).toHaveAttribute("data-mode", "send", { timeout: 15_000 });
  expect(pageErrors).toEqual([]);
});

test("deletes a sent photo message from chat", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAKAAAAB4CAYAAAB1ovlvAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAFoSURBVHic7dSxDYNAEEVBjC6hJtOaE641ajKh3QD5s+SZBv4GT/t4Hu/PApG1PoD/JkBSAiQlQFICJCVAUgIkJUBSAiQlQFICJCVAUgIkJUBSAiQlQFICJCVAUgIkJUBSAiQlQFICJCVAUgIkJUBSAiQlQFICJDWq4fO1VdPc2OeV7PqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKRGNbzPq5rmh/iApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKQESEqApARISoCkBEhKgKS+Pz4IXEpqm7gAAAAASUVORK5CYII=", "base64");
  await page.locator("#attachment-input").setInputFiles({ name: "erase.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".composer-card .attachment-chip", { hasText: "erase.png" })).toBeVisible();
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg-media .msg-image, .msg.media .msg-image")).toHaveCount(1, { timeout: 10_000 });

  const photoMessage = page.locator(".msg.media").filter({ has: page.locator(".msg-image") }).first();
  await expect(photoMessage.locator('[data-action="delete-message"]')).toHaveCount(0);
  await photoMessage.locator('[data-action="select-message"]').first().click();
  await expect(photoMessage).toHaveClass(/selected/);
  await expect(photoMessage.locator('[data-action="delete-message"]')).toHaveCount(1);
  await photoMessage.locator('[data-action="delete-message"]').click();
  await expect(page.locator(".msg.deleted")).toContainText("Сообщение удалено");
  await expect(page.locator(".msg.deleted .msg-image")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("selects a message first and only then shows the delete action", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('.chat-menu [data-action="new-chat"]').click();
  await page.locator("#composer-input").fill("Выделяемое сообщение");
  await page.locator("#send-btn").click();
  const message = page.locator(".msg.user").filter({ hasText: "Выделяемое сообщение" }).first();
  await expect(message).toBeVisible({ timeout: 10_000 });
  await expect(message.locator(".msg-action-bar")).toHaveCount(0);
  await message.locator(".msg-text").click();
  await expect(message).toHaveClass(/selected/);
  await expect(message.locator('.msg-action-bar [data-action="delete-message"]')).toBeVisible();
  await page.locator('.msg-action-bar [data-action="clear-selection"]').click();
  await expect(message).not.toHaveClass(/selected/);
  await expect(message.locator(".msg-action-bar")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("applies a curated skill pack to a space from the skills screen", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);

  await page.locator('[data-action="chat-back"]').click();
  await page.locator('[data-action="go-screen"][data-screen="skills"]').click();
  await expect(page.getByText("Доступные скиллы")).toBeVisible();

  const spaceSelect = page.locator("#skill-space-select");
  await expect(spaceSelect).toBeVisible();
  const spaceValue = await spaceSelect.locator("option").nth(1).getAttribute("value");
  expect(spaceValue).toBeTruthy();
  await spaceSelect.selectOption(spaceValue ?? "");
  await expect(page.getByText("Наборы skills для пространства")).toBeVisible();

  const financeEnable = page.locator('[data-action="skill-pack-apply"][data-pack="finance"][data-mode="enable"]');
  await expect(financeEnable).toBeVisible();
  await financeEnable.click();
  await expect(page.locator('.card.flat').filter({ has: page.locator('[data-action="toggle-space-skill"][data-name="financial-report"]') })).toContainText("пространство: вкл");
  expect(pageErrors).toEqual([]);
});

test("shared chat is mention-only and call-grisha triggers a reply", async ({ page }) => {
  await loginDev(page);
  await page.locator('[data-action="chat-back"]').click();
  await page.locator('[data-action="new-shared-chat"]').click();
  await expect(page.locator(".thread-subtitle")).toContainText("Гриша: по имени");
  await page.locator("#composer-input").fill("Привет команде");
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.user")).toContainText("Привет команде");
  await expect(page.locator(".msg.assistant")).toHaveCount(0);
  await page.locator('[data-action="call-grisha"]').click();
  await expect(page.locator("#composer-input")).toHaveValue("Гриша, ");
  await page.locator("#composer-input").fill("Гриша, что нового?");
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant:not(.streaming)")).toContainText("Mock-ответ", { timeout: 10_000 });
});

test("continuous voice is disabled by default", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);

  await expect(page.locator('[data-action="toggle-continuous"]')).toHaveCount(0);
  const meta = await page.evaluate(async () => (await (await fetch("/api/app/meta")).json()) as unknown);
  expect(meta).toMatchObject({ features: { continuousVoice: false } });
  expect(pageErrors).toEqual([]);
});

test("client-side speech recognition is preferred when available", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  let transcribeRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/voice/transcribe")) transcribeRequests += 1;
  });
  await page.addInitScript(() => {
    class FakeSpeechRecognition {
      lang = "ru-RU";
      continuous = false;
      interimResults = false;
      onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start(): void {
        window.setTimeout(() => {
          this.onresult?.({ results: [[{ transcript: "привет с клиента" }]] });
          this.onend?.();
        }, 20);
      }
      stop(): void {}
    }
    Object.defineProperty(window, "SpeechRecognition", { value: FakeSpeechRecognition, configurable: true });
  });
  await loginDev(page);
  await page.locator('[data-action="toggle-voice"]').click();
  await expect(page.locator("#composer-input")).toHaveValue("привет с клиента");
  expect(transcribeRequests).toBe(0);
  expect(pageErrors).toEqual([]);
});

test("voice button toggles recording state without page errors", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);

  await page.locator('[data-action="toggle-voice"]').click();
  await expect(page.locator(".recording-strip")).toBeVisible({ timeout: 5_000 });
  await page.locator('[data-action="toggle-voice"]').click();
  await expect(page.locator(".recording-strip")).toBeHidden({ timeout: 10_000 });
  expect(pageErrors).toEqual([]);
});

test("search, daily digest, slash commands and chat menu work", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator("#composer-input").fill("/task Проверить поиск E2E");
  await page.locator("#send-btn").click();
  await expect(page.locator(".toast")).toContainText("Задача создана", { timeout: 5000 });
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  await page.locator('[data-action="open-search"]').click();
  await expect(page.locator("#search-input")).toBeVisible();
  await page.locator("#search-input").fill("Проверить поиск E2E");
  await page.locator('[data-action="search-run"]').click();
  await expect(page.locator(".content")).toContainText("Проверить поиск E2E", { timeout: 5000 });
  await page.locator('.bottomnav [data-action="nav"][data-screen="more"]').click();
  await page.locator('[data-action="go-screen"][data-screen="digest"]').click();
  await expect(page.locator(".content")).toContainText("Сводка дня", { timeout: 5000 });
  await page.locator('.bottomnav [data-action="nav"][data-screen="chat"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('[data-action="toggle-pin-chat"]').click();
  await expect(page.locator(".toast")).toContainText("закреплён", { timeout: 5000 });
  expect(pageErrors).toEqual([]);
});

test("live voice button opens authenticated websocket session", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  const wsPromise = page.waitForEvent("websocket");
  await page.locator('[data-action="toggle-live"]').click();
  const ws = await wsPromise;
  expect(ws.url()).toContain("/api/app/voice/live");
  const frames: string[] = [];
  ws.on("framereceived", (frame) => frames.push(String(typeof frame === "string" ? frame : frame.payload)));
  await expect(page.locator(".recording-strip.live")).toBeVisible({ timeout: 8_000 });
  await expect(page.locator('[data-action="toggle-live-echo-mode"]')).toBeVisible();
  await expect(page.locator(".live-meter-fill")).toBeVisible();
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"session.ready"')), { timeout: 8_000 }).toBe(true);
  // audio.normalized is intentionally not broadcast every 0.5s in protocol v3 (see
  // docs/plans/evolution/LIVE-VOICE-DIAGNOSTICS-RUNBOOK.md); streaming continues
  // straight to transcript/turn events. Server still answers explicit audio.end.
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"transcript.final"')), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"assistant.completed"')), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"tts.chunk"')), { timeout: 15_000 }).toBe(true);
  await page.locator('[data-action="toggle-live"]').click();
  await expect(page.locator(".recording-strip.live")).toBeHidden({ timeout: 5_000 });
  expect(pageErrors).toEqual([]);
});

test("live voice uses WebRTC DataChannel when feature is enabled", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/api/app/meta", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { features?: Record<string, unknown> };
    body.features = { ...(body.features ?? {}), webrtcVoice: true };
    await route.fulfill({ response, json: body });
  });
  let wsCreated = false;
  let offerStatus = 0;
  page.on("websocket", (ws) => {
    if (ws.url().includes("/api/app/voice/live")) wsCreated = true;
  });
  page.on("response", (response) => {
    if (response.url().includes("/api/app/voice-live/webrtc/offer")) offerStatus = response.status();
  });
  await loginDev(page);
  await page.locator('[data-action="toggle-live"]').click();
  await expect.poll(() => offerStatus, { timeout: 10_000 }).toBe(200);
  await expect(page.locator(".recording-strip.live")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".live-meter-fill")).toBeVisible();
  await expect(page.locator('[data-action="toggle-live-echo-mode"]')).toBeVisible();
  expect(wsCreated).toBe(false);
  await page.locator('[data-action="toggle-live"]').click();
  await expect(page.locator(".recording-strip.live")).toBeHidden({ timeout: 5_000 });
  expect(pageErrors).toEqual([]);
});

test("thematic rooms support root posts and thread replies in the PWA", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await openRooms(page);
  await expect(page.locator(".rooms-page")).toBeVisible();
  if ((await page.locator(".room-card", { hasText: "Бариста" }).count()) === 0) {
    await page.locator('[data-action="open-create-room"]').click();
    await page.locator("#room-title").fill("Бариста");
    await page.locator('[data-action="create-room"]').click();
    await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });
  } else {
    await page.locator(".room-card", { hasText: "Бариста" }).click();
  }
  await expect(page.locator(".room-title-line")).toContainText("Бариста");

  await page.locator("#composer-input").fill("Кто пробовал новый эспрессо-профиль?");
  await page.locator("#send-btn").click();
  const root = page.locator(".msg.user", { hasText: "Кто пробовал новый эспрессо-профиль?" });
  await expect(root).toBeVisible({ timeout: 5_000 });

  await root.locator('[data-action="open-thread"]').click();
  await expect(page.locator(".room-thread-panel")).toBeVisible();
  await page.locator("#composer-input").fill("Я пробовал, получилось вкусно");
  await page.locator("#send-btn").click();
  await expect(page.locator(".room-thread-panel")).toContainText("Я пробовал, получилось вкусно", { timeout: 5_000 });
  await expect(root.locator('[data-action="open-thread"]')).toHaveAttribute("title", "Ветка", { timeout: 5_000 });
  await expect(root.locator('[data-action="open-thread"]')).toContainText("1");

  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });
  await openRooms(page);
  await page.locator(".room-card", { hasText: "Бариста" }).click();
  const persistedRoot = page.locator(".msg.user", { hasText: "Кто пробовал новый эспрессо-профиль?" });
  await expect(persistedRoot).toBeVisible({ timeout: 5_000 });
  await persistedRoot.locator('[data-action="open-thread"]').click();
  await expect(page.locator(".room-thread-panel")).toContainText("Я пробовал, получилось вкусно", { timeout: 5_000 });
  expect(pageErrors).toEqual([]);
});

test("room AI replies do not leak into personal chat after closing the room", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await openRooms(page);
  const stamp = Date.now();
  const title = `E2E Leak ${stamp}`;
  await page.locator('[data-action="open-create-room"]').click();
  await page.locator("#room-title").fill(title);
  await page.locator('[data-action="create-room"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });
  const question = `Гриша, проверка комнаты ${stamp}`;
  await page.locator("#composer-input").fill(question);
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.user", { hasText: question })).toBeVisible({ timeout: 5_000 });
  // 4dbf713: an answer to a root room prompt stays in the root timeline.
  await expect(page.locator(".msg.assistant", { hasText: "Mock-ответ" })).toBeVisible({ timeout: 10_000 });
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".rooms-page")).toBeVisible();
  await page.locator('.bottomnav [data-action="nav"][data-screen="chat"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator(".msg.user", { hasText: question })).toHaveCount(0);
  await openRooms(page);
  await page.locator(".room-card", { hasText: title }).click();
  await expect(page.locator(".msg.user", { hasText: question })).toBeVisible({ timeout: 5_000 });
  expect(pageErrors).toEqual([]);
});


test("room AI mode cycles with updated state and toast", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await openRooms(page);
  const title = `E2E AI Mode ${Date.now()}`;
  await page.locator('[data-action="open-create-room"]').click();
  await page.locator("#room-title").fill(title);
  await page.locator('[data-action="create-room"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });
  const trigger = page.locator('[data-action="cycle-chat-ai-mode"]');
  await trigger.click();
  await expect(page.locator(".toast")).toContainText("Гриша отвечает на всё");
  await expect(page.locator(".thread-subtitle")).toContainText("Гриша: всегда");
  await trigger.click();
  await expect(page.locator(".toast")).toContainText("Гриша выключен");
  await expect(page.locator(".thread-subtitle")).toContainText("Гриша: выкл");
  await trigger.click();
  await expect(page.locator(".toast")).toContainText("Гриша отвечает по имени");
  await expect(page.locator(".thread-subtitle")).toContainText("Гриша: по имени");
  expect(pageErrors).toEqual([]);
});


test("room creator can teach Grisha room rules and examples", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await openRooms(page);
  const title = `E2E Rules ${Date.now()}`;
  await page.locator('[data-action="open-create-room"]').click();
  await page.locator("#room-title").fill(title);
  await page.locator('[data-action="create-room"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });

  await page.locator('[data-action="room-agent"]').click();
  await expect(page.locator(".room-agent-card")).toBeVisible();
  await page.locator("#room-agent-instructions").fill("Проверяй все фото чеков: дату, сумму и магазин. Отвечай кратким отчётом.");
  await page.locator('[data-action="room-agent-add-example"]').click();
  await page.locator('[data-input="room-agent-example-when"]').fill("Пришло фото чека");
  await page.locator('[data-input="room-agent-example-answer"]').fill("Напиши дату, сумму, магазин и краткий вывод.");
  await page.locator('[data-action="save-room-agent"]').click();
  await expect(page.locator(".toast")).toContainText("Правила Гриши сохранены");
  await expect(page.locator(".room-agent-card")).toHaveCount(0);

  await page.locator('[data-action="room-agent"]').click();
  await expect(page.locator(".room-agent-card")).toBeVisible();
  await expect(page.locator("#room-agent-instructions")).toHaveValue("Проверяй все фото чеков: дату, сумму и магазин. Отвечай кратким отчётом.");
  await expect(page.locator('[data-input="room-agent-example-when"]')).toHaveValue("Пришло фото чека");
  await expect(page.locator('[data-input="room-agent-example-answer"]')).toHaveValue("Напиши дату, сумму, магазин и краткий вывод.");
  await page.keyboard.press("Escape");
  await expect(page.locator(".room-agent-card")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});


test("rooms tab shows only the list and plus, with create sheet and outside-click popovers", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await openRooms(page);

  await expect(page.locator('[data-action="create-room-templates"]')).toHaveCount(0);
  await expect(page.locator("#room-title")).toHaveCount(0);
  await expect(page.locator("#space-name")).toHaveCount(0);
  const plus = page.locator('[data-action="open-create-room"]');
  await expect(plus).toBeVisible();

  await plus.click();
  await expect(page.locator(".modal-card")).toBeVisible();
  await expect(page.locator(".modal-tabs")).toBeVisible();
  await page.locator("[data-backdrop]").click({ position: { x: 5, y: 5 } });
  await expect(page.locator(".modal-card")).toHaveCount(0);

  await plus.click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".modal-card")).toHaveCount(0);

  const title = `E2E UI ${Date.now()}`;
  await plus.click();
  await page.locator("#room-title").fill(title);
  await page.locator('[data-action="create-room"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });
  await expect(page.locator(".room-title-line")).toContainText(title);

  const appbar = page.locator(".thread-appbar");
  await expect(appbar.locator('[data-action="nav"][data-screen="rooms"]')).toHaveCount(0);
  await expect(appbar.locator('[data-action="new-chat"]')).toHaveCount(0);
  await expect(appbar.locator('[data-action="room-members"]')).toBeVisible();
  await expect(appbar.locator('[data-action="room-invite"]')).toBeVisible();
  await expect(appbar.locator('[data-action="room-telegram"]')).toBeVisible();
  await expect(appbar.locator('[data-action="cycle-chat-ai-mode"]')).toBeVisible();
  await expect(appbar.locator('[data-action="cycle-chat-ai-mode"] svg')).toBeVisible();

  await appbar.locator('[data-action="room-members"]').click();
  await expect(page.locator('[data-popover="room-panel"] .card')).toBeVisible();
  await expect(appbar.locator('[data-action="room-members"]')).toHaveAttribute("aria-expanded", "true");
  await page.locator(".thread-scroll").click({ position: { x: 20, y: 20 } });
  await expect(page.locator('[data-popover="room-panel"] .card')).toHaveCount(0);
  await expect(appbar.locator('[data-action="room-members"]')).toHaveAttribute("aria-expanded", "false");

  await appbar.locator('[data-action="room-invite"]').click();
  await expect(page.locator('[data-popover="room-panel"] .card')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-popover="room-panel"] .card')).toHaveCount(0);

  await appbar.locator('[data-action="chat-menu"]').click();
  await expect(page.locator('[data-popover="chat-menu"]')).toBeVisible();
  await expect(page.locator('.chat-menu [data-action="new-chat"]')).toBeVisible();
  await appbar.locator('[data-action="chat-menu"]').click();
  await expect(page.locator('[data-popover="chat-menu"]')).toHaveCount(0);

  await appbar.locator('[data-action="chat-menu"]').click();
  await page.locator(".thread-title-wrap").click();
  await expect(page.locator('[data-popover="chat-menu"]')).toHaveCount(0);

  await appbar.locator('[data-action="chat-menu"]').click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-popover="chat-menu"]')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("room archive event disables the PWA composer without reload", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  const roomId = await page.evaluate(async () => {
    const spaces = await (await fetch("/api/app/spaces", { credentials: "include" })).json() as { spaces: Array<{ id: string }> };
    const spaceId = spaces.spaces[0]?.id;
    if (!spaceId) throw new Error("no default space");
    const response = await fetch(`/api/app/spaces/${spaceId}/rooms`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "E2E Архив", visibility: "members" }),
    });
    const data = await response.json() as { room: { id: string } };
    return data.room.id;
  });
  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await openRooms(page);
  await page.locator(".room-card", { hasText: "E2E Архив" }).click();
  await expect(page.locator(".room-title-line")).toContainText("E2E Архив");
  await expect(page.locator("#composer-input")).toBeVisible();
  await page.evaluate(async (id) => {
    await fetch(`/api/app/rooms/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include" });
  }, roomId);
  await expect(page.getByText("Комната архивирована", { exact: false })).toBeVisible({ timeout: 5_000 });
  await expect(page.locator("#composer-input")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("room SSE keeps loaded history while adding new messages", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  const roomId = await page.evaluate(async () => {
    const spaces = await (await fetch("/api/app/spaces", { credentials: "include" })).json() as { spaces: Array<{ id: string }> };
    const spaceId = spaces.spaces[0]?.id;
    if (!spaceId) throw new Error("no default space");
    const response = await fetch(`/api/app/spaces/${spaceId}/rooms`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "E2E История", visibility: "members" }),
    });
    const data = await response.json() as { room: { id: string } };
    return data.room.id;
  });
  const synthetic = (index: number) => ({
    id: `history-${index}`,
    conversationId: roomId,
    role: "user",
    authorType: "user",
    content: index === 1 ? "ХронСтарт" : `Хрон${index}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  });
  // Return the real conversation-event cursor so the server-side SSE afterSeq
  // filter matches the live event emitted by POST /messages.
  const initialSeq = await page.evaluate(async (id) => {
    const res = await fetch(`/api/app/rooms/${encodeURIComponent(id)}/messages?rootOnly=1&limit=1`, { credentials: "include" });
    const body = (await res.json()) as { lastEventSeq?: number };
    return body.lastEventSeq ?? 0;
  }, roomId);
  let realMessage: Record<string, unknown> | null = null;
  await page.route(`**/api/app/rooms/${roomId}/messages*`, async (route) => {
    const request = route.request();
    if (request.method() !== "GET") {
      await route.continue();
      return;
    }
    const url = new URL(request.url());
    const before = url.searchParams.get("before");
    if (before) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, messages: [synthetic(1)], hasMore: false, lastEventSeq: initialSeq }),
      });
      return;
    }
    const latest = Array.from({ length: 100 }, (_, i) => synthetic(i + 2));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, messages: realMessage ? [...latest, realMessage] : latest, hasMore: true, lastEventSeq: initialSeq }),
    });
  });
  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await openRooms(page);
  await page.locator(".room-card", { hasText: "E2E История" }).click();
  await expect(page.locator(".msg.user", { hasText: "Хрон101" })).toBeVisible({ timeout: 5_000 });
  await page.locator('[data-action="load-older-room"]').click();
  await expect(page.locator(".msg.user", { hasText: "ХронСтарт" })).toBeVisible({ timeout: 5_000 });
  const posted = await page.evaluate(async (id) => {
    const response = await fetch(`/api/app/rooms/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "ХронНовое" }),
    });
    return await response.json() as { message: { id: string; content: string; createdAt: string } };
  }, roomId);
  realMessage = {
    id: posted.message.id,
    conversationId: roomId,
    role: "user",
    authorType: "user",
    content: posted.message.content,
    createdAt: posted.message.createdAt,
  };
  await expect(page.locator(".msg.user", { hasText: "ХронНовое" })).toBeVisible({ timeout: 5_000 });
  await expect(page.locator(".msg.user", { hasText: "ХронСтарт" })).toBeVisible();
  await page.evaluate(async (id) => {
    await fetch(`/api/app/rooms/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include" });
  }, roomId);
  expect(pageErrors).toEqual([]);
});

test("finance screen records expense in the canonical ledger", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  const financeLoaded = page.waitForResponse((response) => response.url().includes("/api/app/finance/summary") && response.status() === 200);
  await page.locator('[data-action="go-screen"][data-screen="finance"]').click();
  await financeLoaded;
  await expect(page.locator(".content")).toContainText("Финансы", { timeout: 5000 });
  await expect(page.locator(".content")).toContainText("Расходов пока нет.", { timeout: 5000 });
  await page.locator("#fin-vendor").fill("Кофейня E2E");
  await page.locator("#fin-amount").fill("450");
  await page.locator("#fin-currency").fill("RUB");
  await page.locator("#fin-category").fill("food");
  await page.locator('[data-action="finance-add-expense"]').click();
  await expect(page.locator(".toast")).toContainText("Расход записан", { timeout: 5000 });
  await expect(page.locator(".content")).toContainText("Кофейня E2E", { timeout: 5000 });
  const summary = await page.evaluate(async () => {
    const response = await fetch("/api/app/finance/summary", { credentials: "include" });
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || !("byCurrency" in data) || !Array.isArray(data.byCurrency)) return null;
    for (const row of data.byCurrency) {
      if (row && typeof row === "object" && "currency" in row && row.currency === "RUB" && "total" in row && typeof row.total === "number") return row.total;
    }
    return null;
  });
  expect(summary).toBe(450);
  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(hasHorizontalOverflow).toBe(false);
  expect(pageErrors).toEqual([]);
});
