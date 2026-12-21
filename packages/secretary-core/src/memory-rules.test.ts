import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractMemoryCandidates } from "./memory-rules.js";

describe("memory capture rules", () => {
  it("captures explicit remember and preference statements", () => {
    const explicit = extractMemoryCandidates({ userText: "Запомни, что я люблю кофе по утрам" });
    assert.equal(explicit.length, 1);
    assert.equal(explicit[0]?.kind, "preference");
    assert.match(explicit[0]?.text ?? "", /люблю кофе/);
    assert.equal(explicit[0]?.scope, "personal");
    const preference = extractMemoryCandidates({ userText: "Я предпочитаю встречи после 11" });
    assert.equal(preference[0]?.kind, "preference");
  });

  it("captures group decisions only in group scope", () => {
    const group = extractMemoryCandidates({ userText: "Мы решили релизить в пятницу", isGroupChat: true });
    assert.equal(group.length, 1);
    assert.equal(group[0]?.kind, "decision");
    assert.equal(group[0]?.scope, "group");
    assert.equal(extractMemoryCandidates({ userText: "Я люблю кофе", isGroupChat: true }).length, 0);
  });

  it("rejects secrets and financial receipt records", () => {
    assert.equal(extractMemoryCandidates({ userText: "Запомни API key sk-abcdefgh12345678" }).length, 0);
    assert.equal(extractMemoryCandidates({ userText: "Запомни scx_HZ8abcdefgh12345678" }).length, 0);
    assert.equal(extractMemoryCandidates({ userText: "Запомни agt_1234567890abcdefghij" }).length, 0);
    assert.equal(extractMemoryCandidates({ userText: "Запомни token 1234567890abcdefghijklmnop" }).length, 0);
    assert.equal(extractMemoryCandidates({ userText: "Запомни вот этот чек" }).length, 0);
    assert.equal(extractMemoryCandidates({ userText: "Запиши расход 450 рублей на кофе" }).length, 0);
    assert.equal(extractMemoryCandidates({ userText: "Сегодня хорошая погода" }).length, 0);
  });
});
