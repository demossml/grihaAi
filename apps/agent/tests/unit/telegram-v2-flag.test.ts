import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getChatSetupService } from "../../.pi/extensions/chat-setup/ChatSetupService.js";
import { getUserRulesService } from "../../.pi/extensions/user-rules/UserRulesService.js";
import { closeChatRegistryService } from "../../src/services/telegram/ChatRegistryService.js";

const dirs: string[] = [];
const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("GRIHA_TELEGRAM_V2 startup migration", () => {
  it("migrates chat-setup, rules and policy before first read", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "tg-v2-flag-"));
    dirs.push(home);
    const configDir = path.join(home, ".grish-ai");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, "chat-setup.json"),
      JSON.stringify({
        version: 1,
        chats: [
          {
            chatId: "-900",
            chatTitle: "Мигрированная",
            chatType: "supergroup",
            addedByUserId: "42",
            status: "completed",
            presetId: "team",
            createdAt: "t",
            updatedAt: "t",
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
        `INSERT INTO user_rules (id, scope, chat_id, text, kind, rule_key, rule_value, created_at, updated_at)
         VALUES ('r-legacy', 'chat', '-900', 'require_mention = true', 'hard', 'require_mention', 'true', 't', 't')`,
      )
      .run();
    rulesDb.close();

    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_TELEGRAM_V2 = "1";

    const setup = getChatSetupService();
    const rec = await setup.get("-900");
    assert.equal(rec?.status, "active");
    assert.equal(rec?.presetId, "team");
    assert.equal(setup.isConfiguredSync("-900"), true);
    const rule = getUserRulesService().get("r-legacy");
    assert.equal(rule?.key, "require_mention");
    assert.equal(rule?.chatId, "-900");
    closeChatRegistryService();
  });
});
