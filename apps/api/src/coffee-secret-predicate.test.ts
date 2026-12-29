import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasCoffeeCredentials, isCoffeeSecretName } from "./app/turns/coffee-secret.js";

describe("W6-11 FU-COF-03 coffee secret predicate", () => {
  it("treats only the agent token as coffee credentials", () => {
    assert.equal(isCoffeeSecretName("API_APP_67COFFEE_RU"), true);
    assert.equal(isCoffeeSecretName("API_APP_67COFFEE_RU_EXTERNAL"), false);
    assert.equal(hasCoffeeCredentials(["API_APP_67COFFEE_RU_EXTERNAL"], {}), false);
    assert.equal(hasCoffeeCredentials(["API_APP_67COFFEE_RU"], {}), true);
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_TOKEN: "agt_test" }), true);
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_BASE_URL: "https://app.67coffee.ru/api/agent/v1" }), false);
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_STORE_UUID: "store-1" }), false, "V4-10: store UUID alone is not a token");
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_STORE_UUID: "store-1", GRIHA_COFFEE_TOKEN: "agt_test" }), true);
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_AGENT_SECRET_REF: "secret:API_APP_67COFFEE_RU" }), false, "missing secret is not resolvable");
    assert.equal(hasCoffeeCredentials(["API_APP_67COFFEE_RU"], { GRIHA_COFFEE_AGENT_SECRET_REF: "secret:API_APP_67COFFEE_RU" }), true);
    assert.equal(hasCoffeeCredentials([], { GRIHA_COFFEE_AGENT_SECRET_REF: "secret:OTHER" }), false);
  });
});
