import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { buildDialogueContext, maybeSummarizeDialogue } from "./app/turns/context-builder.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER_TG = "777000111";

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("context-builder performance (R-25)", () => {
  it("finds memory with a single query and skips assignment lookups for non-employees", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      for (let i = 0; i < 2000; i++) {
        store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: `Факт номер ${i} про работу и планы` });
      }
      store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "preference", text: "Пользователь любит кофе по утрам" });
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Perf" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "ctx-perf" }).turn;

      const calls = { listMemory: 0, searchMemoryByWords: 0, listAssignmentsForUser: 0, listMessages: 0 };
      const wrap = <K extends keyof typeof calls>(name: K, original: (...args: never[]) => unknown) => (...args: never[]) => {
        calls[name]++;
        return original(...(args as never[]));
      };
      const originalListMemory = store.listMemory.bind(store);
      const originalSearch = store.searchMemoryByWords.bind(store);
      const originalAssignments = store.listAssignmentsForUser.bind(store);
      (store as unknown as { listMemory: typeof store.listMemory }).listMemory = wrap("listMemory", originalListMemory as unknown as (...args: never[]) => unknown) as typeof store.listMemory;
      (store as unknown as { searchMemoryByWords: typeof store.searchMemoryByWords }).searchMemoryByWords = wrap("searchMemoryByWords", originalSearch as unknown as (...args: never[]) => unknown) as typeof store.searchMemoryByWords;
      (store as unknown as { listAssignmentsForUser: typeof store.listAssignmentsForUser }).listAssignmentsForUser = wrap("listAssignmentsForUser", originalAssignments as unknown as (...args: never[]) => unknown) as typeof store.listAssignmentsForUser;

      const started = performance.now();
      const ctx = buildDialogueContext({ store, turn, user: owner, userMessage: "Что ты знаешь про кофе?" });
      const elapsed = performance.now() - started;

      assert.equal(calls.searchMemoryByWords, 1, "memory must be searched with exactly one query");
      assert.equal(calls.listMemory, 0, "no per-word or fallback listMemory calls when the single query matched");
      assert.equal(calls.listAssignmentsForUser, 0, "assignments are only queried for employees");
      assert.ok(ctx.messages.some((m) => m.content.includes("кофе")));
      assert.ok(elapsed < 250, `buildDialogueContext over 2000 memories took ${elapsed.toFixed(1)}ms`);
    } finally {
      store.close();
    }
  });

  it("does not read 200 messages when there is nothing new to summarize", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Summary" });
      for (let i = 0; i < 20; i++) {
        store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение ${i}` });
      }
      const first = maybeSummarizeDialogue(store, conv.id);
      assert.equal(first.summarized, true);

      let listMessagesCalls = 0;
      const original = store.listMessages.bind(store);
      (store as unknown as { listMessages: typeof store.listMessages }).listMessages = ((...args: Parameters<typeof store.listMessages>) => {
        listMessagesCalls++;
        return original(...args);
      }) as typeof store.listMessages;

      const second = maybeSummarizeDialogue(store, conv.id);
      assert.equal(second.summarized, false);
      assert.equal(listMessagesCalls, 0, "no message read when there are no new messages");
    } finally {
      store.close();
    }
  });

  it("reindexes memories that have no embedding after a completed turn", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-reindex-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 21), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, async () => sse([{ choices: [{ delta: { content: "Ок." } }] }, { usage: { prompt_tokens: 10, completion_tokens: 2 } }]));
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const embedded: string[] = [];
      const embeddings = {
        model: "test-embed",
        embed: async (text: string) => {
          embedded.push(text);
          return [1, 0, 0];
        },
      };
      const worker = new TurnWorker(store, providers, () => new Date(), undefined, embeddings as unknown as ConstructorParameters<typeof TurnWorker>[4], undefined);
      const memory = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Важный факт без эмбеддинга" });
      assert.ok(store.listMemoryWithoutEmbedding(owner.tenantId, owner.id, "test-embed", 20).some((item) => item.id === memory.id));
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Reindex" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "reindex-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Привет" });
      assert.equal(await worker.tick(), true);
      // indexMissingMemories is fire-and-forget; let it finish.
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(embedded.includes("Важный факт без эмбеддинга"));
      assert.equal(store.listMemoryWithoutEmbedding(owner.tenantId, owner.id, "test-embed", 20).some((item) => item.id === memory.id), false);
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("surfaces available skills in the PWA context (mirrors Telegram core-agent)", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Skills" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "ctx-skills" }).turn;
      const ctx = buildDialogueContext({ store, turn, user: owner, userMessage: "Какие у тебя есть навыки?" });
      const skillsMsg = ctx.messages.find((m) => m.role === "system" && m.content.includes("## Available skills"));
      assert.ok(skillsMsg, "PWA context must include the available-skills block");
      assert.match(skillsMsg.content, /- http-client:/, "must list the http-client skill");
      assert.match(skillsMsg.content, /- core:/, "must list the core skill");
    } finally {
      store.close();
    }
  });
});
