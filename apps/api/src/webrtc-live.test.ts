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
  delete process.env.GRIHA_LIVE_SESSION_GRACE_MS;
  delete process.env.GRISH_AI_HOME;
  store?.close();
  fs.rmSync(home, { recursive: true, force: true });
});

interface TestPeer {
  pc: InstanceType<typeof RTCPeerConnection>;
  dc: ReturnType<InstanceType<typeof RTCPeerConnection>["createDataChannel"]>;
  messages: Array<Record<string, unknown>>;
  waitFor: (predicate: (message: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
}

async function openPeer(): Promise<TestPeer> {
  const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, iceUseIpv4: true, iceUseIpv6: false });
  const dc = pc.createDataChannel("griha-live", { ordered: true });
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<{ predicate: (message: Record<string, unknown>) => boolean; resolve: (message: Record<string, unknown>) => void }> = [];
  const waitFor = (predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 15_000): Promise<Record<string, unknown>> => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
    const waiter = {
      predicate,
      resolve: (message: Record<string, unknown>): void => {
        clearTimeout(timer);
        resolve(message);
      },
    };
    const timer = setTimeout(() => {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      reject(new Error("webrtc_message_timeout"));
    }, timeoutMs);
    waiters.push(waiter);
    return promise;
  };
  dc.onMessage.subscribe((raw) => {
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const message = parsed as Record<string, unknown>;
      messages.push(message);
      for (const waiter of [...waiters]) {
        if (!waiter.predicate(message)) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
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
    const timer = setTimeout(resolve, 3000);
    pc.iceGatheringStateChange.subscribe((state) => {
      if (state === "complete") {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const offerRes = await app.request("/api/app/voice-live/webrtc/offer", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "offer", sdp: pc.localDescription?.sdp ?? "" }),
  });
  assert.equal(offerRes.status, 200);
  const answer = (await offerRes.json()) as { sdp: string; sessionId: string; type: string };
  await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  const timeout = Promise.withResolvers<never>();
  const timeoutTimer = setTimeout(() => timeout.reject(new Error("datachannel_open_timeout")), 15_000);
  try {
    await Promise.race([opened.promise, timeout.promise]);
  } finally {
    clearTimeout(timeoutTimer);
  }
  return { pc, dc, messages, waitFor };
}

async function closePeer(peer: TestPeer | null | undefined): Promise<void> {
  if (!peer) return;
  try { peer.dc.close(); } catch { /* ignore */ }
  try { await peer.pc.close(); } catch { /* ignore */ }
}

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

  it("resumes a v3 WebRTC DataChannel session through registry on a new peer", async () => {
    // WebRTC peer setup in CI/slow hosts can take >5s; keep the resume grace well above it.
    process.env.GRIHA_LIVE_SESSION_GRACE_MS = "60000";
    let first: TestPeer | null = null;
    let second: TestPeer | null = null;
    try {
      first = await openPeer();
      first.dc.send(JSON.stringify({
        type: "session.start",
        protocolVersion: 3,
        dialogueMode: "auto",
        audio: { format: "pcm_s16le", sampleRate: 16000, channels: 1, frameMs: 20 },
      }));
      const ready = await first.waitFor((message) => message.type === "session.ready");
      assert.equal(ready.protocolVersion, 3);
      const sessionId = String(ready.sessionId);
      const lastSeq = Number(ready.seq);
      await closePeer(first);
      first = null;

      second = await openPeer();
      second.dc.send(JSON.stringify({ type: "session.resume", sessionId, lastSeq }));
      const resumed = await second.waitFor((message) => message.type === "session.resumed");
      assert.equal(resumed.sessionId, sessionId);
      second.dc.send(JSON.stringify({ type: "ping" }));
      const pong = await second.waitFor((message) => message.type === "pong");
      assert.equal(pong.type, "pong");
      second.dc.send(JSON.stringify({ type: "session.stop" }));
      await second.waitFor((message) => message.type === "session.closed");
    } finally {
      await closePeer(first);
      await closePeer(second);
      delete process.env.GRIHA_LIVE_SESSION_GRACE_MS;
    }
  });
});
