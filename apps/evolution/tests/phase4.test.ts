import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PatchPlanner, DEFAULT_PATCH_LIMITS } from "../src/codegen/patchPlanner.js";
import { SandboxRunner } from "../src/codegen/sandbox.js";
import { GitHubPublisher } from "../src/github/publisher.js";

describe("Phase 4 — patch planner", () => {
  it("creates a bounded request", () => {
    const r = new PatchPlanner().plan({
      findingId: "REL-015",
      title: "Add retry backoff",
      spec: "Retry llm calls 3 times",
      targetPaths: ["apps/evolution/src/plugins/analyst/retry.ts"],
      acceptanceTest: "apps/evolution/tests/retry.test.ts",
    });
    expect(r.status).toBe("proposed");
    expect(r.attempts).toBe(0);
  });

  it("rejects forbidden and over-limit paths", () => {
    const p = new PatchPlanner();
    expect(() =>
      p.plan({ findingId: "f", title: "t", spec: "s", targetPaths: ["src/core/api.ts"], acceptanceTest: "t" }),
    ).toThrow(/not allowed/);
    expect(() =>
      p.plan({
        findingId: "f", title: "t", spec: "s",
        targetPaths: ["apps/evolution/src/plugins/a.ts", "apps/evolution/src/plugins/b.ts", "apps/evolution/src/plugins/c.ts", "apps/evolution/src/plugins/d.ts", "apps/evolution/src/plugins/e.ts", "apps/evolution/src/plugins/f.ts"],
        acceptanceTest: "t",
      }),
    ).toThrow(/too many files/);
  });
});

describe("Phase 4 — sandbox", () => {
  it("writes allowed files and runs tests", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "evo-sandbox-"));
    const calls: string[] = [];
    const runner = new SandboxRunner({
      workdir,
      exec: async (cmd, args, cwd) => {
        calls.push(`${cmd} ${args.join(" ")} @ ${cwd}`);
        return { code: 0, output: "ok" };
      },
    });
    const res = await runner.applyAndTest("patch-1", { "apps/evolution/src/plugins/x/index.ts": "export const x = 1;\n" });
    expect(res.ok).toBe(true);
    expect(res.filesChanged).toBe(1);
    expect(calls[0]).toContain("patch-1");
  });

  it("blocks traversal, forbidden paths and line limits", async () => {
    const runner = new SandboxRunner({ workdir: mkdtempSync(join(tmpdir(), "evo-sandbox-")) });
    expect(runner.validate({ "../evil.ts": "x" }).ok).toBe(false);
    expect(runner.validate({ "/etc/passwd": "x" }).ok).toBe(false);
    expect(runner.validate({ "src/core/api.ts": "x" }).ok).toBe(false);
    expect(runner.validate({ "apps/evolution/tests/big.ts": "x\n".repeat(DEFAULT_PATCH_LIMITS.maxLines + 1) }).ok).toBe(false);
    expect(runner.validate({}).ok).toBe(false);
    const res = await runner.applyAndTest("patch-2", { "config/x.yaml": "a: 1" });
    expect(res.ok).toBe(false);
    expect(res.reason).toContain("not allowed");
  });
});

describe("Phase 4 — publisher.publishPatch", () => {
  it("publishes to evolution/* only and refuses main", () => {
    const mirror = mkdtempSync(join(tmpdir(), "evo-mirror-"));
    const pub = new GitHubPublisher({} as never, { record: () => {} } as never, { localMirror: mirror });
    const out = pub.publishPatch({
      requestId: "REL-015",
      title: "Retry",
      spec: "spec",
      diff: "diff",
      testResult: "passed",
      files: ["apps/evolution/src/plugins/analyst/retry.ts"],
    });
    expect(String(out.branch)).toMatch(/^evolution\//);
    expect(() =>
      pub.publishPatch({ requestId: "main", title: "x", spec: "s", diff: "d", testResult: "t", files: [] }),
    ).toThrow(/main/);
  });
});
