import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { buildWebhookRequest, parseTriggerArgs, readStdin, runTrigger } from "./trigger.mjs";

function bufferStream() {
  let out = "";
  return { write: (value) => { out += String(value); return true; }, get text() { return out; } };
}

describe("G5-10 local trigger CLI", () => {
  it("parses automationId and optional prompt", () => {
    assert.deepEqual(parseTriggerArgs(["node", "scripts/trigger.mjs", "auto-1", "Сделай сводку"]), { automationId: "auto-1", prompt: "Сделай сводку" });
    assert.deepEqual(parseTriggerArgs(["node", "scripts/trigger.mjs"]), { automationId: "", prompt: undefined });
  });

  it("reads prompt from a piped stdin stream", async () => {
    const stream = Readable.from(["Первая строка\n", "Вторая строка"]);
    const text = await readStdin(stream);
    assert.match(text, /Первая строка/);
    assert.match(text, /Вторая строка/);
  });

  it("fails with exit 2 when required env is missing", async () => {
    const stderr = bufferStream();
    const code = await runTrigger(["node", "scripts/trigger.mjs", "auto-1", "prompt"], { env: {}, stdout: bufferStream(), stderr, stdin: Readable.from([]) });
    assert.equal(code, 2);
    assert.match(stderr.text, /GRIHA_API_URL/);
  });

  it("fails with exit 2 for empty prompt", async () => {
    const stderr = bufferStream();
    const code = await runTrigger(["node", "scripts/trigger.mjs", "auto-1"], {
      env: { GRIHA_API_URL: "http://127.0.0.1:8787", GRIHA_WEBHOOK_KEY: "test-webhook-key" },
      stdout: bufferStream(),
      stderr,
      stdin: { isTTY: true },
    });
    assert.equal(code, 2);
    assert.match(stderr.text, /prompt/);
  });

  it("signs the webhook request and prints run/turn ids without leaking the key", async () => {
    let captured;
    const stdout = bufferStream();
    const code = await runTrigger(["node", "scripts/trigger.mjs", "auto-1", "Сделай сводку"], {
      env: { GRIHA_API_URL: "http://127.0.0.1:8787", GRIHA_WEBHOOK_KEY: "test-webhook-key" },
      stdout,
      stderr: bufferStream(),
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return new Response(JSON.stringify({ ok: true, run: { id: "run-1" }, turnId: "turn-1" }), { status: 202, headers: { "content-type": "application/json" } });
      },
      eventId: "evt-1",
      timestamp: 1700000000,
    });
    assert.equal(code, 0);
    assert.equal(captured.url, "http://127.0.0.1:8787/automations/webhook/auto-1");
    assert.equal(captured.init.headers["x-griha-event-id"], "evt-1");
    assert.equal(captured.init.headers["x-griha-timestamp"], "1700000000");
    assert.match(captured.init.headers["x-griha-signature"], /^sha256=[0-9a-f]{64}$/);
    assert.equal(captured.init.body, JSON.stringify({ prompt: "Сделай сводку" }));
    assert.equal(JSON.parse(stdout.text).runId, "run-1");
    assert.equal(JSON.parse(stdout.text).turnId, "turn-1");
    assert.equal(stdout.text.includes("test-webhook-key"), false);
    const direct = buildWebhookRequest({ apiUrl: "http://x/", webhookKey: "test-key", automationId: "a b", prompt: "p", eventId: "e", timestamp: 1 });
    assert.match(direct.url, /\/automations\/webhook\/a%20b$/);
  });

  it("returns exit 1 on HTTP error", async () => {
    const stderr = bufferStream();
    const code = await runTrigger(["node", "scripts/trigger.mjs", "auto-1", "prompt"], {
      env: { GRIHA_API_URL: "http://127.0.0.1:8787", GRIHA_WEBHOOK_KEY: "test-key" },
      stdout: bufferStream(),
      stderr,
      fetchImpl: async () => new Response("bad signature", { status: 401 }),
    });
    assert.equal(code, 1);
    assert.match(stderr.text, /HTTP 401/);
  });
});
