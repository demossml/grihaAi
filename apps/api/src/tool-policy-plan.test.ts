import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { effectiveToolPolicy, filterToolsByPolicy, isPlanSafe, isToolAllowedByPolicy } from "./app/turns/tool-policy.js";

describe("W4-11 TLS-02 plan mode is read-only", () => {
  it("blocks http_request and skill tools in plan mode", () => {
    const policy = effectiveToolPolicy({
      allowedToolNames: null,
      skillToolAllowlist: null,
      profileAllowedTools: null,
      operationMode: "plan",
    });
    assert.equal(isToolAllowedByPolicy("http_request", policy), false);
    assert.equal(isToolAllowedByPolicy("skill_run", policy), false);
    assert.equal(isToolAllowedByPolicy("skill_run_code", policy), false);
    assert.equal(isToolAllowedByPolicy("plan_submit", policy), true);
    assert.equal(isToolAllowedByPolicy("task_list", policy), true);
    assert.equal(isPlanSafe("http_request"), false);

    const allowed = filterToolsByPolicy(["http_request", "skill_run", "plan_submit", "task_list"], policy);
    assert.deepEqual(allowed, ["plan_submit", "task_list"]);

    const actPolicy = effectiveToolPolicy({
      allowedToolNames: null,
      skillToolAllowlist: null,
      profileAllowedTools: null,
      operationMode: "act",
    });
    assert.equal(isToolAllowedByPolicy("http_request", actPolicy), true);
  });
});
