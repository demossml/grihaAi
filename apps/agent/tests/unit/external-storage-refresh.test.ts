import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { getTestDbPath, cleanTestDb } from "../setup.js";
import { UserRulesService } from "../../.pi/extensions/user-rules/UserRulesService.js";
import { ChatRegistryService } from "../../src/services/telegram/ChatRegistryService.js";
import { ChatSetupService } from "../../.pi/extensions/chat-setup/ChatSetupService.js";

describe("external SQLite writers (Mini App API)", () => {
  it("UserRulesService refreshes hard rules after another connection commits", () => {
    const name = "external-rules-refresh.sqlite";
    cleanTestDb(name);
    const dbPath = getTestDbPath(name);
    const svc = new UserRulesService(dbPath);
    svc.init();
    try {
      assert.equal(svc.getHardRules("-500").length, 0);
      const external = new Database(dbPath);
      const now = new Date().toISOString();
      external
        .prepare(
          `INSERT INTO user_rules (id, scope, chat_id, owner_user_id, text, kind, rule_class, rule_key, rule_value, source, created_by, priority, enabled, created_at, updated_at)
           VALUES (?, 'chat', ?, NULL, ?, 'hard', 'restriction', ?, ?, 'mini:chat', 'owner', 100, 1, ?, ?)`,
        )
        .run("ext-rule-1", "-500", "require_mention = true", "require_mention", "true", now, now);
      external.close();

      const hard = svc.getHardRules("-500");
      assert.equal(hard.length, 1);
      assert.equal(hard[0]?.key, "require_mention");
      assert.equal(hard[0]?.value, true);
    } finally {
      svc.close();
    }
  });

  it("ChatRegistryService refreshes cached chat metadata after another connection commits", () => {
    const name = "external-chat-refresh.sqlite";
    cleanTestDb(name);
    const dbPath = getTestDbPath(name);
    const svc = new ChatRegistryService(dbPath);
    try {
      const created = svc.ensureFromInbound({
        chatId: "-600",
        chatType: "supergroup",
        chatTitle: "External chat",
        addedByUserId: "777",
      });
      assert.equal(created.record.status, "pending");
      assert.equal(created.record.visibilityMode, "mentions_only");

      const external = new Database(dbPath);
      external
        .prepare(
          `UPDATE chats SET status = 'active', visibility_mode = 'shared_group', preset_id = 'team', updated_at = ? WHERE chat_id = ?`,
        )
        .run(new Date().toISOString(), "-600");
      external.close();

      const current = svc.get("-600");
      assert.equal(current?.status, "active");
      assert.equal(current?.visibilityMode, "shared_group");
      assert.equal(current?.presetId, "team");
    } finally {
      svc.close();
    }
  });

  it("ChatSetupService reloads legacy chat-setup.json changed by another process", async () => {
    const name = "external-chat-setup-refresh.sqlite";
    cleanTestDb(name);
    const rules = new UserRulesService(getTestDbPath(name));
    rules.init();
    const file = getTestDbPath("external-chat-setup.json");
    if (fs.existsSync(file)) fs.unlinkSync(file);
    try {
      const svc = new ChatSetupService(file, rules);
      await svc.markPending({
        chatId: "-700",
        chatTitle: "Legacy chat",
        chatType: "group",
        addedByUserId: "777",
      });
      assert.equal(svc.isConfiguredSync("-700"), false);

      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { chats: Array<{ status: string }> };
      parsed.chats[0].status = "active";
      fs.writeFileSync(file, JSON.stringify(parsed), { encoding: "utf8", mode: 0o600 });
      const future = new Date(Date.now() + 1000);
      fs.utimesSync(file, future, future);

      assert.equal(svc.isConfiguredSync("-700"), true);
    } finally {
      rules.close();
    }
  });
});
