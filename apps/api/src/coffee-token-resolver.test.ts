import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveCoffeeToken } from "./app/turns/coffee-token.js";

describe("coffee token trusted resolver (D5)", () => {
  it("resolves the coffee token from a fixed env allowlist only", () => {
    assert.deepEqual(
      resolveCoffeeToken({ GRIHA_COFFEE_TOKEN: "test-coffee-token", GRIHA_APP_API_TOKEN: "test-app-api-token" }),
      { envName: "GRIHA_COFFEE_TOKEN", value: "test-coffee-token" },
    );
    assert.deepEqual(
      resolveCoffeeToken({ GRIHA_APP_API_TOKEN: "test-app-api-token" }),
      { envName: "GRIHA_APP_API_TOKEN", value: "test-app-api-token" },
    );
    assert.equal(resolveCoffeeToken({ GRIHA_MASTER_KEY: "test-master-key", PATH: "/usr/bin" }), undefined);
    assert.equal(resolveCoffeeToken({ GRIHA_COFFEE_TOKEN: "line\nbreak" }), undefined);
    assert.equal(resolveCoffeeToken({}), undefined);
  });
});
