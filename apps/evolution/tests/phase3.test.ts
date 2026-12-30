import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../src/core/sessions.js";
import { can, RoleGuard } from "../src/core/roles.js";
import { PackageRegistry } from "../src/core/packages.js";

describe("Phase 3 — session tree", () => {
  it("builds an active branch and keeps both branches on fork", () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-sessions-"));
    const store = new SessionStore(dir);
    const s = store.create({ label: "root" });
    const a = store.append(s.id, { role: "user", kind: "message", payload: "u1" });
    const b1 = store.append(s.id, { role: "assistant", kind: "message", payload: "a1" });
    const c2 = store.append(s.id, { role: "user", kind: "message", payload: "u2", parentId: a.id });
    expect(store.branch(s.id, b1.id).map((e) => e.payload)).toEqual(["u1", "a1"]);
    expect(store.branch(s.id, c2.id).map((e) => e.payload)).toEqual(["u1", "u2"]);
    const forked = store.fork(s.id, b1.id, "branch-2");
    expect(store.branch(forked.id).map((e) => e.payload)).toEqual(["u1", "a1"]);
    // original untouched
    expect(store.entries(s.id)).toHaveLength(3);
  });

  it("compact appends a summary without deleting history", () => {
    const store = new SessionStore(mkdtempSync(join(tmpdir(), "evo-sessions-")));
    const s = store.create();
    store.append(s.id, { role: "user", kind: "message", payload: "u1" });
    const before = store.entries(s.id).length;
    store.compact(s.id, "summary of u1");
    expect(store.entries(s.id).length).toBe(before + 1);
    expect(store.exportJsonl(s.id)).toContain("summary of u1");
  });
});

describe("Phase 6 — roles", () => {
  it("agent can propose but never merge; owner can", () => {
    expect(can("agent", "propose")).toBe(true);
    expect(can("agent", "merge")).toBe(false);
    expect(can("owner", "merge")).toBe(true);
    expect(() => new RoleGuard("agent").assert("merge")).toThrow();
  });
});

describe("Phase 5 — packages", () => {
  it("scans packages with pkg.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-pkg-"));
    mkdirSync(join(dir, "digest"));
    writeFileSync(join(dir, "digest", "pkg.yaml"), "name: digest\nversion: 1.0.0\nplugins: [plugins/digest]\nskills: [skills/digest]\n");
    const reg = new PackageRegistry();
    const list = reg.scan(dir);
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("digest");
    expect(list[0].plugins).toEqual(["plugins/digest"]);
  });
});
