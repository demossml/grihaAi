import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-22 provider fallback pricing documentation", () => {
  it("env example and pricing doc describe all three fallback tariff vars", () => {
    const env = fs.readFileSync(path.join(ROOT, "deploy/griha-ai.env.example"), "utf8");
    for (const name of [
      "GRIHA_PROVIDER_FALLBACK_PRICE_INPUT_MISS",
      "GRIHA_PROVIDER_FALLBACK_PRICE_INPUT_CACHE_HIT",
      "GRIHA_PROVIDER_FALLBACK_PRICE_OUTPUT",
    ]) {
      assert.match(env, new RegExp(`${name}=`), `${name} must be documented`);
    }
    const doc = fs.readFileSync(path.join(ROOT, "docs/PRICING.md"), "utf8");
    assert.match(doc, /0\.99/);
    assert.match(doc, /3\.96/);
    assert.match(doc, /GRIHA_PROVIDER_FALLBACK_PRICE_OUTPUT/);
  });
});
