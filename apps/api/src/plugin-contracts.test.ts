import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FacetRegistry, defineFacet, evolveContractValue, planPluginApply, validatePluginManifestV2 } from "./app/plugins/contracts.js";

describe("plugin contracts and facets", () => {
  it("validates manifests, facets and contract versions", () => {
    assert.deepEqual(validatePluginManifestV2({
      name: "demo",
      version: "1.2.3",
      facets: { server: "server.ts", worker: "worker.ts", web: "web.tsx" },
      contracts: [{ id: "demo.api", version: 2, accepts: [1], evolve: (input) => ({ ...(input as Record<string, unknown>), version: 2 }) }],
    }), { ok: true, errors: [] });
    const bad = validatePluginManifestV2({ name: "bad name", version: "1", facets: { web: "../escape.ts" }, contracts: [{ id: "x", version: 0, accepts: [0] }] });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.includes("invalid_name"));
    assert.ok(bad.errors.includes("invalid_facet:web"));
  });

  it("evolves contracts only when accepted and reports apply mode", () => {
    const contract = { id: "demo.api", version: 2, accepts: [1], evolve: (input: unknown) => ({ ...(input as Record<string, unknown>), version: 2, migrated: true }) };
    const evolved = evolveContractValue(contract, { version: 1, value: "x" }) as Record<string, unknown>;
    assert.equal(evolved.version, 2);
    assert.equal(evolved.migrated, true);
    assert.throws(() => evolveContractValue({ id: "demo.api", version: 2, accepts: [1] }, { version: 1 }), /contract_evolve_missing/);
    assert.equal(planPluginApply([]).action, "noop");
    assert.equal(planPluginApply(["src/core.ts"]).action, "restart_needed");
    const reload = planPluginApply(["plugins/demo/server.ts", "plugins/demo/web.tsx"]);
    assert.equal(reload.action, "reload");
    assert.deepEqual(reload.facets.sort(), ["server", "web"]);
  });

  it("registers and applies facets by host", async () => {
    const registry = new FacetRegistry();
    const facet = defineFacet({ host: "web", name: "panel", run: (value) => `web:${String(value)}` });
    const dispose = registry.register(facet);
    assert.deepEqual(registry.list("web").map((item) => item.name), ["panel"]);
    assert.deepEqual(await registry.apply("web", "panel", "x"), { ok: true, result: "web:x" });
    dispose();
    assert.deepEqual(await registry.apply("web", "panel"), { ok: false, error: "facet_not_found" });
  });
});
