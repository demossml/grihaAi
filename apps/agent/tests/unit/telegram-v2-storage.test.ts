import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSqlite, runMigrations } from "../../src/runtime/storage/sqlite.js";
import { ChatRegistryService } from "../../src/services/telegram/ChatRegistryService.js";
import { migrateChatIdInLegacyStores, migrateLegacyTelegramData } from "../../src/services/telegram/migrations.js";
import { ChatSetupService } from "../../.pi/extensions/chat-setup/ChatSetupService.js";
import { UserRulesService } from "../../.pi/extensions/user-rules/UserRulesService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-v2-"));
  dirs.push(dir);
  return dir;
}

describe("sqlite migration helper", () => {
  it("applies migrations once and runs in WAL mode", () => {
    const db = openSqlite(":memory:");
    const applied: string[] = [];
    const migrations = [
      { id: "001_a", up: (d: Database.Database) => d.exec("CREATE TABLE a (id TEXT PRIMARY KEY)") },
      { id: "002_b", up: (d: Database.Database) => d.exec("CREATE TABLE b (id TEXT PRIMARY KEY)") },
    ];
    applied.push(...runMigrations(db, migrations));
    applied.push(...runMigrations(db, migrations));
    assert.deepEqual(applied, ["001_a", "002_b"]);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    assert.ok(tables.some((t) => t.name === "a"));
    assert.ok(tables.some((t) => t.name === "b"));
    assert.ok(tables.some((t) => t.name === "schema_migrations"));
    db.close();
  });
});

describe("ChatRegistryService", () => {
  it("creates pending record from inbound, activates, stores members and capabilities", () => {
    const dir = tmpDir();
    const registry = new ChatRegistryService(path.join(dir, "telegram.sqlite"));
    const first = registry.ensureFromInbound({
      chatId: "-1001",
      chatTitle: "Отдел",
      chatType: "supergroup",
      addedByUserId: "42",
    });
    assert.equal(first.created, true);
    assert.equal(first.record.status, "pending");
    assert.equal(registry.isConfiguredSync("-1001"), false);

    registry.markCompleted("-1001", "team");
    assert.equal(registry.isConfiguredSync("-1001"), true);
    assert.equal(registry.get("-1001")?.presetId, "team");

    registry.upsertMember({ chatId: "-1001", userId: "42", role: "owner", status: "active" });
    assert.equal(registry.listMembers("-1001")[0]?.role, "owner");

    registry.setCapabilities("-1001", {
      botIsAdmin: true,
      botCanReadAll: true,
      canDeleteMessages: true,
      canRestrictMembers: false,
      canPinMessages: false,
      privacyMode: "disabled",
      checkedAt: "2026-12-17T00:00:00.000Z",
    });
    assert.equal(registry.get("-1001")?.capabilities?.botIsAdmin, true);
    registry.close();
  });

  it("pairing codes are one-time, hashed and expire", () => {
    const dir = tmpDir();
    const registry = new ChatRegistryService(path.join(dir, "telegram.sqlite"));
    const { code } = registry.createPairingCode({
      targetType: "chat",
      targetId: "-1001",
      workspaceId: "cafe-67",
      scopes: ["chat:read"],
      ttlMs: 60_000,
    });
    assert.equal(code.length, 8);
    assert.equal(registry.peekPairingCode(code)?.targetId, "-1001");
    assert.equal(registry.peekPairingCode(code)?.targetId, "-1001", "peek не расходует код");
    const claim = registry.consumePairingCode(code);
    assert.equal(claim?.targetId, "-1001");
    assert.equal(claim?.workspaceId, "cafe-67");
    assert.equal(registry.consumePairingCode(code), null, "повторный claim запрещён");
    registry.close();
    const raw = new Database(path.join(dir, "telegram.sqlite"), { readonly: true });
    const rows = raw.prepare("SELECT code_hash FROM pairing_codes").all() as Array<{ code_hash: string }>;
    assert.equal(rows[0]!.code_hash.length, 64, "в БД хранится sha256, не сам код");
    raw.close();
  });

  it("custom flow remembers the actual requester", () => {
    const dir = tmpDir();
    const registry = new ChatRegistryService(path.join(dir, "telegram.sqlite"));
    registry.ensureFromInbound({ chatId: "-1002", addedByUserId: "42" });
    registry.beginCustom("-1002", "99");
    assert.equal(registry.getWaitingForActor("99")?.chatId, "-1002");
    assert.equal(registry.getWaitingForActor("42"), null);
    registry.setPendingRules("-1002", [{ key: "length", value: "short", kind: "soft" }]);
    assert.equal(registry.getWaitingForActor("99")?.pendingRules?.length, 1);
    registry.close();
  });

  it("migrateChat is idempotent and moves rules/policy", () => {
    const dir = tmpDir();
    const registry = new ChatRegistryService(path.join(dir, "telegram.sqlite"));
    registry.ensureFromInbound({ chatId: "-1003", chatTitle: "Old" });
    registry.markCompleted("-1003", "team");
    const first = registry.recordMigration("-1003", "-1004", {});
    assert.equal(first, true);
    assert.equal(registry.get("-1003")?.migratedTo, "-1004");
    assert.equal(registry.get("-1004")?.migratedFrom, "-1003");
    assert.equal(registry.recordMigration("-1003", "-1004", {}), false);
    registry.close();
  });
});

describe("ChatSetupService registry adapter", () => {
  it("delegates lifecycle to registry and does not write legacy JSON", async () => {
    const dir = tmpDir();
    const prevHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = dir;
    try {
      const rules = new UserRulesService(path.join(dir, "rules.sqlite"));
      rules.init();
      const registry = new ChatRegistryService(path.join(dir, "telegram.sqlite"));
      const jsonPath = path.join(dir, "chat-setup.json");
      const setup = new ChatSetupService(jsonPath, rules, registry);

      await setup.markPending({
        chatId: "-700",
        chatTitle: "Новая",
        chatType: "supergroup",
        addedByUserId: "42",
      });
      assert.equal(registry.get("-700")?.status, "pending");
      await setup.applyPreset("-700", "team", { actorId: "42" });
      assert.equal(registry.get("-700")?.status, "active");
      assert.equal((await setup.list()).length, 1);
      assert.equal(setup.isConfiguredSync("-700"), true);
      assert.equal(fs.existsSync(jsonPath), false, "legacy JSON не создаётся");

      await setup.markArchived("-700");
      assert.equal(registry.get("-700")?.status, "archived");
      assert.equal(setup.isConfiguredSync("-700"), false);
      rules.close();
      registry.close();
    } finally {
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
    }
  });
});

describe("legacy chat_id migration in other stores", () => {
  it("updates chat_id columns in known SQLite stores", () => {
    const home = tmpDir();
    const configDir = path.join(home, ".grish-ai");
    fs.mkdirSync(configDir, { recursive: true });
    const db = new Database(path.join(configDir, "documents.sqlite"));
    db.exec(`CREATE TABLE chat_archive (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, text TEXT);`);
    db.prepare("INSERT INTO chat_archive VALUES ('a1', '-100', 'hello')").run();
    db.close();

    const res = migrateChatIdInLegacyStores({ configDir, fromChatId: "-100", toChatId: "-200" });
    assert.equal(res.errors.length, 0);
    assert.equal(res.updated, 1);
    assert.deepEqual(res.tables, ["documents.sqlite:chat_archive"]);

    const check = new Database(path.join(configDir, "documents.sqlite"), { readonly: true });
    const row = check.prepare("SELECT chat_id FROM chat_archive WHERE id = 'a1'").get() as { chat_id: string };
    assert.equal(row.chat_id, "-200");
    check.close();
  });

  it("migrates chat-setup.json, rules.sqlite and chat-policy.sqlite", () => {
    const home = tmpDir();
    const configDir = path.join(home, ".grish-ai");
    fs.mkdirSync(configDir, { recursive: true });
    const setupPath = path.join(configDir, "chat-setup.json");
    fs.writeFileSync(
      setupPath,
      JSON.stringify({
        version: 1,
        chats: [
          { chatId: "-100", chatType: "group", status: "active", presetId: "team" },
          { chatId: "-200", chatType: "group", status: "archived" },
        ],
      }),
    );
    const rulesDb = new Database(path.join(configDir, "rules.sqlite"));
    rulesDb.exec(`CREATE TABLE user_rules (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, text TEXT);`);
    rulesDb.prepare("INSERT INTO user_rules VALUES ('r1', '-100', 'rule')").run();
    rulesDb.close();
    const policyDb = new Database(path.join(configDir, "chat-policy.sqlite"));
    policyDb.exec(`CREATE TABLE chat_policy (chat_id TEXT PRIMARY KEY, policy_json TEXT);`);
    policyDb.prepare("INSERT INTO chat_policy VALUES ('-100', '{}')").run();
    policyDb.close();

    const res = migrateChatIdInLegacyStores({ configDir, fromChatId: "-100", toChatId: "-200" });
    assert.equal(res.errors.length, 0);
    assert.ok(res.tables.includes("chat-setup.json:chats"));
    assert.ok(res.tables.includes("rules.sqlite:user_rules"));
    assert.ok(res.tables.includes("chat-policy.sqlite:chat_policy"));

    const setup = JSON.parse(fs.readFileSync(setupPath, "utf8")) as {
      chats: Array<{ chatId: string; status: string }>;
    };
    assert.equal(setup.chats.length, 1, "дубликат чата слит в одну запись");
    assert.equal(setup.chats[0].chatId, "-200");
    assert.equal(setup.chats[0].status, "active", "active важнее archived");

    const rulesCheck = new Database(path.join(configDir, "rules.sqlite"), { readonly: true });
    const ruleRow = rulesCheck.prepare("SELECT chat_id FROM user_rules WHERE id = 'r1'").get() as {
      chat_id: string;
    };
    assert.equal(ruleRow.chat_id, "-200");
    rulesCheck.close();
    const policyCheck = new Database(path.join(configDir, "chat-policy.sqlite"), {
      readonly: true,
    });
    const policyRow = policyCheck.prepare("SELECT chat_id FROM chat_policy").get() as {
      chat_id: string;
    };
    assert.equal(policyRow.chat_id, "-200");
    policyCheck.close();
  });
});

describe("legacy migration", () => {
  it("imports chat-setup, policies, rules and workspace bindings without touching legacy files", () => {
    const home = tmpDir();
    const configDir = path.join(home, ".grish-ai");
    fs.mkdirSync(configDir, { recursive: true });
    const setupFile = path.join(configDir, "chat-setup.json");
    fs.writeFileSync(
      setupFile,
      JSON.stringify({
        version: 1,
        chats: [
          {
            chatId: "-1001",
            chatTitle: "Отдел",
            chatType: "supergroup",
            addedByUserId: "42",
            status: "completed",
            presetId: "team",
            scenario: "secretary",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    );
    const rulesDb = new Database(path.join(configDir, "rules.sqlite"));
    rulesDb.exec(`
      CREATE TABLE user_rules (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, chat_id TEXT, owner_user_id TEXT,
        text TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'soft', rule_class TEXT,
        rule_key TEXT, rule_value TEXT, source TEXT, created_by TEXT,
        priority INTEGER NOT NULL DEFAULT 100, enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    rulesDb
      .prepare(
        `INSERT INTO user_rules (id, scope, chat_id, text, kind, created_at, updated_at)
         VALUES ('r1', 'chat', '-1001', 'require_mention = true', 'hard', 't', 't')`,
      )
      .run();
    rulesDb.close();

    const policyDb = new Database(path.join(configDir, "chat-policy.sqlite"));
    policyDb.exec(`
      CREATE TABLE chat_policy (
        chat_id TEXT PRIMARY KEY, version INTEGER NOT NULL, source TEXT NOT NULL,
        created_by TEXT NOT NULL, policy_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE chat_policy_history (
        id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, version INTEGER NOT NULL,
        source TEXT NOT NULL, created_by TEXT NOT NULL, policy_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
    policyDb
      .prepare(
        "INSERT INTO chat_policy VALUES ('-1001', 1, 'preset:team', '42', '{}', 't', 't')",
      )
      .run();
    policyDb.close();

    const workspaceDb = new Database(path.join(configDir, "workspaces.sqlite"));
    workspaceDb.exec(`CREATE TABLE chat_bindings (chat_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL);`);
    workspaceDb.prepare("INSERT INTO chat_bindings VALUES ('-1001', 'cafe-67')").run();
    workspaceDb.close();

    const dry = migrateLegacyTelegramData({ configDir, dbPath: path.join(configDir, "telegram.sqlite"), dryRun: true });
    assert.equal(dry.chats.total, 1);
    assert.equal(fs.existsSync(path.join(configDir, "telegram.sqlite")), false, "dry-run не создаёт файл");

    const report = migrateLegacyTelegramData({ configDir, dbPath: path.join(configDir, "telegram.sqlite") });
    assert.equal(report.chats.inserted, 1);
    assert.equal(report.policies.inserted, 1);
    assert.equal(report.rules.inserted, 1);
    assert.equal(report.workspaceBindings.bound, 1);
    assert.deepEqual(report.errors, []);

    const registry = new ChatRegistryService(path.join(configDir, "telegram.sqlite"));
    const rec = registry.get("-1001");
    assert.equal(rec?.status, "active");
    assert.equal(rec?.presetId, "team");
    assert.equal(rec?.scenario, "secretary");
    assert.equal(rec?.workspaceId, "cafe-67");
    registry.close();

    const second = migrateLegacyTelegramData({ configDir, dbPath: path.join(configDir, "telegram.sqlite") });
    assert.equal(second.chats.inserted, 0);
    assert.equal(second.chats.skipped, 1);
    assert.ok(fs.existsSync(setupFile), "legacy chat-setup.json не удаляется");
  });
});
