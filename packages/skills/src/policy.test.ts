import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isSkillEnabledForTurn } from "./index.js";

describe("skill policy precedence", () => {
  const base = { name: "demo", trustTier: "bundled" as const, userSettings: {}, spaceSettings: {}, roomSettings: {} };

  it("enables trusted skills by default and disables unreviewed", () => {
    assert.equal(isSkillEnabledForTurn(base), true);
    assert.equal(isSkillEnabledForTurn({ ...base, trustTier: "unreviewed" }), false);
  });

  it("any explicit false wins over explicit true", () => {
    assert.equal(isSkillEnabledForTurn({ ...base, userSettings: { demo: true }, spaceSettings: { demo: false } }), false);
    assert.equal(isSkillEnabledForTurn({ ...base, userSettings: { demo: true }, roomSettings: { demo: false } }), false);
    assert.equal(isSkillEnabledForTurn({ ...base, spaceSettings: { demo: true }, roomSettings: { demo: false } }), false);
    assert.equal(isSkillEnabledForTurn({ ...base, userSettings: { demo: false }, spaceSettings: { demo: true } }), false);
    assert.equal(isSkillEnabledForTurn({ ...base, roomSettings: { demo: false } }), false);
  });

  it("explicit true enables unreviewed or disabled defaults when no false exists", () => {
    assert.equal(isSkillEnabledForTurn({ ...base, trustTier: "unreviewed", spaceSettings: { demo: true } }), true);
    assert.equal(isSkillEnabledForTurn({ ...base, trustTier: "unreviewed", userSettings: { demo: true } }), true);
    assert.equal(isSkillEnabledForTurn({ ...base, trustTier: "unreviewed", roomSettings: { demo: true } }), true);
  });

  it("ignores settings for unrelated skills", () => {
    assert.equal(isSkillEnabledForTurn({ ...base, userSettings: { other: false }, spaceSettings: { other: false } }), true);
  });
});
