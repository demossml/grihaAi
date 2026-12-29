import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ApiSkillValidationError,
  buildOperationRequest,
  classifyApiFailure,
  executeApiSkillOperation,
  generateApiSkillPackage,
  parseToolManifest,
  readApiSkillPackageFromDir,
  sanitizeCapturedCall,
  scoreApiSkill,
  suggestUpdateProposal,
  toolManifestYaml,
  validateApiSkillManifest,
  writeApiSkillPackage,
  type CapturedApiCall,
} from "./api-skills.js";

const calls: CapturedApiCall[] = [
  {
    method: "GET",
    url: "https://api.example.com/v1/products?store=42",
    status: 200,
    responseBody: { items: [{ id: "p1", title: "Latte" }] },
    responseContentType: "application/json",
    durationMs: 35,
  },
  {
    method: "POST",
    url: "https://api.example.com/v1/orders",
    status: 201,
    requestBody: { productId: "p1", qty: 2 },
    responseBody: { id: "order-1", ok: true },
    responseContentType: "application/json",
  },
];

describe("API skills", () => {
  it("validates declarative tool manifests and blocks unsafe input", () => {
    const pkg = generateApiSkillPackage({ name: "example-api", calls });
    assert.equal(pkg.manifest.name, "example-api");
    assert.equal(pkg.manifest.risk, "mixed");
    assert.equal(pkg.manifest.operations.length, 2);
    const round = parseToolManifest(toolManifestYaml(pkg.manifest));
    assert.equal(new URL(round.base_url).origin, "https://api.example.com");
    assert.throws(() => parseToolManifest({ ...pkg.manifest, base_url: "http://127.0.0.1" }), ApiSkillValidationError);
    assert.throws(() => parseToolManifest({ ...pkg.manifest, base_url: "https://evil.example.com" }), ApiSkillValidationError);
    assert.throws(() => parseToolManifest({ ...pkg.manifest, description: "secret sk-123456789012345678901234" }), ApiSkillValidationError);
    const noApproval = { ...pkg.manifest, operations: pkg.manifest.operations.map((op) => op.method === "POST" ? { ...op, requires_approval: false } : op) };
    assert.throws(() => validateApiSkillManifest(noApproval), ApiSkillValidationError);
  });

  it("sanitizes captured calls and redacts secrets", () => {
    const sanitized = sanitizeCapturedCall({
      method: "get",
      url: "https://user:pass@api.example.com/v1/x?token=abc123#frag",
      status: 200,
      requestHeaders: { Authorization: "Bearer abcdefghijkl", "X-API-Key": "secret", "content-type": "application/json" },
      requestBody: { apiKey: "sk-123456789012345678901234", text: "Bearer abcdefghijkl" },
      responseBody: JSON.stringify({ token: "secret", name: "ok" }),
    });
    assert.equal(sanitized.method, "GET");
    assert.equal(sanitized.requestHeaders?.Authorization, undefined);
    assert.equal(sanitized.requestHeaders?.["X-API-Key"], undefined);
    assert.ok(!JSON.stringify(sanitized).includes("sk-123456789012345678901234"));
    assert.ok(!JSON.stringify(sanitized).includes("abcdefghijkl"));
    assert.equal(sanitized.url.includes("abc123"), false);
    assert.equal(sanitized.url.includes("user:pass"), false);
    assert.equal(sanitized.url.includes("#frag"), false);
    if (sanitized.responseBody && typeof sanitized.responseBody === "object" && "token" in sanitized.responseBody) {
      assert.equal(sanitized.responseBody.token, "<REDACTED>");
    } else {
      assert.fail("expected redacted response object");
    }
  });

  it("builds URL path/query/body requests and classifies failures", () => {
    const pkg = generateApiSkillPackage({ name: "example-api", calls });
    const getOp = pkg.manifest.operations.find((op) => op.method === "GET")!;
    const postOp = pkg.manifest.operations.find((op) => op.method === "POST")!;
    const getReq = buildOperationRequest(pkg.manifest, getOp.id, { store: "42" });
    assert.ok(getReq.url.startsWith("https://api.example.com/v1/products"));
    assert.equal(getReq.query?.store, "42");
    assert.equal(getReq.auth?.secret_ref, pkg.manifest.auth?.secret_ref);
    const postReq = buildOperationRequest(pkg.manifest, postOp.id, { productId: "p1", qty: 2 });
    assert.equal(postReq.method, "POST");
    assert.deepEqual(postReq.json, { productId: "p1", qty: 2 });
    assert.equal(classifyApiFailure(401, ""), "auth");
    assert.equal(classifyApiFailure(404, ""), "not_found");
    assert.equal(classifyApiFailure(422, ""), "validation");
    assert.equal(classifyApiFailure(503, ""), "server");
    assert.ok(scoreApiSkill("где заказ в кофейне", pkg.manifest) >= 0);
  });

  it("executes read-only calls with cache and returns operation metadata", async () => {
    const pkg = generateApiSkillPackage({ name: "example-api", calls });
    const op = pkg.manifest.operations.find((item) => item.method === "GET")!;
    const manifest = { ...pkg.manifest, operations: [{ ...op, cache_ttl_sec: 30 }] };
    let requests = 0;
    const cache = new Map<string, { expiresAt: number; result: { ok: boolean; status?: number; body?: unknown; error?: string; errorCode?: string; durationMs: number; cached?: boolean } }>();
    const result = await executeApiSkillOperation(manifest, op.id, { store: "42" }, {
      request: async () => {
        requests += 1;
        return { status: 200, body: JSON.stringify({ items: [] }), durationMs: 12 };
      },
      cache,
      cacheScope: "tenant1:userA",
      now: () => 1_000,
    });
    assert.equal(result.ok, true);
    assert.equal(requests, 1);
    const second = await executeApiSkillOperation(manifest, op.id, { store: "42" }, {
      request: async () => {
        requests += 1;
        return { status: 200, body: "{}", durationMs: 1 };
      },
      cache,
      cacheScope: "tenant1:userA",
      now: () => 1_001,
    });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(requests, 1);
    const afterExpiry = await executeApiSkillOperation(manifest, op.id, { store: "42" }, {
      request: async () => {
        requests += 1;
        return { status: 200, body: "{}", durationMs: 1 };
      },
      cache,
      cacheScope: "tenant1:userA",
      now: () => 40_000,
    });
    assert.equal(afterExpiry.ok, true);
    assert.equal(requests, 2);
  });

  it("writes, reads and proposes an updated version of a skill package", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-skill-"));
    try {
      const pkg = generateApiSkillPackage({ name: "example-api", calls });
      const target = writeApiSkillPackage(dir, "example-api", pkg.files);
      assert.ok(fs.existsSync(path.join(target, "tool.yaml")));
      const loaded = readApiSkillPackageFromDir(target);
      assert.equal(loaded?.manifest.name, "example-api");
      const updatedCalls: CapturedApiCall[] = [
        ...calls,
        { method: "GET", url: "https://api.example.com/v1/products/new", status: 200, responseBody: { id: "new" } },
      ];
      const suggestion = suggestUpdateProposal(loaded!.manifest, updatedCalls, { calls: updatedCalls, version: "0.1.0" });
      assert.equal(suggestion.changed, true);
      assert.equal(suggestion.version, "0.1.1");
      assert.equal(suggestion.manifest.operations.length, 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
