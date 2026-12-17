import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildStyleSection } from "../../src/runtime/style.js";

describe("assistant style prompt", () => {
  it("empty style keeps legacy prompt", () => {
    assert.equal(buildStyleSection(undefined), "");
    assert.equal(buildStyleSection({}), "");
  });

  it("renders every configured dimension", () => {
    const text = buildStyleSection({
      tone: "friendly",
      length: "short",
      language: "ru",
      emoji: "none",
      address: "you",
    });
    assert.match(text, /Тон: дружелюбный/);
    assert.match(text, /кратко/);
    assert.match(text, /русском/);
    assert.match(text, /не используй эмодзи/);
    assert.match(text, /на «ты»/);
  });
});
