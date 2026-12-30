import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/storage/database.js";
import { AuditLog } from "../src/security/audit.js";
import { PolicyEngine } from "../src/policy/policy-engine.js";

describe("W3-2 — PolicyEngine merge/deploy gates", () => {
  let dir: string;
  let db: Database;
  let audit: AuditLog;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-pol-"));
    db = new Database(join(dir, "t.db"));
    db.connect();
    audit = new AuditLog(db);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("hard-denies merge when allowMainActions is false", () => {
    const p = new PolicyEngine(db, audit, { maxLevel: "A6" });
    const d = p.decide({ action: "merge", paths: ["docs/x.md"], validationPassed: true });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("hard_deny_action");
  });

  it("allows a green docs patch merge at A5", () => {
    const p = new PolicyEngine(db, audit, { maxLevel: "A5", allowMainActions: true });
    const d = p.decide({ action: "merge", paths: ["docs/x.md"], validationPassed: true, actor: "autopilot" });
    expect(d.allowed).toBe(true);
    expect(d.outcome).toBe("allow");
  });

  it("denies merge without validation", () => {
    const p = new PolicyEngine(db, audit, { maxLevel: "A5", allowMainActions: true });
    const d = p.decide({ action: "merge", paths: ["docs/x.md"], validationPassed: false });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("validation_required");
  });

  it("denies merge below A5", () => {
    const p = new PolicyEngine(db, audit, { maxLevel: "A3", allowMainActions: true });
    const d = p.decide({ action: "merge", paths: ["docs/x.md"], validationPassed: true });
    expect(d.allowed).toBe(false);
    expect(d.reason).toMatch(/autonomy_level_too_low/);
  });

  it("denies merge of self-governance paths (R5)", () => {
    const p = new PolicyEngine(db, audit, { maxLevel: "A6", allowMainActions: true });
    const d = p.decide({ action: "merge", paths: ["apps/evolution/src/security/x.ts"], validationPassed: true });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("self_governance_hard_deny");
  });
});
