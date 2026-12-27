import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionSink } from "./evolution-sink.js";

function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

test("EvolutionSink is a no-op when disabled", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evo-sink-"));
  try {
    const sink = new EvolutionSink({
      enabled: false,
      url: "http://127.0.0.1:1",
      token: "x",
      outboxPath: join(dir, "outbox.db"),
    });
    sink.emit({ event_type: "turn_started", turn_id: "t1" });
    await sink.flush();
    assert.equal(sink.sent, 0);
    assert.equal(sink.isEnabled, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("EvolutionSink delivers events with bearer auth and clears outbox", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evo-sink-"));
  const requests: Array<{ auth?: string; events: Array<Record<string, unknown>> }> = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const raw = await readBody(req);
    requests.push({
      auth: req.headers.authorization,
      events: (JSON.parse(raw) as { events: Array<Record<string, unknown>> }).events,
    });
    res.writeHead(202, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const sink = new EvolutionSink({
    enabled: true,
    url: `http://127.0.0.1:${address.port}`,
    token: "secret-token",
    outboxPath: join(dir, "outbox.db"),
  });
  try {
    sink.emit({ event_type: "turn_empty_response", turn_id: "t1", conversation_id: "c1" });
    sink.emit({ event_type: "message_received", message_id: "m1", message_text: "hello" });
    await sink.flush();
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.auth, "Bearer secret-token");
    assert.equal(requests[0]?.events.length, 2);
    assert.equal(sink.sent, 2);
    await sink.flush();
    assert.equal(requests.length, 1);
  } finally {
    sink.stop();
    server.close();
    await once(server, "close");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("EvolutionSink applies per-event ACK, retryable rejects and dead-letters permanent rejects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evo-sink-v2-"));
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    await readBody(req);
    res.writeHead(202, { "content-type": "application/json" });
    res.end(JSON.stringify({
      ok: true,
      request_id: "req_1",
      accepted_event_ids: ["evt_accepted"],
      duplicate_event_ids: ["evt_duplicate"],
      rejected: [
        { event_id: "evt_permanent", code: "invalid_event", retryable: false },
        { event_id: "evt_retry", code: "storage_full", retryable: true },
      ],
    }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const sink = new EvolutionSink({
    enabled: true,
    url: `http://127.0.0.1:${address.port}`,
    token: "secret-token",
    outboxPath: join(dir, "outbox.db"),
  });
  try {
    for (const id of ["evt_accepted", "evt_duplicate", "evt_permanent", "evt_retry"]) {
      sink.emit({ event_id: id, event_type: "runtime_error", turn_id: id });
    }
    await sink.flush();
    assert.equal(sink.sent, 2);
    assert.equal(sink.deadLettered, 1);
    assert.equal(sink.outboxDepth, 1);
    assert.equal(sink.metrics.dead_lettered, 1);
  } finally {
    sink.stop();
    server.close();
    await once(server, "close");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("EvolutionSink keeps events in outbox when Evolution is unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evo-sink-"));
  const sink = new EvolutionSink({
    enabled: true,
    url: "http://127.0.0.1:1",
    token: "secret-token",
    outboxPath: join(dir, "outbox.db"),
    timeoutMs: 100,
  });
  try {
    sink.emit({ event_type: "turn_started", turn_id: "t1" });
    await sink.flush();
    assert.equal(sink.failed, 1);
    assert.equal(sink.sent, 0);
  } finally {
    sink.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
