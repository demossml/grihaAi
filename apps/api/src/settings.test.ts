import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { createApp } from "./index.js";

const KEY = "settings-test-key";
let home = "";
let dir = "";

function configFile() {
  return path.join(dir, "config.json");
}

function writeConfig(overrides: Record<string, unknown> = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    configFile(),
    JSON.stringify(
      {
        version: 1,
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "sk-test-secret",
        setupCompletedAt: "2026-01-01T00:00:00.000Z",
        aclMode: "closed",
        telegram: { botToken: "123456:bot-secret" },
        ...overrides,
      },
      null,
      2,
    ),
  );
}

function app() {
  return createApp({ apiKey: KEY });
}

const headers = { "X-API-Key": KEY, "Content-Type": "application/json" };

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-settings-"));
  process.env.GRISH_AI_HOME = home;
  dir = path.join(home, ".grish-ai");
  writeConfig();
});

after(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("owner settings API", () => {
  it("reads sanitized settings and never returns secrets", async () => {
    const res = await app().request("/api/settings", { headers: { "X-API-Key": KEY } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      settings: {
        provider: string;
        aclMode: string;
        secrets: { providerApiKeyConfigured: boolean; telegramBotTokenConfigured: boolean };
      };
    };
    assert.equal(body.settings.provider, "deepseek");
    assert.equal(body.settings.aclMode, "closed");
    assert.equal(body.settings.secrets.providerApiKeyConfigured, true);
    assert.equal(body.settings.secrets.telegramBotTokenConfigured, true);
    assert.equal(JSON.stringify(body).includes("sk-test-secret"), false);
    assert.equal(JSON.stringify(body).includes("bot-secret"), false);
  });

  it("updates style and ACL, writes audit; rejects stale revision", async () => {
    const first = await app().request("/api/settings", { headers: { "X-API-Key": KEY } });
    const { settings } = (await first.json()) as { settings: { revision: string } };
    const res = await app().request("/api/settings", {
      method: "PATCH",
      headers: headers,
      body: JSON.stringify({
        revision: settings.revision,
        style: { tone: "friendly", length: "short", emoji: "none" },
        aclMode: "open",
        ownerUserId: "111111111",
      }),
    });
    assert.equal(res.status, 200);
    const updated = (await res.json()) as { settings: { style: { tone: string; length: string }; aclMode: string; ownerUserId: string } };
    assert.equal(updated.settings.style.tone, "friendly");
    assert.equal(updated.settings.style.length, "short");
    assert.equal(updated.settings.aclMode, "open");
    assert.equal(updated.settings.ownerUserId, "111111111");

    const saved = JSON.parse(fs.readFileSync(configFile(), "utf8"));
    assert.equal(saved.style.emoji, "none");
    assert.equal(saved.aclMode, "open");

    const stale = await app().request("/api/settings", {
      method: "PATCH",
      headers: headers,
      body: JSON.stringify({ revision: settings.revision, style: { tone: "business" } }),
    });
    assert.equal(stale.status, 409);

    const audit = await app().request("/api/settings/audit", { headers: { "X-API-Key": KEY } });
    const auditBody = (await audit.json()) as { entries: Array<{ changed: string[] }> };
    assert.ok(auditBody.entries.length >= 1);
    assert.ok(auditBody.entries[0].changed.includes("style"));
    assert.equal(JSON.stringify(auditBody).includes("sk-test-secret"), false);
  });

  it("requires a new key when switching provider and never echoes it", async () => {
    const missing = await app().request("/api/settings", {
      method: "PATCH",
      headers: headers,
      body: JSON.stringify({ provider: "openai", model: "gpt-4.1" }),
    });
    assert.equal(missing.status, 400);
    const res = await app().request("/api/settings", {
      method: "PATCH",
      headers: headers,
      body: JSON.stringify({ provider: "openai", model: "gpt-4.1", apiKey: "sk-new-secret" }),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(text.includes("sk-new-secret"), false);
    assert.equal(JSON.parse(fs.readFileSync(configFile(), "utf8")).apiKey, "sk-new-secret");
    writeConfig();
  });

  it("lists groups, memory and lets the owner forget an item", async () => {
    const tg = new Database(path.join(dir, "telegram.sqlite"));
    tg.exec(`CREATE TABLE chats (chat_id TEXT PRIMARY KEY, chat_title TEXT, chat_type TEXT, status TEXT, visibility_mode TEXT, scenario TEXT, preset_id TEXT, updated_at TEXT, last_seen_at TEXT)`);
    tg.prepare(`INSERT INTO chats VALUES (?,?,?,?,?,?,?,?,?)`).run("-1001", "Рабочая группа", "supergroup", "active", "mentions_only", null, null, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
    tg.close();

    const groups = await app().request("/api/groups", { headers: { "X-API-Key": KEY } });
    assert.equal(groups.status, 200);
    const groupsBody = (await groups.json()) as { groups: Array<{ title: string }> };
    assert.equal(groupsBody.groups[0].title, "Рабочая группа");

    const mem = new Database(path.join(dir, "group-memory.sqlite"));
    mem.exec(`CREATE TABLE group_memory_items (id TEXT PRIMARY KEY, chat_id TEXT, kind TEXT, text TEXT, status TEXT, owner TEXT, due_at TEXT, confidence REAL, created_at TEXT, updated_at TEXT)`);
    mem.prepare(`INSERT INTO group_memory_items VALUES (?,?,?,?,?,?,?,?,?,?)`).run("m1", "-1001", "decision", "Решили открыться в 9", "confirmed", null, null, 0.9, "2026-12-17T10:00:00Z", "2026-12-17T10:00:00Z");
    mem.close();

    const list = await app().request("/api/memory", { headers: { "X-API-Key": KEY } });
    assert.equal(list.status, 200);
    assert.equal(((await list.json()) as { items: unknown[] }).items.length, 1);

    const patch = await app().request("/api/memory/m1", {
      method: "PATCH",
      headers: headers,
      body: JSON.stringify({ status: "superseded" }),
    });
    assert.equal(patch.status, 200);
    const after = await app().request("/api/memory", { headers: { "X-API-Key": KEY } });
    assert.equal(((await after.json()) as { items: unknown[] }).items.length, 0);
  });

  it("returns diagnostics and requires auth", async () => {
    assert.equal((await app().request("/api/settings")).status, 401);
    const diag = await app().request("/api/diagnostics", { headers: { "X-API-Key": KEY } });
    assert.equal(diag.status, 200);
    const body = (await diag.json()) as { diagnostics: { checks: Array<{ id: string; ok: boolean }> } };
    assert.equal(body.diagnostics.checks.find((c) => c.id === "config")?.ok, true);
  });
});
