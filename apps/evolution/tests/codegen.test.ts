import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodegenWorker, parseCodegenResponse } from "../src/codegen/codegenWorker.js";
import { PatchPlanner } from "../src/codegen/patchPlanner.js";
import { SandboxRunner } from "../src/codegen/sandbox.js";
import { GitHubPublisher } from "../src/github/publisher.js";

function makeWorker(llmText: string, testFails = false) {
  const mirror = mkdtempSync(join(tmpdir(), "evo-mirror-"));
  const workdir = mkdtempSync(join(tmpdir(), "evo-sandbox-"));
  const publisher = new GitHubPublisher({} as never, { record: () => {} } as never, { localMirror: mirror });
  let calls = 0;
  const worker = new CodegenWorker({
    llm: {
      complete: async () => {
        calls += 1;
        return { text: llmText, tokens: 10 };
      },
    },
    planner: new PatchPlanner({ maxFiles: 5, maxLines: 300, maxAttempts: 3, allowedPaths: ["apps/evolution/tests/"], forbiddenPaths: ["apps/evolution/src/core/"] }),
    sandbox: new SandboxRunner({
      workdir,
      exec: async () => ({ code: testFails ? 1 : 0, output: testFails ? "fail" : "pass" }),
    }),
    publisher,
    maxAttempts: 2,
  });
  return { worker, getCalls: () => calls };
}

describe("Phase 4 — codegen worker (PROPOSE→BUILD→TEST→PR)", () => {
  it("parses JSON with files from LLM output", () => {
    expect(parseCodegenResponse('blah {"files": {"tests/x.test.ts": "a"}}')).toEqual({ "tests/x.test.ts": "a" });
    expect(parseCodegenResponse("no json")).toBeNull();
  });

  it("builds, tests and publishes a PR candidate in evolution/*", async () => {
    const { worker } = makeWorker(JSON.stringify({ files: { "apps/evolution/tests/t.test.ts": "it('x',()=>{})" } }));
    const out = await worker.propose({
      findingId: "REL-015",
      title: "Retry backoff",
      spec: "spec",
      targetPaths: ["apps/evolution/tests/t.test.ts"],
      acceptanceTest: "apps/evolution/tests/t.test.ts",
    });
    expect(out.request.status).toBe("ready_for_review");
    expect(out.pr!.branch).toMatch(/^evolution\//);
    expect(out.sandbox!.ok).toBe(true);
  });

  it("fails after max attempts when tests never pass and never publishes", async () => {
    const { worker, getCalls } = makeWorker(JSON.stringify({ files: { "apps/evolution/tests/t.test.ts": "x" } }), true);
    const out = await worker.propose({
      findingId: "F1", title: "t", spec: "s", targetPaths: ["apps/evolution/tests/t.test.ts"], acceptanceTest: "apps/evolution/tests/t.test.ts",
    });
    expect(out.request.status).toBe("failed");
    expect(out.pr).toBeNull();
    expect(getCalls()).toBe(2);
  });

  it("returns llm_not_configured without calling the model", async () => {
    const { worker, getCalls } = makeWorker("{}");
    const w = new CodegenWorker({
      llm: { complete: async () => ({ text: "{}", tokens: 0 }) },
      planner: new PatchPlanner(),
      sandbox: new SandboxRunner({ workdir: mkdtempSync(join(tmpdir(), "s-")) }),
      publisher: new GitHubPublisher({} as never, { record: () => {} } as never, {}),
      llmConfigured: () => false,
    });
    const out = await w.propose({ findingId: "f", title: "t", spec: "s", targetPaths: ["apps/evolution/tests/a.test.ts"], acceptanceTest: "t" });
    expect(out.reason).toBe("llm_not_configured");
    expect(getCalls()).toBe(0);
  });
});
