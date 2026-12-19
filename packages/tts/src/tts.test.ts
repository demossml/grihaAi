import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProviderUrlError } from "@griha/providers";
import {
  LocalTtsProvider,
  MockTtsProvider,
  OpenAiCompatibleTtsProvider,
  TtsProviderError,
  createTtsProviderFromEnv,
  withTtsSlot,
} from "./index.js";

describe("TTS providers", () => {
  it("sends speech requests to an OpenAI-compatible endpoint", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, ...(init ? { init } : {}) });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    };
    const provider = new OpenAiCompatibleTtsProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "tts-key",
      model: "tts-model",
      voice: "nova",
      fetchImpl: fakeFetch,
    });
    const result = await provider.synthesize({ text: "Привет", format: "mp3" });
    assert.equal(result.mime, "audio/mpeg");
    assert.deepEqual([...result.audio], [1, 2, 3]);
    assert.equal(calls[0]?.url, "https://api.example.com/v1/audio/speech");
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    assert.equal(body.model, "tts-model");
    assert.equal(body.voice, "nova");
    assert.equal(body.input, "Привет");
  });

  it("classifies TTS errors and preserves mock output", async () => {
    const provider = new OpenAiCompatibleTtsProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "k",
      fetchImpl: async () => new Response("error", { status: 503 }),
    });
    await assert.rejects(
      () => provider.synthesize({ text: "Привет" }),
      (error: unknown) =>
        error instanceof TtsProviderError &&
        error.code === "tts_http_503" &&
        error.retryable === true &&
        error.status === 503,
    );
    const mock = new MockTtsProvider();
    const audio = await mock.synthesize({ text: "Привет" });
    assert.equal(audio.mime, "audio/wav");
    assert.equal(audio.audio.subarray(0, 4).toString(), "RIFF");
  });

  it("synthesizes speech through a local Piper-like binary", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-tts-test-"));
    try {
      const script = path.join(dir, "fake-piper.mjs");
      const model = path.join(dir, "voice.onnx");
      fs.writeFileSync(model, "model");
      fs.writeFileSync(
        script,
        `#!/usr/bin/env node\nimport fs from "node:fs";\nconst args = process.argv.slice(2);\nconst out = args[args.indexOf("--output_file") + 1];\nlet text = "";\nprocess.stdin.on("data", (c) => { text += String(c); });\nprocess.stdin.on("end", () => { fs.writeFileSync(out, Buffer.concat([Buffer.from("RIFF"), Buffer.from(text)])); });\n`,
      );
      fs.chmodSync(script, 0o755);
      const provider = new LocalTtsProvider({ piperBin: script, modelPath: model });
      const result = await provider.synthesize({ text: "Привет" });
      assert.equal(result.mime, "audio/wav");
      assert.equal(result.audio.subarray(0, 4).toString(), "RIFF");
      assert.ok(result.audio.subarray(4).toString().includes("Привет"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates providers from env with SSRF policy", () => {
    assert.equal(createTtsProviderFromEnv({}), undefined);
    assert.ok(createTtsProviderFromEnv({ GRIHA_TTS_PROVIDER: "mock" }) instanceof MockTtsProvider);
    assert.throws(
      () => createTtsProviderFromEnv({ GRIHA_TTS_PROVIDER: "local" }),
      (error: unknown) => error instanceof TtsProviderError && error.code === "tts_piper_model_required",
    );
    const provider = createTtsProviderFromEnv({
      GRIHA_TTS_BASE_URL: "https://api.example.com/v1",
      GRIHA_TTS_API_KEY: "k",
    });
    assert.ok(provider instanceof OpenAiCompatibleTtsProvider);
    assert.throws(
      () => createTtsProviderFromEnv({ GRIHA_TTS_BASE_URL: "http://127.0.0.1:9000/v1" }),
      (error: unknown) => error instanceof ProviderUrlError,
    );
  });
});

describe("local TTS concurrency semaphore (R-23)", () => {
  it("limits concurrent local processes to GRIHA_LOCAL_TTS_CONCURRENCY and runs all tasks", async () => {
    process.env.GRIHA_LOCAL_TTS_CONCURRENCY = "2";
    try {
      let active = 0;
      let maxActive = 0;
      const tasks = Array.from({ length: 6 }, () =>
        withTtsSlot(async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 15));
          active--;
          return "ok";
        }),
      );
      const results = await Promise.all(tasks);
      assert.deepEqual(results, Array.from({ length: 6 }, () => "ok"));
      assert.ok(maxActive <= 2, `expected at most 2 concurrent local TTS processes, got ${maxActive}`);
      assert.equal(maxActive, 2, "slots must be used in parallel up to the limit");
    } finally {
      delete process.env.GRIHA_LOCAL_TTS_CONCURRENCY;
    }
  });
});
