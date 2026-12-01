import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyCleaningRetention,
  formatRetentionPlan,
  planCleaningRetention,
} from "../../../src/services/cleaning/retention.js";
import type { CleaningCheckRecord } from "../../../src/services/cleaning/types.js";

function rec(patch: Partial<CleaningCheckRecord>): CleaningCheckRecord {
  return {
    id: "c1",
    chatId: "-100",
    zone: "бар",
    verdict: "ok",
    ok: [],
    issues: [],
    confidence: 0.9,
    status: "new",
    source: "telegram",
    storageKey: "media/old.jpg",
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    ...patch,
  };
}

const now = new Date("2026-12-01T12:00:00Z");

describe("planCleaningRetention", () => {
  it("старое → delete, свежее → recent, ссылка → referenced", () => {
    const plan = planCleaningRetention({
      now,
      records: [
        rec({ id: "old", createdAt: "2026-10-01T10:00:00.000Z" }),
        rec({ id: "new", createdAt: "2026-11-30T10:00:00.000Z", storageKey: "media/new.jpg" }),
        rec({ id: "ref", createdAt: "2026-10-02T10:00:00.000Z", storageKey: "media/ref.jpg" }),
      ],
      isReferenced: (r) => r.id === "ref",
    });
    assert.deepEqual(plan.deletable.map((d) => d.id), ["old"]);
    assert.deepEqual(
      plan.protected.map((d) => [d.id, d.reason]),
      [
        ["new", "recent"],
        ["ref", "referenced"],
      ],
    );
  });

  it("без storageKey строки не рассматриваются", () => {
    const plan = planCleaningRetention({
      now,
      records: [rec({ storageKey: undefined })],
      isReferenced: () => false,
    });
    assert.equal(plan.decisions.length, 0);
  });
});

describe("applyCleaningRetention", () => {
  it("dry-run: ничего не удаляет", async () => {
    let deleted = 0;
    const plan = planCleaningRetention({
      now,
      records: [rec({ id: "old" })],
      isReferenced: () => false,
    });
    const res = await applyCleaningRetention(plan, {
      confirm: false,
      deleteFile: async () => {
        deleted++;
      },
      deleteMediaRow: () => {
        deleted++;
      },
      clearStorageKey: () => {
        deleted++;
      },
    });
    assert.equal(res.dryRun, true);
    assert.equal(res.deleted, 0);
    assert.equal(deleted, 0);
  });

  it("confirm: удаляет файл, media-строку и обнуляет storage_key", async () => {
    const calls: string[] = [];
    const plan = planCleaningRetention({
      now,
      records: [rec({ id: "old" })],
      isReferenced: () => false,
    });
    const res = await applyCleaningRetention(plan, {
      confirm: true,
      deleteFile: async (k) => {
        calls.push(`file:${k}`);
      },
      deleteMediaRow: (c, k) => {
        calls.push(`row:${c}:${k}`);
      },
      clearStorageKey: (id) => {
        calls.push(`clear:${id}`);
      },
    });
    assert.equal(res.deleted, 1);
    assert.deepEqual(calls, [
      "file:media/old.jpg",
      "row:-100:media/old.jpg",
      "clear:old",
    ]);
  });

  it("ошибка удаления → failed, остальные продолжаются", async () => {
    const plan = planCleaningRetention({
      now,
      records: [rec({ id: "a" }), rec({ id: "b", storageKey: "media/b.jpg" })],
      isReferenced: () => false,
    });
    let cleared = 0;
    const res = await applyCleaningRetention(plan, {
      confirm: true,
      deleteFile: async (k) => {
        if (k === "media/old.jpg") throw new Error("EPERM");
      },
      deleteMediaRow: () => undefined,
      clearStorageKey: () => {
        cleared++;
      },
    });
    assert.equal(res.failed, 1);
    assert.equal(res.deleted, 1);
    assert.equal(cleared, 1);
  });

  it("format: dry-run честно говорит, что файлы не удалялись", () => {
    const plan = planCleaningRetention({
      now,
      records: [rec({ id: "old" })],
      isReferenced: () => false,
    });
    const text = formatRetentionPlan(plan);
    assert.match(text, /dry-run/);
    assert.match(text, /К удалению: 1/);
  });
});
