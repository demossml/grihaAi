import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("SecretaryStore extended behavior", () => {
  it("manages tenants, invites, pairing, sessions and health", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      assert.equal(store.healthCheck().ok, true);
      const owner = store.ensureOwner("7001", "Owner");
      assert.equal(store.ensureOwner("7001", "Again").id, owner.id);
      const tenantOwner = store.registerTenantOwner("7002", "T2");
      assert.notEqual(tenantOwner.tenantId, owner.tenantId);
      assert.equal(store.registerTenantOwner("7002").id, tenantOwner.id);
      const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "7003", displayName: "Emp", role: "employee" });
      assert.equal(employee.role, "employee");
      assert.equal(store.getDailyTokenBudget(employee.id), 20000);
      assert.equal(store.getUserByTelegramId("7003")?.id, employee.id);
      assert.equal(store.tenantUserCount(owner.tenantId), 2);
      assert.equal(store.listUsers(owner.tenantId).length, 2);
      assert.equal(store.listUsers().length >= 3, true);
      assert.equal(store.updateUser(employee.id, { displayName: "Emp2", role: "member", timezone: "UTC", telegramId: "7004" })?.telegramId, "7004");
      assert.equal(store.updateUser("missing", {}) , null);

      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const invite = store.createInvite({
        tenantId: owner.tenantId,
        createdBy: owner.id,
        role: "viewer",
        conversationId: conv.id,
        conversationRole: "viewer",
        ttlMs: 60_000,
      });
      assert.equal(invite.code.length, 8);
      assert.equal(store.peekInvite(invite.code)?.valid, true);
      assert.equal(store.peekInvite("missing"), null);
      const redeemed = store.redeemInvite(invite.code.toLowerCase(), "7005", "Invited");
      assert.equal(redeemed?.role, "viewer");
      assert.equal(store.getConversationRole(conv.id, redeemed!.id), "viewer");
      assert.equal(store.redeemInvite(invite.code, "7006"), null);
      assert.equal(store.redeemInvite(invite.code, "7005")?.id, redeemed!.id);
      assert.equal(store.listInvites(owner.tenantId)[0]?.usedBy, redeemed!.id);
      const expiredInvite = store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, ttlMs: 1 });
      now = new Date(now.getTime() + 10_000);
      assert.equal(store.peekInvite(expiredInvite.code)?.valid, false);
      assert.equal(store.redeemInvite(expiredInvite.code, "7007"), null);

      const pair = store.createPairCode(owner.id, 1000);
      now = new Date(now.getTime() + 2000);
      assert.equal(store.claimPairCode(pair.code), null);
      const pair2 = store.createPairCode(owner.id, 60_000);
      assert.equal(store.claimPairCode(pair2.code)?.id, owner.id);
      const session = store.createSession(owner.id, 1000);
      assert.equal(store.getSession(session.token)?.user.id, owner.id);
      const second = store.createSession(owner.id, 60_000);
      assert.equal(store.listSessions(owner.id).length, 2);
      assert.equal(store.revokeSessionById(session.session.id, owner.id), true);
      assert.equal(store.revokeSessionById(session.session.id, owner.id), false);
      assert.equal(store.revokeSessionById(second.session.id, tenantOwner.id), false);
      assert.equal(store.listSessions(owner.id).length, 1);
      store.revokeAllSessions(owner.id);
      assert.equal(store.listSessions(owner.id).length, 0);
      now = new Date(now.getTime() + 100_000);
      assert.equal(store.getSession(session.token), null);
      assert.throws(() => store.createSession("missing"), /user not found/);
    } finally {
      store.close();
    }
  });

  it("handles conversations, messages, grants, events and listeners", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("7101");
      const other = store.createUser({ tenantId: owner.tenantId, displayName: "Other", role: "member" });
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        title: "Chat",
      });
      assert.equal(store.getConversation(conv.id)?.visibility ?? "private", "private");
      const group = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "telegram",
        kind: "group",
        aiMode: "mention_only",
        passiveContext: false,
        proactiveReminders: false,
        tokenBudgetDaily: 123,
      });
      assert.equal(group.visibility ?? "private", "private");
      assert.equal(group.aiMode, "mention_only");
      assert.equal(group.passiveContext, false);
      assert.equal(group.proactiveReminders, false);
      assert.equal(group.tokenBudgetDaily, 123);
      assert.equal(store.listConversations(owner.tenantId, owner.id).length, 2);
      assert.equal(store.getConversationRole(conv.id, owner.id), "owner");
      assert.equal(store.getConversationRole(conv.id, other.id), null);
      assert.equal(store.getConversationRole("missing", other.id), null);
      assert.equal(store.canAccessConversation(conv.id, owner.tenantId, owner.id), true);
      assert.equal(store.canAccessConversation(conv.id, "other-tenant", owner.id), false);
      assert.equal(store.canAccessConversation(conv.id, owner.tenantId, other.id), false);

      store.addConversationMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: other.id, role: "editor" });
      assert.equal(store.getConversationRole(conv.id, other.id), "editor");
      assert.equal(store.listConversationMembers(conv.id).length, 2);
      assert.equal(store.updateConversationMemberRole(conv.id, owner.tenantId, other.id, "viewer"), true);
      assert.equal(store.updateConversationMemberRole(conv.id, owner.tenantId, owner.id, "viewer"), false);
      assert.equal(store.canAccessConversation(conv.id, owner.tenantId, other.id), true);
      assert.equal(store.removeConversationMember(conv.id, owner.tenantId, owner.id), false);
      assert.equal(store.removeConversationMember(conv.id, owner.tenantId, other.id), true);
      assert.equal(store.getConversation(conv.id)?.visibility ?? "private", "private");

      const grant = store.createGrant({
        tenantId: owner.tenantId,
        resourceType: "chat",
        resourceId: conv.id,
        subjectId: other.id,
        permission: "read",
        createdBy: owner.id,
      });
      assert.equal(store.grantPermission({ tenantId: owner.tenantId, resourceType: "chat", resourceId: conv.id, subjectId: other.id }), "read");
      assert.equal(store.canAccessConversation(conv.id, owner.tenantId, other.id), true);
      assert.equal(store.listGrants(owner.tenantId, { resourceType: "chat", resourceId: conv.id, subjectId: other.id }).length, 1);
      const expiredGrant = store.createGrant({
        tenantId: owner.tenantId,
        resourceType: "chat",
        resourceId: conv.id,
        subjectId: "other2",
        permission: "read_write",
        createdBy: owner.id,
        expiresAt: "2020-01-01T00:00:00.000Z",
      });
      assert.equal(store.grantPermission({ tenantId: owner.tenantId, resourceType: "chat", resourceId: conv.id, subjectId: "other2" }), null);
      assert.equal(store.deleteGrant(grant.id, "wrong"), false);
      assert.equal(store.deleteGrant(grant.id, owner.tenantId), true);
      assert.equal(store.deleteGrant(expiredGrant.id, owner.tenantId), true);

      const updated = store.updateConversationSettings(conv.id, owner.tenantId, {
        title: "Renamed",
        aiMode: "silent",
        passiveContext: true,
        proactiveReminders: true,
        tokenBudgetDaily: 555,
        pinned: true,
        archived: true,
      });
      assert.equal(updated?.title, "Renamed");
      assert.equal(updated?.pinned, true);
      assert.equal(updated?.archived, true);
      assert.equal(store.listConversations(owner.tenantId, owner.id).some((c) => c.id === conv.id), false);
      assert.equal(store.updateConversationSettings(conv.id, owner.tenantId, { archived: false })?.archived, undefined);
      assert.equal(store.updateConversationSettings(conv.id, "wrong", {}), null);
      store.touchConversation(conv.id, "Touched");
      assert.equal(store.getConversation(conv.id)?.title, "Touched");
      store.touchConversation(conv.id);

      const msg = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Hello 100% world",
        addressedToAi: true,
        attachments: [{ id: "att1", name: "f", mime: "text/plain", kind: "file", sizeBytes: 1 }],
        idempotencyKey: "idem",
      });
      assert.equal(store.appendMessage({ conversationId: conv.id, role: "user", content: "dup", idempotencyKey: "idem" }).id, msg.id);
      assert.equal(store.getMessage(msg.id)?.addressedToAi, true);
      assert.equal(store.searchMessages(owner.tenantId, owner.id, "100%").length, 1);
      assert.equal(store.searchMessages(owner.tenantId, other.id, "Hello").length, 0);
      now = new Date(now.getTime() + 1000);
      const second = store.appendMessage({ conversationId: conv.id, role: "assistant", content: "Answer" });
      assert.equal(store.listMessages(conv.id).length, 2);
      assert.equal(store.listMessages(conv.id, { limit: 1 }).length, 1);
      assert.equal(store.listMessages(conv.id, { before: second.createdAt }).length, 1);
      assert.equal(store.countMessagesAfter(conv.id), 2);
      assert.equal(store.countMessagesAfter(conv.id, msg.id) >= 0, true);
      assert.equal(store.deleteMessage(msg.id), true);
      assert.equal(store.deleteMessage(msg.id), false);

      let notified = 0;
      let listenerThrows = 0;
      const off = store.onConversationEvent(conv.id, () => {
        notified += 1;
      });
      const offThrows = store.onConversationEvent(conv.id, () => {
        listenerThrows += 1;
        throw new Error("listener");
      });
      const event = store.appendConversationEvent(conv.id, "test", { a: 1 });
      assert.ok(event.seq >= 1);
      assert.equal(notified, 1);
      assert.equal(listenerThrows, 1);
      assert.equal(store.listConversationEvents(conv.id).length >= 1, true);
      assert.equal(store.listConversationEvents(conv.id, event.seq).length, 0);
      off();
      offThrows();
      off(); // offline already removed
      offThrows();

      store.recordUsage({
        tenantId: owner.tenantId,
        userId: owner.id,
        conversationId: conv.id,
        turnId: null as never,
        inputTokens: 10,
        outputTokens: 5,
        contextTokens: 2,
        summaryTokens: 1,
        memoryTokens: 3,
        toolSchemaTokens: 4,
        cacheHitTokens: 2,
      });
      assert.equal(store.getConversationUsageToday(owner.tenantId, conv.id), 15);
      const usage = store.getUsageSummary(owner.tenantId, owner.id);
      assert.equal(usage.today.totalTokens, 15);
      assert.equal(usage.breakdown.contextTokens, 2);
      assert.equal(usage.month.calls, 1);
      assert.equal(store.getDialogueState(conv.id), null);
      store.upsertDialogueState({ conversationId: conv.id, summary: "sum", summaryTokens: 5, lastSummarizedMessageId: "m1" });
      assert.equal(store.getDialogueState(conv.id)?.summary, "sum");
      assert.equal(store.getPermissionMode(owner.id), "default");
      store.setPermissionMode(owner.id, "strict");
      assert.equal(store.getPermissionMode(owner.id), "strict");
      assert.equal(store.getHttpSkillEnabled(owner.id), true);
      store.setSkillEnabled(owner.id, "http-client", false);
      assert.equal(store.getHttpSkillEnabled(owner.id), false);
      store.setSkillEnabled(owner.id, "other", true);
      assert.deepEqual(store.listSkillSettings(owner.id), { "http-client": false, other: true });
      store.setHttpSkillEnabled(owner.id, true);
      assert.equal(store.getHttpSkillEnabled(owner.id), true);
    } finally {
      store.close();
    }
  });

  it("handles turns, jobs, providers, reminders, approvals and finance", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("7201");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const other = store.createUser({ tenantId: owner.tenantId, role: "member" });
      const provider = store.createProvider({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "deepseek",
        label: "DS",
        models: { main: "deepseek-v4-pro" },
        enabled: true,
      });
      assert.equal(store.getProvider(provider.id)?.label, "DS");
      assert.equal(store.listProviders(owner.tenantId, owner.id).length, 1);
      assert.equal(store.listAllProviders().length, 1);
      assert.equal(store.updateProvider(provider.id, { label: "Updated", enabled: false, limits: { dailyTokens: 10 } })?.label, "Updated");
      assert.equal(store.updateProvider("missing", {}), null);
      store.setProviderCooldown(provider.id, new Date(now.getTime() + 60_000).toISOString(), "rate");
      assert.deepEqual(store.getProviderCooldown(provider.id), { until: new Date(now.getTime() + 60_000).toISOString(), reason: "rate" });
      store.clearProviderCooldown(provider.id);
      assert.equal(store.getProviderCooldown(provider.id), null);

      const { turn } = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "k" });
      const claimed = store.claimNextTurn("w1", 1000);
      assert.equal(claimed?.id, turn.id);
      store.heartbeatTurn(turn.id, "w1");
      store.waitTurnForApproval(turn.id);
      assert.equal(store.getTurn(turn.id)?.status, "waiting_approval");
      assert.equal(store.resumeTurnAfterApproval(turn.id), true);
      assert.equal(store.resumeTurnAfterApproval(turn.id), false);
      assert.equal(store.claimNextTurn("w1")?.id, turn.id);
      store.savePendingTool({ turnId: turn.id, messages: [{ role: "user" }], remaining: [{ id: "c", name: "t", arguments: "{}" }], approvalId: "a1" });
      assert.equal(store.getPendingTool(turn.id)?.approvalId, "a1");
      store.clearPendingTool(turn.id);
      assert.equal(store.getPendingTool(turn.id), null);
      store.recordToolEffect({ tenantId: owner.tenantId, turnId: turn.id, toolCallId: "c1", toolName: "t", result: { ok: true } });
      assert.deepEqual(store.getToolEffect(turn.id, "c1"), { toolName: "t", result: { ok: true } });
      assert.equal(store.getToolEffect(turn.id, "missing"), null);
      assert.equal(store.countToolEffects(turn.id), 1);
      const reservation = store.reserveBudget({ tenantId: owner.tenantId, userId: owner.id, scope: "personal", budget: 100, tokens: 10 });
      assert.ok(reservation);
      assert.equal(store.reserveBudget({ tenantId: owner.tenantId, userId: owner.id, scope: "personal", budget: 100, tokens: 1000 }), null);
      store.releaseBudgetReservation(reservation!.id);

      const steering = store.addSteering(turn.id, owner.id, "change");
      assert.equal(store.getSteering(steering.id)?.text, "change");
      assert.equal(store.listSteering(turn.id).length, 1);
      assert.equal(store.listSteering(turn.id, "pending").length, 1);
      assert.equal(store.consumeSteering(turn.id).length, 1);
      assert.equal(store.listSteering(turn.id, "consumed").length, 1);
      let turnEvents = 0;
      const offTurn = store.onTurnEvent(turn.id, () => {
        turnEvents += 1;
      });
      store.appendEvent(turn.id, "message.delta", { text: "x" });
      assert.equal(turnEvents, 1);
      offTurn();
      offTurn();
      assert.equal(store.listEvents(turn.id, 99).length, 0);

      // stale turn with tool effect becomes interrupted
      now = new Date(now.getTime() + 40_000);
      const requeued = store.requeueStaleTurns(3);
      assert.equal(requeued >= 1, true);

      assert.equal(store.cancelTurn("missing"), null);
      const cancelTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "k2" }).turn;
      assert.equal(store.cancelTurn(cancelTurn.id)?.status, "cancelled");
      assert.equal(store.cancelTurn(cancelTurn.id)?.status, "cancelled");

      assert.equal(store.deleteProvider(provider.id, "wrong", owner.id), false);
      assert.equal(store.deleteProvider(provider.id, owner.tenantId, owner.id), true);

      const task = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "T", dueAt: "2026-01-02T00:00:00.000Z" });
      assert.equal(store.getTask(task.id)?.title, "T");
      assert.equal(store.listTasks(owner.tenantId, owner.id, "open").length, 1);
      assert.equal(store.canEditTask(task, owner.tenantId, owner.id), true);
      assert.equal(store.updateTask(task.id, owner.tenantId, owner.id, { status: "done" })?.status, "done");
      assert.equal(store.deleteTask(task.id, other.tenantId, other.id), false);
      assert.equal(store.deleteTask(task.id, owner.tenantId, owner.id), true);

      const reminder = store.createReminder({
        tenantId: owner.tenantId,
        userId: owner.id,
        text: "R",
        schedule: { kind: "once", at: now.toISOString() },
      });
      assert.equal(store.getReminder(reminder.id)?.text, "R");
      assert.equal(store.listReminders(owner.tenantId, owner.id).length, 1);
      assert.equal(store.updateReminder(reminder.id, owner.tenantId, owner.id, { status: "done" })?.status, "done");
      assert.equal(store.dueReminders(now.toISOString()).length, 0);
      assert.equal(store.deleteReminder(reminder.id, owner.tenantId, owner.id), true);

      const notification = store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "reminder",
        channels: ["telegram", "webpush"],
        payload: { title: "T", body: "B" },
        idempotencyKey: "n1",
      }).notification;
      assert.equal(store.getNotification(notification.id)?.id, notification.id);
      assert.equal(store.listNotifications(owner.tenantId, owner.id).length, 1);
      store.markNotification(notification.id, "failed", "err");
      assert.equal(store.getNotification(notification.id)?.status, "failed");
      store.finishNotification(notification.id, "pending");
      store.setNotificationDeliveredChannels(notification.id, ["telegram"]);
      assert.deepEqual(store.getNotificationDeliveredChannels(notification.id), ["telegram"]);
      store.claimDueNotifications(now.toISOString());
      store.requeueStaleNotifications(now.toISOString());

      const approval = store.createApproval({
        tenantId: owner.tenantId,
        userId: owner.id,
        turnId: turn.id,
        toolName: "finance.pay",
        actionHash: "h",
        argsRedacted: { x: 1 },
        risk: "high",
        expiresAt: new Date(now.getTime() - 1000).toISOString(),
      });
      assert.equal(store.getApproval(approval.id)?.risk, "high");
      assert.equal(store.listApprovals(owner.tenantId, owner.id).length, 1);
      assert.equal(store.listApprovals(owner.tenantId, owner.id, "pending").length, 1);
      assert.equal(store.expireApprovals(), 1);
      assert.equal(store.decideApproval(approval.id, owner.tenantId, owner.id, "approve")?.status, "expired");
      const approval2 = store.createApproval({
        tenantId: owner.tenantId,
        userId: owner.id,
        toolName: "finance.pay",
        actionHash: "h2",
        risk: "high",
      });
      assert.equal(store.decideApproval(approval2.id, "wrong", owner.id, "approve"), null);
      assert.equal(store.decideApproval(approval2.id, owner.tenantId, owner.id, "approve", "ok", "owner")?.status, "approved");
      assert.equal(store.consumeApproval(approval2.id, "wrong"), false);
      assert.equal(store.consumeApproval(approval2.id, "h2"), true);
      assert.equal(store.consumeApproval(approval2.id), false);

      const expense = store.addFinanceExpense({
        tenantId: owner.tenantId,
        userId: owner.id,
        date: "2026-01-01",
        vendor: "Shop",
        amount: 10.5,
        currency: "₽",
        category: "food",
        sourceKey: "src",
      });
      assert.equal(expense.amountMinor, 1050);
      assert.equal(store.addFinanceExpense({ tenantId: owner.tenantId, userId: owner.id, date: "2026-01-01", vendor: "Shop", amount: 10.5, currency: "₽", sourceKey: "src" }).id, expense.id);
      assert.equal(store.addFinanceExpense({ tenantId: owner.tenantId, userId: owner.id, date: "2026-01-01", vendor: "Shop", amount: 11, currency: "₽", sourceKey: "src" }).id, expense.id);
      assert.throws(() => store.addFinanceExpense({ tenantId: owner.tenantId, userId: owner.id, date: "2026-01-01", vendor: " ", amount: 1, currency: "₽" }), /vendor/);
      assert.throws(() => store.addFinanceExpense({ tenantId: owner.tenantId, userId: owner.id, date: "2026-01-01", vendor: "v", amount: 0, currency: "₽" }), /positive/);
      assert.throws(() => store.addFinanceExpense({ tenantId: owner.tenantId, userId: owner.id, date: "2026-01-01", vendor: "v", amount: 1, currency: "RUB", scope: "chat" }), /conversationId/);
      assert.equal(store.getFinanceExpense(expense.id, owner.tenantId, owner.id)?.id, expense.id);
      assert.equal(store.listFinanceExpenses(owner.tenantId, owner.id, { from: "2026-01-01", to: "2026-01-31", category: "food" }).length, 1);
      assert.equal(store.summarizeFinanceExpenses(owner.tenantId, owner.id)[0]?.total, 10.5);
      const invoice = store.addFinanceInvoice({
        tenantId: owner.tenantId,
        userId: owner.id,
        number: "INV-1",
        vendor: "V",
        amount: 100,
        currency: "USD",
        dueDate: "2026-02-01",
      });
      assert.equal(invoice.status, "sent");
      assert.equal(store.getFinanceInvoice(invoice.id, owner.tenantId, owner.id)?.id, invoice.id);
      assert.equal(store.listFinanceInvoices(owner.tenantId, owner.id, "sent").length, 1);
      assert.equal(store.setFinanceInvoiceStatus(invoice.id, owner.tenantId, owner.id, "paid")?.status, "paid");
      assert.throws(() => store.setFinanceInvoiceStatus(invoice.id, owner.tenantId, owner.id, "sent"), /Cannot change/);
      assert.equal(store.setFinanceInvoiceStatus("missing", owner.tenantId, owner.id, "paid"), null);
      assert.equal(store.refreshFinanceInvoiceStatuses(owner.tenantId, owner.id, new Date("2026-03-01T00:00:00Z")), 0);
    } finally {
      store.close();
    }
  });

  it("handles memory, connectors, capabilities, assignments, approvals, secrets and voice", () => {
    let now = new Date("2026-01-01T00:00:00Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("7301");
      const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "7302", role: "employee" });
      const mem = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Coffee with milk" });
      assert.equal(store.getMemory(mem.id)?.text, "Coffee with milk");
      assert.equal(store.listMemory(owner.tenantId, owner.id, "coffee", "fact").length, 1);
      assert.equal(store.listMemory(owner.tenantId, owner.id, undefined, "fact").length, 1);
      assert.equal(store.searchMemoryByWords({ tenantId: owner.tenantId, userId: owner.id, words: ["coffee"] }).length, 1);
      assert.equal(store.searchMemoryByWords({ tenantId: owner.tenantId, userId: owner.id, words: ["x"] }).length, 0);
      assert.equal(store.updateMemory(mem.id, owner.tenantId, owner.id, { text: "Tea", importance: 0.9 })?.text, "Tea");
      assert.equal(store.updateMemory(mem.id, "wrong", owner.id, { text: "x" }), null);
      assert.equal(store.deleteMemory(mem.id, owner.tenantId, owner.id), true);
      assert.equal(store.deleteMemory(mem.id, owner.tenantId, owner.id), false);

      store.createOAuthState({ state: "s1", tenantId: owner.tenantId, userId: owner.id, provider: "google", scopes: ["a"], expiresAt: "2026-01-02T00:00:00Z" });
      assert.equal(store.consumeOAuthState("s1")?.state, "s1");
      assert.equal(store.consumeOAuthState("s1"), null);
      store.createOAuthState({ state: "s2", tenantId: owner.tenantId, userId: owner.id, provider: "google", scopes: [], expiresAt: "2020-01-01T00:00:00Z" });
      assert.equal(store.consumeOAuthState("s2"), null);

      const connector = store.upsertConnector({
        tenantId: owner.tenantId,
        userId: owner.id,
        provider: "google",
        scopes: ["calendar"],
        accessTokenEncrypted: "enc",
        accountLabel: "me",
      });
      assert.equal(store.getConnector(owner.tenantId, owner.id, "google")?.id, connector.id);
      assert.equal(store.upsertConnector({ tenantId: owner.tenantId, userId: owner.id, provider: "google", scopes: ["calendar", "mail"], status: "error" }).id, connector.id);
      assert.equal(store.listConnectors(owner.tenantId, owner.id).length, 1);
      assert.equal(store.listAllConnectors().length, 1);
      assert.equal(store.deleteConnector(owner.tenantId, owner.id, "google"), true);
      assert.equal(store.deleteConnector(owner.tenantId, owner.id, "google"), false);

      store.replaceCapabilityOverrides(employee.id, [{ capability: "chat", effect: "deny" }, { capability: "reports.read", effect: "allow" }]);
      assert.equal(store.listCapabilityOverrides(employee.id).length, 2);
      assert.equal(store.hasUserCapability(employee, "chat"), false);
      assert.equal(store.hasUserCapability(employee, "reports.read"), true);
      assert.ok(store.effectiveCapabilities(employee).includes("reports.read"));
      assert.deepEqual(store.effectiveCapabilities(owner), ["*"]);

      // setCapabilityOverride меняет только одну запись и не трогает остальные
      store.setCapabilityOverride(employee.id, "personal_chat", "allow");
      assert.equal(store.hasUserCapability(employee, "personal_chat"), true);
      assert.equal(store.hasUserCapability(employee, "chat"), false);
      assert.equal(store.hasUserCapability(employee, "reports.read"), true);
      assert.equal(store.listCapabilityOverrides(employee.id).length, 3);
      store.setCapabilityOverride(employee.id, "personal_chat", "deny");
      assert.equal(store.hasUserCapability(employee, "personal_chat"), false);
      assert.equal(store.listCapabilityOverrides(employee.id).filter((o) => o.capability === "personal_chat").length, 1);
      store.setCapabilityOverride(employee.id, "personal_chat", null);
      assert.equal(store.listCapabilityOverrides(employee.id).some((o) => o.capability === "personal_chat"), false);
      assert.equal(store.listCapabilityOverrides(employee.id).length, 2);
      assert.equal(store.hasUserCapability(employee, "reports.read"), true);

      const assignment = store.createAssignment({
        tenantId: owner.tenantId,
        createdBy: owner.id,
        assigneeUserId: employee.id,
        title: "A",
        instructions: "I",
        allowedTools: ["chat"],
        scope: { conversationId: "c1" },
      });
      assert.equal(store.getAssignment(assignment.id)?.title, "A");
      assert.equal(store.listAssignments(owner.tenantId).length, 1);
      assert.equal(store.listAssignments(owner.tenantId, employee.id).length, 1);
      assert.equal(store.listAssignmentsForUser(owner.tenantId, employee.id, "active").length, 1);
      assert.equal(store.updateAssignment(assignment.id, owner.tenantId, { status: "done", title: "B" })?.status, "done");
      assert.equal(store.updateAssignment(assignment.id, "wrong", { title: "X" }), null);
      const event = store.appendAssignmentEvent(assignment.id, owner.id, "created", { ok: true });
      assert.equal(store.listAssignmentEvents(assignment.id).length, 1);
      assert.equal(event.type, "created");

      const attachment = store.createAttachment({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "f.txt",
        mime: "text/plain",
        kind: "document",
        sizeBytes: 5,
        path: "/tmp/f.txt",
      });
      assert.equal(store.getAttachment(attachment.id)?.name, "f.txt");
      assert.equal(store.deleteAttachment(attachment.id, owner.tenantId, owner.id), true);
      assert.equal(store.deleteAttachment(attachment.id, owner.tenantId, owner.id), false);

      const voice = store.createVoiceAsset({ tenantId: owner.tenantId, userId: owner.id, kind: "input", mime: "audio/ogg", path: "/tmp/v.ogg", sizeBytes: 100, expiresAt: "2020-01-01T00:00:00Z" });
      assert.equal(store.getVoiceAsset(voice.id)?.mime, "audio/ogg");
      assert.equal(store.voiceBytesSince(owner.tenantId, owner.id, "2020-01-01T00:00:00Z"), 100);
      store.recordTtsChars(owner.tenantId, owner.id, 12.9);
      store.recordTtsChars(owner.tenantId, owner.id, 0);
      assert.equal(store.ttsCharsToday(owner.tenantId, owner.id), 12);
      assert.equal(store.queueStats().queuedTurns, 0);

      assert.equal(store.upsertAppSecret({ tenantId: owner.tenantId, userId: owner.id, name: "A", ciphertext: "enc1", host: "h", hint: "tip" }).name, "A");
      assert.equal(store.upsertAppSecret({ tenantId: owner.tenantId, userId: owner.id, name: "A", ciphertext: "enc2" }).name, "A");
      assert.equal(store.getAppSecretRecord(owner.tenantId, owner.id, "A")?.ciphertext, "enc2");
      assert.equal(store.listAppSecrets(owner.tenantId, owner.id).length, 1);
      assert.equal(store.deleteAppSecret(owner.tenantId, owner.id, "A"), true);
      assert.equal(store.deleteAppSecret(owner.tenantId, owner.id, "A"), false);

      assert.equal(store.deleteVoiceAsset(voice.id), true);
      assert.equal(store.deleteVoiceAsset(voice.id), false);
      assert.equal(store.claimDueNotifications(now.toISOString()).length, 0);
      assert.equal(store.listAudit({ limit: 0 }).length, 0);
    } finally {
      store.close();
    }
  });
});
