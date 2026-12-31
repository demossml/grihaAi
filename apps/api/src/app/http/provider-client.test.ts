import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createProviderFetch, isGlobalHttpPoolInstalled, providerHttpOptionsFromEnv, resetGlobalHttpPoolForTests } from "./provider-client.js";

describe("provider http client", () => {
  it("reads pool options from env with safe defaults", () => {
    assert.deepEqual(providerHttpOptionsFromEnv({}), { connections: 8, keepAliveTimeoutMs: 30000, headersTimeoutMs: 30000 });
    const custom = providerHttpOptionsFromEnv({ GRIHA_HTTP_POOL_CONNECTIONS: "4", GRIHA_HTTP_POOL_TIMEOUT_MS: "5000" });
    assert.equal(custom.connections, 4);
    assert.equal(custom.keepAliveTimeoutMs, 5000);
    assert.equal(providerHttpOptionsFromEnv({ GRIHA_HTTP_POOL_CONNECTIONS: "nope" }).connections, 8);
  });

  it("wraps the injected fetch implementation", async () => {
    const calls: string[] = [];
    const fake = async (input: string | URL): Promise<Response> => {
      calls.push(String(input));
      return new Response("ok");
    };
    const providerFetch = createProviderFetch(fake as never);
    const res = await providerFetch("https://provider.example/v1/chat");
    assert.equal(await res.text(), "ok");
    assert.deepEqual(calls, ["https://provider.example/v1/chat"]);
  });

  it("is not installed by default", () => {
    resetGlobalHttpPoolForTests();
    assert.equal(isGlobalHttpPoolInstalled(), false);
  });
});
