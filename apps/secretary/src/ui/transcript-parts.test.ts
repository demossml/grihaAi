import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { citationsHtml, transcriptPartsHtml } from "./transcript-parts.js";

describe("W6-12 FU-A-03 safe urls", () => {
  it("does not render javascript: urls", () => {
    const html = transcriptPartsHtml([
      { type: "artifact", id: "p1", artifactId: "a1", title: "A", url: "javascript:alert(1)" },
      { type: "file", id: "p2", name: "f.txt", url: "data:text/html,<script>alert(1)</script>" },
      { type: "file", id: "p3", name: "ok.txt", url: "/api/app/attachments/1" },
      { type: "artifact", id: "p4", artifactId: "a2", title: "B", url: "https://example.test/x" },
    ]);
    assert.equal(html.includes("javascript:"), false);
    assert.equal(html.includes("data:text/html"), false);
    assert.match(html, /href="\/api\/app\/attachments\/1"/);
    assert.match(html, /href="https:\/\/example\.test\/x"/);
  });
});

describe("G5-24 citations sources block", () => {
  it("renders sources block when citations present", () => {
    const html = citationsHtml([{ type: "memory", id: "m1", text: "Пользователь любит кофе" }, { type: "memory", id: "m2", text: "Длинный текст источника который нужно обрезать до восьмидесяти символов максимум и ещё немного текста для проверки" }]);
    assert.match(html, /<details class="sources">/);
    assert.match(html, /Источники \(2\)/);
    assert.match(html, /data-action="open-source" data-id="m1"/);
    assert.match(html, /Пользователь любит кофе/);
    assert.match(html, /…/);
  });

  it("renders nothing without citations", () => {
    assert.equal(citationsHtml([]), "");
    assert.equal(citationsHtml(undefined), "");
  });

  it("escapes citation text", () => {
    const html = citationsHtml([{ type: "memory", id: "m<x>", text: "<script>alert(1)</script>" }]);
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });
});
