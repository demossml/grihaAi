import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { crossOriginIsolationHeaders } from "./routes/app-static.js";

describe("COOP/COEP headers (GRIHA_COEP)", () => {
  it("are off by default", () => {
    assert.deepEqual(crossOriginIsolationHeaders({}), {});
    assert.deepEqual(crossOriginIsolationHeaders({ GRIHA_COEP: "0" }), {});
  });

  it("are emitted only when GRIHA_COEP=1", () => {
    assert.deepEqual(crossOriginIsolationHeaders({ GRIHA_COEP: "1" }), {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    });
  });
});
