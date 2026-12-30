import { describe, it, expect } from "vitest";
import { DEFAULT_PATCH_LIMITS, PatchPlanner, pathAllowed } from "../src/codegen/patchPlanner.js";

describe("W0-1 — patch limits under the monorepo", () => {
  it("allows codegen/plugin/skill/docs paths", () => {
    expect(pathAllowed("apps/evolution/src/codegen/agentCodegen.ts", DEFAULT_PATCH_LIMITS)).toBe(true);
    expect(pathAllowed("apps/evolution/src/plugins/x.ts", DEFAULT_PATCH_LIMITS)).toBe(true);
    expect(pathAllowed("packages/skills/skills/expenses/SKILL.md", DEFAULT_PATCH_LIMITS)).toBe(true);
    expect(pathAllowed("docs/RUNBOOK.md", DEFAULT_PATCH_LIMITS)).toBe(true);
  });

  it("rejects security, api, bot and deploy paths", () => {
    expect(pathAllowed("apps/evolution/src/security/audit.ts", DEFAULT_PATCH_LIMITS)).toBe(false);
    expect(pathAllowed("apps/api/src/app/turns/worker.ts", DEFAULT_PATCH_LIMITS)).toBe(false);
    expect(pathAllowed("apps/agent/src/bot.ts", DEFAULT_PATCH_LIMITS)).toBe(false);
    expect(pathAllowed("deploy/x.sh", DEFAULT_PATCH_LIMITS)).toBe(false);
  });

  it("planner accepts allowed target and rejects disallowed", () => {
    const planner = new PatchPlanner();
    const ok = planner.plan({
      findingId: "F",
      title: "T",
      spec: "S",
      targetPaths: ["apps/evolution/tests/x.test.ts"],
      acceptanceTest: "apps/evolution/tests/x.test.ts",
    });
    expect(ok.status).toBe("proposed");
    expect(() =>
      planner.plan({
        findingId: "F",
        title: "T",
        spec: "S",
        targetPaths: ["apps/api/x.ts"],
        acceptanceTest: "apps/evolution/tests/x.test.ts",
      }),
    ).toThrow(/path not allowed/);
  });
});
