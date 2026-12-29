import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SecretaryStore } from "@griha/secretary-data";
import { recordBoundaryAudit } from "./app/turns/boundary-audit.js";

describe("W4-04 SEC-04 boundary audit telemetry", () => {
  it("records a security.boundary audit event for warn-mode findings", () => {
    const events: Array<Record<string, unknown>> = [];
    const store = { appendAudit: (event: Record<string, unknown>) => events.push(event) } as unknown as SecretaryStore;
    recordBoundaryAudit(
      store,
      { tenantId: "t1", userId: "u1", turnId: "turn1" },
      { findings: [{ label: "PII", kind: "email" }], mode: "warn", redacted: false, blocked: false },
      { destination: "llm_cloud", direction: "llm_cloud" },
    );
    assert.equal(events.length, 1);
    assert.equal(events[0]?.action, "security.boundary");
    assert.equal(events[0]?.targetType, "turn");
    const meta = events[0]?.meta as Record<string, unknown>;
    assert.equal(meta.mode, "warn");
    assert.deepEqual(meta.labels, ["PII"]);

    recordBoundaryAudit(
      store,
      { tenantId: "t1", userId: "u1" },
      { findings: [], mode: "warn", redacted: false, blocked: false },
      { destination: "llm_cloud", direction: "llm_cloud" },
    );
    assert.equal(events.length, 1, "no findings — no audit");
  });
});

describe("V4-07 boundary audit on every message and subagent tool path", () => {
  it("writes a security.boundary event for findings in the second and later messages, without duplicates within one message", async () => {
    const { openSecretaryStore } = await import("@griha/secretary-data");
    const { resolveSecretaryConfig } = await import("./app/config.js");
    const { ProviderService } = await import("./app/providers/service.js");
    const { runProviderCall } = await import("./app/turns/provider-call.js");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");

    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-boundary-audit-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000902", "Owner");
      const cfg = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 9),
        voiceDir: path.join(home, "voice"),
      });
      const encoder = new TextEncoder();
      const fetchImpl: typeof fetch = async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`));
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`));
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const providers = new ProviderService(store, cfg, fetchImpl);
      const provider = providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const messages = [
        { role: "user" as const, content: "первое письмо: first@example.com" },
        { role: "user" as const, content: "второе письмо: second@example.com и third@example.com" },
      ];
      await runProviderCall({
        providers,
        store,
        config: provider as never,
        apiKey: "sk-test",
        user: owner,
        messages,
        maxTokens: 64,
        attribution: { tenantId: owner.tenantId, userId: owner.id, turnId: "turn-1", conversationId: "conv-1" },
      });
      const events = store.listAudit({ tenantId: owner.tenantId, action: "security.boundary", limit: 50 });
      assert.equal(events.length, 2, "one event per message with findings");
      for (const event of events) {
        const meta = event.meta as Record<string, unknown>;
        assert.equal(meta.direction, "llm_cloud");
      }
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
