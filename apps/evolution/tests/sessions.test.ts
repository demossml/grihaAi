import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/core/sessions.js";

describe("W7-1/W7-2 — session compaction and export", () => {
  it("auto-compacts a long session and reports dropped entries", () => {
    const store = new SessionStore(mkdtempSync(join(tmpdir(), "evo-sess-")));
    const s = store.create({ label: "long" });
    for (let i = 0; i < 300; i += 1) store.append(s.id, { role: "user", kind: "message", payload: `m${i}` });
    const res = store.autoCompact(s.id, { maxEntries: 200 });
    expect(res.compacted).toBe(true);
    expect(res.dropped).toBe(280);
    const entries = store.entries(s.id);
    expect(entries[entries.length - 1].kind).toBe("compaction");
    expect(store.autoCompact(s.id, { maxEntries: 2000 }).compacted).toBe(false);
  });

  it("exports markdown with the session header and entries", () => {
    const store = new SessionStore(mkdtempSync(join(tmpdir(), "evo-sess-")));
    const s = store.create({ label: "demo" });
    store.append(s.id, { role: "assistant", kind: "message", payload: { text: "hello" } });
    const { markdown } = store.exportMarkdown(s.id);
    expect(markdown).toContain(`# Session ${s.id} — demo`);
    expect(markdown).toContain("### assistant · message");
    expect(markdown).toContain("hello");
  });
});
