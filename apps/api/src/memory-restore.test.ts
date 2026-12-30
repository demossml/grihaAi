import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500003";
const MASTER = Buffer.alloc(32, 53);

describe("G5-03 memory revisions and restore API", () => {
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

  async function createMemory(text: string): Promise<string> {
    const res = await api("/api/app/memory", { method: "POST", body: JSON.stringify({ text, kind: "fact" }) });
    assert.equal(res.status, 200);
    return ((await res.json()) as { item: { id: string } }).item.id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-restore-"));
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

  it("lists revisions via API", async () => {
    const id = await createMemory("Версия один текст");
    await api(`/api/app/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ text: "Версия два текст" }) });
    const res = await api(`/api/app/memory/${encodeURIComponent(id)}/revisions`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; revisions: Array<{ version: number; text: string; kind: string; status: string; trust: string; createdAt: string }> };
    assert.equal(body.ok, true);
    assert.equal(body.revisions.length, 2);
    assert.equal(body.revisions[0]?.version, 1);
    assert.equal(body.revisions[0]?.text, "Версия один текст");
    assert.equal(body.revisions[1]?.version, 2);
    assert.equal(body.revisions[1]?.text, "Версия два текст");
    assert.equal(body.revisions[1]?.trust, "trusted");
  });

  it("restores memory to a previous version", async () => {
    const id = await createMemory("Исходная запись для отката");
    await api(`/api/app/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ text: "Изменённая запись для отката" }) });
    const res = await api(`/api/app/memory/${encodeURIComponent(id)}/revisions/1/restore`, { method: "POST" });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; item: { text: string } };
    assert.equal(body.ok, true);
    assert.equal(body.item.text, "Исходная запись для отката");
    assert.equal(runtime.store.getMemory(id)?.text, "Исходная запись для отката");
    const revisions = runtime.store.listMemoryItemRevisions(id, tenantId);
    assert.equal(revisions.length, 3);
  });

  it("returns 404 for unknown revision", async () => {
    const id = await createMemory("Запись без такой версии");
    const res = await api(`/api/app/memory/${encodeURIComponent(id)}/revisions/99/restore`, { method: "POST" });
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "memory_revision_not_found");
  });

  it("returns 404 for another tenant's memory", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-restore", telegramId: "777500098", displayName: "Other", role: "owner" });
    const foreign = runtime.store.addMemory({ tenantId: "tenant-other-restore", userId: other.id, kind: "fact", text: "Чужая запись для восстановления" });
    const res = await api(`/api/app/memory/${encodeURIComponent(foreign.id)}/revisions/1/restore`, { method: "POST" });
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "memory_not_found");
  });

  it("writes audit on restore", async () => {
    const id = await createMemory("Запись для аудита отката");
    await api(`/api/app/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ text: "Изменено для аудита" }) });
    const res = await api(`/api/app/memory/${encodeURIComponent(id)}/revisions/1/restore`, { method: "POST" });
    assert.equal(res.status, 200);
    const audits = runtime.store.listAudit({ tenantId, action: "memory.restored", limit: 50 });
    const event = audits.find((row) => row.targetId === id);
    assert.ok(event);
    assert.equal((event.meta as Record<string, unknown>).version, 1);
  });
});
