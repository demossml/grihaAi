import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { hasCapability } from "@griha/secretary-core";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500022";
const MASTER = Buffer.alloc(32, 72);

describe("G5-14 approval authority", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  function userCookie(userId: string): string {
    return `griha_app_session=${runtime.store.createSession(userId).token}`;
  }

  async function decide(approvalId: string, cookieValue: string): Promise<Response> {
    return app.request(`/api/app/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      headers: { Cookie: cookieValue, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
  }

  function createApproval(input: { userId: string; withTurn?: boolean }): { id: string } {
    const user = runtime.store.getUser(input.userId)!;
    let turnId: string | undefined;
    let conversationId: string | undefined;
    if (input.withTurn) {
      const conv = runtime.store.createConversation({ tenantId, userId: user.id, channel: "pwa", title: "Approval conv" });
      conversationId = conv.id;
      turnId = runtime.store.createTurn({ conversationId: conv.id, userId: user.id, tenantId, channel: "pwa", idempotencyKey: `approval-${Date.now()}-${Math.random()}` }).turn.id;
    }
    const approval = runtime.store.createApproval({
      tenantId,
      userId: user.id,
      ...(turnId ? { turnId } : {}),
      ...(conversationId ? { conversationId } : {}),
      toolName: "test_tool",
      actionHash: `hash-${Date.now()}-${Math.random()}`,
      risk: "low",
    });
    return { id: approval.id };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-approval-auth-"));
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

  it("self-approve is forbidden for agent requests", async () => {
    const employee = runtime.store.createUser({ tenantId, telegramId: "777500071", displayName: "Employee", role: "employee" });
    runtime.store.replaceCapabilityOverrides(employee.id, [{ capability: "approvals.decide", effect: "allow" }]);
    const approval = createApproval({ userId: employee.id, withTurn: true });
    const res = await decide(approval.id, userCookie(employee.id));
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "self_approval_denied");
  });

  it("another participant cannot resolve someone else's agent approval", async () => {
    const employee = runtime.store.createUser({ tenantId, telegramId: "777500072", displayName: "Other", role: "employee" });
    runtime.store.replaceCapabilityOverrides(employee.id, [{ capability: "approvals.decide", effect: "allow" }]);
    const approval = createApproval({ userId: ownerId, withTurn: true });
    const res = await decide(approval.id, userCookie(employee.id));
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "capability_denied");
  });

  it("creator of a manual request can resolve it", async () => {
    const approval = createApproval({ userId: ownerId });
    const res = await decide(approval.id, cookie);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; approval: { status: string } };
    assert.equal(body.ok, true);
    assert.equal(body.approval.status, "approved");
  });

  it("admin can resolve another user's approval", async () => {
    const admin = runtime.store.createUser({ tenantId, telegramId: "777500073", displayName: "Admin", role: "admin" });
    const approval = createApproval({ userId: ownerId, withTurn: true });
    const res = await decide(approval.id, userCookie(admin.id));
    assert.equal(res.status, 200);
  });

  it("capability holder can resolve another user's approval and audit includes resolverRole", async () => {
    assert.equal(hasCapability("admin", "approval.resolve.any"), true);
    const admin = runtime.store.createUser({ tenantId, telegramId: "777500074", displayName: "Cap Holder", role: "employee" });
    runtime.store.replaceCapabilityOverrides(admin.id, [
      { capability: "approvals.decide", effect: "allow" },
      { capability: "approval.resolve.any", effect: "allow" },
    ]);
    const approval = createApproval({ userId: ownerId, withTurn: true });
    const res = await decide(approval.id, userCookie(admin.id));
    assert.equal(res.status, 200);
    const audits = runtime.store.listAudit({ tenantId, action: "approval.decide", limit: 50 });
    const event = audits.find((row) => row.targetId === approval.id);
    assert.ok(event);
    assert.equal((event?.meta as Record<string, unknown>).resolverRole, "employee");
    const resolved = runtime.store.listAudit({ tenantId, action: "approval.resolved", limit: 50 });
    assert.ok(resolved.some((row) => row.targetId === approval.id && (row.meta as Record<string, unknown>).resolverRole === "employee"));
  });
});
