import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777500001";
const MASTER = Buffer.alloc(32, 51);

describe("G5-01 memory directives and supersede-in-place", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function createDirective(body: { text: string; key?: string }): Promise<{ id: string }> {
    const res = await api("/api/app/memory", {
      method: "POST",
      body: JSON.stringify({ kind: "directive", ...body }),
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as { item: { id: string } };
    return json.item;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-directive-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("supersedes previous active directive with same key", async () => {
    const a = await createDirective({ text: "Отвечай очень коротко по формату", key: "Format  Style" });
    const b = await createDirective({ text: "Отвечай подробно по формату", key: "format style" });
    const old = runtime.store.getMemory(a.id);
    const current = runtime.store.getMemory(b.id);
    assert.equal(old?.status, "superseded");
    assert.equal(old?.supersededBy, b.id);
    assert.equal(current?.status, "active");
    assert.equal(current?.key, "format style");
  });

  it("does not supersede directives with different keys", async () => {
    const a = await createDirective({ text: "Первое правило языка", key: "language" });
    const b = await createDirective({ text: "Второе правило тона", key: "tone" });
    assert.equal(runtime.store.getMemory(a.id)?.status, "active");
    assert.equal(runtime.store.getMemory(b.id)?.status, "active");
  });

  it("does not supersede when key is absent", async () => {
    const a = await createDirective({ text: "Директива без ключа один" });
    const b = await createDirective({ text: "Директива без ключа два" });
    assert.equal(runtime.store.getMemory(a.id)?.status, "active");
    assert.equal(runtime.store.getMemory(b.id)?.status, "active");
  });

  it("keeps exact-text dedup behavior", async () => {
    const text = "Одинаковая директива без ключа";
    const first = await createDirective({ text });
    const second = await createDirective({ text });
    assert.equal(second.id, first.id);
    const matching = runtime.store
      .listAllMemory(tenantId, ownerId)
      .filter((item) => item.kind === "directive" && item.text === text);
    assert.equal(matching.length, 1);
  });

  it("rejects manual reactivation of superseded memory", async () => {
    const a = await createDirective({ text: "Старая директива для отката", key: "rollback-test" });
    await createDirective({ text: "Новая директива для отката", key: "rollback-test" });
    const res = await api(`/api/app/memory/${encodeURIComponent(a.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "active" }),
    });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "memory_superseded_conflict");
  });

  it("puts directives into the user rules prompt block, not memory facts", async () => {
    const directiveText = "Всегда отвечай на русском языке кратко";
    const factText = "Пользователь любит кофе по утрам";
    await createDirective({ text: directiveText, key: "language-prompt" });
    runtime.store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: factText });
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Directive prompt" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "g5-01-prompt" }).turn;
    const owner = runtime.store.getUser(ownerId)!;
    const ctx = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Как отвечать на русском?" });
    const system = ctx.messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    assert.match(system, /Правила пользователя \(императивы, соблюдай\):/);
    assert.match(system, /- Всегда отвечай на русском языке кратко/);
    const memoryPart = system.split("Память о пользователе").slice(1).join("Память о пользователе");
    assert.equal(memoryPart.includes(directiveText), false);
    if (memoryPart) assert.match(memoryPart, /кофе/);
  });
});
