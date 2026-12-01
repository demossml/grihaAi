/**
 * U02 — topic-level policy overrides.
 *
 * Contract: policies stored per (chat, thread); topic rules applied AFTER chat
 * rules (last value wins); other threads and the default per-chat contract are
 * unchanged.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UserRule } from "@griha/shared-types";
import { TopicPolicyService } from "../../../src/services/workspace/TopicPolicyService.js";
import { evaluatePreFilter } from "../../../.pi/extensions/user-rules/prefilter.js";
import { prepareGroupTurn } from "../../../.pi/extensions/telegram-bot/group-runtime.js";

function tmpDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-topic-"));
  return path.join(dir, "workspaces.sqlite");
}

function makeService(): { svc: TopicPolicyService; cleanup: () => void } {
  const dbPath = tmpDb();
  const svc = new TopicPolicyService(dbPath);
  svc.init();
  return {
    svc,
    cleanup: () => {
      svc.close();
      fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
    },
  };
}

function rule(key: string, value: string | boolean | number, kind: "hard" | "soft" = "hard"): UserRule {
  return {
    id: `chat:${key}`,
    scope: "chat",
    chatId: "-100",
    text: "",
    kind,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    key,
    value,
  };
}

test("topic policy: set/get roundtrip is scoped to one thread", () => {
  const { svc, cleanup } = makeService();
  try {
    svc.set("-100", "5", [{ key: "require_mention", value: false }]);

    const thread5 = svc.get("-100", "5");
    assert.equal(thread5.length, 1);
    assert.equal(thread5[0].key, "require_mention");
    assert.equal(thread5[0].value, false);
    assert.equal(thread5[0].source, "topic-policy");
    assert.equal(thread5[0].priority, 200);

    // Другая тема и чат без thread — без изменений.
    assert.deepEqual(svc.get("-100", "6"), []);
    assert.deepEqual(svc.get("-100"), []);
    assert.deepEqual(svc.get("-200", "5"), []);
  } finally {
    cleanup();
  }
});

test("topic policy: set is idempotent and bumps version", () => {
  const { svc, cleanup } = makeService();
  try {
    svc.set("-100", "5", [{ key: "require_mention", value: true }]);
    svc.set("-100", "5", [{ key: "require_mention", value: false }]);

    const list = svc.list("-100");
    assert.equal(list.length, 1);
    assert.equal(list[0].version, 2);
    assert.equal(svc.get("-100", "5")[0].value, false);
  } finally {
    cleanup();
  }
});

test("topic policy: delete removes only that thread", () => {
  const { svc, cleanup } = makeService();
  try {
    svc.set("-100", "5", [{ key: "require_mention", value: false }]);
    svc.set("-100", "7", [{ key: "require_mention", value: false }]);

    assert.equal(svc.delete("-100", "5"), true);
    assert.deepEqual(svc.get("-100", "5"), []);
    assert.equal(svc.get("-100", "7").length, 1);
    assert.equal(svc.delete("-100", "5"), false);
  } finally {
    cleanup();
  }
});

test("topic policy: chat + topic merge, topic wins (last value)", () => {
  const { svc, cleanup } = makeService();
  try {
    svc.set("-100", "5", [{ key: "require_mention", value: false }]);
    const merged = [rule("require_mention", true), ...svc.get("-100", "5")];

    // Тема 5: тема сняла require_mention → группа обрабатывает без @.
    const inTopic = evaluatePreFilter(merged, {
      chatId: "-100",
      fromUserId: "1",
      text: "фото уборки",
      isGroup: true,
      groupConfigured: true,
      botMentioned: false,
      threadId: "5",
    });
    assert.equal(inTopic.process, true);

    // Другая тема: правило чата остаётся в силе → тишина.
    const otherThread = [rule("require_mention", true), ...svc.get("-100", "6")];
    const outOfTopic = evaluatePreFilter(otherThread, {
      chatId: "-100",
      fromUserId: "1",
      text: "болтовня",
      isGroup: true,
      groupConfigured: true,
      botMentioned: false,
      threadId: "6",
    });
    assert.equal(outOfTopic.process, false);
    assert.equal(outOfTopic.reason, "require_mention");
  } finally {
    cleanup();
  }
});

test("topic policy: soft rules are separated by kind", () => {
  const { svc, cleanup } = makeService();
  try {
    svc.set("-100", "5", [
      { key: "tone", value: "коротко", kind: "soft" },
      { key: "require_mention", value: false, kind: "hard" },
    ]);
    const rules = svc.get("-100", "5");
    assert.equal(rules.filter((r) => r.kind === "hard").length, 1);
    assert.equal(rules.filter((r) => r.kind === "soft").length, 1);
  } finally {
    cleanup();
  }
});

test("prepareGroupTurn: threadId is forwarded to rule getters", () => {
  const calls: Array<{ chatId: string; threadId?: string }> = [];
  const result = prepareGroupTurn(
    {
      chatId: "-100",
      userId: "1",
      text: "привет",
      chatType: "supergroup",
      isGroup: true,
      threadId: "5",
      botMentioned: true,
    },
    {
      isGroupConfigured: () => true,
      getHardRules: (chatId, threadId) => {
        calls.push({ chatId, threadId });
        return [];
      },
      getSoftRules: (chatId, threadId) => {
        calls.push({ chatId, threadId });
        return [];
      },
      evaluate: evaluatePreFilter,
      formatRules: () => "",
      getScenario: () => undefined,
    },
  );

  assert.equal(result.process, true);
  assert.deepEqual(calls, [
    { chatId: "-100", threadId: "5" },
    { chatId: "-100", threadId: "5" },
  ]);
});
