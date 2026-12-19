import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ProviderUrlError } from "@griha/providers";
import {
  MockTtsProvider,
  OpenAiCompatibleTtsProvider,
  TtsProviderError,
  createTtsProviderFromEnv,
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

  it("creates providers from env with SSRF policy", () => {
    assert.equal(createTtsProviderFromEnv({}), undefined);
    assert.ok(createTtsProviderFromEnv({ GRIHA_TTS_PROVIDER: "mock" }) instanceof MockTtsProvider);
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
