import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionApp } from "../src/app/main.js";
import { EvolutionApiServer } from "../src/api/server.js";

const AGENT_TOKEN = "agent-v2-token";
const INGEST_TOKEN = "ingest-v2-token";

describe("Evolution v2 HTTP API", () => {
  let dir: string;
  let app: EvolutionApp;
  let server: EvolutionApiServer;
  let base: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "evo-api-v2-"));
    const cfg = join(dir, "evolution.yaml");
    const dbPath = join(dir, "test.db");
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
    path: "${dbPath.replace(/\\/g, "/")}"
    wal: true
  github:
    enabled: false
  security:
    redact_secrets: true
`,
      "utf8",
    );
    app = new EvolutionApp(cfg);
    app.db.path = dbPath;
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

  it("durably ingests v2 envelopes idempotently and exposes health/metrics", async () => {
    const event = {
      event_id: "evt_api_v2_1",
      schema_version: "2.0",
      occurred_at: "2026-12-27T10:00:00.000Z",
      event_name: "runtime.exception",
      severity: "ERROR",
      source: "grisha_core",
      service: "api",
      correlation: { trace_id: "trace_api_v2", turn_id: "turn_api_v2", conversation_id: "conv_api_v2" },
      attributes: { error_type: "RateLimitError", module: "providers", release: "abc1234", fingerprint: "providers:RateLimitError:abc1234", title: "Provider timeout" },
      body: { message: "Authorization: Bearer super-secret-token should be redacted" },
    };
    const ingest = await fetch(`${base}/api/v2/events:ingest`, {
      method: "POST",
      headers: { authorization: `Bearer ${INGEST_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ request_id: "req_api_v2", events: [event, { event_id: "bad", schema_version: "2.0", event_name: "runtime.exception", source: "core" }] }),
    });
    expect(ingest.status).toBe(202);
    const body1 = await ingest.json() as { accepted_event_ids: string[]; rejected: Array<{ event_id: string }>; request_id: string };
    expect(body1.request_id).toBe("req_api_v2");
    expect(body1.accepted_event_ids).toEqual(["evt_api_v2_1"]);
    expect(body1.rejected.map((r) => r.event_id)).toEqual(["bad"]);

    const dup = await fetch(`${base}/api/v2/events:ingest`, {
      method: "POST",
      headers: { authorization: `Bearer ${INGEST_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ events: [event] }),
    });
    expect(dup.status).toBe(202);
    const body2 = await dup.json() as { accepted_event_ids: string[]; duplicate_event_ids: string[] };
    expect(body2.duplicate_event_ids).toEqual(["evt_api_v2_1"]);
    expect(body2.accepted_event_ids).toEqual([]);

    const stored = await fetch(`${base}/api/v2/events/evt_api_v2_1`, { headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    expect(stored.status).toBe(200);
    const storedText = await stored.text();
    expect(storedText).toContain("RateLimitError");
    expect(storedText).not.toContain("super-secret-token");

    await app.v2.pollOnce();
    const health = await fetch(`${base}/api/v2/health`, { headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    expect(health.status).toBe(200);
    const healthBody = await health.json() as { events_total: number };
    expect(healthBody.events_total).toBeGreaterThanOrEqual(1);

    const metrics = await fetch(`${base}/api/v2/metrics`, { headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    expect(metrics.status).toBe(200);
    const metricsBody = await metrics.json() as { metrics: { events_received_total: number; findings_created_total: number } };
    expect(metricsBody.metrics.events_received_total).toBeGreaterThanOrEqual(1);
    expect(metricsBody.metrics.findings_created_total).toBeGreaterThanOrEqual(1);
  });

  it("creates verified findings, investigations, proposals and denies patch at default autonomy", async () => {
    const manual = await fetch(`${base}/api/v2/findings`, {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({
        fingerprint: "manual:provider:timeout",
        title: "Provider timeout",
        summary: "Provider calls time out under load",
        severity: "ERROR",
        finding_category: "runtime_reliability",
        module: "providers",
        commit_sha: "abc1234",
      }),
    });
    expect(manual.status).toBe(202);
    const findings = await fetch(`${base}/api/v2/findings?limit=10`, { headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    expect(findings.status).toBe(200);
    const list = await findings.json() as { items: Array<Record<string, unknown>> };
    expect(list.items.length).toBeGreaterThanOrEqual(1);
    const finding = list.items[0]!;
    const findingId = String(finding.finding_id);
    expect(finding.status).toBe("investigating");

    const detail = await fetch(`${base}/api/v2/findings/${findingId}`, { headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    expect(detail.status).toBe(200);
    const detailBody = await detail.json() as { item: { evidence: unknown[]; timeline: unknown[] } };
    expect(detailBody.item.evidence.length).toBeGreaterThanOrEqual(1);
    expect(detailBody.item.timeline.length).toBeGreaterThanOrEqual(1);

    const inv = await fetch(`${base}/api/v2/findings/${findingId}/investigations`, {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ trigger: "manual" }),
    });
    expect(inv.status).toBe(202);
    const invBody = await inv.json() as { item: { run_id: string; status: string } };
    expect(invBody.item.status).toBe("queued");
    await app.v2.pollOnce();
    const invGet = await fetch(`${base}/api/v2/investigations/${invBody.item.run_id}`, { headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
    expect(invGet.status).toBe(200);
    const invGetBody = await invGet.json() as { item: { status: string } };
    expect(invGetBody.item.status).toBe("inconclusive");

    const proposal = await fetch(`${base}/api/v2/findings/${findingId}/proposals`, {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ plan: true }),
    });
    expect(proposal.status).toBe(201);
    const proposalBody = await proposal.json() as { item: { proposal_id: string; affected_paths_json: string } };
    expect(proposalBody.item.proposal_id).toBeTruthy();

    const patch = await fetch(`${base}/api/v2/proposals/${proposalBody.item.proposal_id}/patch-attempts`, {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ diff: "diff --git a/docs/none.md b/docs/none.md\n" }),
    });
    expect(patch.status).toBe(201);
    const patchBody = await patch.json() as { item: { accepted: boolean; attempt: { status: string } } };
    expect(patchBody.item.accepted).toBe(false);
  });
});
