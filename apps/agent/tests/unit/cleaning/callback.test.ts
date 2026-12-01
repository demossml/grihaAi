import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleCleaningCallback } from "../../../src/services/cleaning/callback.js";
import type { CleaningCheckRecord } from "../../../src/services/cleaning/types.js";

function makeRecord(): CleaningCheckRecord {
  return {
    id: "c1",
    chatId: "-100",
    zone: "бар",
    verdict: "bad",
    ok: [],
    issues: ["мусор"],
    confidence: 0.8,
    status: "escalated",
    source: "telegram",
    createdAt: "",
    updatedAt: "",
  };
}

function deps(overrides: {
  canManage?: boolean;
  existing?: boolean;
  answer?: (t: string) => Promise<unknown>;
  edit?: (t: string, o: { removeKeyboard: true }) => Promise<unknown>;
} = {}) {
  const calls: { status?: string; answers: string[]; edits: string[] } = {
    answers: [],
    edits: [],
  };
  return {
    calls,
    deps: {
      canManage: () => overrides.canManage ?? true,
      get: (id: string) => (overrides.existing === false ? undefined : { ...makeRecord(), id }),
      setStatus: (_id: string, status: string) => {
        calls.status = status;
      },
      answer: async (t: string) => {
        calls.answers.push(t);
        return overrides.answer ? overrides.answer(t) : undefined;
      },
      edit: async (t: string, o: { removeKeyboard: true }) => {
        calls.edits.push(t);
        return overrides.edit ? overrides.edit(t, o) : undefined;
      },
      originalText: "Исходный текст",
    },
  };
}

describe("handleCleaningCallback", () => {
  it("не cl: → false (контроллер продолжит)", async () => {
    const { deps: d } = deps();
    assert.equal(await handleCleaningCallback("g:1:archive", "1", d), false);
  });

  it("confirm → confirmed + ответ + edit", async () => {
    const { deps: d, calls } = deps();
    assert.equal(await handleCleaningCallback("cl:c1:confirm", "1", d), true);
    assert.equal(calls.status, "confirmed");
    assert.deepEqual(calls.answers, ["Подтверждено."]);
    assert.match(calls.edits[0], /Подтверждено/);
    assert.match(calls.edits[0], /Исходный текст/);
  });

  it("dismiss → dismissed", async () => {
    const { deps: d, calls } = deps();
    await handleCleaningCallback("cl:c1:dismiss", "1", d);
    assert.equal(calls.status, "dismissed");
    assert.deepEqual(calls.answers, ["Отклонено."]);
  });

  it("нет actor → Недоступно, статус не меняется", async () => {
    const { deps: d, calls } = deps();
    assert.equal(await handleCleaningCallback("cl:c1:confirm", undefined, d), true);
    assert.equal(calls.status, undefined);
    assert.deepEqual(calls.answers, ["Недоступно."]);
  });

  it("нет прав canManage → Нет доступа", async () => {
    const { deps: d, calls } = deps({ canManage: false });
    await handleCleaningCallback("cl:c1:confirm", "2", d);
    assert.equal(calls.status, undefined);
    assert.deepEqual(calls.answers, ["Нет доступа."]);
  });

  it("check не найден → сообщение, без падения", async () => {
    const { deps: d, calls } = deps({ existing: false });
    await handleCleaningCallback("cl:missing:confirm", "1", d);
    assert.equal(calls.status, undefined);
    assert.deepEqual(calls.answers, ["Проверка не найдена."]);
  });
});
