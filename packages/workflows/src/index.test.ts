import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getWorkflowDefinition, isSafeWorkflowTool, resolveWorkflowSteps } from "./index.js";

describe("workflow definitions", () => {
  it("resolves $input args and omits undefined values", () => {
    const definition = getWorkflowDefinition("coffee_sales_report");
    assert.ok(definition);
    const steps = resolveWorkflowSteps(definition, { month: "2026-12" });
    assert.equal(steps[0]?.tool, "coffee_sales_sellers");
    assert.equal(steps[0]?.args.month, "2026-12");
    assert.equal("storeUuid" in (steps[0]?.args ?? {}), false);
  });

  it("only allows read-only tools in built-in workflows", () => {
    for (const name of ["coffee_sales_report", "knowledge_brief", "task_overview"]) {
      const definition = getWorkflowDefinition(name);
      assert.ok(definition);
      for (const step of definition.steps) {
        if (step.kind === "tool") assert.equal(isSafeWorkflowTool(step.tool ?? ""), true, step.tool);
      }
    }
    assert.equal(isSafeWorkflowTool("host_exec"), false);
  });
});
