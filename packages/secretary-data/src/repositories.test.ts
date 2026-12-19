import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";
import { createSqliteRepositories, withRepositoryOverrides } from "./repositories.js";

describe("repository contract: SQLite adapter (R-42)", () => {
  it("exposes conversations, messages, turns, usage, approvals, notifications and attachments", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const repos = createSqliteRepositories(store);
      const owner = store.ensureOwner("777000111", "Owner");
      const other = store.createUser({ tenantId: owner.tenantId, telegramId: "777000222", role: "member" });

      // conversations
      const conv = repos.conversations.create({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Contract" });
      assert.equal(repos.conversations.get(conv.id)?.id, conv.id);
      assert.equal(repos.conversations.role(conv.id, owner.id), "owner");
      assert.ok(repos.conversations.list(owner.tenantId, owner.id).some((c) => c.id === conv.id));
      repos.conversations.addMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: other.id, role: "editor" });
      assert.equal(repos.conversations.role(conv.id, other.id), "editor");
      assert.equal(repos.conversations.canAccess(conv.id, owner.tenantId, other.id), true);
      assert.equal(repos.conversations.members(conv.id).length, 2);
      assert.equal(repos.conversations.canAccess(conv.id, owner.tenantId, "stranger"), false);

      // messages (including idempotent append)
      const m1 = repos.messages.append({ conversationId: conv.id, role: "user", authorId: owner.id, content: "привет", idempotencyKey: "k1" });
      const m1again = repos.messages.append({ conversationId: conv.id, role: "user", authorId: owner.id, content: "привет", idempotencyKey: "k1" });
      assert.equal(m1again.id, m1.id, "idempotencyKey dedupes the message");
      repos.messages.append({ conversationId: conv.id, role: "assistant", content: "ответ", replyToMessageId: m1.id });
      const listed = repos.messages.list(conv.id, { limit: 10 });
      assert.equal(listed.length, 2);
      assert.equal(listed[1]?.replyToMessageId, m1.id);

      // turns + events
      const created = repos.turns.create({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "t1" });
      assert.equal(created.created, true);
      assert.equal(repos.turns.create({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "t1" }).created, false);
      const claimed = repos.turns.claim("worker-contract");
      assert.equal(claimed?.id, created.turn.id);
      repos.turns.appendEvent(created.turn.id, "message.delta", { text: "hi" });
      repos.turns.appendEvent(created.turn.id, "done", { status: "completed" });
      assert.equal(repos.turns.listEvents(created.turn.id, 0).length, 2);
      assert.equal(repos.turns.listEvents(created.turn.id, 1).length, 1);
      repos.turns.finish(created.turn.id, "completed");
      assert.equal(repos.turns.get(created.turn.id)?.status, "completed");
      assert.equal(repos.turns.list(conv.id, 10).length, 1);

      // usage
      repos.usage.record({ tenantId: owner.tenantId, userId: owner.id, turnId: created.turn.id, conversationId: conv.id, inputTokens: 30, outputTokens: 10, costUsd: 0.0001 });
      const summary = repos.usage.summary(owner.tenantId, owner.id);
      assert.equal(summary.today.totalTokens, 40);
      assert.ok(summary.month.costUsd > 0);
      assert.equal("breakdownMonth" in summary, true);
      assert.equal(repos.usage.conversationToday(owner.tenantId, conv.id), 40);

      // approvals
      const approval = repos.approvals.create({ tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, turnId: created.turn.id, toolName: "task_create", actionHash: "h1", risk: "medium", expiresAt: new Date(Date.now() + 60_000).toISOString() });
      assert.equal(repos.approvals.list(owner.tenantId, owner.id, "pending").length, 1);
      assert.equal(repos.approvals.get(approval.id)?.status, "pending");
      const decided = repos.approvals.decide(approval.id, owner.tenantId, owner.id, "approve", "ok", owner.id);
      assert.equal(decided?.status, "approved");
      assert.equal(repos.approvals.consume(approval.id, "h1"), true);
      assert.equal(repos.approvals.consume(approval.id, "h1"), false, "approval can be consumed only once");
      const expiring = repos.approvals.create({ tenantId: owner.tenantId, userId: owner.id, toolName: "task_create", actionHash: "h2", risk: "high", expiresAt: "2020-01-01T00:00:00.000Z" });
      assert.ok(repos.approvals.expire() >= 1);
      assert.equal(repos.approvals.get(expiring.id)?.status, "expired");

      // notifications
      const noted = repos.notifications.create({ tenantId: owner.tenantId, userId: owner.id, kind: "reminder", channels: ["telegram"], payload: { title: "t", body: "b" }, idempotencyKey: "n1" });
      assert.equal(noted.created, true);
      assert.equal(repos.notifications.create({ tenantId: owner.tenantId, userId: owner.id, kind: "reminder", channels: ["telegram"], payload: { title: "t", body: "b" }, idempotencyKey: "n1" }).created, false);
      assert.equal(repos.notifications.get(noted.notification.id)?.status, "pending");
      const due = repos.notifications.claimDue(new Date().toISOString(), 10);
      assert.equal(due.length, 1);
      repos.notifications.finish(noted.notification.id, "delivered");
      assert.equal(repos.notifications.get(noted.notification.id)?.status, "delivered");
      assert.equal(repos.notifications.list(owner.tenantId, owner.id).length, 1);

      // attachments
      const attachment = repos.attachments.create({ tenantId: owner.tenantId, userId: owner.id, name: "a.txt", mime: "text/plain", kind: "text", sizeBytes: 3, path: "/tmp/contract-a.txt" });
      assert.equal(repos.attachments.get(attachment.id)?.name, "a.txt");
      assert.equal(repos.attachments.canAccess(attachment.id, owner.tenantId, owner.id), true);
      assert.equal(repos.attachments.canAccess(attachment.id, owner.tenantId, other.id), false);
      assert.equal(repos.attachments.delete(attachment.id, owner.tenantId, owner.id), true);
      assert.equal(repos.attachments.get(attachment.id), null);

      // overrides merge keeps the other repositories intact
      const overridden = withRepositoryOverrides(repos, { usage: { summary: () => summary } });
      assert.equal(overridden.usage.summary(owner.tenantId, owner.id).today.totalTokens, 40);
      assert.equal(overridden.conversations.get(conv.id)?.id, conv.id);
    } finally {
      store.close();
    }
  });
});
