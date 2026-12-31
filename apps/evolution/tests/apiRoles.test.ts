import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionApp } from "../src/app/main.js";
import { EvolutionApiServer } from "../src/api/server.js";

const AGENT = "roles-agent-token";
const INGEST = "roles-ingest-token";
const OWNER = "roles-owner-token";
const AUTOPILOT = "roles-autopilot-token";

describe("roles matrix — owner / autopilot / agent on admin, merge and propose routes", () => {
  let dir: string;
  let app: EvolutionApp;
  let server: EvolutionApiServer;
  let base: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "evo-roles-"));
    const cfg = join(dir, "evolution.yaml");
    writeFileSync(
      cfg,
      `evolution:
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
      agentToken: AGENT,
      ingestToken: INGEST,
      ownerToken: OWNER,
      autopilotToken: AUTOPILOT,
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

  const post = (path: string, token: string | null, body: unknown = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const get = (path: string, token: string | null) =>
    fetch(`${base}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("status is readable by every role and rejected without a token", async () => {
    expect((await get("/api/v1/status", null)).status).toBe(401);
    for (const token of [AGENT, AUTOPILOT, OWNER]) {
      expect((await get("/api/v1/status", token)).status).toBe(200);
    }
  });

  it("pause/resume is owner-only", async () => {
    expect((await post("/api/v1/autonomy/pause", AGENT, { paused: true })).status).toBe(403);
    expect((await post("/api/v1/autonomy/pause", AUTOPILOT, { paused: true })).status).toBe(403);
    const paused = await post("/api/v1/autonomy/pause", OWNER, { paused: true });
    expect(paused.status).toBe(200);
    expect(((await paused.json()) as { paused: boolean }).paused).toBe(true);

    expect((await post("/api/v1/autonomy/resume", AGENT)).status).toBe(403);
    const resumed = await post("/api/v1/autonomy/resume", OWNER);
    expect(resumed.status).toBe(200);
    expect(((await resumed.json()) as { paused: boolean }).paused).toBe(false);
  });

  it("self-update needs merge (autopilot ok, agent denied)", async () => {
    expect((await post("/api/v1/self-update", AGENT)).status).toBe(403);
    expect((await post("/api/v1/self-update", AUTOPILOT)).status).toBe(200);
  });

  it("github admin routes are owner-only", async () => {
    for (const path of ["/api/v1/github/sync", "/api/v1/github/poll", "/api/v1/github/state"]) {
      expect((await post(path, AGENT)).status).toBe(403);
      expect((await post(path, AUTOPILOT)).status).toBe(403);
    }
    const owner = await post("/api/v1/github/sync", OWNER);
    expect([200, 502]).toContain(owner.status);
  });

  it("propose is allowed for agent, autopilot and owner", async () => {
    for (const token of [AGENT, AUTOPILOT, OWNER]) {
      const res = await post("/api/v1/patches", token, {
        findingId: "fnd_roles",
        title: "Role probe",
        spec: "noop",
        targetPaths: ["apps/evolution/tests/"],
        acceptanceTest: "apps/evolution/tests/",
      });
      expect(res.status).not.toBe(403);
    }
  });

  it("autonomy status is exposed to every role", async () => {
    for (const token of [AGENT, AUTOPILOT, OWNER]) {
      expect((await get("/api/v1/autonomy/status", token)).status).toBe(200);
    }
  });
});
