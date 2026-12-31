import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { AppError } from "./app/errors.js";
import { trimPushPayload, NotificationDispatcher } from "./app/notifications/dispatcher.js";
import { APPROVAL_PUSH_ACTIONS, buildApprovalNotification } from "./app/notifications/approval-push.js";
import { APPROVAL_ACTION_TTL_MS, assertPushApprovalToken, deriveApprovalActionKey, signApprovalAction } from "./app/notifications/approval-action.js";

const OWNER = "777000045";
const MASTER = Buffer.alloc(32, 45);
const SECRET = deriveApprovalActionKey(MASTER);
const NOW_MS = Date.UTC(2026, 11, 30, 12, 0, 0);

function tokenFor(approvalId: string, userId: string, tenantId: string, expiresAtMs = NOW_MS + 60_000): string {
  return signApprovalAction({ approvalId, userId, tenantId, expiresAtMs, secret: SECRET });
}

function errorCode(error: unknown): string | undefined {
  return error instanceof AppError ? error.code : undefined;
}

describe("W7-45 approval push payload and signed action token", () => {
  it("builds an approval notification with approve/reject actions", () => {
    const notification = buildApprovalNotification({ approvalId: "apr_1", turnId: "turn_1", toolName: "host_exec", risk: "high" });
    assert.equal(notification.kind, "approval");
    assert.deepEqual(notification.channels, ["webpush"]);
    assert.equal(notification.payload.requireInteraction, true);
    assert.deepEqual(notification.payload.actions, APPROVAL_PUSH_ACTIONS.map((item) => ({ ...item })));
    assert.equal(notification.payload.url, "/app/");
    assert.equal(notification.payload.data?.approvalId, "apr_1");
    assert.match(notification.payload.body, /host_exec/);
    assert.match(notification.payload.body, /high/);
  });

  it("trimPushPayload keeps actions and sign-related keys when data is large", () => {
    const payload = trimPushPayload({
      title: "Нужно подтверждение",
      body: "host_exec ожидает подтверждения",
      actions: [
        { action: "approve", title: "Одобрить" },
        { action: "reject", title: "Отклонить" },
        { action: "third", title: "Лишняя" },
      ],
      data: { approvalId: "apr_1", turnId: "turn_1", big: "x".repeat(2000) },
    });
    assert.equal(payload.actions?.length, 2);
    assert.deepEqual(payload.actions?.map((item) => item.action), ["approve", "reject"]);
    const data = payload.data ?? {};
    assert.equal(data.approvalId, "apr_1");
    assert.equal("turnId" in data, false, "large data is trimmed to the allowlist");
  });

  it("signs and verifies approval action tokens", () => {
    const token = tokenFor("apr_1", "user_1", "tenant_1");
    const verified = assertPushApprovalToken({ token, secret: SECRET, approvalId: "apr_1", userId: "user_1", tenantId: "tenant_1", nowMs: NOW_MS });
    assert.ok(verified.nonce.length > 8);
    assert.ok(verified.expiresAtMs > NOW_MS);
    assert.throws(
      () => assertPushApprovalToken({ token, secret: SECRET, approvalId: "apr_other", userId: "user_1", tenantId: "tenant_1", nowMs: NOW_MS }),
      (error: unknown) => errorCode(error) === "approval_token_forbidden",
    );
    const expired = tokenFor("apr_1", "user_1", "tenant_1", NOW_MS - 1000);
    assert.throws(
      () => assertPushApprovalToken({ token: expired, secret: SECRET, approvalId: "apr_1", userId: "user_1", tenantId: "tenant_1", nowMs: NOW_MS }),
      (error: unknown) => errorCode(error) === "approval_token_expired",
    );
    const otherSecret = deriveApprovalActionKey(Buffer.alloc(32, 99));
    assert.throws(
      () => assertPushApprovalToken({ token, secret: otherSecret, approvalId: "apr_1", userId: "user_1", tenantId: "tenant_1", nowMs: NOW_MS }),
      (error: unknown) => errorCode(error) === "approval_token_invalid",
    );
    assert.throws(
      () => assertPushApprovalToken({ token: "garbage", secret: SECRET, approvalId: "apr_1", userId: "user_1", tenantId: "tenant_1", nowMs: NOW_MS }),
      (error: unknown) => errorCode(error) === "approval_token_invalid",
    );
  });

  it("consumes push action nonces once and ignores expired nonces", () => {
    const store = openSecretaryStore(":memory:", () => new Date(NOW_MS));
    try {
      assert.equal(store.consumePushActionNonce("nonce-1", NOW_MS + 60_000), true);
      assert.equal(store.consumePushActionNonce("nonce-1", NOW_MS + 60_000), false);
      store.consumePushActionNonce("expired-nonce", NOW_MS - 1000);
      assert.equal(store.consumePushActionNonce("nonce-2", NOW_MS + 60_000), true);
    } finally {
      store.close();
    }
  });

  it("NotificationDispatcher signs approval pushes and leaves chat pushes unsigned", async () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER, "Owner");
      store.addPushSubscription({
        tenantId: owner.tenantId,
        userId: owner.id,
        endpoint: "https://push.example/approval-sub",
        p256dh: "p256dh-key-123456",
        auth: "auth-key-123456",
      });
      const sent: Array<Record<string, unknown>> = [];
      store.setNotificationPreferences(owner.id, { personalMessages: true, approvals: true });
      const now = new Date("2026-12-29T10:00:00.000Z");
      const dispatcher = new NotificationDispatcher(
        store,
        {
          approvalActionSecret: SECRET,
          webpush: {
            async send({ payload }) {
              sent.push(payload as Record<string, unknown>);
              return { ok: true };
            },
          },
        },
        () => now,
      );
      store.createNotification({
        ...buildApprovalNotification({ approvalId: "apr_1", turnId: "turn_1", toolName: "host_exec", risk: "high" }),
        tenantId: owner.tenantId,
        userId: owner.id,
        idempotencyKey: "approval:apr_1",
      });
      store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "chat",
        channels: ["webpush"],
        payload: { title: "Чат", body: "Новое сообщение", url: "/app/" },
        idempotencyKey: "chat:1",
      });
      await dispatcher.dispatchDue(10);
      assert.equal(sent.length, 2);
      const approvalPayload = sent[0]!;
      const approvalData = approvalPayload.data as Record<string, unknown>;
      assert.match(String(approvalData.actionToken ?? ""), /\./);
      const verified = assertPushApprovalToken({
        token: String(approvalData.actionToken),
        secret: SECRET,
        approvalId: "apr_1",
        userId: owner.id,
        tenantId: owner.tenantId,
        nowMs: now.getTime(),
      });
      assert.equal(verified.expiresAtMs, Math.floor((now.getTime() + APPROVAL_ACTION_TTL_MS) / 1000) * 1000);
      const chatData = (sent[1]!.data ?? {}) as Record<string, unknown>;
      assert.equal("actionToken" in chatData, false);
    } finally {
      store.close();
    }
  });
});

describe("W7-45 approval decide route with signed push token", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-approval-push-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"), () => new Date(NOW_MS));
    runtime = createSecretaryRuntime({
      store,
      config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
      now: () => new Date(NOW_MS),
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const body = (await login.json()) as { user: { id: string; tenantId: string } };
    ownerId = body.user.id;
    tenantId = body.user.tenantId;
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  function createApproval(toolName = "host_exec"): string {
    return runtime.store.createApproval({
      tenantId,
      userId: ownerId,
      toolName,
      actionHash: "a".repeat(16),
      argsRedacted: {},
      risk: "high",
      expiresAt: new Date(NOW_MS + 10 * 60_000).toISOString(),
    }).id;
  }

  async function decide(approvalId: string, headers: Record<string, string>, decision: "approve" | "reject" = "approve") {
    const res = await app.request(`/api/app/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ decision }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("creates an approval push notification with buttons from the require_approval producer", async () => {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "approval push" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "approval-push-producer" }).turn;
    const messages: Array<Record<string, unknown>> = [];
    const processToolBatch = (
      runtime.worker as unknown as {
        processToolBatch: (
          t: unknown,
          m: unknown[],
          calls: Array<{ id: string; name: string; arguments: string }>,
        ) => Promise<string>;
      }
    ).processToolBatch.bind(runtime.worker);
    const outcome = await processToolBatch(turn, messages, [{ id: "tc-approval-push", name: "host_exec", arguments: "{}" }]);
    assert.equal(outcome, "waiting");
    const approvals = runtime.store.listApprovals(tenantId, ownerId);
    const created = approvals.find((item) => item.turnId === turn.id && item.status === "pending");
    assert.ok(created, "require_approval must create an approval record");
    const notifications = runtime.store.listNotifications(tenantId, ownerId).filter((item) => item.kind === "approval");
    assert.equal(notifications.length, 1);
    const notification = notifications[0]!;
    assert.deepEqual(notification.channels, ["webpush"]);
    assert.deepEqual(notification.payload.actions, [
      { action: "approve", title: "Одобрить" },
      { action: "reject", title: "Отклонить" },
    ]);
    assert.equal(notification.payload.requireInteraction, true);
    assert.equal(notification.payload.data?.approvalId, created.id);
    assert.equal(notification.payload.data?.turnId, turn.id);
  });

  it("rejects expired and cross-user push tokens without changing the approval", async () => {
    const approvalId = createApproval();
    const expired = await decide(approvalId, { "x-griha-push-action": "1", "x-griha-approval-token": tokenFor(approvalId, ownerId, tenantId, NOW_MS - 1000) });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.error, "approval_token_expired");
    assert.equal(runtime.store.getApproval(approvalId)?.status, "pending");

    const otherUser = runtime.store.createUser({ tenantId, telegramId: "777000046", displayName: "Other Admin", role: "admin" });
    const otherCookie = `griha_app_session=${runtime.store.createSession(otherUser.id).token}`;
    const ownerToken = tokenFor(approvalId, ownerId, tenantId);
    const res = await app.request(`/api/app/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      headers: {
        Cookie: otherCookie,
        "Content-Type": "application/json",
        "x-griha-push-action": "1",
        "x-griha-approval-token": ownerToken,
      },
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error: string }).error, "approval_token_forbidden");
    assert.equal(runtime.store.getApproval(approvalId)?.status, "pending", "foreign token must not change the approval");
  });

  it("accepts a valid signed push decision once and rejects replay/forgery", async () => {
    const approvalId = createApproval();
    const token = tokenFor(approvalId, ownerId, tenantId);
    const missing = await decide(approvalId, { "x-griha-push-action": "1" });
    assert.equal(missing.status, 401);
    assert.equal(missing.body.error, "approval_token_invalid");

    const ok = await decide(approvalId, { "x-griha-push-action": "1", "x-griha-approval-token": token });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(runtime.store.getApproval(approvalId)?.status, "approved");
    const audit = runtime.store.listAudit({ tenantId, limit: 50, action: "approval.push_decide" });
    assert.equal(audit.length, 1);
    assert.equal((audit[0]?.meta as { decision?: string } | undefined)?.decision, "approve");
    assert.ok(typeof (audit[0]?.meta as { nonce?: string } | undefined)?.nonce === "string");

    const replay = await decide(approvalId, { "x-griha-push-action": "1", "x-griha-approval-token": token });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.error, "approval_token_reused");

    const otherApproval = createApproval("host_write_file");
    const foreignToken = tokenFor(otherApproval, ownerId, tenantId);
    const wrongApproval = await decide(approvalId, { "x-griha-push-action": "1", "x-griha-approval-token": foreignToken });
    assert.equal(wrongApproval.status, 403);
    assert.equal(wrongApproval.body.error, "approval_token_forbidden");
    assert.equal(runtime.store.getApproval(otherApproval)?.status, "pending");

    const plain = await decide(otherApproval, {});
    assert.equal(plain.status, 200);
    assert.equal(runtime.store.getApproval(otherApproval)?.status, "approved");
    const auditAfterPlain = runtime.store.listAudit({ tenantId, limit: 50, action: "approval.push_decide" });
    assert.equal(auditAfterPlain.length, 1, "plain in-app decisions do not write push audit");
  });
});
