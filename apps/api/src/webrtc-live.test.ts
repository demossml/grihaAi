import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { RTCPeerConnection } from "werift";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { MockTtsProvider } from "@griha/tts";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { MockStreamingSttProvider } from "./app/voice/live/streaming-stt.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 73);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";

before(async () => {
  process.env.GRIHA_VOICE_TRANSPORT = "webrtc";
  process.env.GRIHA_WEBRTC_ICE_GATHER_TIMEOUT_MS = "1000";
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-webrtc-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, realtimeVoice: true },
    streamingStt: new MockStreamingSttProvider("Проверка WebRTC"),
    tts: new MockTtsProvider(),
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  delete process.env.GRIHA_VOICE_TRANSPORT;
  delete process.env.GRIHA_WEBRTC_ICE_GATHER_TIMEOUT_MS;
  delete process.env.GRISH_AI_HOME;
  store?.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("WebRTC live voice", () => {
  it("exchanges SDP answer and opens a DataChannel live session", async () => {
    const metaRes = await app.request("/api/app/meta", { headers: { Cookie: cookie } });
    const meta = (await metaRes.json()) as { features: Record<string, unknown> };
    assert.equal(meta.features.webrtcVoice, true);

    const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, iceUseIpv4: true, iceUseIpv6: false });
    const dc = pc.createDataChannel("griha-live", { ordered: true });
    const messages: Array<Record<string, unknown>> = [];
    dc.onMessage.subscribe((raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) messages.push(parsed as Record<string, unknown>);
      } catch {
        // ignore non-JSON
      }
    });
    const opened = Promise.withResolvers<void>();
    dc.stateChange.subscribe((value) => {
      if (value === "open") opened.resolve();
    });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === "complete") {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 1000);
      pc.iceGatheringStateChange.subscribe((state) => {
        if (state === "complete") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    const sdp = pc.localDescription?.sdp ?? "";
    assert.ok(sdp.includes("v=0"));
    const offerRes = await app.request("/api/app/voice-live/webrtc/offer", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "offer", sdp }),
    });
    assert.equal(offerRes.status, 200);
    const answer = (await offerRes.json()) as { sdp: string; sessionId: string; type: string };
    assert.equal(answer.type, "answer");
    assert.ok(answer.sdp.includes("v=0"));
    await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    await Promise.race([
      opened.promise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("datachannel_open_timeout")), 5000)),
    ]);
    dc.send(JSON.stringify({
      type: "session.start",
      protocolVersion: 2,
      clientFeatures: { localVad: true, bargeIn: true, binaryAudio: true },
      dialogueMode: "auto",
      audio: { format: "pcm_s16le", sampleRate: 16000, channels: 1, frameMs: 20 },
    }));
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !messages.some((message) => message.type === "session.ready")) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(messages.some((message) => message.type === "session.ready"), `messages: ${JSON.stringify(messages)}`);
    dc.send(JSON.stringify({ type: "ping" }));
    while (Date.now() < deadline && !messages.some((message) => message.type === "pong")) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(messages.some((message) => message.type === "pong"), `messages: ${JSON.stringify(messages)}`);
    dc.send(JSON.stringify({ type: "session.stop" }));
    dc.close();
    await pc.close();
  });
});
