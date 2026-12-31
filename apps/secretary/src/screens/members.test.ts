import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { membersScreenHtml, type MemberSummary } from "./members.js";

const base: MemberSummary[] = [
  { id: "u-member", displayName: "Анна", role: "member", chatAccess: true, chatAccessEditable: true, dailyTokenBudget: 0 },
  { id: "u-viewer", displayName: "Витя", role: "viewer", chatAccess: false, chatAccessEditable: false, dailyTokenBudget: 0 },
  { id: "u-owner", displayName: "Владелец", role: "owner", chatAccess: true, chatAccessEditable: false, dailyTokenBudget: 0 },
];

describe("members screen", () => {
  it("renders the personal-chat checkbox only for editable members", () => {
    const html = membersScreenHtml({ members: base });
    assert.match(html, /data-change="member-chat-access" data-id="u-member" checked/);
    assert.equal(html.includes('data-change="member-chat-access" data-id="u-viewer"'), false);
    assert.equal(html.includes('data-change="member-chat-access" data-id="u-owner"'), false);
    assert.match(html, /Личный чат с Гришей/);
  });

  it("renders the checkbox unchecked when access is off", () => {
    const html = membersScreenHtml({ members: [{ ...base[0]!, chatAccess: false }] });
    assert.match(html, /data-change="member-chat-access" data-id="u-member"\s*\/>/);
    assert.equal(/data-change="member-chat-access" data-id="u-member" checked/.test(html), false);
  });
});
