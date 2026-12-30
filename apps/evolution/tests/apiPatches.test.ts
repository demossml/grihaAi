import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionApp } from "../src/app/main.js";
import { EvolutionApiServer } from "../src/api/server.js";
import { RoleGuard } from "../src/core/roles.js";

const AGENT_TOKEN = "agent-test-token";
const INGEST_TOKEN = "ingest-test-token";
const OWNER_TOKEN = "owner-test-token";
const AUTOPILOT_TOKEN = "autopilot-test-token";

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
      ownerToken: OWNER_TOKEN,
      autopilotToken: AUTOPILOT_TOKEN,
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

  const call = (method: string, path: string, body?: unknown, token: string = AGENT_TOKEN) =>
    fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  const validPatch = {
    findingId: "F1",
    title: "Fix retry",
    spec: "spec",
    targetPaths: ["apps/evolution/tests/t.test.ts"],
    acceptanceTest: "apps/evolution/tests/t.test.ts",
  };

  it("POST /api/v1/patches validates the body; actor comes from the token, not the body", async () => {
    const bad = await call("POST", "/api/v1/patches", { title: "x" });
    expect(bad.status).toBe(400);
    // viewer has no token; the role itself cannot propose
    expect(() => new RoleGuard("viewer").assert("propose")).toThrow(/not allowed/);
    // spoofing actor in the body is ignored: an agent token cannot self-update
    const spoof = await call("POST", "/api/v1/self-update", { actor: "owner" });
    expect(spoof.status).toBe(403);
    // autopilot token is allowed to deploy (merge right), owner too
    expect((await call("POST", "/api/v1/self-update", {}, AUTOPILOT_TOKEN)).status).toBe(200);
    expect((await call("POST", "/api/v1/self-update", {}, OWNER_TOKEN)).status).toBe(200);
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
    expect((await call("POST", "/api/v1/self-update", {})).status).toBe(403);
    expect((await call("POST", "/api/v1/github/sync", {})).status).toBe(403);
    const su = await call("POST", "/api/v1/self-update", {}, OWNER_TOKEN);
    expect(su.status).toBe(200);
    const sync = await call("POST", "/api/v1/github/sync", {}, OWNER_TOKEN);
    expect(sync.status).toBe(200);
    expect((await call("POST", "/api/v1/github/poll", {})).status).toBe(403);
    expect((await call("POST", "/api/v1/github/state", {})).status).toBe(403);
    const poll = (await (await call("POST", "/api/v1/github/poll", {}, OWNER_TOKEN)).json()) as { started: unknown[]; failed: unknown[] };
    expect(poll.started).toEqual([]);
    const st = await call("POST", "/api/v1/github/state", { label: "test" }, OWNER_TOKEN);
    expect(st.status).toBe(200);
  });

  it("autonomy kill-switch and status are token-gated (W3-7)", async () => {
    const status = await call("GET", "/api/v1/autonomy/status");
    expect(status.status).toBe(200);
    const st = (await status.json()) as { paused: boolean; max_level: string };
    expect(st.paused).toBe(false);
    expect((await call("POST", "/api/v1/autonomy/pause", { paused: true })).status).toBe(403);
    expect((await call("POST", "/api/v1/autonomy/pause", { paused: true }, AUTOPILOT_TOKEN)).status).toBe(403);
    const pause = await call("POST", "/api/v1/autonomy/pause", { paused: true }, OWNER_TOKEN);
    expect(pause.status).toBe(200);
    const after = (await (await call("GET", "/api/v1/autonomy/status")).json()) as { paused: boolean };
    expect(after.paused).toBe(true);
    expect((await call("POST", "/api/v1/autonomy/pause", { paused: false }, OWNER_TOKEN)).status).toBe(200);
  });

  it("sessions, prompt templates and patch addresses exist (W6/W7)", async () => {
    const tpl = await call("GET", "/api/v1/prompts/templates");
    expect(tpl.status).toBe(200);
    const tplJson = (await tpl.json()) as { items: Array<{ name: string }> };
    expect(tplJson.items.map((t) => t.name).sort()).toEqual(["bugfix", "feature", "refactor"]);

    const sessions = await call("GET", "/api/v1/sessions");
    expect(sessions.status).toBe(200);
    expect(((await sessions.json()) as { items: unknown[] }).items).toEqual([]);
    expect((await call("GET", "/api/v1/sessions/nope")).status).toBe(404);

    const created = await call("POST", "/api/v1/patches", validPatch);
    const { patch_id: patchId } = (await created.json()) as { patch_id: string };
    const one = (await (await call("GET", `/api/v1/patches/${patchId}`)).json()) as { item: { url: string } };
    expect(one.item.url).toMatch(new RegExp(`/api/v1/patches/${patchId}$`));
  });
});
