import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CleaningService } from "../../../src/services/cleaning/service.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): CleaningService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleaning-svc-"));
  dirs.push(dir);
  const svc = new CleaningService(path.join(dir, "cleaning.sqlite"));
  svc.init();
  return svc;
}

function insert(svc: CleaningService, id: string, patch: Record<string, unknown> = {}) {
  return svc.record({
    id,
    chatId: "-100",
    threadId: "2",
    zone: "бар",
    verdict: "bad",
    ok: [],
    issues: ["мусор"],
    confidence: 0.8,
    status: "new",
    source: "telegram",
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    storageKey: "media/old.jpg",
    fileUniqueId: "u1",
    ...patch,
  } as never);
}

describe("CleaningService", () => {
  it("record/get/list/countSince", () => {
    const svc = makeService();
    insert(svc, "c1");
    insert(svc, "c2", { createdAt: "2026-12-01T10:00:00.000Z", threadId: undefined });
    assert.equal(svc.get("c1")?.verdict, "bad");
    assert.equal(svc.list({ chatId: "-100" }).length, 2);
    assert.equal(svc.list({ chatId: "-100", threadId: "2" }).length, 1);
    assert.equal(svc.countSince("-100", "2026-11-01T00:00:00.000Z"), 1);
    svc.close();
  });

  it("markEscalated + countEscalatedSince (cap для P05)", () => {
    const svc = makeService();
    insert(svc, "c1");
    insert(svc, "c2");
    assert.equal(svc.countEscalatedSince("-100", "2026-10-01T00:00:00.000Z"), 0);
    svc.markEscalated("c1");
    svc.markEscalated("c2");
    assert.equal(svc.countEscalatedSince("-100", "2026-10-01T00:00:00.000Z"), 2);
    assert.equal(svc.get("c1")?.status, "escalated");
    svc.close();
  });

  it("findOlderThan + clearStorageKey (P08)", () => {
    const svc = makeService();
    insert(svc, "old", { createdAt: "2026-10-01T00:00:00.000Z" });
    insert(svc, "new", {
      createdAt: "2026-12-01T00:00:00.000Z",
      storageKey: "media/new.jpg",
      fileUniqueId: "u2",
    });
    const old = svc.findOlderThan("2026-11-01T00:00:00.000Z");
    assert.deepEqual(old.map((r) => r.id), ["old"]);
    svc.clearStorageKey("old");
    assert.equal(svc.get("old")?.storageKey, undefined);
    svc.close();
  });

  it("setStatus подтверждение/отклонение", () => {
    const svc = makeService();
    insert(svc, "c1");
    svc.setStatus("c1", "confirmed");
    assert.equal(svc.get("c1")?.status, "confirmed");
    svc.setStatus("c1", "dismissed");
    assert.equal(svc.get("c1")?.status, "dismissed");
    svc.close();
  });
});
