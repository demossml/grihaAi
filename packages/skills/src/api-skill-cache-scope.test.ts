import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { executeApiSkillOperation, type ApiSkillExecutorDeps, type ApiSkillManifest } from "./api-skills.js";

const manifest: ApiSkillManifest = {
  schema_version: 1,
  name: "example-api",
  display_name: "Example API",
  base_url: "https://api.example.test",
  allowed_hosts: ["api.example.test"],
  risk: "read_only",
  operations: [
    { id: "list", method: "GET", path: "/items", risk: "read_only", cache_ttl_sec: 60 },
  ],
};

describe("W4-07 CON-01 api skill cache scope", () => {
  it("isolates cached responses per cache scope", async () => {
    const cache = new Map();
    let calls = 0;
    const request: ApiSkillExecutorDeps["request"] = async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify({ calls }), durationMs: 1, headers: {} };
    };
    const depsFor = (scope: string): ApiSkillExecutorDeps => ({
      request,
      cache: cache as never,
      cacheScope: scope,
      now: () => 1_000,
    });

    const first = await executeApiSkillOperation(manifest, "list", {}, depsFor("tenant1:userA"));
    const second = await executeApiSkillOperation(manifest, "list", {}, depsFor("tenant1:userB"));
    const again = await executeApiSkillOperation(manifest, "list", {}, depsFor("tenant1:userA"));

    assert.equal(first.cached, undefined);
    assert.equal(second.cached, undefined, "userB must not get userA cached response");
    assert.equal(calls, 2);
    assert.equal(again.cached, true, "same scope reuses cache");
    assert.equal(calls, 2);
    assert.ok([...cache.keys()].every((key) => key.startsWith("tenant1:user")));
  });

  it("fails closed when cacheScope is missing or empty", async () => {
    const request: ApiSkillExecutorDeps["request"] = async () => ({ status: 200, body: "{}", durationMs: 1, headers: {} });
    await assert.rejects(
      () => executeApiSkillOperation(manifest, "list", {}, { request, cache: new Map() } as unknown as ApiSkillExecutorDeps),
      /cacheScope is required/,
    );
    await assert.rejects(
      () => executeApiSkillOperation(manifest, "list", {}, { request, cache: new Map(), cacheScope: "   " } as ApiSkillExecutorDeps),
      /cacheScope is required/,
    );
  });
});
