import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server as HttpServer } from "node:http";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { MockTtsProvider } from "@griha/tts";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { MockStreamingSttProvider } from "./app/voice/live/streaming-stt.js";
import { LIVE_FRAME_BYTES, LIVE_FRAME_SAMPLES, LIVE_SAMPLE_RATE } from "./app/voice/live/protocol.js";
import { attachLiveVoiceWebSocket } from "./app/voice/live/ws.js";
import { LiveSessionRegistry } from "./app/voice/live/session-registry.js";

function makeFrame(amplitude: number): Buffer {
  const frame = Buffer.alloc(LIVE_FRAME_BYTES);
  for (let i = 0; i < LIVE_FRAME_SAMPLES; i++) frame.writeInt16LE(amplitude, i * 2);
  return frame;
}

function waitForMessage(ws: WebSocket, predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 8000): Promise<Record<string, unknown>> {
  const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
  const timer = setTimeout(() => {
    ws.off("message", onMessage);
    reject(new Error("websocket_message_timeout"));
  }, timeoutMs);
  const onMessage = (raw: WebSocket.RawData): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const message = parsed as Record<string, unknown>;
    if (!predicate(message)) return;
    clearTimeout(timer);
    ws.off("message", onMessage);
    resolve(message);
  };
  ws.on("message", onMessage);
  return promise;
}

async function openSocket(url: string, cookie: string): Promise<WebSocket> {
  const ws = new WebSocket(url, { headers: { Cookie: cookie } });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}

async function sendSpeech(ws: WebSocket, startSeq: number): Promise<number> {
  let seq = startSeq;
  for (let i = 0; i < 5; i++) {
    seq++;
    ws.send(JSON.stringify({ type: "audio.chunk", seq, pcm: makeFrame(0).toString("base64"), sampleRate: LIVE_SAMPLE_RATE }));
  }
  for (let i = 0; i < 12; i++) {
    seq++;
    ws.send(JSON.stringify({ type: "audio.chunk", seq, pcm: makeFrame(9000).toString("base64"), sampleRate: LIVE_SAMPLE_RATE }));
  }
  for (let i = 0; i < 45; i++) {
    seq++;
    ws.send(JSON.stringify({ type: "audio.chunk", seq, pcm: makeFrame(0).toString("base64"), sampleRate: LIVE_SAMPLE_RATE }));
  }
  return seq;
}

describe("live voice protocol v3 and resume", () => {
  let home = "";
  let store: SecretaryStore;
  let runtime: SecretaryRuntime;
  let server: HttpServer;
  let wsUrl = "";
  let httpBase = "";
  let cookie = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-live-v3-"));
    process.env.GRIHA_LIVE_SESSION_GRACE_MS = "5000";
    process.env.GRIHA_LIVE_SESSION_RESUME_MAX_AGE_MS = "600000";
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    const owner = store.ensureOwner("777000913", "Owner");
    const session = store.createSession(owner.id);
    cookie = `griha_app_session=${session.token}`;
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 7), realtimeVoice: true },
      streamingStt: new MockStreamingSttProvider("Привет Гриша"),
      tts: new MockTtsProvider(),
    });
    const app = new Hono();
    app.route("/api/app", runtime.routes);
    const served = serve({ fetch: app.fetch, port: 0 });
    server = served as unknown as HttpServer;
    attachLiveVoiceWebSocket(server, runtime, { maxSessions: 8, maxSessionsPerUser: 8 });
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address() as AddressInfo;
    wsUrl = `ws://127.0.0.1:${address.port}/api/app/voice/live`;
    httpBase = `http://127.0.0.1:${address.port}/api/app`;
  });

  after(async () => {
    delete process.env.GRIHA_LIVE_SESSION_GRACE_MS;
    delete process.env.GRIHA_LIVE_SESSION_RESUME_MAX_AGE_MS;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("negotiates v3, emits sequenced events and resumes after disconnect with replay", async () => {
    const ws = await openSocket(wsUrl, cookie);
    const readyPromise = waitForMessage(ws, (m) => m.type === "session.ready");
    ws.send(JSON.stringify({
      type: "session.start",
      protocolVersion: 3,
      dialogueMode: "chat",
      audio: { format: "pcm_s16le", sampleRate: LIVE_SAMPLE_RATE, channels: 1, frameMs: 20 },
    }));
    const ready = await readyPromise;
    assert.equal(ready.protocolVersion, 3);
    assert.equal(typeof ready.seq, "number");
    assert.equal(typeof ready.sessionId, "string");
    const features = ready.features as Record<string, unknown>;
    assert.equal(features.semanticTurn, true);
    assert.equal(features.reconnect, true);
    assert.equal(features.addressedSpeech, true);
    const sessionId = String(ready.sessionId);
    let lastSeq = Number(ready.seq);

    const turnPromise = waitForMessage(ws, (m) => m.type === "turn.created");
    await sendSpeech(ws, 0);
    const created = await turnPromise;
    assert.equal(created.v, 3);
    const diagStages = runtime.liveDiagnostics.snapshot(500, sessionId).map((entry) => entry.stage);
    assert.ok(diagStages.includes("session.started"));
    assert.ok(diagStages.includes("stt.final"));
    assert.ok(diagStages.includes("turn.commit"));
    lastSeq = Math.max(lastSeq, Number(created.seq ?? lastSeq));
    const turnId = String(created.turnId);
    ws.close();
    await new Promise<void>((resolve) => ws.once("close", () => resolve()));

    // Worker completes the turn while the client is disconnected; those events must replay on resume.
    await runtime.worker.tick();
    const persisted = store.listEvents(turnId, 0);
    assert.ok(persisted.some((event) => event.type === "done"));

    const ws2 = await openSocket(wsUrl, cookie);
    const replayMessages: Record<string, unknown>[] = [];
    ws2.on("message", (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") replayMessages.push(parsed);
      } catch {
        // ignore
      }
    });
    const resumedPromise = waitForMessage(ws2, (m) => m.type === "session.resumed");
    ws2.send(JSON.stringify({ type: "session.resume", sessionId, lastSeq }));
    const resumed = await resumedPromise;
    assert.equal(resumed.sessionId, sessionId);
    assert.ok(Number(resumed.replayed) > 0, `expected replay after lastSeq=${lastSeq}`);
    assert.ok(replayMessages.some((m) => m.type === "assistant.completed" || m.type === "turn.completed" || m.type === "done"));
    ws2.close();
    await new Promise<void>((resolve) => ws2.once("close", () => resolve()));
  });

  it("defers incomplete semantic phrases until turn.commit", async () => {
    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "griha-live-v3-defer-"));
    const store2 = openSecretaryStore(path.join(home2, "secretary.sqlite"));
    const owner2 = store2.ensureOwner("777000914", "Owner");
    const session2 = store2.createSession(owner2.id);
    const cookie2 = `griha_app_session=${session2.token}`;
    const stt = new MockStreamingSttProvider("Я хочу потому что");
    const runtime2 = createSecretaryRuntime({
      store: store2,
      config: { enabled: true, devMode: true, ownerTelegramId: owner2.telegramId, masterKey: Buffer.alloc(32, 8), realtimeVoice: true },
      streamingStt: stt,
      tts: new MockTtsProvider(),
    });
    const app2 = new Hono();
    app2.route("/api/app", runtime2.routes);
    const served2 = serve({ fetch: app2.fetch, port: 0 });
    const server2 = served2 as unknown as HttpServer;
    // Use the main server's WS ingress for routing, but the new runtime has a new store registry;
    // start a dedicated WebSocket ingress for this runtime.
    attachLiveVoiceWebSocket(server2, runtime2, { maxSessions: 8, maxSessionsPerUser: 8 });
    await new Promise<void>((resolve) => server2.once("listening", () => resolve()));
    const addr = server2.address() as AddressInfo;
    const url2 = `ws://127.0.0.1:${addr.port}/api/app/voice/live`;
    const ws = await openSocket(url2, cookie2);
    const readyPromise = waitForMessage(ws, (m) => m.type === "session.ready");
    ws.send(JSON.stringify({
      type: "session.start",
      protocolVersion: 3,
      dialogueMode: "chat",
      audio: { format: "pcm_s16le", sampleRate: LIVE_SAMPLE_RATE, channels: 1, frameMs: 20 },
    }));
    await readyPromise;
    const endpointPromise = waitForMessage(ws, (m) => m.type === "endpoint" && typeof m.decision === "string");
    await sendSpeech(ws, 0);
    const endpoint = await endpointPromise;
    assert.equal(endpoint.decision, "incomplete_short");
    const committedPromise = waitForMessage(ws, (m) => m.type === "turn.committed" || m.type === "turn.created");
    ws.send(JSON.stringify({ type: "turn.commit" }));
    const committed = await committedPromise;
    assert.equal(committed.type, "turn.committed");
    assert.equal(committed.text, "Я хочу потому что");
    ws.close();
    await new Promise<void>((resolve) => ws.once("close", () => resolve()));
    await new Promise<void>((resolve) => server2.close(() => resolve()));
    store2.close();
    fs.rmSync(home2, { recursive: true, force: true });
  });

  it("reconstructs a live session from SQLite and replays persisted events after process restart", async () => {
    const home3 = fs.mkdtempSync(path.join(os.tmpdir(), "griha-live-v3-restart-"));
    const store3 = openSecretaryStore(path.join(home3, "secretary.sqlite"));
    const owner = store3.ensureOwner("777000916", "Owner");
    const sessionId = "lv_resume_from_db";
    const audioConfig = { format: "pcm_s16le" as const, sampleRate: LIVE_SAMPLE_RATE, channels: 1 as const, frameMs: 20 };
    store3.createLiveSession({
      sessionId,
      tenantId: owner.tenantId,
      userId: owner.id,
      transport: "ws",
      protocolVersion: 3,
      state: { protocolVersion: 3, dialogueMode: "auto", audioConfig, mode: "hands_free" },
    });
    store3.appendLiveSessionEvent({
      sessionId,
      seq: 2,
      eventId: "evt_old_turn",
      type: "turn.created",
      payload: { v: 3, seq: 2, eventId: "evt_old_turn", sessionId, type: "turn.created", turnId: "turn_old", conversationId: "conv_old", mode: "turn", queued: false },
    });
    const registry = new LiveSessionRegistry({ store: store3, stt: new MockStreamingSttProvider("Привет Гриша") });
    const messages: Record<string, unknown>[] = [];
    const resumed = await registry.resume({
      sessionId,
      user: owner,
      transport: "ws",
      lastSeq: 1,
      send: (message) => messages.push(message as unknown as Record<string, unknown>),
    });
    assert.ok(!("error" in resumed));
    if ("error" in resumed) return;
    assert.ok(resumed.replayed >= 1);
    assert.ok(messages.some((m) => m.type === "turn.created" && m.turnId === "turn_old"));
    assert.equal(store3.maxLiveSessionEventSeq(sessionId) >= 2, true);
    assert.ok(messages.some((m) => m.type === "session.resumed" && m.sessionId === sessionId));
    await resumed.session.close("test_restart_done");
    store3.close();
    fs.rmSync(home3, { recursive: true, force: true });
  });

  it("exposes sanitized live diagnostics and accepts client diagnostic batches", async () => {
    const upload = await fetch(`${httpBase}/voice-live/client-diagnostics`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "pwa_test_diag",
        sessionId: "lv_test_diag",
        reason: "manual",
        entries: [
          { ts: new Date().toISOString(), level: "error", event: "ws.error", data: { message: "Authorization: Bearer top-secret-token", token: "sk-123456789012345678901234", count: 1 } },
        ],
      }),
    });
    assert.equal(upload.status, 200);
    const uploadBody = await upload.json() as { ok: boolean; recorded: number };
    assert.equal(uploadBody.ok, true);
    assert.equal(uploadBody.recorded, 1);

    const diag = await fetch(`${httpBase}/voice-live/diagnostics?limit=100`, { headers: { cookie } });
    assert.equal(diag.status, 200);
    const raw = await diag.text();
    assert.ok(!raw.includes("top-secret-token"));
    assert.ok(!raw.includes("sk-123456789012345678901234"));
    const body = JSON.parse(raw) as { ok: boolean; recent: Array<{ stage: string; data: Record<string, unknown> }>; health: Record<string, unknown> };
    assert.equal(body.ok, true);
    assert.ok(body.recent.some((entry) => entry.stage === "client.ws.error"));
    assert.ok(body.health.streamingStt);
  });
});
