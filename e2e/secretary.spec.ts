import { expect, test, type Page } from "@playwright/test";

interface UsageSnapshot {
  ok: boolean;
  calls: number;
  totalTokens: number;
  toolSchemaTokens: number;
}

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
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

test("economy chat: mode, streaming response, usage and daily budget", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await loginDev(page);
  await expect(page.locator('[data-action="cycle-dialogue-mode"]')).toHaveText("Авто");
  await page.locator('[data-action="cycle-dialogue-mode"]').click();
  await expect(page.locator('[data-action="cycle-dialogue-mode"]')).toHaveText("Диалог");

  await page.locator("#composer-input").fill("Привет, экономный Гриша");
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant")).toContainText("Mock-ответ", { timeout: 15_000 });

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
  await expect(page.locator(".msg.assistant")).toContainText("Mock-ответ", { timeout: 10_000 });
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
  await page.locator('[data-action="nav"][data-screen="more"]').click();
  await page.locator('[data-action="go-screen"][data-screen="digest"]').click();
  await expect(page.locator(".content")).toContainText("Сводка дня", { timeout: 5000 });
  await page.locator('[data-action="nav"][data-screen="chat"]').click();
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
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"session.ready"')), { timeout: 8_000 }).toBe(true);
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"audio.normalized"')), { timeout: 8_000 }).toBe(true);
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"transcript.final"')), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"assistant.completed"')), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => frames.some((frame) => frame.includes('"type":"tts.chunk"')), { timeout: 15_000 }).toBe(true);
  await page.locator('[data-action="toggle-live"]').click();
  await expect(page.locator(".recording-strip.live")).toBeHidden({ timeout: 5_000 });
  expect(pageErrors).toEqual([]);
});

test("thematic rooms support root posts and thread replies in the PWA", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('.thread-appbar [data-action="nav"][data-screen="rooms"]').click();
  await expect(page.locator(".rooms-page")).toBeVisible();
  if ((await page.locator(".room-card").count()) === 0) {
    await page.locator('[data-action="create-room-templates"]').click();
  }
  await expect(page.locator(".room-card")).toHaveCount(5);
  await page.locator(".room-card", { hasText: "Бариста" }).click();
  await expect(page.locator(".thread-mode")).toBeVisible();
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
  await expect(root.locator('[data-action="open-thread"]')).toContainText("Ветка · 1", { timeout: 5_000 });

  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible({ timeout: 5_000 });
  await page.locator('.thread-appbar [data-action="nav"][data-screen="rooms"]').click();
  await page.locator(".room-card", { hasText: "Бариста" }).click();
  const persistedRoot = page.locator(".msg.user", { hasText: "Кто пробовал новый эспрессо-профиль?" });
  await expect(persistedRoot).toBeVisible({ timeout: 5_000 });
  await persistedRoot.locator('[data-action="open-thread"]').click();
  await expect(page.locator(".room-thread-panel")).toContainText("Я пробовал, получилось вкусно", { timeout: 5_000 });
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
