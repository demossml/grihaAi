import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { createHmac } from "node:crypto";
import { createApp } from "./index.js";
import { buildSignedInitData } from "./mini-app/auth.js";

const BOT_TOKEN = "123456:TEST_BOT_TOKEN";
const OWNER_ID = "777000111";
const KEY = "test-admin-key";

let home = "";
let dir = "";
let app = createApp({
  apiKey: KEY,
  miniApp: { auth: { botToken: BOT_TOKEN, ownerUserId: OWNER_ID } },
});

function initDataFor(userId: string, authDate?: number): string {
  return buildSignedInitData({
    botToken: BOT_TOKEN,
    user: { id: userId, first_name: "Owner", username: "owner" },
    ...(authDate ? { authDate } : {}),
  });
}

async function authAs(userId: string): Promise<string> {
  const res = await app.request("/api/mini/auth/telegram", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData: initDataFor(userId) }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token: string };
  return body.token;
}

async function authed(pathname: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const bearer = token ?? (await authAs(OWNER_ID));
  return app.request(pathname, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearer}`,
      ...(init.headers ?? {}),
    },
  });
}

function writeConfig(): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      provider: "deepseek",
      model: "deepseek-chat",
      apiKey: "sk-test-secret",
      ownerUserId: OWNER_ID,
      aclMode: "closed",
      setupCompletedAt: "2026-01-01T00:00:00.000Z",
      telegram: { botToken: BOT_TOKEN },
      style: { tone: "neutral", length: "balanced", language: "auto", emoji: "normal", address: "you" },
      documents: { provider: "stub", defaultCurrency: "RUB" },
    }),
  );
  fs.writeFileSync(
    path.join(dir, "telegram.sqlite"),
    "",
  );
  fs.rmSync(path.join(dir, "telegram.sqlite"), { force: true });
  const db = new Database(path.join(dir, "telegram.sqlite"));
  db.exec(`
    CREATE TABLE chats (
      chat_id TEXT PRIMARY KEY, chat_type TEXT, chat_title TEXT, username TEXT, workspace_id TEXT,
      status TEXT, visibility_mode TEXT, scenario TEXT, preset_id TEXT, added_by_user_id TEXT,
      capabilities_json TEXT, migrated_from TEXT, migrated_to TEXT, created_at TEXT, updated_at TEXT,
      last_seen_at TEXT
    );
    CREATE TABLE user_rules (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, chat_id TEXT, owner_user_id TEXT, text TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'soft', rule_class TEXT, rule_key TEXT, rule_value TEXT,
      source TEXT, created_by TEXT, priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE chat_policy (
      chat_id TEXT PRIMARY KEY, version INTEGER, source TEXT, created_by TEXT, policy_json TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE chat_policy_history (
      id INTEGER PRIMARY KEY, chat_id TEXT, version INTEGER, source TEXT, created_by TEXT, policy_json TEXT, created_at TEXT
    );
    CREATE TABLE chat_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT, kind TEXT, update_id TEXT, actor_id TEXT, payload_json TEXT, created_at TEXT
    );
  `);
  db.prepare(`INSERT INTO chats (chat_id, chat_type, chat_title, status, visibility_mode, preset_id, capabilities_json, created_at, updated_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run("-1001", "supergroup", "ЦЕХ НИКОЛАЕВА", "active", "mentions_only", "secretary", JSON.stringify({ botIsAdmin: true, botCanReadAll: true }), "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z", "2026-12-17T11:00:00Z");
  db.prepare(`INSERT INTO chats (chat_id, chat_type, chat_title, status, visibility_mode, preset_id, capabilities_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run("-1002", "supergroup", "6.7 Багратиона", "active", "mentions_only", "team", JSON.stringify({ botIsAdmin: false, botCanReadAll: false }), "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  db.prepare(`INSERT INTO chats (chat_id, chat_type, chat_title, status, visibility_mode, preset_id, capabilities_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run("-1003", "supergroup", "Рабочая группа 6.7", "pending", "mentions_only", null, JSON.stringify({ botIsAdmin: true, botCanReadAll: true }), "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  const insertRule = db.prepare(`INSERT INTO user_rules (id, scope, chat_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insertRule.run("r-require", "chat", "-1001", "require_mention = true", "hard", "restriction", "require_mention", "true", "preset:secretary", "owner", 100, 1, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  insertRule.run("r-reply", "chat", "-1001", "reply_to_bot = true", "hard", "restriction", "reply_to_bot", "true", "preset:secretary", "owner", 100, 1, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  insertRule.run("r-style", "chat", "-1001", "style = concise", "soft", "preference", "style", "\"concise\"", "preset:secretary", "owner", 100, 1, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  db.close();

  const mem = new Database(path.join(dir, "group-memory.sqlite"));
  mem.exec(`
    CREATE TABLE group_memory_settings (chat_id TEXT PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'decisions_only', updated_at TEXT NOT NULL);
    CREATE TABLE group_memory_items (id TEXT PRIMARY KEY, chat_id TEXT, kind TEXT, text TEXT, status TEXT, owner TEXT, due_at TEXT, confidence REAL, created_at TEXT, updated_at TEXT);
  `);
  mem.prepare(`INSERT INTO group_memory_items VALUES (?,?,?,?,?,?,?,?,?,?)`).run("m1", "-1001", "decision", "Решили открываться в 9", "confirmed", null, null, 0.9, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  mem.close();

  const mod = new Database(path.join(dir, "moderation.sqlite"));
  mod.exec(`
    CREATE TABLE moderation_rules (id TEXT PRIMARY KEY, workspace_id TEXT, chat_id TEXT, kind TEXT, pattern TEXT, threshold INTEGER, window_seconds INTEGER, action TEXT, enabled INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE moderation_decisions (id TEXT PRIMARY KEY, workspace_id TEXT, chat_id TEXT, thread_id TEXT, message_id TEXT, user_id TEXT, rule_id TEXT, reason TEXT, action TEXT, status TEXT, dry_run INTEGER, created_at TEXT, decided_by TEXT, decided_at TEXT, executed_at TEXT);
    CREATE TABLE moderation_audit (id TEXT PRIMARY KEY, workspace_id TEXT, chat_id TEXT, decision_id TEXT, action TEXT, actor TEXT, dry_run INTEGER, ok INTEGER, created_at TEXT);
  `);
  mod.prepare(`INSERT INTO moderation_rules VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run("mr1", "ws", "-1001", "links", null, null, null, "delete", 1, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  mod.prepare(`INSERT INTO moderation_decisions (id, workspace_id, chat_id, message_id, user_id, rule_id, reason, action, status, dry_run, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run("md1", "ws", "-1001", "m100", "555", "mr1", "link", "delete", "queued", 1, "2026-12-17T10:05:00Z");
  mod.close();

  const hand = new Database(path.join(dir, "handoffs.sqlite"));
  hand.exec(`CREATE TABLE handoffs (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, chat_id TEXT NOT NULL, thread_id TEXT, user_id TEXT, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', assignee TEXT, sla_due_at TEXT, note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
  hand.prepare(`INSERT INTO handoffs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run("h1", "ws", "-1001", null, "555", "Вопрос по поставке", "open", null, "2026-12-17T18:00:00Z", null, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
  hand.close();

  const appr = new Database(path.join(dir, "approvals.sqlite"));
  appr.exec(`CREATE TABLE approval_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL, action TEXT NOT NULL, action_class TEXT NOT NULL, target TEXT, args_json TEXT, status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT, created_at TEXT NOT NULL, resolved_at TEXT, authorized_approver_ids TEXT, allow_self_approve INTEGER NOT NULL DEFAULT 1, action_hash TEXT, chat_id TEXT, message_id TEXT, payload_json TEXT, resume_state_json TEXT, consumed_at TEXT);`);
  appr.prepare(`INSERT INTO approval_requests (id, user_id, session_id, action, action_class, target, args_json, status, expires_at, created_at, allow_self_approve, action_hash, chat_id, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run("a1", OWNER_ID, "s1", "send_report", "external_send", "chat:-1002", JSON.stringify({ file: "report.pdf" }), "pending", "2099-01-01T00:00:00.000Z", "2026-12-17T10:00:00Z", 1, "hash1", "-1002", JSON.stringify({ risk: "high" }));
  appr.close();

  const proposals = path.join(dir, "skill-proposals");
  fs.mkdirSync(proposals, { recursive: true });
  fs.writeFileSync(path.join(proposals, "p1.json"), JSON.stringify({ id: "p1", title: "Улучшить отчёты", status: "pending", createdAt: "2026-12-17T10:00:00Z", summary: "Формат отчёта" }));

  // Keep event timestamps inside the 24h/7d insights windows regardless of when tests run.
  const recent = new Date(Date.now() - 60_000).toISOString();
  for (const [file, statements] of [
    ["group-memory.sqlite", ["UPDATE group_memory_items SET created_at=?, updated_at=?"]],
    ["moderation.sqlite", ["UPDATE moderation_decisions SET created_at=?"]],
    ["handoffs.sqlite", ["UPDATE handoffs SET created_at=?, updated_at=?"]],
    ["approvals.sqlite", ["UPDATE approval_requests SET created_at=?"]],
  ] as const) {
    const db = new Database(path.join(dir, file));
    for (const sql of statements) {
      const placeholders = (sql.match(/\?/g) ?? []).length;
      db.prepare(sql).run(...Array.from({ length: placeholders }, () => recent));
    }
    db.close();
  }
}

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-mini-"));
  process.env.GRISH_AI_HOME = home;
  dir = path.join(home, ".grish-ai");
  writeConfig();
  app = createApp({
    apiKey: KEY,
    miniApp: { auth: { botToken: BOT_TOKEN, ownerUserId: OWNER_ID } },
  });
});

after(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("Mini App auth", () => {
  it("rejects missing initData and non-owner", async () => {
    const empty = await app.request("/api/mini/auth/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData: "" }),
    });
    assert.equal(empty.status, 401);
    const other = await app.request("/api/mini/auth/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData: initDataFor("999888777") }),
    });
    assert.equal(other.status, 403);
    const bad = await app.request("/api/mini/auth/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData: "auth_date=1&user=%7B%22id%22%3A777000111%7D&hash=deadbeef" }),
    });
    assert.equal(bad.status, 401);
  });

  it("accepts initData that includes the signature field in data-check-string", async () => {
    const params = new URLSearchParams();
    params.set("auth_date", String(Math.floor(Date.now() / 1000)));
    params.set("signature", "third-party-signature");
    params.set("user", JSON.stringify({ id: Number(OWNER_ID), first_name: "Owner" }));
    const check = [...params.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join("\n");
    const secret = createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
    params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
    const res = await app.request("/api/mini/auth/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData: params.toString() }),
    });
    assert.equal(res.status, 200);
  });

  it("issues owner token and protects /me", async () => {
    const token = await authAs(OWNER_ID);
    const me = await authed("/api/mini/me", {}, token);
    assert.equal(me.status, 200);
    const pultMe = await app.request("/pult/api/mini/me", { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(pultMe.status, 200);
    const body = (await me.json()) as { me: { userId: string; role: string } };
    assert.equal(body.me.userId, OWNER_ID);
    assert.equal(body.me.role, "owner");
    assert.equal((await app.request("/api/mini/me")).status, 401);
    assert.equal((await app.request("/api/mini/me", { headers: { Authorization: "Bearer bad.token" } })).status, 401);
  });
});

describe("Mini App chats, settings and simulator", () => {
  it("lists chats and resolves effective settings with sources", async () => {
    const res = await authed("/api/mini/chats");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { chats: Array<{ chatId: string; title: string; behaviorSummary: string }> };
    assert.equal(body.chats.length, 3);
    const detailRes = await authed("/api/mini/chats/-1001");
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as { detail: { revision: string; settings: Array<{ id: string; value: unknown; source: string; sourceLabel: string }> } };
    const requireMention = detail.detail.settings.find((s) => s.id === "require_mention");
    assert.equal(requireMention?.value, true);
    assert.equal(requireMention?.source, "preset");
    const style = detail.detail.settings.find((s) => s.id === "style");
    assert.equal(style?.value, "concise");
  });

  it("updates settings, rejects stale revision and supports undo", async () => {
    const first = await authed("/api/mini/chats/-1001");
    const detail = (await first.json()) as { detail: { revision: string } };
    const patch = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: detail.detail.revision, changes: [{ id: "require_mention", value: false }] }),
    });
    assert.equal(patch.status, 200);
    const patched = (await patch.json()) as { detail: { revision: string; settings: Array<{ id: string; value: unknown; source: string }> }; undoToken: string };
    const updated = patched.detail.settings.find((s) => s.id === "require_mention");
    assert.equal(updated?.value, false);
    assert.equal(updated?.source, "chat");

    const stale = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: detail.detail.revision, changes: [{ id: "require_mention", value: true }] }),
    });
    assert.equal(stale.status, 409);

    const undo = await authed("/api/mini/undo", { method: "POST", body: JSON.stringify({ undoToken: patched.undoToken }) });
    assert.equal(undo.status, 200);
    const undone = (await undo.json()) as { detail: { settings: Array<{ id: string; value: unknown; source: string }> } };
    const restored = undone.detail.settings.find((s) => s.id === "require_mention");
    assert.equal(restored?.value, true);
    assert.equal(restored?.source, "preset");

    const reset = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: (undone as unknown as { detail: { revision: string } }).detail.revision, changes: [{ id: "moderationMode", value: "ask" }] }),
    });
    assert.equal(reset.status, 200);
    const auto = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: ((await reset.json()) as { detail: { revision: string } }).detail.revision, changes: [{ id: "moderationMode", value: "auto" }] }),
    });
    assert.equal(auto.status, 409);
  });

  it("restores preset baseline on reset and binds only-owner mode to the real owner id", async () => {
    const first = await authed("/api/mini/chats/-1001");
    const detail = (await first.json()) as { detail: { revision: string } };
    const override = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: detail.detail.revision, changes: [{ id: "require_mention", value: false }] }),
    });
    assert.equal(override.status, 200);
    const overridden = (await override.json()) as { detail: { revision: string } };
    const reset = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: overridden.detail.revision, changes: [{ id: "require_mention", reset: true }] }),
    });
    assert.equal(reset.status, 200);
    const afterReset = (await reset.json()) as { detail: { revision: string; settings: Array<{ id: string; value: unknown; source: string }> } };
    const requireMention = afterReset.detail.settings.find((s) => s.id === "require_mention");
    assert.equal(requireMention?.value, true);
    assert.equal(requireMention?.source, "preset");
    const db = new Database(path.join(dir, "telegram.sqlite"), { readonly: true });
    try {
      const row = db.prepare(`SELECT rule_value, source FROM user_rules WHERE chat_id = ? AND rule_key = 'require_mention'`).get("-1001") as { rule_value: string; source: string } | undefined;
      assert.equal(row?.rule_value, "true");
      assert.equal(row?.source, "preset:secretary");
    } finally {
      db.close();
    }

    const onlyOwner = await authed("/api/mini/chats/-1001/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: afterReset.detail.revision, changes: [{ id: "only_my_messages", value: true }] }),
    });
    assert.equal(onlyOwner.status, 200);
    const db2 = new Database(path.join(dir, "telegram.sqlite"), { readonly: true });
    try {
      const row = db2.prepare(`SELECT rule_value FROM user_rules WHERE chat_id = ? AND rule_key = 'only_my_messages_user_id'`).get("-1001") as { rule_value: string } | undefined;
      assert.equal(row?.rule_value, JSON.stringify(OWNER_ID));
    } finally {
      db2.close();
    }
  });

  it("applies only_me with the raw Telegram owner id", async () => {
    const first = await authed("/api/mini/chats/-1003");
    const detail = (await first.json()) as { detail: { revision: string } };
    const applied = await authed("/api/mini/chats/-1003/preset", {
      method: "POST",
      body: JSON.stringify({ presetId: "only_me", revision: detail.detail.revision }),
    });
    assert.equal(applied.status, 200);
    const db = new Database(path.join(dir, "telegram.sqlite"), { readonly: true });
    try {
      const row = db.prepare(`SELECT rule_value FROM user_rules WHERE chat_id = ? AND rule_key = 'only_my_messages_user_id'`).get("-1003") as { rule_value: string } | undefined;
      assert.equal(row?.rule_value, JSON.stringify(OWNER_ID));
    } finally {
      db.close();
    }
  });

  it("simulates mention rule and blocks shared_group without rights", async () => {
    const noMention = await authed("/api/mini/chats/-1001/simulate", {
      method: "POST",
      body: JSON.stringify({ text: "привет", flags: { mention: false, reply: false, owner: true } }),
    });
    assert.equal(noMention.status, 200);
    const silent = (await noMention.json()) as { decision: string; reason: string };
    assert.equal(silent.decision, "silent");
    assert.equal(silent.reason, "require_mention");

    const mention = await authed("/api/mini/chats/-1001/simulate", {
      method: "POST",
      body: JSON.stringify({ text: "@griha привет", flags: { mention: true, reply: false, owner: true } }),
    });
    const reply = (await mention.json()) as { decision: string };
    assert.equal(reply.decision, "reply");

    const first = await authed("/api/mini/chats/-1002");
    const detail = (await first.json()) as { detail: { revision: string } };
    const vis = await authed("/api/mini/chats/-1002/settings", {
      method: "PATCH",
      body: JSON.stringify({ revision: detail.detail.revision, changes: [{ id: "visibility", value: "shared_group" }] }),
    });
    assert.equal(vis.status, 200);
    const sim = await authed("/api/mini/chats/-1002/simulate", {
      method: "POST",
      body: JSON.stringify({ text: "привет", flags: { mention: true, reply: false, owner: true } }),
    });
    const blocked = (await sim.json()) as { decision: string; reason: string };
    assert.equal(blocked.decision, "silent");
    assert.equal(blocked.reason, "visibility-needs-admin");
  });

  it("previews and applies presets, migrating a pending chat to active", async () => {
    const first = await authed("/api/mini/chats/-1003");
    const detail = (await first.json()) as { detail: { revision: string; chat: { status: string } } };
    const preview = await authed("/api/mini/chats/-1003/preset/preview", {
      method: "POST",
      body: JSON.stringify({ presetId: "team" }),
    });
    assert.equal(preview.status, 200);
    const previewBody = (await preview.json()) as { preset: { id: string }; changes: unknown[] };
    assert.equal(previewBody.preset.id, "team");
    assert.ok(previewBody.changes.length > 0);

    const applied = await authed("/api/mini/chats/-1003/preset", {
      method: "POST",
      body: JSON.stringify({ presetId: "team", revision: detail.detail.revision }),
    });
    assert.equal(applied.status, 200);
    const body = (await applied.json()) as { detail: { chat: { status: string; presetId: string }; settings: Array<{ id: string; value: unknown; source: string }> } };
    assert.equal(body.detail.chat.status, "active");
    assert.equal(body.detail.chat.presetId, "team");
    assert.equal(body.detail.settings.find((s) => s.id === "style")?.value, "formal");
    assert.equal(body.detail.settings.find((s) => s.id === "style")?.source, "preset");
  });

  it("creates, toggles and deletes custom rules", async () => {
    const added = await authed("/api/mini/chats/-1001/rules", {
      method: "POST",
      body: JSON.stringify({ text: "Не использовать канцелярит", kind: "soft" }),
    });
    assert.equal(added.status, 200);
    const rule = ((await added.json()) as { rule: { id: string } }).rule;
    const toggled = await authed(`/api/mini/chats/-1001/rules/${rule.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(toggled.status, 200);
    assert.equal(((await toggled.json()) as { rule: { enabled: boolean } }).rule.enabled, false);
    const detailRes = await authed("/api/mini/chats/-1001");
    const detail = (await detailRes.json()) as { detail: { customRules: Array<{ id: string }> } };
    assert.ok(detail.detail.customRules.some((r) => r.id === rule.id));
    const removed = await authed(`/api/mini/chats/-1001/rules/${rule.id}`, { method: "DELETE" });
    assert.equal(removed.status, 200);
  });
});

describe("Mini App assistant, inbox, memory and diagnostics", () => {
  it("reads and updates assistant style with revision check", async () => {
    const first = await authed("/api/mini/assistant");
    const body = (await first.json()) as { assistant: { revision: string; settings: { style: { tone: string } } } };
    assert.equal(body.assistant.settings.style.tone, "neutral");
    const patch = await authed("/api/mini/assistant", {
      method: "PATCH",
      body: JSON.stringify({ revision: body.assistant.revision, patch: { style: { tone: "friendly" }, tools: { web: true }, memoryDefault: "full" } }),
    });
    assert.equal(patch.status, 200);
    const updated = (await patch.json()) as { assistant: { revision: string; settings: { style: { tone: string } }; extended: { tools: Record<string, boolean>; memoryDefault: string } } };
    assert.equal(updated.assistant.settings.style.tone, "friendly");
    assert.equal(updated.assistant.extended.tools.web, true);
    assert.equal(updated.assistant.extended.memoryDefault, "full");
    const stale = await authed("/api/mini/assistant", {
      method: "PATCH",
      body: JSON.stringify({ revision: body.assistant.revision, patch: { style: { tone: "business" } } }),
    });
    assert.equal(stale.status, 409);
  });

  it("does not partially update style when an extended enum is invalid", async () => {
    const first = await authed("/api/mini/assistant");
    const current = (await first.json()) as { assistant: { revision: string; settings: { style: { tone: string } } } };
    const bad = await authed("/api/mini/assistant", {
      method: "PATCH",
      body: JSON.stringify({ revision: current.assistant.revision, patch: { style: { tone: "business" }, memoryDefault: "invalid" } }),
    });
    assert.equal(bad.status, 400);
    const after = await authed("/api/mini/assistant");
    const body = (await after.json()) as { assistant: { settings: { style: { tone: string } } } };
    assert.equal(body.assistant.settings.style.tone, current.assistant.settings.style.tone);
  });

  it("lists and decides approvals, moderation, learning and handoffs", async () => {
    const inboxRes = await authed("/api/mini/inbox");
    assert.equal(inboxRes.status, 200);
    const inbox = (await inboxRes.json()) as { inbox: { approvals: unknown[]; moderation: unknown[]; learning: unknown[]; handoffs: unknown[] } };
    assert.equal(inbox.inbox.approvals.length, 1);
    assert.equal(inbox.inbox.moderation.length, 1);
    assert.equal(inbox.inbox.learning.length, 1);
    assert.equal(inbox.inbox.handoffs.length, 1);

    const approved = await authed("/api/mini/approvals/a1/decision", { method: "POST", body: JSON.stringify({ decision: "approve" }) });
    assert.equal(approved.status, 200);
    assert.equal(((await approved.json()) as { status: string }).status, "approved");
    const twice = await authed("/api/mini/approvals/a1/decision", { method: "POST", body: JSON.stringify({ decision: "deny" }) });
    assert.equal(twice.status, 409);

    const mod = await authed("/api/mini/moderation/md1/decision", { method: "POST", body: JSON.stringify({ decision: "approve" }) });
    assert.equal(mod.status, 200);
    const modBody = (await mod.json()) as { status: string; dryRun: boolean; executed: boolean };
    assert.equal(modBody.status, "approved");
    assert.equal(modBody.dryRun, true);
    assert.equal(modBody.executed, false);

    const learn = await authed("/api/mini/learning/p1/decision", { method: "POST", body: JSON.stringify({ decision: "approve" }) });
    assert.equal(learn.status, 200);
    const proposal = JSON.parse(fs.readFileSync(path.join(dir, "skill-proposals/p1.json"), "utf8")) as { status: string };
    assert.equal(proposal.status, "approved");

    const hand = await authed("/api/mini/handoffs/h1/action", { method: "POST", body: JSON.stringify({ action: "assign" }) });
    assert.equal(hand.status, 200);
    assert.equal(((await hand.json()) as { status: string }).status, "assigned");
  });

  it("updates and deletes memory; exposes insights and audit", async () => {
    const list = await authed("/api/mini/memory");
    assert.equal(list.status, 200);
    const items = ((await list.json()) as { items: Array<{ id: string; status: string }> }).items;
    assert.equal(items.length, 1);
    const patched = await authed("/api/mini/memory/m1", { method: "PATCH", body: JSON.stringify({ status: "done" }) });
    assert.equal(patched.status, 200);
    assert.equal(((await patched.json()) as { item: { status: string } }).item.status, "done");
    const del = await authed("/api/mini/memory/m1", { method: "DELETE" });
    assert.equal(del.status, 200);
    const afterDel = await authed("/api/mini/memory");
    assert.equal(((await afterDel.json()) as { items: unknown[] }).items.length, 0);

    const insights = await authed("/api/mini/insights?chatId=-1001&period=7d");
    assert.equal(insights.status, 200);
    const ins = (await insights.json()) as { insights: { period: string; metrics: { moderation: number } } };
    assert.equal(ins.insights.period, "7d");
    assert.equal(ins.insights.metrics.moderation, 1);

    const audit = await authed("/api/mini/audit");
    const auditBody = (await audit.json()) as { entries: Array<{ action: string }> };
    assert.ok(auditBody.entries.length > 0);
  });

  it("manages widgets, integrations and diagnostics; serves static shell", async () => {
    const created = await authed("/api/mini/widgets", { method: "POST", body: JSON.stringify({ title: "Расходы за неделю", description: "Сводка" }) });
    assert.equal(created.status, 200);
    const widget = ((await created.json()) as { widget: { id: string } }).widget;
    const list = await authed("/api/mini/widgets");
    assert.equal(((await list.json()) as { widgets: Array<{ id: string }> }).widgets[0]?.id, widget.id);
    assert.equal((await authed(`/api/mini/widgets/${widget.id}`, { method: "DELETE" })).status, 200);

    const integrations = await authed("/api/mini/integrations");
    assert.equal(integrations.status, 200);
    const toggled = await authed("/api/mini/integrations/business", { method: "PATCH", body: JSON.stringify({ enabled: true }) });
    assert.equal(toggled.status, 200);
    assert.equal(((await toggled.json()) as { integration: { enabled: boolean } }).integration.enabled, true);

    const diag = await authed("/api/mini/diagnostics");
    assert.equal(diag.status, 200);
    const diagBody = (await diag.json()) as { diagnostics: { checks: Array<{ id: string; ok: boolean }> } };
    assert.equal(diagBody.diagnostics.checks.find((c) => c.id === "config")?.ok, true);
    assert.equal(JSON.stringify(diagBody).includes("sk-test-secret"), false);

    const rootHtml = await app.request("/");
    assert.equal(rootHtml.status, 200);
    assert.match(rootHtml.headers.get("content-type") ?? "", /text\/html/);
    const html = await app.request("/mini/");
    assert.equal(html.status, 200);
    assert.match(html.headers.get("content-type") ?? "", /text\/html/);
    const rootRedirect = await app.request("/mini");
    assert.equal(rootRedirect.status, 302);
    const pult = await app.request("/pult/");
    assert.equal(pult.status, 200);
    assert.match(pult.headers.get("content-type") ?? "", /text\/html/);
    const pultAsset = await app.request("/pult/app.js");
    assert.equal(pultAsset.status, 200);
    for (const file of ["app.js", "api.js", "guards.js", "styles.css"]) {
      const rootAsset = await app.request(`/${file}`);
      assert.equal(rootAsset.status, 200, file);
    }
    const css = await app.request("/mini/styles.css");
    assert.equal(css.status, 200);
  });
});

describe("legacy rules storage fallback", () => {
  it("reads user_rules from rules.sqlite when telegram.sqlite exists without the table", async () => {
    const previousHome = process.env.GRISH_AI_HOME;
    const legacyHome = fs.mkdtempSync(path.join(os.tmpdir(), "griha-mini-legacy-"));
    try {
      process.env.GRISH_AI_HOME = legacyHome;
      const legacyDir = path.join(legacyHome, ".grish-ai");
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(
        path.join(legacyDir, "config.json"),
        JSON.stringify({
          version: 1,
          provider: "deepseek",
          model: "deepseek-chat",
          apiKey: "sk-test-secret",
          ownerUserId: OWNER_ID,
          aclMode: "closed",
          telegram: { botToken: BOT_TOKEN },
        }),
      );
      const tgDb = new Database(path.join(legacyDir, "telegram.sqlite"));
      tgDb.exec(`CREATE TABLE chats (chat_id TEXT PRIMARY KEY, chat_type TEXT, chat_title TEXT, status TEXT, visibility_mode TEXT, preset_id TEXT, capabilities_json TEXT, created_at TEXT, updated_at TEXT);`);
      tgDb.prepare(`INSERT INTO chats VALUES (?,?,?,?,?,?,?,?,?)`).run("-2001", "supergroup", "Legacy rules chat", "active", "mentions_only", "secretary", JSON.stringify({ botIsAdmin: true, botCanReadAll: true }), "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
      tgDb.close();
      const rulesDb = new Database(path.join(legacyDir, "rules.sqlite"));
      rulesDb.exec(`CREATE TABLE user_rules (id TEXT PRIMARY KEY, scope TEXT NOT NULL, chat_id TEXT, owner_user_id TEXT, text TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'soft', rule_class TEXT, rule_key TEXT, rule_value TEXT, source TEXT, created_by TEXT, priority INTEGER NOT NULL DEFAULT 100, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
      rulesDb.prepare(`INSERT INTO user_rules (id, scope, chat_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run("legacy-1", "chat", "-2001", "require_mention = true", "hard", "restriction", "require_mention", "true", "preset:secretary", "owner", 100, 1, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
      rulesDb.close();

      const legacyApp = createApp({
        apiKey: KEY,
        miniApp: { auth: { botToken: BOT_TOKEN, ownerUserId: OWNER_ID } },
      });
      const authRes = await legacyApp.request("/api/mini/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: initDataFor(OWNER_ID) }),
      });
      assert.equal(authRes.status, 200);
      const token = ((await authRes.json()) as { token: string }).token;
      const detailRes = await legacyApp.request("/api/mini/chats/-2001", {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(detailRes.status, 200);
      const detail = (await detailRes.json()) as { detail: { settings: Array<{ id: string; value: unknown; source: string }> } };
      const requireMention = detail.detail.settings.find((s) => s.id === "require_mention");
      assert.equal(requireMention?.value, true);
      assert.equal(requireMention?.source, "preset");
    } finally {
      if (previousHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previousHome;
      fs.rmSync(legacyHome, { recursive: true, force: true });
    }
  });
});
