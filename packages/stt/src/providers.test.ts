import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ProviderUrlError } from "@griha/providers";
import {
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
