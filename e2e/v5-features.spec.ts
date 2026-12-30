import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

async function loginDev(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator('[data-action="dev-login"]').click();
  await expect(page.locator(".thread-mode")).toBeVisible();
}

async function api<T = Record<string, unknown>>(page: Page, pathname: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ pathname, init }) => {
    const response = await fetch(pathname, {
      method: init.method ?? "GET",
      credentials: "include",
      ...(init.body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : {}),
    });
    const text = await response.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
    return { status: response.status, body: body as Record<string, unknown> };
  }, { pathname, init }) as Promise<{ status: number; body: T }>;
}

function fixtureDbPath(): string {
  const base = os.tmpdir();
  const candidates = fs.readdirSync(base)
    .filter((name) => name.startsWith("griha-e2e-") && fs.statSync(path.join(base, name)).isDirectory())
    .map((name) => {
      const dir = path.join(base, name);
      return { file: path.join(dir, ".grish-ai", "secretary.sqlite"), mtime: fs.statSync(dir).mtimeMs };
    })
    .filter((item) => fs.existsSync(item.file))
    .sort((a, b) => b.mtime - a.mtime);
  if (!candidates.length) throw new Error("fixture database not found");
  return candidates[0]!.file;
}

async function ensureConversation(page: Page): Promise<string> {
  const existing = await page.locator("#conv-select").inputValue().catch(() => "");
  if (existing) return existing;
  const created = await api<{ conversation: { id: string } }>(page, "/api/app/chat", { method: "POST", body: { title: `E2E Chat ${Date.now()}` } });
  expect(created.status).toBe(200);
  await page.reload();
  await expect(page.locator(".thread-mode")).toBeVisible();
  await expect(page.locator("#conv-select")).not.toHaveValue("");
  return created.body.conversation.id;
}

test("memory: directives supersede, restore revision and promote unverified", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  const suffix = Date.now().toString(36);
  const key = `e2e-format-${suffix}`;
  const first = await api<{ item: { id: string } }>(page, "/api/app/memory", { method: "POST", body: { kind: "directive", text: "Отвечай кратко e2e", key } });
  expect(first.status).toBe(200);
  const second = await api<{ item: { id: string } }>(page, "/api/app/memory", { method: "POST", body: { kind: "directive", text: "Отвечай подробно e2e", key } });
  expect(second.status).toBe(200);
  const checkDb = new Database(fixtureDbPath());
  try {
    const oldRow = checkDb.prepare(`SELECT status, superseded_by FROM memory_items WHERE id = ?`).get(first.body.item.id) as { status?: string; superseded_by?: string } | undefined;
    expect(oldRow?.status).toBe("superseded");
    expect(oldRow?.superseded_by).toBe(second.body.item.id);
  } finally {
    checkDb.close();
  }

  const factText = `Факт для восстановления ${suffix}`;
  const createdFact = await api<{ item: { id: string } }>(page, "/api/app/memory", { method: "POST", body: { kind: "fact", text: factText } });
  expect(createdFact.status).toBe(200);
  const factId = createdFact.body.item.id;
  const updated = await api(page, `/api/app/memory/${encodeURIComponent(factId)}`, { method: "PATCH", body: { text: `Изменённый факт ${suffix}` } });
  expect(updated.status).toBe(200);
  const revisions = await api<{ revisions: Array<{ version: number }> }>(page, `/api/app/memory/${encodeURIComponent(factId)}/revisions`);
  expect(revisions.body.revisions.length).toBeGreaterThanOrEqual(1);
  const restored = await api(page, `/api/app/memory/${encodeURIComponent(factId)}/revisions/1/restore`, { method: "POST", body: "{}" });
  expect(restored.status).toBe(200);
  const memoryAfter = await api<{ items: Array<{ id: string; text: string }> }>(page, "/api/app/memory");
  expect(memoryAfter.body.items.find((item) => item.id === factId)?.text).toBe(factText);

  const me = await api<{ user: { id: string; tenantId: string } }>(page, "/api/app/me");
  const unverifiedText = `Непроверенный факт e2e ${suffix}`;
  const db = new Database(fixtureDbPath());
  try {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO memory_items (id, tenant_id, user_id, kind, text, status, confidence, importance, trust, trust_reason, created_at, updated_at) VALUES (?, ?, ?, 'fact', ?, 'candidate', 0.7, 0.5, 'unverified', 'auto_capture_group', ?, ?)`)
      .run(`mem_e2e_${suffix}`, me.body.user.tenantId, me.body.user.id, unverifiedText, now, now);
  } finally {
    db.close();
  }
  await page.locator('[data-action="chat-back"]').click();
  await expect(page.locator(".bottomnav")).toBeVisible();
  await page.locator('.bottomnav [data-action="nav"][data-screen="memory"]').click();
  await expect(page.locator(".content")).toContainText("Записи");
  const row = page.locator(".provider-item", { hasText: unverifiedText });
  await expect(row.locator('[data-trust="unverified"]')).toBeVisible();
  await expect(row.locator('[data-action="memory-promote"]')).toBeVisible();
  const promoteResponse = page.waitForResponse((response) => response.url().includes("/memory/") && response.url().includes("/promote") && response.status() === 200);
  await row.locator('[data-action="memory-promote"]').click();
  await promoteResponse;
  await expect.poll(async () => {
    const check = await api<{ items: Array<{ text: string; trust?: string }> }>(page, "/api/app/memory");
    return check.body.items.find((item) => item.text === unverifiedText)?.trust;
  }).toBe("verified");
  expect(pageErrors).toEqual([]);
});

test("automation: deep link prefill, quiet run and delivery to conversation", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.goto("/app/?deep=1#automation/new?name=E2E%20DeepLink&cron=0%209%20*%20*%20*&prompt=%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82%20deep&tz=Europe%2FMoscow&notify=on_condition");
  await expect(page.locator("#ctrl-auto-name")).toHaveValue("E2E DeepLink");
  await expect(page.locator("#ctrl-auto-prompt")).toHaveValue("Привет deep");
  await page.goto("/app/");
  await expect(page.locator(".thread-mode")).toBeVisible();

  const conv = await api<{ conversation: { id: string } }>(page, "/api/app/chat", { method: "POST", body: { title: `E2E Delivery ${Date.now()}` } });
  expect(conv.status).toBe(200);
  const targetId = conv.body.conversation.id;
  const suffix = Date.now().toString(36);
  const quietAutomation = await api<{ automation: { id: string } }>(page, "/api/app/automations", {
    method: "POST",
    body: {
      name: `E2E Quiet ${suffix}`,
      triggerType: "manual",
      recipe: { prompt: "Ответь [[NO_NOTIFY]] тихо", conversationId: targetId, delivery: { to: [{ type: "conversation", id: targetId }], notify: "on_condition", condition: "Есть важное" } },
    },
  });
  expect(quietAutomation.status).toBe(201);
  const quietId = quietAutomation.body.automation.id;
  const triggerQuiet = await api(page, `/api/app/automations/${encodeURIComponent(quietId)}/trigger`, { method: "POST", body: "{}" });
  expect(triggerQuiet.status).toBe(202);
  await expect.poll(async () => {
    const runs = await api<{ runs: Array<{ status: string; quiet?: boolean; notified?: boolean }> }>(page, `/api/app/automations/${encodeURIComponent(quietId)}/runs`);
    const run = runs.body.runs[0];
    return run ? `${run.status}:${run.quiet === true}:${run.notified === true}` : "none";
  }, { timeout: 20_000 }).toBe("completed:true:false");

  const loudAutomation = await api<{ automation: { id: string } }>(page, "/api/app/automations", {
    method: "POST",
    body: {
      name: `E2E Deliver ${suffix}`,
      triggerType: "manual",
      recipe: { prompt: "Отправь отчёт", conversationId: targetId, delivery: { to: [{ type: "conversation", id: targetId }], notify: "always" } },
    },
  });
  expect(loudAutomation.status).toBe(201);
  const loudId = loudAutomation.body.automation.id;
  const triggerLoud = await api(page, `/api/app/automations/${encodeURIComponent(loudId)}/trigger`, { method: "POST", body: "{}" });
  expect(triggerLoud.status).toBe(202);
  await expect.poll(async () => {
    const runs = await api<{ runs: Array<{ status: string; notified?: boolean; deliveredTo?: string[] }> }>(page, `/api/app/automations/${encodeURIComponent(loudId)}/runs`);
    const run = runs.body.runs[0];
    return run ? `${run.status}:${run.notified === true}:${(run.deliveredTo ?? []).includes(targetId)}` : "none";
  }, { timeout: 20_000 }).toBe("completed:true:true");
  expect(pageErrors).toEqual([]);
});

test("permission modes: selector saves read-only and survives reload", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await ensureConversation(page);
  const select = page.locator("#permission-mode-select");
  await expect(select).toBeVisible();
  const saved = page.waitForResponse((response) => response.url().includes("/settings") && response.request().method() === "PATCH" && response.status() === 200);
  await select.selectOption("read-only");
  await saved;
  await page.reload();
  await expect(page.locator("#permission-mode-select")).toHaveValue("read-only");
  const convId = await page.locator("#conv-select").inputValue();
  const settings = await api<{ permissionMode: string }>(page, `/api/app/chat/${encodeURIComponent(convId)}/settings`);
  expect(settings.body.permissionMode).toBe("read-only");
  expect(pageErrors).toEqual([]);
});

test("temporary chat blocks memory and fork creates a branch", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await ensureConversation(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('[data-action="new-temporary-chat"]').click();
  await expect(page.locator(".chip.warn", { hasText: "Временный" })).toBeVisible();
  const convId = await page.locator("#conv-select").inputValue();
  const blocked = await api(page, "/api/app/memory", { method: "POST", body: { kind: "fact", text: "Не должно сохраниться", conversationId: convId } });
  expect(blocked.status).toBe(400);
  expect((blocked.body as { error?: string }).error).toBe("ephemeral_conversation_forbidden");

  await page.locator("#composer-input").fill("Ветка e2e");
  await page.locator("#send-btn").click();
  const bubble = page.locator(".msg.assistant", { hasText: "Ветка e2e" }).last();
  await expect(bubble).toContainText("Mock-ответ", { timeout: 15_000 });
  await page.locator('.msg.user [data-action="fork-message"]').last().click();
  await expect.poll(async () => {
    const currentId = await page.locator("#conv-select").inputValue();
    return currentId;
  }).not.toBe(convId);
  const forkId = await page.locator("#conv-select").inputValue();
  const forkData = await api<{ conversation: { title?: string; ephemeral?: boolean; forkedFrom?: string } }>(page, `/api/app/chat/${encodeURIComponent(forkId)}/settings`);
  expect(forkData.body.conversation.title).toContain("(ветка)");
  expect(forkData.body.conversation.ephemeral).not.toBe(true);
  expect(forkData.body.conversation.forkedFrom).toBe(convId);
  const messages = await api<{ messages: Array<{ content: string }> }>(page, `/api/app/chat/${encodeURIComponent(forkId)}/messages?limit=100`);
  expect(messages.body.messages.some((message) => message.content.includes("Ветка e2e"))).toBe(true);
  expect(pageErrors).toEqual([]);
});

test("progress card attaches to assistant message and renders ARIA progressbar", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  await page.locator('[data-action="chat-menu"]').click();
  await page.locator('[data-action="new-chat"]').click();
  const marker = `Прогресс карточка ${Date.now()}`;
  await page.locator("#composer-input").fill(marker);
  await page.locator("#send-btn").click();
  const bubble = page.locator(".msg.assistant", { hasText: marker }).last();
  await expect(bubble).toContainText("Mock-ответ", { timeout: 15_000 });

  const db = new Database(fixtureDbPath());
  let conversationId = "";
  let turnId = "";
  let tenantId = "";
  try {
    const row = db.prepare(`SELECT c.tenant_id AS tenant_id, m.conversation_id AS conversation_id, m.turn_id AS turn_id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.role = 'assistant' AND m.content LIKE ? ORDER BY m.created_at DESC LIMIT 1`).get(`%${marker}%`) as { tenant_id: string; conversation_id: string; turn_id: string } | undefined;
    if (!row) throw new Error("assistant message not found in fixture DB");
    tenantId = row.tenant_id;
    conversationId = row.conversation_id;
    turnId = row.turn_id;
    db.prepare(`INSERT INTO progress_cards (id, tenant_id, conversation_id, turn_id, plan_json, markdown, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(`pc_e2e_${Date.now()}`, tenantId, conversationId, turnId, JSON.stringify([{ step: "Шаг один", status: "completed" }, { step: "Шаг два", status: "pending" }]), "Прогресс e2e", new Date().toISOString(), "e2e");
  } finally {
    db.close();
  }
  const cards = await api<{ cards: Array<{ turnId: string }> }>(page, `/api/app/progress/cards?conversationId=${encodeURIComponent(conversationId)}`);
  expect(cards.body.cards.some((card) => card.turnId === turnId)).toBe(true);
  await page.reload();
  await page.locator("#conv-select").selectOption(conversationId);
  const card = page.locator(".progress-card").first();
  await expect(card).toBeVisible();
  await expect(card.locator('[role="progressbar"]')).toHaveAttribute("aria-valuenow", "1");
  await expect(card).toContainText("Шаг один");
  await expect(card).toContainText("Прогресс e2e");
  expect(pageErrors).toEqual([]);
});

test("share snapshot serves public page, revokes and is noindex", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await loginDev(page);
  const marker = `Публичный снимок ${Date.now()}`;
  await page.locator("#composer-input").fill(marker);
  await page.locator("#send-btn").click();
  await expect(page.locator(".msg.assistant", { hasText: marker }).last()).toContainText("Mock-ответ", { timeout: 15_000 });
  const conversations = await api<{ conversations: Array<{ id: string; title?: string }> }>(page, "/api/app/chat");
  const currentId = await page.locator("#conv-select").inputValue();
  expect(conversations.body.conversations.some((conversation) => conversation.id === currentId)).toBe(true);
  const created = await api<{ share: { id: string; url: string } }>(page, `/api/app/chat/${encodeURIComponent(currentId)}/shares`, { method: "POST", body: {} });
  expect(created.status).toBe(201);
  const publicUrl = `http://127.0.0.1:8795${created.body.share.url}`;
  const publicResponse = await page.request.get(publicUrl);
  expect(publicResponse.status()).toBe(200);
  const html = await publicResponse.text();
  expect(html).toContain(marker);
  expect(html).toContain('name="robots" content="noindex"');
  expect(publicResponse.headers()["cache-control"] ?? "").toContain("no-store");
  const revoke = await api(page, `/api/app/chat/${encodeURIComponent(currentId)}/shares/${encodeURIComponent(created.body.share.id)}`, { method: "DELETE" });
  expect(revoke.status).toBe(200);
  const afterRevoke = await page.request.get(publicUrl);
  expect(afterRevoke.status()).toBe(404);
  expect(pageErrors).toEqual([]);
});
