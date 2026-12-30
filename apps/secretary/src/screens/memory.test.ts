import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { memoryScreenHtml } from "./memory.js";

const base = { kind: "fact", importance: 0.5, updatedAt: "2026-12-30T00:00:00.000Z" };

describe("G5-04 memory UI", () => {
  it("renders trust badges for all trust levels", () => {
    const html = memoryScreenHtml({
      items: [
        { ...base, id: "m1", text: "Доверено", status: "active", trust: "trusted" },
        { ...base, id: "m2", text: "Проверено", status: "active", trust: "verified" },
        { ...base, id: "m3", text: "Не проверено", status: "candidate", trust: "unverified" },
      ],
      query: "",
    });
    assert.match(html, /data-trust="trusted">доверено</);
    assert.match(html, /data-trust="verified">проверено</);
    assert.match(html, /data-trust="unverified">не проверено</);
  });

  it("renders promote button only for unverified/candidate", () => {
    const html = memoryScreenHtml({
      items: [
        { ...base, id: "m1", text: "Доверено", status: "active", trust: "trusted" },
        { ...base, id: "m2", text: "Не проверено", status: "candidate", trust: "unverified" },
        { ...base, id: "m3", text: "Кандидат", status: "candidate", trust: "trusted" },
      ],
      query: "",
    });
    const promotes = html.match(/data-action="memory-promote"/g) ?? [];
    assert.equal(promotes.length, 2);
    assert.match(html, /data-action="memory-promote" data-id="m2"/);
    assert.match(html, /data-action="memory-promote" data-id="m3"/);
    assert.equal(html.includes('data-action="memory-promote" data-id="m1"'), false);
  });

  it("renders history button for every item", () => {
    const html = memoryScreenHtml({
      items: [
        { ...base, id: "a", text: "Первый", status: "active", trust: "trusted" },
        { ...base, id: "b", text: "Второй", status: "active", trust: "verified" },
        { ...base, id: "c", text: "Третий", status: "active", trust: "unverified" },
      ],
      query: "",
    });
    const history = html.match(/data-action="memory-history"/g) ?? [];
    assert.equal(history.length, 3);
  });

  it("escapes html in memory text", () => {
    const html = memoryScreenHtml({
      items: [{ ...base, id: "x", text: "<script>alert(1)</script>", status: "active", trust: "unverified" }],
      query: "",
    });
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });
});
