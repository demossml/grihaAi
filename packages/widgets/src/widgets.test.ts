import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  buildWidgetFromTemplate,
  buildWidgetRoute,
  escapeHtml,
  evaluateWidgetAccess,
  formatWidgetAnnouncement,
  isRecord,
  isValidTemplateId,
  parseWidgetRoute,
  templateDocument,
  validateWidgetDocument,
  WIDGET_LIMITS,
  type WidgetDocument,
  type WidgetRecord,
} from "./index.js";
import { createWidgetRepository, WidgetRepository } from "./repo.js";

const baseDoc = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  kind: "custom",
  title: "Test Widget",
  blocks: [{ type: "text", text: "hello" }],
  ...overrides,
});

function validDoc(): WidgetDocument {
  const result = validateWidgetDocument(baseDoc());
  assert.equal(result.ok, true);
  return result.document!;
}

function widget(overrides: Partial<WidgetRecord> = {}): WidgetRecord {
  return {
    id: "w_abc123",
    ownerUserId: "1",
    kind: "custom",
    title: "Test",
    document: validDoc(),
    access: { mode: "owner" },
    status: "active",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("guards and helpers", () => {
  it("checks records and escapes html", () => {
    assert.equal(isRecord({}), true);
    assert.equal(isRecord(null), false);
    assert.equal(isRecord([]), false);
    assert.equal(escapeHtml(`<a href="x">&'`), "&lt;a href=&quot;x&quot;&gt;&amp;'");
    assert.equal(escapeHtml(null), "");
    assert.equal(isValidTemplateId("timesheet"), true);
    assert.equal(isValidTemplateId("nope"), false);
  });

  it("builds and parses widget routes", () => {
    assert.equal(buildWidgetRoute("w_abc123"), "w_abc123");
    assert.equal(buildWidgetRoute("w_abc123", "tok-en_1!"), "w_abc123_tok-en_1");
    assert.throws(() => buildWidgetRoute("bad"), /invalid widget id/);
    assert.throws(() => buildWidgetRoute("w_abc123", "x".repeat(80)), /exceeds Telegram/);
    assert.deepEqual(parseWidgetRoute("w_abc123_tok"), { widgetId: "w_abc123", token: "tok" });
    assert.deepEqual(parseWidgetRoute(" w_abc123 "), { widgetId: "w_abc123" });
    assert.equal(parseWidgetRoute("bad"), null);
  });

  it("builds short announcements with metrics and fallback", () => {
    const document = validDoc();
    document.title = "A < B";
    document.description = "Desc";
    document.blocks = [
      { type: "metrics", items: [{ label: "M1", value: "1" }, { label: "M2", value: "2" }] },
    ];
    const text = formatWidgetAnnouncement(document, { updatedAt: "today", maxLength: 200 });
    assert.match(text, /A &lt; B/);
    assert.match(text, /Desc/);
    assert.match(text, /M1: <b>1<\/b>/);
    assert.match(text, /Обновлено: today/);
    const truncated = formatWidgetAnnouncement(document, { maxLength: 20 });
    assert.equal(truncated.length, 20);
    assert.ok(truncated.endsWith("…"));
    const noMetrics = validDoc();
    assert.match(formatWidgetAnnouncement(noMetrics), /<b>Test Widget<\/b>/);
  });
});

describe("validateWidgetDocument", () => {
  it("rejects malformed top-level fields", () => {
    assert.deepEqual(validateWidgetDocument(null), { ok: false, errors: ["document: must be an object"] });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.deepEqual(validateWidgetDocument(circular), {
      ok: false,
      errors: ["document: not JSON-serializable"],
    });
    const bad = validateWidgetDocument({
      schemaVersion: 2,
      kind: "bad",
      title: "x",
      description: "x".repeat(WIDGET_LIMITS.maxDescriptionLength + 1),
      access: "bad",
      blocks: "bad",
      actions: "bad",
      meta: "bad",
    });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.startsWith("schemaVersion")));
    assert.ok(bad.errors.some((e) => e.startsWith("kind")));
    assert.ok(bad.errors.some((e) => e.startsWith("title")));
    assert.ok(bad.errors.some((e) => e.startsWith("description")));
    assert.ok(bad.errors.includes("access: must be an object"));
    assert.ok(bad.errors.includes("blocks: must be an array"));
    assert.ok(bad.errors.includes("actions: must be an array"));
    assert.ok(bad.errors.includes("meta: must be an object"));
    const big = validateWidgetDocument({
      ...baseDoc(),
      blocks: [{ type: "text", text: "x".repeat(WIDGET_LIMITS.maxJsonBytes) }],
    });
    assert.equal(big.ok, false);
    assert.ok(big.errors.some((e) => e.includes("exceeds")));
  });

  it("validates access modes", () => {
    assert.deepEqual(validateWidgetDocument(baseDoc({ access: { mode: "owner" } })).document?.access, {
      mode: "owner",
    });
    assert.equal(validateWidgetDocument(baseDoc({ access: { mode: "nope" } })).ok, false);
    const chat = validateWidgetDocument(
      baseDoc({ access: { mode: "chat", chatId: "-100123", membership: "token" } }),
    );
    assert.equal(chat.ok, true);
    assert.deepEqual(chat.document?.access, { mode: "chat", chatId: "-100123", membership: "token" });
    const badChat = validateWidgetDocument(baseDoc({ access: { mode: "chat", chatId: "bad", membership: "other" } }));
    assert.equal(badChat.ok, false);
    assert.ok(badChat.errors.some((e) => e.includes("access.chatId")));
    assert.ok(badChat.errors.some((e) => e.includes("access.membership")));
    const users = validateWidgetDocument(baseDoc({ access: { mode: "users", userIds: ["1", 2] } }));
    assert.equal(users.ok, true);
    assert.deepEqual(users.document?.access, { mode: "users", userIds: ["1", "2"] });
    const badUsers = validateWidgetDocument(baseDoc({ access: { mode: "users", userIds: ["abc"] } }));
    assert.equal(badUsers.ok, false);
    assert.ok(badUsers.errors.some((e) => e.includes("at least one")));
    assert.ok(badUsers.errors.some((e) => e.includes("invalid user id")));
  });

  it("validates actions including duplicates and unsupported ids", () => {
    const ok = validateWidgetDocument(
      baseDoc({
        actions: [
          { id: "ack", label: "Ack", permission: "owner", variant: "secondary", confirm: " sure " },
          { id: "approve", label: "Approve", permission: "chat_member" },
        ],
      }),
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.document?.actions?.[0]?.confirm, "sure");
    const bad = validateWidgetDocument(
      baseDoc({
        actions: [
          "bad",
          { id: "bad id", label: "x", permission: "owner" },
          { id: "unknown", label: "x", permission: "owner" },
          { id: "ack", label: "x", permission: "owner" },
          { id: "ack", label: "x", permission: "owner" },
          { id: "ack", label: "", permission: "owner" },
          { id: "ack", label: "x", permission: "nope" },
          { id: "approve", label: "x", permission: "owner", variant: "nope", confirm: "x".repeat(301) },
        ],
      }),
    );
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes("must be an object")));
    assert.ok(bad.errors.some((e) => e.includes("invalid id")));
    assert.ok(bad.errors.some((e) => e.includes("unsupported action")));
    assert.ok(bad.errors.some((e) => e.includes("duplicate action")));
    assert.ok(bad.errors.some((e) => e.includes("label: required")));
    assert.ok(bad.errors.some((e) => e.includes("permission: expected")));
    assert.ok(bad.errors.some((e) => e.includes("variant: invalid")));
    assert.ok(bad.errors.some((e) => e.includes("confirm: max")));
  });

  it("validates every block type and nested tabs", () => {
    const blocks = [
      { type: "heading", text: "Header", level: 3 },
      { type: "heading", text: "Header 2", level: 1 },
      { type: "text", text: "Text" },
      { type: "metrics", items: [{ label: "Metric", value: "10", hint: "hint", tone: "success" }, { label: "M2", value: 3 }] },
      {
        type: "table",
        id: "table1",
        title: "Table",
        filterBy: ["a", "missing"],
        pageSize: 2,
        columns: [{ key: "a", label: "A", type: "number" }, { key: "b", label: "B" }],
        rows: [{ a: 1, b: null, c: true }],
      },
      { type: "bars", title: "Bars", items: [{ label: "x", value: 3, max: 10, hint: "hint" }, { label: "y", value: 2, max: 0 }] },
      { type: "callout", title: "Callout", tone: "danger", text: "Text" },
      { type: "divider" },
      {
        type: "calendar",
        id: "cal1",
        title: "Cal",
        month: "2026-01",
        weekStartsOn: 0,
        events: [{ date: "2026-01-02", title: "Event", subtitle: "sub", hours: 8, status: "ok", tone: "success", color: "#aabbcc" }],
      },
      {
        type: "tabs",
        tabs: [
          { label: "One", blocks: [{ type: "text", text: "inside" }] },
          { label: "Two", blocks: [{ type: "divider" }] },
        ],
      },
    ];
    const result = validateWidgetDocument(baseDoc({ blocks }));
    assert.equal(result.ok, true);
    assert.equal(result.document?.blocks.length, 10);
    const table = result.document?.blocks.find((b) => b.type === "table");
    assert.ok(table && table.type === "table");
    assert.deepEqual(table.filterBy, ["a"]);
    assert.equal(table.pageSize, 5);
    assert.equal(table.columns[1]?.type, "text");

    const invalid = validateWidgetDocument(
      baseDoc({
        blocks: [
          null,
          { type: "heading", text: "" },
          { type: "text", text: "" },
          { type: "metrics", items: [] },
          { type: "metrics", items: ["bad", { label: "x" }] },
          { type: "table", columns: [], rows: [] },
          { type: "table", columns: "bad", rows: [] },
          { type: "table", columns: ["bad", { key: "bad key", label: "A" }, { key: "a", label: "" }, { key: "b", label: "B", type: "bad" }], rows: "bad" },
          { type: "table", columns: [{ key: "a", label: "A" }], rows: [null, { a: "x".repeat(WIDGET_LIMITS.maxCellLength + 1) }] },
          { type: "bars", items: [] },
          { type: "bars", items: ["bad", { label: "x", value: "nope" }] },
          { type: "callout", text: "" },
          { type: "unknown" },
          { type: "calendar", events: "bad" },
          { type: "calendar", events: ["bad", { date: "bad", title: "x" }, { date: "2026-01-01", title: "" }] },
          { type: "tabs", tabs: [] },
          { type: "tabs", tabs: ["bad", { label: "", blocks: [] }, { label: "x", blocks: [{ type: "tabs", tabs: [] }] }] },
          { type: "table", columns: Array.from({ length: WIDGET_LIMITS.maxColumns + 1 }, (_, i) => ({ key: `k${i}`, label: "L" })), rows: [] },
          { type: "table", columns: [{ key: "a", label: "A" }], rows: Array.from({ length: WIDGET_LIMITS.maxRows + 1 }, () => ({ a: 1 })) },
        ],
      }),
    );
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some((e) => e.includes("must be an object")));
    assert.ok(invalid.errors.some((e) => e.includes("heading")) || invalid.errors.some((e) => e.includes("text: required")));
    assert.ok(invalid.errors.some((e) => e.includes("unsupported block")));
    assert.ok(invalid.errors.some((e) => e.includes("nested tabs")));
    assert.ok(invalid.errors.some((e) => e.includes("max")));
    assert.ok(invalid.errors.some((e) => e.includes("cell too long")));
  });

  it("validates metadata and descriptions", () => {
    const ok = validateWidgetDocument(
      baseDoc({
        description: "  desc  ",
        meta: { template: "timesheet", sourceTool: "tool", expiresAt: "2026-01-01T00:00:00Z" },
      }),
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.document?.description, "desc");
    assert.equal(ok.document?.meta?.template, "timesheet");
    assert.equal(ok.document?.meta?.expiresAt, "2026-01-01T00:00:00.000Z");
    const bad = validateWidgetDocument(
      baseDoc({ description: 4, meta: { template: "bad", expiresAt: "not-date" } }),
    );
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes("description")));
    assert.ok(bad.errors.some((e) => e.includes("meta.expiresAt")));
    assert.equal(validateWidgetDocument(baseDoc({ meta: { template: "custom" } })).ok, true);
  });
});

describe("templates", () => {
  it("builds timesheet template with rows, metrics and actions", () => {
    const result = buildWidgetFromTemplate("timesheet", {
      rows: [
        { date: "2026-01-01", employee: "A", shift: "Day", hours: 8, overtime: 1, status: "pending" },
        { date: "bad", employee: "A", hours: 4, status: "ok" },
        "bad",
      ],
      title: "My sheet",
      description: "desc",
      chatId: "-100",
      expiresAt: "2026-12-31T00:00:00Z",
      updatedAt: "now",
      allowApprove: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.document?.kind, "timesheet");
    assert.equal(result.document?.title, "My sheet");
    assert.equal(result.document?.access?.mode, "chat");
    const text = JSON.stringify(result.document);
    assert.ok(text.includes("timesheet.approve"));
    assert.ok(text.includes("Ожидают"));
    assert.ok(text.includes("Данные обновлены now"));

    const noApprove = buildWidgetFromTemplate("timesheet", {
      rows: [],
      allowApprove: false,
      metrics: [{ label: "X", value: "1" }],
    });
    assert.equal(noApprove.ok, true);
    assert.equal(noApprove.document?.actions, undefined);
    assert.ok(!JSON.stringify(noApprove.document).includes("timesheet.approve"));
  });

  it("builds finance, approvals, tasks and report templates", () => {
    const finance = buildWidgetFromTemplate("finance", {
      total: 150,
      budget: 100,
      currency: "USD",
      categories: [{ name: "Food", amount: 50 }, "bad"],
      updatedAt: "now",
    });
    assert.equal(finance.ok, true);
    assert.ok(JSON.stringify(finance.document).includes("Бюджет"));
    assert.ok(JSON.stringify(finance.document).includes("danger"));

    const approvals = buildWidgetFromTemplate("approvals", {
      items: [{ title: "A", status: "pending", id: "1" }, { title: "B", status: "done" }, null],
      allowActions: true,
    });
    assert.equal(approvals.ok, true);
    assert.ok(JSON.stringify(approvals.document).includes("approve"));
    const approvalsNoActions = buildWidgetFromTemplate("approvals", { items: [], allowActions: false });
    assert.equal(approvalsNoActions.ok, true);
    assert.equal(approvalsNoActions.document?.actions, undefined);

    const tasks = buildWidgetFromTemplate("tasks", {
      items: [{ title: "T", status: "open", due: "2026-01-01" }, { title: "Done", status: "done" }],
    });
    assert.equal(tasks.ok, true);
    assert.ok(JSON.stringify(tasks.document).includes("Открытых"));

    const report = buildWidgetFromTemplate("report", {
      metrics: [{ label: "M", value: "1" }],
      columns: [{ key: "a", label: "A" }],
      rows: [{ a: 1 }],
    });
    assert.equal(report.ok, true);
    assert.equal(report.document?.blocks.length, 2);
    const reportPlain = buildWidgetFromTemplate("report", { columns: [{ key: "a", label: "A" }], rows: [] });
    assert.equal(reportPlain.ok, true);
    assert.equal(reportPlain.document?.blocks.length, 1);

    assert.deepEqual(buildWidgetFromTemplate("finance", "bad"), {
      ok: false,
      errors: ["template input: must be an object"],
    });
    assert.equal(templateDocument("tasks", tasks.document!).meta?.template, "tasks");
  });
});

describe("evaluateWidgetAccess", () => {
  const now = new Date("2026-01-01T12:00:00.000Z");

  it("checks status, expiration and owner access", () => {
    assert.equal(
      evaluateWidgetAccess({ widget: widget({ status: "revoked" }), viewerUserId: "1", now }).reason,
      "widget_revoked",
    );
    assert.equal(
      evaluateWidgetAccess({ widget: widget({ status: "expired" }), viewerUserId: "1", now }).reason,
      "widget_expired",
    );
    assert.equal(
      evaluateWidgetAccess({ widget: widget({ expiresAt: "2026-01-01T11:59:59Z" }), viewerUserId: "1", now }).reason,
      "widget_expired",
    );
    assert.equal(
      evaluateWidgetAccess({ widget: widget({ status: "archived" as unknown as WidgetRecord["status"] }), viewerUserId: "1", now }).reason,
      "widget_inactive",
    );
    const owner = evaluateWidgetAccess({ widget: widget(), viewerUserId: "1", now });
    assert.equal(owner.allow, true);
    assert.equal(owner.reason, "owner");
    assert.equal(owner.canAct, true);
    const explicitOwner = evaluateWidgetAccess({ widget: widget(), viewerUserId: "2", isOwner: true, now });
    assert.equal(explicitOwner.allow, true);
    assert.equal(explicitOwner.isOwner, true);
  });

  it("evaluates owner-only, users and chat access", () => {
    const ownerOnly = evaluateWidgetAccess({
      widget: widget({ access: { mode: "owner" } }),
      viewerUserId: "2",
      now,
    });
    assert.deepEqual(
      { allow: ownerOnly.allow, reason: ownerOnly.reason, canAct: ownerOnly.canAct },
      { allow: false, reason: "owner_only", canAct: false },
    );

    const users = widget({ access: { mode: "users", userIds: ["2"] } });
    assert.equal(evaluateWidgetAccess({ widget: users, viewerUserId: "2", now }).reason, "user_allowlist");
    assert.equal(evaluateWidgetAccess({ widget: users, viewerUserId: "3", now }).reason, "not_in_allowlist");

    const chat = widget({ access: { mode: "chat", chatId: "-1", membership: "strict" } });
    assert.equal(evaluateWidgetAccess({ widget: chat, viewerUserId: "2", now }).reason, "launch_token_required");
    assert.equal(
      evaluateWidgetAccess({ widget: chat, viewerUserId: "2", launchTokenValid: true, now }).reason,
      "membership_unverified",
    );
    assert.equal(
      evaluateWidgetAccess({
        widget: chat,
        viewerUserId: "2",
        launchTokenValid: true,
        membership: { isMember: false },
        now,
      }).reason,
      "not_chat_member",
    );
    const member = evaluateWidgetAccess({
      widget: chat,
      viewerUserId: "2",
      launchTokenValid: true,
      membership: { isMember: true, isAdmin: true },
      actionPermission: "chat_admin",
      now,
    });
    assert.deepEqual(
      { allow: member.allow, reason: member.reason, isMember: member.isMember, isAdmin: member.isAdmin, canAct: member.canAct },
      { allow: true, reason: "chat_member", isMember: true, isAdmin: true, canAct: true },
    );
    assert.equal(
      evaluateWidgetAccess({
        widget: chat,
        viewerUserId: "2",
        launchTokenValid: true,
        membership: { isMember: true },
        actionPermission: "chat_admin",
        now,
      }).canAct,
      false,
    );
    assert.equal(
      evaluateWidgetAccess({
        widget: chat,
        viewerUserId: "2",
        launchTokenValid: true,
        membership: { isMember: true },
        actionPermission: "owner",
        now,
      }).canAct,
      false,
    );

    const noChat = widget({ access: { mode: "chat", membership: "strict" } });
    assert.equal(
      evaluateWidgetAccess({ widget: noChat, viewerUserId: "2", launchTokenValid: true, now }).reason,
      "chat_not_bound",
    );
    const tokenChat = widget({ access: { mode: "chat", chatId: "-1", membership: "token" } });
    assert.equal(
      evaluateWidgetAccess({ widget: tokenChat, viewerUserId: "2", launchTokenValid: true, now }).reason,
      "chat_link",
    );
    assert.equal(
      evaluateWidgetAccess({ widget: tokenChat, viewerUserId: "2", launchTokenValid: false, now }).reason,
      "launch_token_required",
    );
    assert.equal(
      evaluateWidgetAccess({ widget: tokenChat, viewerUserId: "2", launchTokenValid: true, membership: null, now }).allow,
      true,
    );
    assert.equal(
      evaluateWidgetAccess({ widget: chat, viewerUserId: "2", launchTokenValid: true, membership: null, now }).reason,
      "membership_unverified",
    );
    const memberWithoutToken = evaluateWidgetAccess({
      widget: chat,
      viewerUserId: "2",
      launchTokenValid: false,
      membership: { isMember: true },
      now,
    });
    assert.equal(memberWithoutToken.reason, "launch_token_required");
  });
});

describe("WidgetRepository", () => {
  let dir: string;
  let dbPath: string;
  let repo: WidgetRepository;
  let clock: Date;

  const setup = () => {
    dir = mkdtempSync(join(tmpdir(), "griha-widgets-"));
    dbPath = join(dir, "widgets.sqlite");
    clock = new Date("2026-01-01T00:00:00.000Z");
    repo = new WidgetRepository(dbPath, () => clock);
  };

  it("creates, lists, updates, revokes and deletes widgets", () => {
    setup();
    try {
      assert.throws(() => repo.create({ ownerUserId: "1", document: { schemaVersion: 1, kind: "custom", title: "x", blocks: [] } }), /widget_invalid/);
      const created = repo.create({
        ownerUserId: "1",
        workspaceId: "ws1",
        document: validDoc(),
        expiresAt: "2026-12-31T00:00:00.000Z",
      });
      assert.match(created.id, /^w_[a-f0-9]{12}$/);
      assert.equal(created.access.mode, "owner");
      assert.equal(created.version, 1);
      assert.equal(created.expiresAt, "2026-12-31T00:00:00.000Z");
      assert.equal(repo.get("missing"), null);
      assert.equal(repo.list("1").length, 1);
      assert.equal(repo.list("2").length, 0);
      assert.equal(repo.list(undefined, 0).length, 1);
      assert.equal(repo.list(undefined, 10000).length, 1);

      const chat = repo.create({
        ownerUserId: "1",
        document: validDoc(),
        // create validates access from document
      });
      assert.equal(chat.access.mode, "owner");
      const chatDoc = validateWidgetDocument(
        baseDoc({ access: { mode: "chat", chatId: "-100", membership: "token" }, meta: { expiresAt: "2026-06-01T00:00:00Z" } }),
      ).document!;
      const chatWidget = repo.create({ ownerUserId: "1", document: chatDoc });
      assert.deepEqual(chatWidget.access, { mode: "chat", chatId: "-100", membership: "token" });
      assert.equal(chatWidget.expiresAt, "2026-06-01T00:00:00.000Z");
      const usersDoc = validateWidgetDocument(
        baseDoc({ access: { mode: "users", userIds: ["7"] } }),
      ).document!;
      const usersWidget = repo.create({ ownerUserId: "1", document: usersDoc });
      assert.deepEqual(usersWidget.access, { mode: "users", userIds: ["7"] });

      const updated = repo.update(created.id, "1", {
        document: validateWidgetDocument(baseDoc({ title: "Updated" })).document!,
        expiresAt: null,
        status: "expired",
      });
      assert.equal(updated?.version, 2);
      assert.equal(updated?.title, "Updated");
      assert.equal(updated?.expiresAt, undefined);
      assert.equal(updated?.status, "expired");
      assert.equal(repo.update("missing", "1", {}), null);
      assert.throws(() => repo.update(created.id, "2", {}), /widget_forbidden/);
      assert.throws(
        () => repo.update(created.id, "1", { document: { schemaVersion: 2 } as unknown as WidgetDocument }),
        /widget_invalid/,
      );

      const revoked = repo.revoke(created.id, "1");
      assert.equal(revoked?.status, "revoked");
      assert.equal(repo.revoke("missing", "1"), null);
      assert.equal(repo.delete(created.id, "2"), false);
      assert.equal(repo.delete(created.id, "1"), true);
      assert.equal(repo.get(created.id), null);
      assert.equal(repo.delete(created.id, "1"), false);

      // corrupted access_json fallback branches
      repo.create({ ownerUserId: "1", document: usersDoc });
      const raw = new Database(dbPath);
      raw.prepare("UPDATE widgets SET access_json = 'not-json' WHERE access_mode = 'users'").run();
      raw.close();
      assert.deepEqual(repo.list("1").find((w) => w.access.mode === "users")?.access, {
        mode: "users",
        userIds: [],
      });
    } finally {
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tracks messages, events, tokens and idempotent action results", () => {
    setup();
    try {
      const w = repo.create({ ownerUserId: "1", document: validDoc() });
      const msg = repo.addMessage({ widgetId: w.id, chatId: "-1", chatType: "group", messageId: 42, buttonKind: "web_app" });
      assert.equal(msg.messageId, 42);
      assert.equal(repo.listMessages(w.id).length, 1);
      repo.recordEvent(w.id, undefined, "opened", { x: 1 });
      const events = repo.listEvents(w.id, 200);
      assert.equal(events.length, 2); // created + opened
      assert.deepEqual(events.find((e) => e.event === "opened")?.payload, { x: 1 });
      assert.equal(repo.listEvents(w.id, 0).length, 1);

      const token = repo.issueAccessToken(w.id, "-1", 1);
      assert.equal(repo.validateAccessToken(w.id, "-1", token.token), true);
      assert.equal(repo.validateAccessToken(w.id, "-1", undefined), false);
      assert.equal(repo.validateAccessToken(w.id, "-2", token.token), false);
      assert.equal(repo.validateAccessToken(w.id, "-1", "wrong"), false);
      clock = new Date("2026-01-01T02:00:00.000Z");
      assert.equal(repo.validateAccessToken(w.id, "-1", token.token), false);
      const token2 = repo.issueAccessToken(w.id, null, 1);
      clock = new Date("2026-01-01T00:00:00.000Z");
      assert.equal(repo.validateAccessToken(w.id, "-1", token2.token), true);
      repo.revokeTokens(w.id);
      assert.equal(repo.validateAccessToken(w.id, "-1", token2.token), false);

      assert.equal(repo.getActionResult(w.id, "ack", "k"), null);
      repo.saveActionResult(w.id, "ack", "k", { ok: true });
      assert.deepEqual(repo.getActionResult(w.id, "ack", "k"), { ok: true });
      const rawDb = new Database(dbPath);
      rawDb.prepare("UPDATE widget_action_results SET result_json = 'bad' WHERE widget_id = ?").run(w.id);
      rawDb.close();
      assert.equal(repo.getActionResult(w.id, "ack", "k"), null);
    } finally {
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles corrupt document_json fallback and events without payload", () => {
    setup();
    try {
      const w = repo.create({ ownerUserId: "1", document: validDoc() });
      const rawDb = new Database(dbPath);
      rawDb.prepare("UPDATE widgets SET document_json = 'not-json' WHERE id = ?").run(w.id);
      rawDb.close();
      const loaded = repo.get(w.id);
      assert.equal(loaded?.document.kind, "custom");
      assert.equal(loaded?.document.title, "Test Widget");
      // corrupt chat access_json fallback branch
      repo.update(w.id, "1", {
        document: validateWidgetDocument(baseDoc({ access: { mode: "chat", chatId: "-5" } })).document!,
      });
      const rawChat = new Database(dbPath);
      rawChat.prepare("UPDATE widgets SET access_json = 'not-json' WHERE id = ?").run(w.id);
      rawChat.close();
      assert.deepEqual(repo.get(w.id)?.access, { mode: "chat", chatId: "-5", membership: "strict" });
      // restore and exercise chat/users parsing success branches
      repo.update(w.id, "1", {
        document: validateWidgetDocument(baseDoc({ access: { mode: "chat", chatId: "-5", membership: "strict" } })).document!,
      });
      assert.deepEqual(repo.get(w.id)?.access, { mode: "chat", chatId: "-5", membership: "strict" });
      repo.update(w.id, "1", {
        document: validateWidgetDocument(baseDoc({ access: { mode: "users", userIds: ["5"] } })).document!,
      });
      assert.deepEqual(repo.get(w.id)?.access, { mode: "users", userIds: ["5"] });
      repo.recordEvent(w.id, "1", "no_payload");
      const event = repo.listEvents(w.id).find((e) => e.event === "no_payload");
      assert.equal(event?.payload, undefined);
      assert.equal(event?.actorUserId, "1");
    } finally {
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
