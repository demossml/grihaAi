import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";
import type { ProviderConfig } from "@griha/secretary-core";

function config(): ProviderConfig {
  return {
    id: "p1",
    tenantId: "t1",
    userId: "u1",
    kind: "deepseek",
    baseUrl: "https://api.deepseek.com",
    models: { main: "deepseek-chat", fast: "deepseek-chat", vision: "deepseek-flash" },
    enabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe("DeepSeek vision", () => {
  it("sends image_url content blocks to deepseek-flash model", async () => {
    const adapter = new OpenAICompatibleAdapter();
    const sentRequests: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      sentRequests.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      const body = [
        'data: {"choices":[{"delta":{"content":"На фото кот"}}]}',
        "data: [DONE]",
        "",
      ].join("\n\n");
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    const chunks: string[] = [];
    for await (const chunk of adapter.chat({
      config: config(),
      apiKey: "sk-test",
      role: "vision",
      messages: [
        { role: "user", content: "Что на фото?", images: [{ dataUrl: "data:image/png;base64,AAAA" }] },
      ],
      fetchImpl,
    })) {
      if (chunk.type === "text" && chunk.text) chunks.push(chunk.text);
    }
    assert.equal(sentRequests.length, 1);
    const sent = sentRequests[0];
    assert.ok(sent);
    assert.equal(sent.model, "deepseek-flash");
    const messages = sent.messages as Array<{ role: string; content: unknown }>;
    assert.equal(messages[0]!.role, "user");
    const blocks = messages[0]!.content as Array<Record<string, unknown>>;
    assert.equal(blocks[0]!.type, "text");
    assert.equal(blocks[1]!.type, "image_url");
    const image = blocks[1]!.image_url as { url: string };
    assert.equal(image.url, "data:image/png;base64,AAAA");
    assert.equal(chunks.join(""), "На фото кот");
  });
});
