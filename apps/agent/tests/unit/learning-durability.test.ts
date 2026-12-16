/**
 * Learning durability (Griha 3.0): persistent user model / candidates / memory,
 * contradiction handling, idempotent pipeline and learning telemetry.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SkillCandidateStore,
  UserModelStore,
  runLearningPipeline,
  statementsConflict,
  TurnExperienceStore,
} from "../../src/runtime/learning/index.js";
import { SqliteMemoryEngine } from "../../src/runtime/memory/sqlite-store.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learning-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("learning durability", () => {
  it("UserModelStore persists insights and survives reload", () => {
    const filePath = path.join(tempDir(), "user-model.json");
    const first = new UserModelStore({ filePath, idFactory: () => "u1" });
    first.observe("preference", "Отчёты должны быть короткими", "chat", 0.5);
    const reloaded = new UserModelStore({ filePath });
    const saved = reloaded.list("preference");
    assert.equal(saved.length, 1);
    assert.equal(saved[0].statement, "Отчёты должны быть короткими");
  });

  it("contradictory preference deprecates the old insight instead of adding a conflict", () => {
    const store = new UserModelStore({ idFactory: () => "u1" });
    store.observe("preference", "Отчёты должны быть короткими", "chat", 0.5);
    store.observe("preference", "Отчёты должны быть подробными", "chat", 0.5);
    const active = store.list("preference").filter((i) => i.status !== "deprecated");
    assert.equal(active.length, 1);
    assert.match(active[0].statement, /подробн/);
    assert.equal(store.list("preference").filter((i) => i.status === "deprecated").length, 1);
    assert.equal(statementsConflict("отчёты коротко", "отчёты подробно"), true);
    assert.equal(statementsConflict("любит чай", "любит кофе"), false);
  });

  it("SkillCandidateStore persists and deduplicates identical evidence", () => {
    const filePath = path.join(tempDir(), "candidates.json");
    const store = new SkillCandidateStore({ filePath, now: () => "2026-01-01T00:00:00Z" });
    store.add("сначала проверь итог", "review");
    store.add("сначала проверь итог", "review");
    assert.equal(store.count(), 1);
    const reloaded = new SkillCandidateStore({ filePath });
    assert.equal(reloaded.count(), 1);
    assert.equal(reloaded.list()[0].content, "сначала проверь итог");
  });

  it("SqliteMemoryEngine remembers, recalls and survives reopen", async () => {
    const filePath = path.join(tempDir(), "memory.sqlite");
    const engine = new SqliteMemoryEngine({ filePath, idFactory: () => "m1" });
    await engine.remember({
      type: "lesson",
      content: "адрес офиса — Тверская 1",
      source: "review",
      confidence: 0.8,
    });
    assert.equal((await engine.recall({ text: "тверская" })).length, 1);
    engine.close();
    const reopened = new SqliteMemoryEngine({ filePath });
    const rows = await reopened.recall({ type: "lesson" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, "адрес офиса — Тверская 1");
    reopened.close();
  });

  it("runLearningPipeline is idempotent by turnId and routes lessons into durable stores", async () => {
    const dir = tempDir();
    const experienceStore = new TurnExperienceStore({ filePath: path.join(dir, "experiences.jsonl") });
    const memory = new SqliteMemoryEngine({ filePath: path.join(dir, "memory.sqlite") });
    const userModel = new UserModelStore({ filePath: path.join(dir, "user-model.json") });
    const candidates = new SkillCandidateStore({ filePath: path.join(dir, "candidates.json") });
    let reviewCalls = 0;
    const deps = {
      experienceStore,
      routeCtx: { memory, userModel, skillCandidates: candidates },
      review: async () => {
        reviewCalls++;
        return {
          turnIndex: 1,
          createdAt: "2026-01-01T00:00:00Z",
          lessons: [
            { content: "адрес клиента — Невский 5", kind: "factual" as const },
            { content: "предпочитает короткие ответы", kind: "preference" as const },
            { content: "процедура: сначала экспорт, потом отчёт", kind: "procedural" as const },
          ],
        };
      },
      proposalDeps: {
        createPendingProposal: () => ({ id: "p1" }),
        isProtectedSkill: () => false,
      },
    };
    const first = await runLearningPipeline(
      {
        turnId: "tg:1:turn-1",
        task: "test",
        success: true,
        activeSkills: ["expenses"],
        sessionKey: "tg:1",
      },
      deps,
    );
    assert.equal(first.ok, true);
    assert.equal(first.reviewed, true);
    assert.equal(first.lessons, 3);
    assert.equal(reviewCalls, 1);
    assert.equal((await memory.recall({ type: "lesson" })).length, 1);
    assert.equal(userModel.list("preference").length, 1);
    assert.equal(candidates.count(), 1);

    const second = await runLearningPipeline(
      {
        turnId: "tg:1:turn-1",
        task: "test",
        success: true,
        activeSkills: ["expenses"],
        sessionKey: "tg:1",
      },
      deps,
    );
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true);
    assert.equal(reviewCalls, 1);
    memory.close();
  });

  it("learning errors are isolated and reported without throwing", async () => {
    const dir = tempDir();
    const experienceStore = new TurnExperienceStore({ filePath: path.join(dir, "experiences.jsonl") });
    const outcome = await runLearningPipeline(
      { turnId: "t-err", task: "x", success: false },
      {
        experienceStore,
        review: async () => {
          throw new Error("llm down");
        },
      },
    );
    assert.equal(outcome.ok, false);
    assert.match(outcome.error ?? "", /llm down/);
  });
});
