import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { transcriptPartsHtml } from "./transcript-parts.js";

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
