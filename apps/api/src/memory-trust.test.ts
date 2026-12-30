import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, SqliteSecretaryMemoryPort } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500002";
const MASTER = Buffer.alloc(32, 52);

describe("G5-02 memory trust and provenance", () => {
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
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-trust-"));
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

  it("marks auto-captured group memory as unverified candidate", async () => {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", kind: "group", title: "Group auto memory" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "g5-02-group" }).turn;
    const worker = runtime.worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<unknown> };
    const result = (await worker.executeTool(turn, "memory_save", { text: "Групповой автофакт про доверие", kind: "fact" })) as { ok: boolean; memory: { id: string } };
    assert.equal(result.ok, true);
    const item = runtime.store.getMemory(result.memory.id);
    assert.equal(item?.status, "candidate");
    assert.equal(item?.trust, "unverified");
    assert.equal(item?.trustReason, "auto_capture_group");
  });

  it("keeps direct memory trusted", async () => {
    const res = await api("/api/app/memory", { method: "POST", body: JSON.stringify({ text: "Прямой доверенный факт про кофе", kind: "fact" }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { item: { id: string; trust: string; status: string; trustReason: string } };
    assert.equal(body.item.trust, "trusted");
    assert.equal(body.item.status, "active");
    assert.equal(body.item.trustReason, "direct");
  });

  it("excludes unverified memory from default recall", async () => {
    const item = runtime.store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "fact",
      text: "Квантовый маяк непроверенная запись",
      trust: "unverified",
      trustReason: "auto_capture_group",
      status: "candidate",
    });
    const port = new SqliteSecretaryMemoryPort(runtime.store);
    const without = port.recallSync({ scope: { tenantId, userId: ownerId }, query: "квантовый маяк", limit: 10 });
    assert.equal(without.records.some((record) => record.id === item.id), false);
  });

  it("includes unverified when explicitly requested", async () => {
    const item = runtime.store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "fact",
      text: "Квантовый маяк явный запрос",
      trust: "unverified",
      trustReason: "auto_capture_group",
      status: "candidate",
    });
    const port = new SqliteSecretaryMemoryPort(runtime.store);
    const withUnverified = port.recallSync({ scope: { tenantId, userId: ownerId }, query: "квантовый маяк", limit: 10, includeUnverified: true });
    assert.equal(withUnverified.records.some((record) => record.id === item.id), true);
    assert.equal(withUnverified.records.find((record) => record.id === item.id)?.trust, "unverified");
  });

  it("promotes unverified memory to verified", async () => {
    const item = runtime.store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "fact",
      text: "Запись для повышения доверия",
      trust: "unverified",
      trustReason: "auto_capture_group",
      status: "candidate",
    });
    const res = await api(`/api/app/memory/${encodeURIComponent(item.id)}/promote`, { method: "POST" });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; item: { trust: string; status: string; trustReason: string } };
    assert.equal(body.ok, true);
    assert.equal(body.item.trust, "verified");
    assert.equal(body.item.status, "active");
    assert.equal(body.item.trustReason, "promoted_by_user");
    const audits = runtime.store.listAudit({ tenantId, action: "memory.promoted", limit: 20 });
    assert.ok(audits.some((event) => event.targetId === item.id));
  });

  it("forbids promoting another tenant's memory", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-trust", telegramId: "777500099", displayName: "Other", role: "owner" });
    const foreign = runtime.store.addMemory({
      tenantId: "tenant-other-trust",
      userId: other.id,
      kind: "fact",
      text: "Чужая память другого тенанта",
      trust: "unverified",
      status: "candidate",
    });
    const res = await api(`/api/app/memory/${encodeURIComponent(foreign.id)}/promote`, { method: "POST" });
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "memory_not_found");
  });

  it("filters GET /memory by trust", async () => {
    const unverified = runtime.store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "fact",
      text: "Фильтруемая непроверенная запись",
      trust: "unverified",
      trustReason: "auto_capture_group",
      status: "candidate",
    });
    const trusted = runtime.store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "Фильтруемая доверенная запись", trust: "trusted" });
    const res = await api("/api/app/memory?trust=unverified");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { items: Array<{ id: string; trust: string }> };
    assert.ok(body.items.length > 0);
    assert.equal(body.items.every((item) => item.trust === "unverified"), true);
    assert.equal(body.items.some((item) => item.id === unverified.id), true);
    assert.equal(body.items.some((item) => item.id === trusted.id), false);
  });
});
