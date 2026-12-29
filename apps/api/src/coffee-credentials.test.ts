import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasCoffeeCredentials } from "./app/turns/coffee-secret.js";

describe("V4-10 / D24 coffee credentials predicate", () => {
  it("returns false when only GRIHA_COFFEE_STORE_UUID is set", () => {
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_STORE_UUID: "store-1" }), false);
  });

  it("returns false when AGENT_SECRET_REF points to a missing secret", () => {
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_AGENT_SECRET_REF: "secret:API_APP_67COFFEE_RU" }), false);
  });

  it("returns true with STORE_UUID plus env token or resolvable agent ref", () => {
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_STORE_UUID: "store-1", GRIHA_COFFEE_TOKEN: "agt_test" }), true);
    assert.equal(
      hasCoffeeCredentials(["API_APP_67COFFEE_RU"], {
        GRIHA_COFFEE_STORE_UUID: "store-1",
        GRIHA_COFFEE_AGENT_SECRET_REF: "secret:API_APP_67COFFEE_RU",
      }),
      true,
    );
  });

  it("BASE_URL alone does not enable coffee tools (W7-24)", () => {
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_BASE_URL: "https://app.67coffee.ru/api/agent/v1" }), false);
  });
});
