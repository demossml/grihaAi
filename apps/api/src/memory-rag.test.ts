import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { HashingEmbeddingProvider } from "@griha/embeddings";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 13);
let home = "";
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";

interface MemoryBody {
  item: { id: string; text: string };
  indexed?: boolean;
}

function isMemoryBody(value: unknown): value is MemoryBody {
  return (
    value !== null &&
    typeof value === "object" &&
    "item" in value &&
    typeof value.item === "object" &&
    value.item !== null &&
    "id" in value.item &&
    typeof value.item.id === "string" &&
    "text" in value.item &&
    typeof value.item.text === "string"
  );
}

interface MemoryListBody {
  ok: boolean;
  retrieval: string;
  items: Array<{ id: string; text: string }>;
}

function isMemoryListBody(value: unknown): value is MemoryListBody {
  return (
    value !== null &&
    typeof value === "object" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    "items" in value &&
    Array.isArray(value.items)
  );
}

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      Cookie: cookie,
      ...(init.headers ?? {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-memory-rag-"));
  process.env.GRISH_AI_HOME = home;
  process.env.GRIHA_EMBEDDINGS_DIM = "384";
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: {
      enabled: true,
      devMode: true,
      ownerTelegramId: OWNER,
      masterKey: MASTER,
    },
    embeddings: new HashingEmbeddingProvider(384),
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  cookie = cookieFrom(login);
});

after(() => {
  runtime.store.close();
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.GRIHA_EMBEDDINGS_DIM;
});

describe("memory RAG API", () => {
  it("embeds new memories and uses hybrid semantic search", async () => {
    for (const text of ["Пользователь любит кофе по утрам", "Квантовая механика и интегралы"]) {
      const created = await authed("/api/app/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, kind: "fact" }),
      });
      assert.equal(created.status, 200);
      const body: unknown = await created.json();
      assert.ok(isMemoryBody(body));
      assert.equal(body.indexed, true);
    }
    const search = await authed(`/api/app/memory?query=${encodeURIComponent("кофе")}`);
    assert.equal(search.status, 200);
    const body: unknown = await search.json();
    assert.ok(isMemoryListBody(body));
    assert.equal(body.retrieval, "hybrid");
    assert.ok(body.items.length > 0);
    assert.match(body.items[0]?.text ?? "", /кофе/);
  });

  it("returns jump-to-source provenance for a memory with a source message", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    const conv = runtime.store.createConversation({
      tenantId: owner.tenantId,
      userId: owner.id,
      channel: "pwa",
      title: "Source thread",
    });
    const message = runtime.store.appendMessage({
      conversationId: conv.id,
      role: "user",
      content: "Запомни, что я люблю кофе по утрам",
    });
    const item = runtime.store.addMemory({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "preference",
      text: "Пользователь любит кофе по утрам",
      sourceChannel: "pwa",
      sourceConversationId: conv.id,
      sourceMessageId: message.id,
    });
    const source = await authed(`/api/app/memory/${encodeURIComponent(item.id)}/source`);
    assert.equal(source.status, 200);
    const body = (await source.json()) as {
      ok: boolean;
      source: { conversationId: string; messageId?: string; excerpt?: string } | null;
    };
    assert.equal(body.ok, true);
    assert.equal(body.source?.conversationId, conv.id);
    assert.equal(body.source?.messageId, message.id);
    assert.match(body.source?.excerpt ?? "", /люблю кофе/);
  });

  it("rejects secrets on create and patch, and supports reindex", async () => {
    const secret = await authed("/api/app/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "мой пароль 12345" }),
    });
    assert.equal(secret.status, 400);
    const opaque = await authed("/api/app/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "scx_HZ8abcdefgh12345678" }),
    });
    assert.equal(opaque.status, 400);
    const list: unknown = await (await authed("/api/app/memory")).json();
    assert.ok(isMemoryListBody(list));
    const first = list.items[0];
    assert.ok(first);
    const patch = await authed(`/api/app/memory/${encodeURIComponent(first.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "мой пароль 12345" }),
    });
    assert.equal(patch.status, 400);
    const reindex = await authed("/api/app/memory/reindex", { method: "POST", body: "{}" });
    assert.equal(reindex.status, 200);
  });
});
