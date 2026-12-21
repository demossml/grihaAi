import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER_TG = "777000112";

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("PWA memory auto-capture", () => {
  let store: SecretaryStore;
  let tmpDir = "";
  const oldMode = process.env.GRIHA_MEMORY_AUTOCAPTURE;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-memory-capture-"));
    process.env.GRIHA_MEMORY_AUTOCAPTURE = "enforce";
    store = openSecretaryStore(path.join(tmpDir, "secretary.sqlite"));
  });

  after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (oldMode === undefined) delete process.env.GRIHA_MEMORY_AUTOCAPTURE;
    else process.env.GRIHA_MEMORY_AUTOCAPTURE = oldMode;
  });

  it("captures explicit preference after a completed turn", async () => {
    const owner = store.ensureOwner(OWNER_TG, "Owner");
    const config = resolveSecretaryConfig({
      enabled: true,
      devMode: true,
      ownerTelegramId: OWNER_TG,
      masterKey: Buffer.alloc(32, 42),
      voiceDir: path.join(tmpDir, "voice"),
    });
    const fetchImpl: typeof fetch = async () =>
      sse([{ choices: [{ delta: { content: "Запомнил." } }] }, { usage: { prompt_tokens: 12, completion_tokens: 2 } }]);
    const providers = new ProviderService(store, config, fetchImpl);
    providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
    const worker = new TurnWorker(store, providers);
    const conv = store.createConversation({
      tenantId: owner.tenantId,
      userId: owner.id,
      channel: "pwa",
      title: "Memory capture",
    });
    const turn = store.createTurn({
      conversationId: conv.id,
      userId: owner.id,
      tenantId: owner.tenantId,
      channel: "pwa",
      idempotencyKey: "memory-capture-1",
    }).turn;
    const userMessage = store.appendMessage({
      conversationId: conv.id,
      turnId: turn.id,
      role: "user",
      content: "Запомни, что я люблю кофе по утрам",
    });

    assert.equal(await worker.tick(), true);
    assert.equal(store.getTurn(turn.id)?.status, "completed");
    const memories = store.listMemory(owner.tenantId, owner.id, "кофе", "preference");
    assert.equal(memories.length, 1);
    assert.match(memories[0]?.text ?? "", /люблю кофе/);
    assert.equal(memories[0]?.sourceConversationId, conv.id);
    assert.equal(memories[0]?.sourceMessageId, userMessage.id);
    const audit = store.listAudit({ tenantId: owner.tenantId, limit: 20 }).find((entry) => entry.action === "memory.autocapture");
    assert.ok(audit);
    assert.equal(audit.meta?.kind, "preference");
  });

  it("falls back to memory_save when the model hallucinates instead of calling the tool", async () => {
    const owner = store.ensureOwner(OWNER_TG, "Owner");
    const oldCapture = process.env.GRIHA_MEMORY_AUTOCAPTURE;
    process.env.GRIHA_MEMORY_AUTOCAPTURE = "off";
    try {
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: OWNER_TG,
        masterKey: Buffer.alloc(32, 42),
        voiceDir: path.join(tmpDir, "voice"),
      });
      const fetchImpl: typeof fetch = async () =>
        sse([
          { choices: [{ delta: { content: "Контент документа у меня не открылся — он заблокирован." } }] },
          { usage: { prompt_tokens: 12, completion_tokens: 10 } },
        ]);
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        title: "Hallucination fallback",
      });
      const turn = store.createTurn({
        conversationId: conv.id,
        userId: owner.id,
        tenantId: owner.tenantId,
        channel: "pwa",
        idempotencyKey: "memory-hallucination-fallback-1",
      }).turn;
      store.appendMessage({
        conversationId: conv.id,
        turnId: turn.id,
        role: "user",
        content: "Запомни, что я люблю зелёный чай",
      });

      assert.equal(await worker.tick(), true);
      const memories = store.listMemory(owner.tenantId, owner.id, "чай", "preference");
      assert.equal(memories.length, 1);
      const messages = store.listMessages(conv.id, { limit: 10 });
      const reply = messages.find((message) => message.role === "assistant" && message.content.startsWith("Запомнил:"));
      assert.ok(reply);
      assert.equal(reply.content.includes("документ"), false);
    } finally {
      if (oldCapture === undefined) delete process.env.GRIHA_MEMORY_AUTOCAPTURE;
      else process.env.GRIHA_MEMORY_AUTOCAPTURE = oldCapture;
    }
  });
});
