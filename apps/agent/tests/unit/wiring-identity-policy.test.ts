/**
 * Identity policy: универсальный ассистент, а не «одна тема навсегда».
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IDENTITY_POLICY } from "../../.pi/extensions/core-agent/identity-policy.js";

describe("IDENTITY_POLICY", () => {
  it("объявляет универсальность и объясняет «многофункциональный помощник»", () => {
    assert.match(IDENTITY_POLICY, /универсальн/i);
    assert.match(IDENTITY_POLICY, /Многофункциональный помощник/i);
  });

  it("текущее сообщение важнее прошлого контекста и есть подсказка /new", () => {
    assert.match(IDENTITY_POLICY, /Текущее сообщение важнее прошлого контекста/);
    assert.match(IDENTITY_POLICY, /\/new/);
  });

  it("перечисляет реальные группы задач", () => {
    for (const area of ["секретарь", "операционка", "финансы", "клиенты"]) {
      assert.ok(IDENTITY_POLICY.includes(area), `нет направления «${area}»`);
    }
  });

  it("запрещает выдумывать факты и содержит рамку безопасности", () => {
    assert.match(IDENTITY_POLICY, /Не выдумывай факты/);
    assert.match(IDENTITY_POLICY, /безопасности/);
  });

  it("не содержит данных владельца/клиентов и конкретных названий", () => {
    assert.doesNotMatch(IDENTITY_POLICY, /Багратион|Николаев|@griha_ai_bot|\d{10,}/);
  });
});
