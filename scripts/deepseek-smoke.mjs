import { OpenAICompatibleAdapter, DEFAULT_DEEPSEEK_BASE_URL } from "@griha/providers";

const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
if (!apiKey) {
  console.error("DEEPSEEK_API_KEY is required for the smoke test.");
  process.exit(2);
}
const config = {
  id: "deepseek-smoke",
  tenantId: "smoke",
  userId: "smoke",
  kind: "deepseek",
  baseUrl: process.env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_DEEPSEEK_BASE_URL,
  models: { main: "deepseek-chat", fast: "deepseek-chat", reasoning: "deepseek-reasoner" },
  enabled: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
const adapter = new OpenAICompatibleAdapter();
const health = await adapter.healthCheck(config, apiKey);
if (!health.ok) {
  console.error(JSON.stringify({ ok: false, step: "health", error: health.message }));
  process.exit(1);
}
const started = Date.now();
let firstTokenMs = null;
let text = "";
try {
  for await (const chunk of adapter.chat({
    config,
    apiKey,
    role: "fast",
    messages: [
      { role: "system", content: "Отвечай одним коротким предложением." },
      { role: "user", content: "Скажи «Гриша на связи»." },
    ],
    maxTokens: 40,
    timeoutMs: 30_000,
    idleTimeoutMs: 15_000,
  })) {
    if (chunk.type === "text" && chunk.text) {
      if (firstTokenMs === null) firstTokenMs = Date.now() - started;
      text += chunk.text;
    }
  }
  console.log(JSON.stringify({ ok: true, model: config.models.fast, firstTokenMs, totalMs: Date.now() - started, chars: text.length, preview: text.slice(0, 120) }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, step: "stream", error: error instanceof Error ? error.message : String(error), totalMs: Date.now() - started }));
  process.exit(1);
}
