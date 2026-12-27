import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inboxScreenHtml } from "./inbox.js";

describe("Inbox screen", () => {
  it("renders requests and approvals with actions", () => {
    const html = inboxScreenHtml({
      items: [
        { id: "req1", kind: "question", title: "Какой отчёт?", status: "pending", created_at: "2026-12-27T10:00:00.000Z" },
        { id: "req2", kind: "role", title: "Нужна роль", status: "answered", response: { answer: "editor" } },
      ],
      approvals: [
        { id: "ap1", toolName: "finance_pay", risk: "high", status: "pending" },
      ],
      counts: { pendingRequests: 1, pendingApprovals: 1 },
      filter: "pending",
    });
    assert.ok(html.includes("Какой отчёт?"));
    assert.ok(html.includes("data-action=\"inbox-answer\""));
    assert.ok(html.includes("finance_pay"));
    assert.ok(html.includes("data-action=\"approval-approve\""));
    assert.ok(!html.includes("Нужна роль"));
  });

  it("shows history responses", () => {
    const html = inboxScreenHtml({
      items: [{ id: "req2", kind: "role", title: "Нужна роль", status: "answered", response: { answer: "editor" } }],
      approvals: [],
      filter: "history",
    });
    assert.ok(html.includes("Нужна роль"));
    assert.ok(html.includes("editor"));
  });
});
