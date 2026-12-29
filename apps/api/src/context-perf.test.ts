import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { compactConversation } from "./app/turns/compaction.js";

const OWNER_TG = "777000111";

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

  it("does not read 200 messages when there is nothing new to summarize", async () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Summary" });
      for (let i = 0; i < 20; i++) {
        store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение ${i}` });
      }
      const first = await compactConversation({ store, tenantId: owner.tenantId, conversationId: conv.id });
      assert.equal(first.compacted, true);

      let listMessagesCalls = 0;
      const original = store.listMessages.bind(store);
      (store as unknown as { listMessages: typeof store.listMessages }).listMessages = ((...args: Parameters<typeof store.listMessages>) => {
        listMessagesCalls++;
        return original(...args);
      }) as typeof store.listMessages;

      const second = await compactConversation({ store, tenantId: owner.tenantId, conversationId: conv.id });
      assert.equal(second.compacted, false);
      assert.equal(listMessagesCalls, 0, "no message read when there are no new messages");
    } finally {
      store.close();
    }
  });

  it("injects room agent instructions and examples into the system prompt", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
      const room = store.createRoom({
        tenantId: owner.tenantId,
        spaceId: space.id,
        creatorId: owner.id,
        title: "Фото чеков",
        visibility: "members",
        aiMode: "always",
      });
      store.upsertRoomAgentProfile({
        roomId: room.id,
        tenantId: owner.tenantId,
        instructions: "Проверяй все полученные фотографии чеков и пиши краткий отчёт.",
        examples: [{ when: "Пришло фото чека", answer: "Проверь дату, сумму и магазин, затем напиши отчёт." }],
        updatedBy: owner.id,
      });
      const turn = store.createTurn({
        conversationId: room.id,
        userId: owner.id,
        tenantId: owner.tenantId,
        channel: "pwa",
        idempotencyKey: "ctx-room-agent",
      }).turn;
      const ctx = buildDialogueContext({ store, turn, user: owner, userMessage: "Вот фото" });
      const system = ctx.messages.find((m) => m.role === "system")?.content ?? "";
      assert.match(system, /Правила этой комнаты/);
      assert.match(system, /Проверяй все полученные фотографии чеков/);
      assert.match(system, /Пришло фото чека/);
      assert.match(system, /Проверь дату, сумму и магазин/);
    } finally {
      store.close();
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

  it("applies room-level skill policy on top of space policy", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
      store.setSpaceSkillEnabled(space.id, "http-client", true, owner.id);
      const room = store.createRoom({
        tenantId: owner.tenantId,
        spaceId: space.id,
        creatorId: owner.id,
        title: "Room skills",
        visibility: "space",
      });
      const firstTurn = store.createTurn({ conversationId: room.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "ctx-room-skill-1" }).turn;
      const first = buildDialogueContext({ store, turn: firstTurn, user: owner, userMessage: "Какие у тебя есть навыки?" });
      const firstSkills = first.messages.find((m) => m.role === "system" && m.content.includes("## Available skills"));
      assert.match(firstSkills?.content ?? "", /- http-client:/, "space-enabled skill must be available in the room");

      store.setRoomSkillEnabled(room.id, "http-client", false, owner.id);
      const secondTurn = store.createTurn({ conversationId: room.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "ctx-room-skill-2" }).turn;
      const second = buildDialogueContext({ store, turn: secondTurn, user: owner, userMessage: "Какие у тебя есть навыки?" });
      const secondSkills = second.messages.find((m) => m.role === "system" && m.content.includes("## Available skills"));
      assert.doesNotMatch(secondSkills?.content ?? "", /- http-client:/, "room-disabled skill must be hidden in that room");
    } finally {
      store.close();
    }
  });
});
