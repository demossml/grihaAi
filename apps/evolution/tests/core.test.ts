import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRegistry } from "../src/core/registry.js";
import type { CoreContext, Plugin } from "../src/core/api.js";
import type { Event } from "../src/collector/eventModels.js";

const ev = (id = "e1"): Event =>
  ({ event_id: id, event_type: "message_received", source: "grisha_core" }) as unknown as Event;

describe("core/plugin registry", () => {
  it("dispatches events to registered plugins", async () => {
    const seen: string[] = [];
    const p: Plugin = {
      name: "test-p",
      version: "0.1.0",
      onEvent: (_ctx: CoreContext, e: Event) => void seen.push(e.event_id),
    };
    const r = new PluginRegistry();
    r.register(p);
    await r.dispatch(ev("a"));
    await r.dispatch(ev("b"));
    expect(seen).toEqual(["a", "b"]);
    expect(r.stats()[0].events).toBe(2);
  });

  it("isolates plugin failures", async () => {
    const good: Plugin = { name: "good", version: "1", onEvent: () => void 0 };
    const bad: Plugin = {
      name: "bad",
      version: "1",
      onEvent: () => {
        throw new Error("boom");
      },
    };
    const r = new PluginRegistry();
    r.register(bad);
    r.register(good);
    await expect(r.dispatch(ev())).resolves.toBeUndefined();
    const s = r.stats();
    expect(s.find((x) => x.name === "bad")!.errors).toBe(1);
    expect(s.find((x) => x.name === "good")!.errors).toBe(0);
  });

  it("rejects plugins requiring newer core api", () => {
    const r = new PluginRegistry();
    r.register({ name: "future", version: "1", requiresApi: 99 });
    expect(r.names()).toEqual([]);
  });

  it("gates permissions per plugin", async () => {
    let allowed: boolean | null = null;
    const r = new PluginRegistry();
    r.register(
      {
        name: "reader",
        version: "1",
        permissions: ["events:read"],
        onEvent: (ctx) => void (allowed = ctx.hasPermission("pr:write")),
      },
      ["events:read"],
    );
    await r.dispatch(ev());
    expect(allowed).toBe(false);
  });

  it("loads only enabled entries from plugins.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-plugins-"));
    const cfg = join(dir, "plugins.yaml");
    writeFileSync(
      cfg,
      "plugins:\n  - name: on\n    module: a.ts\n    enabled: true\n    permissions: [events:read]\n  - name: off\n    module: b.ts\n    enabled: false\n",
    );
    const r = new PluginRegistry();
    const entries = r.loadConfig(cfg);
    expect(entries.map((e) => e.name)).toEqual(["on"]);
    expect(entries[0].permissions).toEqual(["events:read"]);
  });

  it("returns empty config when plugins.yaml is missing", () => {
    const r = new PluginRegistry();
    expect(r.loadConfig("/nonexistent/plugins.yaml")).toEqual([]);
  });
});
