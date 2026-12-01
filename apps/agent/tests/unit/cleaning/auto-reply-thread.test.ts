import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { UserRule } from "@griha/shared-types";
import { evaluatePreFilter } from "../../../.pi/extensions/user-rules/prefilter.js";
import { prepareGroupTurn } from "../../../.pi/extensions/telegram-bot/group-runtime.js";

function rule(key: string, value: string | boolean): UserRule {
  return {
    id: key,
    scope: "chat",
    chatId: "-100",
    text: "",
    kind: "hard",
    enabled: true,
    priority: 0,
    createdAt: "",
    updatedAt: "",
    key,
    value,
  } as unknown as UserRule;
}

const rules = [
  rule("require_mention", true),
  rule("cleaning_threads", "2, 5"),
  rule("auto_reply_photos", true),
];

const baseInput = {
  chatId: "-100",
  fromUserId: "42",
  text: "фото",
  isGroup: true,
  groupConfigured: true,
  isPhoto: true,
  threadId: "2",
};

describe("P04 auto_reply_photos (thread-scoped, default OFF)", () => {
  it("фото в cleaning_thread без mention → process", () => {
    const out = evaluatePreFilter(rules, baseInput);
    assert.equal(out.process, true);
    assert.equal(out.suppressReply, false);
  });

  it("текст в том же thread по-прежнему требует mention", () => {
    const out = evaluatePreFilter(rules, { ...baseInput, isPhoto: false });
    assert.equal(out.process, false);
    assert.equal(out.reason, "require_mention");
  });

  it("фото в другой теме → требует mention", () => {
    const out = evaluatePreFilter(rules, { ...baseInput, threadId: "7" });
    assert.equal(out.process, false);
    assert.equal(out.reason, "require_mention");
  });

  it("auto_reply_photos=false → исключение выключено", () => {
    const out = evaluatePreFilter(
      rules.map((r) => (r.key === "auto_reply_photos" ? rule("auto_reply_photos", false) : r)),
      baseInput,
    );
    assert.equal(out.process, false);
    assert.equal(out.reason, "require_mention");
  });

  it("listen_only не обходится: фото в thread → archive, без агента", () => {
    const out = evaluatePreFilter([...rules, rule("listen_only", true)], baseInput);
    assert.equal(out.process, false);
    assert.equal(out.archive, true);
    assert.equal(out.reason, "listen_only");
  });

  it("pending-группа не обходится", () => {
    const out = evaluatePreFilter(rules, { ...baseInput, groupConfigured: false });
    assert.equal(out.process, false);
    assert.equal(out.reason, "group-not-configured");
  });

  it("DM: require_mention не применяется (обычная логика, не исключение)", () => {
    const out = evaluatePreFilter(rules, { ...baseInput, isGroup: false });
    assert.equal(out.process, true);
  });

  it("prepareGroupTurn прокидывает threadId/isPhoto", () => {
    const deps = {
      isGroupConfigured: () => true,
      getHardRules: () => rules,
      getSoftRules: () => [],
      evaluate: evaluatePreFilter,
      formatRules: () => "",
    };
    const photo = prepareGroupTurn(
      {
        chatId: "-100",
        userId: "42",
        threadId: "2",
        chatType: "supergroup",
        isGroup: true,
        text: "фото",
        isPhoto: true,
        groupConfigured: true,
      },
      deps,
    );
    assert.equal(photo.process, true);

    const text = prepareGroupTurn(
      {
        chatId: "-100",
        userId: "42",
        threadId: "2",
        chatType: "supergroup",
        isGroup: true,
        text: "текст",
        isPhoto: false,
        groupConfigured: true,
      },
      deps,
    );
    assert.equal(text.process, false);
  });
});
