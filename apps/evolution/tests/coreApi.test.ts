import { describe, it, expect } from "vitest";
import { PluginRegistry } from "../src/core/registry.js";
import type { CoreContext, Plugin } from "../src/core/api.js";
import type { Event } from "../src/collector/eventModels.js";

const ev = (): Event => ({ event_id: "e1", event_name: "x", timestamp: new Date().toISOString() }) as unknown as Event;

describe("W5-1 — CoreContext core ports", () => {
  const ports = {
    findings: { list: () => [{ finding_id: "fnd_1" }] },
    pr: { propose: async () => ({ patchId: "patch_1" }) },
    skills: { catalog: () => "skills", loadSkill: () => null },
  };

  it("exposes findings port to plugins", async () => {
    let seen: unknown = null;
    const p: Plugin = { name: "reader", version: "1", onEvent: (ctx: CoreContext) => void (seen = ctx.findings?.list({})) };
    const r = new PluginRegistry({ ports });
    r.register(p);
    await r.dispatch(ev());
    expect(seen).toEqual([{ finding_id: "fnd_1" }]);
  });

  it("withholds the pr port unless the plugin has pr:write", async () => {
    let without: unknown = "unset";
    let withPort: unknown = "unset";
    const a: Plugin = { name: "no-pr", version: "1", onEvent: (ctx) => void (without = ctx.pr) };
    const b: Plugin = { name: "with-pr", version: "1", permissions: ["pr:write"], onEvent: (ctx) => void (withPort = typeof ctx.pr?.propose) };
    const r = new PluginRegistry({ ports });
    r.register(a);
    r.register(b, ["pr:write"]);
    await r.dispatch(ev());
    expect(without).toBeUndefined();
    expect(withPort).toBe("function");
  });
});
