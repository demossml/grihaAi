import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { MockSttProvider } from "@griha/stt";
import { MockTtsProvider } from "@griha/tts";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { openSecretaryStore } from "@griha/secretary-data";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 11);
let home = "";
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";

interface TranscribeBody {
  text: string;
  assetId: string;
  latencyMs: number;
}

function isTranscribeBody(value: unknown): value is TranscribeBody {
  return (
    value !== null &&
    typeof value === "object" &&
    "text" in value &&
    typeof value.text === "string" &&
    "assetId" in value &&
    typeof value.assetId === "string" &&
    "latencyMs" in value &&
    typeof value.latencyMs === "number"
  );
}

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      Cookie: cookie,
      ...(init.headers ?? {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-voice-providers-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: {
      enabled: true,
      devMode: true,
      ownerTelegramId: OWNER,
      masterKey: MASTER,
      voiceDir: path.join(home, "voice"),
    },
    stt: new MockSttProvider("привет из stt"),
    tts: new MockTtsProvider(),
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  runtime.store.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("voice provider routes", () => {
  it("uses STT provider, returns latency and writes audit", async () => {
    const form = new FormData();
    form.append("audio", new File([new Uint8Array([1, 2, 3])], "voice.webm", { type: "audio/webm" }));
    const res = await authed("/api/app/voice/transcribe", { method: "POST", body: form });
    assert.equal(res.status, 200);
    const body: unknown = await res.json();
    assert.ok(isTranscribeBody(body));
    assert.equal(body.text, "привет из stt");
    assert.ok(body.latencyMs >= 0);
    assert.ok(body.assetId.startsWith("va_"));
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    const audit = runtime.store.listAudit({ tenantId: owner.tenantId, limit: 10 });
    assert.ok(audit.some((entry) => entry.action === "voice.transcribe"));
  });

  it("uses TTS provider and returns latency header", async () => {
    const res = await authed("/api/app/voice/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Привет", format: "wav" }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "audio/wav");
    assert.ok(Number(res.headers.get("x-voice-latency-ms")) >= 0);
    assert.ok((await res.arrayBuffer()).byteLength > 0);
  });
});
