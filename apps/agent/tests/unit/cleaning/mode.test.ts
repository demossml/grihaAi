import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { UserRule } from "@griha/shared-types";
import {
  cleaningThreadIds,
  isImageMedia,
  shouldUseCleaningMode,
} from "../../../src/services/cleaning/mode.js";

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

describe("cleaning mode", () => {
  it("cleaning_mode=true → фото идёт в cleaning", () => {
    assert.equal(shouldUseCleaningMode({ rules: [rule("cleaning_mode", true)], kind: "photo" }), true);
  });

  it("cleaning_threads по threadId", () => {
    const rules = [rule("cleaning_threads", "2, 5")];
    assert.deepEqual(cleaningThreadIds(rules), ["2", "5"]);
    assert.equal(shouldUseCleaningMode({ rules, kind: "photo", threadId: "5" }), true);
    assert.equal(shouldUseCleaningMode({ rules, kind: "photo", threadId: "7" }), false);
  });

  it("текст и голос никогда не cleaning", () => {
    const rules = [rule("cleaning_mode", true)];
    assert.equal(shouldUseCleaningMode({ rules, kind: "voice" }), false);
    assert.equal(shouldUseCleaningMode({ rules, kind: "video" }), false);
  });

  it("document: только image/* (PDF не cleaning)", () => {
    const rules = [rule("cleaning_mode", true)];
    assert.equal(shouldUseCleaningMode({ rules, kind: "document", mimeType: "image/jpeg" }), true);
    assert.equal(shouldUseCleaningMode({ rules, kind: "document", mimeType: "application/pdf" }), false);
  });

  it("isImageMedia", () => {
    assert.equal(isImageMedia("photo"), true);
    assert.equal(isImageMedia("document", "image/png"), true);
    assert.equal(isImageMedia("document", "application/pdf"), false);
  });

  it("правило выключено/нет правил → false", () => {
    assert.equal(shouldUseCleaningMode({ rules: [], kind: "photo", threadId: "2" }), false);
    assert.equal(
      shouldUseCleaningMode({ rules: [rule("cleaning_mode", false)], kind: "photo" }),
      false,
    );
  });
});
