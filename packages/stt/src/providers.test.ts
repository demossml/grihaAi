import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProviderUrlError } from "@griha/providers";
import {
  LocalSttProvider,
  MockSttProvider,
  OpenAiCompatibleSttProvider,
  SttProviderError,
  createSttProviderFromEnv,
} from "./providers.js";

describe("STT providers", () => {
  it("sends multipart audio to an OpenAI-compatible endpoint", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, ...(init ? { init } : {}) });
      return new Response(JSON.stringify({ text: "  привет  ", language: "ru", duration: 1.5 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const provider = new OpenAiCompatibleSttProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "stt-key",
      model: "whisper-1",
      fetchImpl: fakeFetch,
    });
    const result = await provider.transcribe({
      audio: Buffer.from("audio"),
      mime: "audio/webm",
      language: "ru",
    });
    assert.equal(result.text, "привет");
    assert.equal(result.language, "ru");
    assert.equal(result.durationMs, 1500);
    assert.equal(calls[0]?.url, "https://api.example.com/v1/audio/transcriptions");
    assert.equal(calls[0]?.init?.method, "POST");
    const body = calls[0]?.init?.body;
    assert.ok(body instanceof FormData);
    assert.equal(body.get("model"), "whisper-1");
    assert.equal(body.get("language"), "ru");
    assert.ok(body.get("file"));
  });

  it("classifies STT HTTP errors and retryability", async () => {
    const provider = new OpenAiCompatibleSttProvider({
      baseUrl: "https://api.example.com/v1",
      apiKey: "k",
      fetchImpl: async () => new Response("busy", { status: 429 }),
    });
    await assert.rejects(
      () => provider.transcribe({ audio: Buffer.from("a"), mime: "audio/webm" }),
      (error: unknown) =>
        error instanceof SttProviderError &&
        error.code === "stt_http_429" &&
        error.retryable === true &&
        error.status === 429,
    );
  });

  it("keeps local STT worker warm between dictation requests", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "stt-warm-test-"));
    const script = path.join(dir, "fake_serve.py");
    const marker = path.join(dir, "starts.txt");
    writeFileSync(
      script,
      "import json, os, sys\n" +
        "marker = os.environ.get('GRIHA_TEST_WARM_MARKER')\n" +
        "if marker:\n    open(marker, 'a').write('start\\n')\n" +
        "for line in sys.stdin:\n" +
        "    req = json.loads(line)\n" +
        "    print(json.dumps({'id': req.get('id'), 'ok': True, 'text': 'привет', 'language': 'ru', 'durationMs': 7}), flush=True)\n",
      "utf8",
    );
    process.env.GRIHA_TEST_WARM_MARKER = marker;
    const provider = new LocalSttProvider({ scriptPath: script });
    try {
      const input = { audio: Buffer.from("fake"), mime: "audio/wav", language: "ru" };
      const first = await provider.transcribe(input);
      const second = await provider.transcribe(input);
      assert.equal(first.text, "привет");
      assert.equal(second.text, "привет");
      assert.equal(readFileSync(marker, "utf8").trim().split("\n").length, 1);
    } finally {
      provider.close();
      delete process.env.GRIHA_TEST_WARM_MARKER;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates providers from env with SSRF policy", () => {
    assert.equal(createSttProviderFromEnv({}), undefined);
    assert.ok(createSttProviderFromEnv({ GRIHA_STT_PROVIDER: "mock" }) instanceof MockSttProvider);
    const openai = createSttProviderFromEnv({
      GRIHA_STT_BASE_URL: "https://api.example.com/v1",
      GRIHA_STT_API_KEY: "k",
    });
    assert.ok(openai instanceof OpenAiCompatibleSttProvider);
    assert.throws(
      () => createSttProviderFromEnv({ GRIHA_STT_BASE_URL: "http://127.0.0.1:8000/v1" }),
      (error: unknown) => error instanceof ProviderUrlError,
    );
  });
});
