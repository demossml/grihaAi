import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500004";
const MASTER = Buffer.alloc(32, 54);

describe("G5-05 dream consolidation", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";
  let seq = 0;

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

  function addEpisodic(text: string): void {
    seq += 1;
    runtime.store.createEpisodicMemory({
      tenantId,
      userId: ownerId,
      conversationId: undefined,
      kind: "fact",
      title: text.slice(0, 120),
      summary: text,
      facts: [text],
      citations: [],
      contentHash: `dream-hash-${Date.now()}-${seq}`,
      status: "candidate",
    });
  }

  async function previewAndApply(): Promise<{ runId: string; plan: Array<{ text: string }> }> {
    const preview = await api("/api/app/memory/dream/preview", { method: "POST", body: "{}" });
    assert.equal(preview.status, 200);
    const previewBody = (await preview.json()) as { ok: boolean; runId: string; plan: Array<{ text: string }> };
    assert.equal(previewBody.ok, true);
    assert.ok(previewBody.runId);
    return { runId: previewBody.runId, plan: previewBody.plan };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-dream-"));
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
    delete process.env.GRIHA_DREAM_REQUIRE_APPROVAL;
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("preview returns a plan without modifying memory", async () => {
    addEpisodic("Новый уникальный эпизод для черновика плана");
    const beforeCount = runtime.store.listAllMemory(tenantId, ownerId).length;
    const { runId, plan } = await previewAndApply();
    assert.ok(plan.some((change) => change.text.includes("Новый уникальный эпизод")));
    assert.equal(runtime.store.listAllMemory(tenantId, ownerId).length, beforeCount);
    assert.equal(runtime.store.getMemoryDreamRun(runId, tenantId, ownerId)?.status, "preview");
    const audits = runtime.store.listAudit({ tenantId, action: "memory.dream.previewed", limit: 20 });
    assert.ok(audits.some((row) => row.targetId === runId));
  });

  it("apply writes changes, revisions and audit", async () => {
    addEpisodic("Новый уникальный эпизод для применения плана");
    const { runId, plan } = await previewAndApply();
    assert.ok(plan.length > 0);
    const apply = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId }) });
    assert.equal(apply.status, 200);
    const body = (await apply.json()) as { ok: boolean; applied: Array<{ text: string }>; runId: string };
    assert.equal(body.ok, true);
    assert.ok(body.applied.some((change) => change.text.includes("Новый уникальный эпизод для применения")));
    assert.equal(runtime.store.getMemoryDreamRun(runId, tenantId, ownerId)?.status, "applied");
    const saved = runtime.store.listAllMemory(tenantId, ownerId).find((item) => item.text.includes("Новый уникальный эпизод для применения"));
    assert.ok(saved);
    assert.ok(runtime.store.listMemoryItemRevisions(saved!.id, tenantId).length >= 1);
    const audits = runtime.store.listAudit({ tenantId, action: "memory.dream.applied", limit: 20 });
    assert.ok(audits.some((row) => row.targetId === runId));
  });

  it("requires approval when GRIHA_DREAM_REQUIRE_APPROVAL=1", async () => {
    process.env.GRIHA_DREAM_REQUIRE_APPROVAL = "1";
    try {
      addEpisodic("Эпизод для проверки approval гейта");
      const { runId, plan } = await previewAndApply();
      assert.ok(plan.length > 0);
      const denied = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId }) });
      assert.equal(denied.status, 403);
      assert.equal(((await denied.json()) as { error?: string }).error, "approval_required");
      const approval = runtime.store.createApproval({
        tenantId,
        userId: ownerId,
        toolName: "memory_dream",
        actionHash: "test-dream-approval",
        risk: "low",
        argsRedacted: { runId },
        scope: "once",
        scopeId: runId,
      });
      runtime.store.decideApproval(approval.id, tenantId, ownerId, "approve", "test", ownerId);
      const allowed = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId, approvalId: approval.id }) });
      assert.equal(allowed.status, 200);
    } finally {
      delete process.env.GRIHA_DREAM_REQUIRE_APPROVAL;
    }
  });

  it("rejects second apply of the same preview", async () => {
    addEpisodic("Эпизод для повторного применения");
    const { runId } = await previewAndApply();
    const first = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId }) });
    assert.equal(first.status, 200);
    const second = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId }) });
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error?: string }).error, "memory_dream_conflict");
  });

  it("is tenant-scoped", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-dream", telegramId: "777500097", displayName: "Other", role: "owner" });
    const run = runtime.store.createMemoryDreamRun({ tenantId: "tenant-other-dream", userId: other.id, status: "preview", plan: [] });
    const res = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId: String(run.id) }) });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { error?: string }).error, "memory_dream_not_found");
  });

  it("does nothing when there is no new data", async () => {
    runtime.store.db.prepare(`DELETE FROM episodic_memories WHERE tenant_id = ? AND user_id = ?`).run(tenantId, ownerId);
    const { runId, plan } = await previewAndApply();
    assert.equal(plan.length, 0);
    const apply = await api("/api/app/memory/dream/apply", { method: "POST", body: JSON.stringify({ runId }) });
    assert.equal(apply.status, 200);
    const body = (await apply.json()) as { ok: boolean; applied: unknown[]; runId: string };
    assert.deepEqual(body.applied, []);
    const audits = runtime.store.listAudit({ tenantId, action: "memory.dream.applied", limit: 50 });
    assert.ok(audits.some((row) => row.targetId === runId));
  });
});
