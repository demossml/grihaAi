import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { parseFilterQuery } from "./routes/app/knowledge.js";

const OWNER = "777500040";
const MASTER = Buffer.alloc(32, 90);

describe("G5-29 knowledge source filters", () => {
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

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-knowledge-"));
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

  it("parses tag and folder filters", async () => {
    const parsed = parseFilterQuery("кофе tag:work tag:2026 folder:docs source:wiki");
    assert.equal(parsed.text, "кофе");
    assert.deepEqual(parsed.filters, { tags: ["work", "2026"], folders: ["docs"], source: "wiki" });
    await api("/api/app/knowledge", { method: "POST", body: JSON.stringify({ name: "Рецепт кофе", tags: ["work", "2026"], content: "кофе рецепт", source: "docs/coffee.md" }) });
    await api("/api/app/knowledge", { method: "POST", body: JSON.stringify({ name: "Чай", tags: ["work"], content: "кофе чай", source: "docs/tea.md" }) });
    const res = await api(`/api/app/knowledge?q=${encodeURIComponent("кофе tag:2026 folder:docs")}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; documents: Array<{ name: string }>; items: Array<{ name: string }>; filters: Record<string, unknown> };
    assert.equal(body.ok, true);
    assert.equal(body.documents.length, 1);
    assert.equal(body.documents[0]?.name, "Рецепт кофе");
    assert.deepEqual(body.items.map((item) => item.name), ["Рецепт кофе"]);
    assert.deepEqual(body.filters.tags, ["2026"]);
  });

  it("excludes by -source", async () => {
    await api("/api/app/knowledge", { method: "POST", body: JSON.stringify({ name: "Старый источник", content: "кофе старый", source: "old" }) });
    await api("/api/app/knowledge", { method: "POST", body: JSON.stringify({ name: "Новый источник", content: "кофе новый", source: "new" }) });
    const res = await api(`/api/app/knowledge?q=${encodeURIComponent("кофе -source:old")}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { documents: Array<{ name: string; source?: string }> };
    assert.equal(body.documents.some((doc) => doc.name === "Старый источник"), false);
    assert.ok(body.documents.some((doc) => doc.name === "Новый источник"));
  });

  it("returns 400 on unknown filter", async () => {
    const res = await api(`/api/app/knowledge?q=${encodeURIComponent("кофе unknown:value")}`);
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error?: string }).error, "validation_error");
    const search = await api(`/api/app/search?q=${encodeURIComponent("кофе unknown:value")}`);
    assert.equal(search.status, 400);
  });

  it("keeps plain query behavior", async () => {
    const knowledge = await api(`/api/app/knowledge?q=${encodeURIComponent("кофе")}`);
    assert.equal(knowledge.status, 200);
    const kBody = (await knowledge.json()) as { query?: string; documents: Array<{ name: string }>; filters: Record<string, unknown> };
    assert.ok(Array.isArray(kBody.documents) && kBody.documents.length > 0);
    assert.deepEqual(kBody.filters, {});
    const search = await api(`/api/app/search?q=${encodeURIComponent("кофе")}`);
    assert.equal(search.status, 200);
    const sBody = (await search.json()) as { ok: boolean; query: string; groups: Record<string, unknown[]>; filters: Record<string, unknown>; items: unknown[] };
    assert.equal(sBody.ok, true);
    assert.equal(sBody.query, "кофе");
    assert.ok(Array.isArray(sBody.groups.conversations));
    assert.deepEqual(sBody.filters, {});
    assert.ok(Array.isArray(sBody.items));
  });
});
