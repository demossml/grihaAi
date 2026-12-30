import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionApp } from "../src/app/main.js";
import { EvolutionApiServer } from "../src/api/server.js";

const AGENT_TOKEN = "agent-test-token";
const INGEST_TOKEN = "ingest-test-token";

describe("Phase H — patches / self-update / github API with roles", () => {
  let dir: string;
  let app: EvolutionApp;
  let server: EvolutionApiServer;
  let base: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "evo-apip-"));
    const cfg = join(dir, "evolution.yaml");
    writeFileSync(
      cfg,
      `
evolution:
  enabled: true
  mode: observer
  llm:
    enabled: false
    automatic_analysis: false
    investigation_enabled: false
  storage:
    path: "${join(dir, "test.db").replace(/\\/g, "/")}"
    wal: true
  github:
    enabled: false
  development:
    code_generation: true
  security:
    redact_secrets: true
  observer:
    cooldown_minutes: 60
`,
      "utf8",
    );
    app = new EvolutionApp(cfg);
    await app.start();
    server = new EvolutionApiServer(app, {
      host: "127.0.0.1",
      port: 0,
      agentToken: AGENT_TOKEN,
      ingestToken: INGEST_TOKEN,
      maxBodyBytes: 1024 * 1024,
    });
    await server.start();
    base = `http://127.0.0.1:${server.port}`;
  });

  afterEach(async () => {
    await server.stop();
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${AGENT_TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  const validPatch = {
    findingId: "F1",
    title: "Fix retry",
    spec: "spec",
    targetPaths: ["tests/t.test.ts"],
    acceptanceTest: "tests/t.test.ts",
  };

  it("POST /api/v1/patches validates the body and rejects viewer", async () => {
    const bad = await call("POST", "/api/v1/patches", { title: "x" });
    expect(bad.status).toBe(400);
    const viewer = await call("POST", "/api/v1/patches", { ...validPatch, actor: "viewer" });
    expect(viewer.status).toBe(403);
  });

  it("POST /api/v1/patches creates a patch (fails safely without an LLM key) and is listed/gettable", async () => {
    const res = await call("POST", "/api/v1/patches", validPatch);
    expect(res.status).toBe(201);
    const json = (await res.json()) as { patch_id: string; status: string; reason: string };
    expect(json.patch_id).toMatch(/^patch_/);
    expect(json.status).toBe("failed");
    expect(json.reason).toBe("llm_not_configured");

    const list = (await (await call("GET", "/api/v1/patches")).json()) as { items: Array<{ id: string }> };
    expect(list.items.map((i) => i.id)).toContain(json.patch_id);
    const one = await call("GET", `/api/v1/patches/${json.patch_id}`);
    expect(one.status).toBe(200);
    expect((await call("GET", "/api/v1/patches/nope")).status).toBe(404);
  });

  it("self-update and github sync are owner-only", async () => {
    expect((await call("POST", "/api/v1/self-update", { actor: "agent" })).status).toBe(403);
    expect((await call("POST", "/api/v1/github/sync", { actor: "agent" })).status).toBe(403);
    const su = await call("POST", "/api/v1/self-update", { actor: "owner" });
    expect(su.status).toBe(200);
    const sync = await call("POST", "/api/v1/github/sync", { actor: "owner" });
    expect(sync.status).toBe(200);
    expect((await call("POST", "/api/v1/github/poll", { actor: "agent" })).status).toBe(403);
    expect((await call("POST", "/api/v1/github/state", { actor: "agent" })).status).toBe(403);
    const poll = (await (await call("POST", "/api/v1/github/poll", { actor: "owner" })).json()) as { started: unknown[]; failed: unknown[] };
    expect(poll.started).toEqual([]);
    const st = await call("POST", "/api/v1/github/state", { actor: "owner", label: "test" });
    expect(st.status).toBe(200);
  });
});
