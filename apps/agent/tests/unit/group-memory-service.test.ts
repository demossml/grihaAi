import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GroupMemoryService,
  extractMemoryCandidates,
  formatGroupCatchUp,
} from "../../src/services/memory/GroupMemoryService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): GroupMemoryService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "group-memory-"));
  dirs.push(dir);
  return new GroupMemoryService(path.join(dir, "group-memory.sqlite"));
}

describe("group memory service", () => {
  it("extracts decisions/questions/follow-ups and is idempotent by message", () => {
    const svc = makeService();
    const message = [
      "Решили заказать кофе у нового поставщика @ivan",
      "Когда согласуем договор?",
      "Надо подготовить договор до 2026-12-25",
    ].join("\n");
    const first = svc.observeMessage({
      chatId: "-1001",
      messageId: "m1",
      text: message,
      displayName: "Анна",
    });
    assert.equal(first.created.length, 3);
    const kinds = first.created.map((item) => item.kind).sort();
    assert.deepEqual(kinds, ["decision", "follow_up", "question"]);
    const decision = first.created.find((item) => item.kind === "decision")!;
    assert.equal(decision.owner, "@ivan");
    assert.equal(decision.sourceMessageIds[0], "m1");
    const followUp = first.created.find((item) => item.kind === "follow_up")!;
    assert.equal(followUp.dueAt, "2026-12-25");

    const second = svc.observeMessage({
      chatId: "-1001",
      messageId: "m1",
      text: message,
    });
    assert.equal(second.created.length, 0, "same message must be idempotent");

    const catchUp = svc.catchUp("-1001");
    assert.equal(catchUp.decisions.length, 1);
    assert.equal(catchUp.openQuestions.length, 1);
    assert.equal(catchUp.followUps.length, 1);
    assert.match(formatGroupCatchUp(catchUp), /Решения:/);
    svc.close();
  });

  it("respects off/decisions_only/full modes", () => {
    const svc = makeService();
    svc.setMode("-1001", "off");
    assert.equal(
      svc.observeMessage({ chatId: "-1001", messageId: "m1", text: "Решили заказать кофе" }).created.length,
      0,
    );
    svc.setMode("-1001", "decisions_only");
    const decisionsOnly = svc.observeMessage({
      chatId: "-1001",
      messageId: "m2",
      text: "Просто заметка о встрече",
    });
    assert.equal(decisionsOnly.created.length, 0);

    svc.setMode("-1001", "full");
    const full = svc.observeMessage({
      chatId: "-1001",
      messageId: "m3",
      text: "Просто заметка о встрече",
    });
    assert.equal(full.created[0]?.kind, "note");
    svc.close();
  });

  it("keeps chats isolated, searches, consolidates duplicates and deletes memory", () => {
    const svc = makeService();
    svc.observeMessage({
      chatId: "-1001",
      messageId: "m1",
      text: "Решили заказать кофе у поставщика",
    });
    svc.observeMessage({
      chatId: "-1002",
      messageId: "m2",
      text: "Решили продать старое оборудование",
    });
    assert.equal(svc.search("-1001", "кофе").length, 1);
    assert.equal(svc.search("-1001", "оборудование").length, 0);

    // Same decision twice in different messages → consolidate keeps one active.
    svc.observeMessage({
      chatId: "-1001",
      messageId: "m3",
      text: "Решили заказать кофе у поставщика",
    });
    const before = svc.list("-1001", { kind: "decision" }).length;
    assert.equal(before, 2);
    const result = svc.consolidate("-1001");
    assert.equal(result.superseded, 1);
    assert.equal(svc.list("-1001", { kind: "decision" }).length, 1);

    const deleted = svc.deleteChatMemory("-1001");
    assert.ok(deleted.deleted >= 1);
    assert.equal(svc.list("-1001").length, 0);
    assert.equal(svc.list("-1002").length, 1);
    svc.close();
  });

  it("extractMemoryCandidates is deterministic", () => {
    const out = extractMemoryCandidates("Решение: запустить пилот", "decisions_only");
    assert.equal(out.length, 1);
    assert.equal(out[0]?.kind, "decision");
    assert.deepEqual(
      extractMemoryCandidates("Просто заметка о встрече", "decisions_only"),
      [],
    );
  });
});
