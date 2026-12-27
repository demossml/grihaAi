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
import { PcmNormalizer, VadSegmenter } from "./app/voice/live/audio.js";
import { LocalStreamingSttProvider, MockStreamingSttProvider, resolveLiveSttModel, resolveSttScriptPath } from "./app/voice/live/streaming-stt.js";
import { LIVE_FRAME_BYTES, LIVE_FRAME_SAMPLES, LIVE_SAMPLE_RATE } from "./app/voice/live/protocol.js";
import { attachLiveVoiceWebSocket } from "./app/voice/live/ws.js";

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

describe("live voice pipeline", () => {
  it("normalizes 24 kHz PCM into 16 kHz 20 ms frames and detects an utterance with VAD", () => {
    const frames: Buffer[] = [];
    const normalizer = new PcmNormalizer(24000, (frame) => frames.push(frame));
    const input24 = Buffer.alloc(480 * 2);
    for (let i = 0; i < 480; i++) input24.writeInt16LE(4000, i * 2);
    const result = normalizer.pushBase64(input24.toString("base64"), 24000);
    assert.equal(result.frames, 1);
    assert.equal(frames.length, 1);
    assert.equal(frames[0]!.length, LIVE_FRAME_BYTES);

    const events: string[] = [];
    let utterancePcm: Buffer = Buffer.alloc(0);
    const vad = new VadSegmenter(
      { speechThreshold: 0.02, minSpeechMs: 120, endpointSilenceMs: 200 },
      {
        onSpeechDetected: () => events.push("speech"),
        onUtteranceStart: () => events.push("start"),
        onFrame: (_id, frame) => {
          utterancePcm = Buffer.concat([utterancePcm, frame]);
        },
        onPartial: () => events.push("partial"),
        onUtteranceEnd: (_id, pcm) => {
          events.push("end");
          utterancePcm = pcm;
        },
      },
      () => 1_000_000,
    );
    for (let i = 0; i < 6; i++) vad.pushFrame(makeFrame(0));
    for (let i = 0; i < 10; i++) vad.pushFrame(makeFrame(9000));
    for (let i = 0; i < 12; i++) vad.pushFrame(makeFrame(0));
    assert.ok(events.includes("speech"));
    assert.ok(events.includes("start"));
    assert.ok(events.includes("end"));
    assert.equal(utterancePcm.length, (6 + 10 + 10) * LIVE_FRAME_BYTES);
  });

  it("runs a mock streaming STT session and emits partial, final and endpoint", async () => {
    const events: string[] = [];
    const provider = new MockStreamingSttProvider("Проверка живого голоса", "Проверка");
    const session = provider.createSession({
      onPartial: (_id, text) => events.push(`partial:${text}`),
      onFinal: (result) => events.push(`final:${result.text}`),
      onEndpoint: (id) => events.push(`endpoint:${id}`),
      onError: (error) => events.push(`error:${error.message}`),
    });
    session.startUtterance("u_test");
    await session.pushAudio(makeFrame(1000));
    await session.partial();
    const final = await session.endUtterance();
    assert.equal(final?.text, "Проверка живого голоса");
    assert.ok(events.some((event) => event.startsWith("partial:Проверка")));
    assert.ok(events.includes("final:Проверка живого голоса"));
    assert.ok(events.some((event) => event.startsWith("endpoint:")));
    await session.close();
  });

  it("survives a child streaming STT process closing stdin (EPIPE) without crashing the API", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-stt-epipe-"));
    const script = path.join(dir, "exit.mjs");
    fs.writeFileSync(script, "process.exit(0);\n");
    const provider = new LocalStreamingSttProvider({ scriptPath: script, pythonPath: process.execPath, timeoutMs: 300 });
    const { promise: errorPromise, resolve: resolveError } = Promise.withResolvers<string>();
    const session = provider.createSession({
      onPartial: () => {},
      onFinal: () => {},
      onEndpoint: () => {},
      onError: (error) => {
        resolveError(error.message);
      },
    });
    try {
      session.startUtterance("u_epipe");
      for (let i = 0; i < 20; i++) session.pushAudio(makeFrame(1200));
      const message = await errorPromise;
      await session.close();
      assert.match(message, /stt_stream/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves relative STT script paths from the repo root and reports unhealthy local STT honestly", async () => {
    const resolved = resolveSttScriptPath("apps/agent/scripts/stt_stream.py");
    assert.equal(path.isAbsolute(resolved), true);
    assert.equal(fs.existsSync(resolved), true);
    assert.equal(resolveLiveSttModel({ GRIHA_STT_MODEL: "small" }), "small");
    assert.equal(resolveLiveSttModel({ GRIHA_STT_MODEL: "small", GRIHA_STT_LIVE_MODEL: "base" }), "base");
    assert.equal(resolveLiveSttModel({}), "base");
    const missing = new LocalStreamingSttProvider({ scriptPath: "apps/agent/scripts/missing-stt.py" });
    const health = missing.healthCheck();
    assert.equal(health.ok, false);
    assert.match(health.detail ?? "", /stt_stream_script_missing/);

    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "griha-live-meta-"));
    const store2 = openSecretaryStore(path.join(home2, "secretary.sqlite"));
    const owner2 = store2.ensureOwner("777000998", "Owner");
    const runtime2 = createSecretaryRuntime({
      store: store2,
      config: { enabled: true, devMode: true, ownerTelegramId: owner2.telegramId, masterKey: Buffer.alloc(32, 5), realtimeVoice: true },
      streamingStt: missing,
      tts: new MockTtsProvider(),
    });
    try {
      const res = await runtime2.routes.request("/meta");
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.match(text, /"realtimeVoice":false/);
      assert.match(text, /"liveStt":false/);
      assert.match(text, /"liveSttError":"stt_stream_script_missing/);
    } finally {
      store2.close();
      fs.rmSync(home2, { recursive: true, force: true });
    }
  });

  describe("websocket ingress", () => {
    let home = "";
    let store: SecretaryStore;
    let runtime: SecretaryRuntime;
    let server: HttpServer;
    let wsUrl = "";
    let cookie = "";
    const originalKey = process.env.DEEPSEEK_API_KEY;

    before(async () => {
      delete process.env.DEEPSEEK_API_KEY;
      home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-live-voice-"));
      store = openSecretaryStore(path.join(home, "secretary.sqlite"));
      const owner = store.ensureOwner("777000999", "Owner");
      const session = store.createSession(owner.id);
      cookie = `griha_app_session=${session.token}`;
      runtime = createSecretaryRuntime({
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 5), realtimeVoice: true },
        streamingStt: new MockStreamingSttProvider("Привет Гриша"),
        tts: new MockTtsProvider(),
      });
      const app = new Hono();
      app.route("/api/app", runtime.routes);
      const served = serve({ fetch: app.fetch, port: 0 });
      server = served as unknown as HttpServer;
      process.env.GRIHA_LIVE_MAX_SESSIONS = "1";
      attachLiveVoiceWebSocket(server, runtime);
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
      const address = server.address() as AddressInfo;
      wsUrl = `ws://127.0.0.1:${address.port}/api/app/voice/live`;
    });

    after(async () => {
      if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = originalKey;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      delete process.env.GRIHA_LIVE_MAX_SESSIONS;
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    });

    it("rejects unauthenticated upgrades and streams PCM through STT, worker and TTS", async () => {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.on("open", () => {
          ws.close();
          reject(new Error("unexpected_open"));
        });
        ws.on("error", () => resolve());
      });

      const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", (error) => reject(error));
      });
      const messages: Record<string, unknown>[] = [];
      ws.on("message", (raw) => {
        try {
          const parsed: unknown = JSON.parse(String(raw));
          if (parsed && typeof parsed === "object") messages.push(parsed as Record<string, unknown>);
        } catch {
          // ignore non-json
        }
      });
      const readyPromise = waitForMessage(ws, (message) => message.type === "session.ready");
      ws.send(JSON.stringify({
        type: "session.start",
        dialogueMode: "chat",
        audio: { format: "pcm_s16le", sampleRate: LIVE_SAMPLE_RATE, channels: 1, frameMs: 20 },
      }));
      await readyPromise;

      let seq = 0;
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
      const finalPromise = waitForMessage(ws, (message) => message.type === "transcript.final");
      const turnPromise = waitForMessage(ws, (message) => message.type === "turn.created");
      const finalMessage = await finalPromise;
      assert.equal(finalMessage.text, "Привет Гриша");
      const turnMessage = await turnPromise;
      assert.equal(typeof turnMessage.turnId, "string");

      const completedPromise = waitForMessage(ws, (message) => message.type === "assistant.completed", 10_000);
      await runtime.worker.tick();
      const completed = await completedPromise;
      assert.equal(typeof completed.text, "string");
      assert.ok(String(completed.text).length > 0);
      assert.ok(messages.some((message) => message.type === "transcript.partial"));
      assert.ok(messages.some((message) => message.type === "endpoint"));
      assert.ok(messages.some((message) => message.type === "assistant.filler"));
      assert.ok(messages.some((message) => message.type === "tts.chunk"));
      const stopPromise = waitForMessage(ws, (message) => message.type === "tts.stop");
      ws.send(JSON.stringify({ type: "barge_in" }));
      const stopped = await stopPromise;
      assert.equal(stopped.reason, "barge_in");
      await new Promise<void>((resolve) => {
        ws.once("close", () => resolve());
        ws.close();
      });
    });

    it("rejects untrusted Origin, viewer role and excess global live sessions", async () => {
      const expectRejected = async (headers: Record<string, string>): Promise<void> => {
        await new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(wsUrl, { headers });
          ws.once("open", () => {
            ws.close();
            reject(new Error("unexpected_open"));
          });
          ws.once("error", () => resolve());
        });
      };
      await expectRejected({ Cookie: cookie, Origin: "https://evil.example" });

      const owner = store.getUserByTelegramId("777000999");
      assert.ok(owner);
      const viewer = store.createUser({ tenantId: owner.tenantId, telegramId: "777000997", role: "viewer" });
      const viewerSession = store.createSession(viewer.id);
      await expectRejected({ Cookie: `griha_app_session=${viewerSession.token}` });

      const first = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
      await new Promise<void>((resolve, reject) => {
        first.once("open", () => resolve());
        first.once("error", reject);
      });
      await expectRejected({ Cookie: cookie });
      await new Promise<void>((resolve) => {
        first.once("close", () => resolve());
        first.close();
      });
    });
  });
});
