import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ModelConfig } from "@griha/shared-types";
import type { ImageInput } from "../../../src/utils/vision/image-analyzer.js";
import {
  runCleaningCheck,
  startOfMskDay,
  type CleaningCheckDeps,
} from "../../../src/services/cleaning/run-check.js";
import type { CleaningCheckInsert } from "../../../src/services/cleaning/service.js";
import type { CleaningCheckRecord } from "../../../src/services/cleaning/types.js";

const visionConfig: ModelConfig = { provider: "deepseek", model: "vision", apiKey: "k" };

interface Captured {
  images?: ImageInput[];
  prompt?: string;
  temperature?: number;
}

function makeDeps(overrides: Partial<CleaningCheckDeps> = {}): {
  deps: CleaningCheckDeps;
  recorded: CleaningCheckInsert[];
  captured: Captured;
} {
  const recorded: CleaningCheckInsert[] = [];
  const captured: Captured = {};
  const deps: CleaningCheckDeps = {
    getVision: () => ({
      config: visionConfig,
      caller: async (_v, image, _task, _lang, options) => {
        captured.images = Array.isArray(image) ? image : [image];
        captured.prompt = options?.prompt;
        captured.temperature = options?.temperature;
        return '{"verdict":"remarks","zone":"бар","ok":["стойка"],"issues":["мусор"],"confidence":0.8}';
      },
    }),
    downloadImage: async (id) => `data:image/jpeg;base64,${id}`,
    record: (input) => {
      recorded.push(input);
      return { ...input, id: "check-1", createdAt: "t", updatedAt: "t" } as CleaningCheckRecord;
    },
    now: () => new Date("2026-12-01T20:30:00Z"),
    ...overrides,
  };
  return { deps, recorded, captured };
}

describe("runCleaningCheck", () => {
  it("валидный vision → 5 строк, запись, zone/role из подписи", async () => {
    const { deps, recorded, captured } = makeDeps();
    const out = await runCleaningCheck(
      {
        chatId: "-100",
        threadId: "2",
        caption: "зона: бар, смена Маша",
        fileIds: ["file-a"],
      },
      deps,
    );
    assert.equal(out.ok, true);
    assert.equal(out.text.split("\n").length, 5);
    assert.match(out.text, /^Зона: бар$/m);
    assert.match(out.text, /^Роль\/смена: смена$/m);
    assert.doesNotMatch(out.text, /Маша/);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].verdict, "remarks");
    assert.equal(recorded[0].status, "new");
    assert.equal(captured.prompt?.includes("ТОЛЬКО JSON"), true);
    assert.equal(captured.temperature, 0.1);
    assert.equal(captured.images?.length, 1);
  });

  it("альбом: все file_id уходят в один vision-вызов", async () => {
    const { deps, captured } = makeDeps();
    const out = await runCleaningCheck(
      { chatId: "-100", fileIds: ["a", "b", "c"] },
      deps,
    );
    assert.equal(out.ok, true);
    assert.equal(captured.images?.length, 3);
  });

  it("битый JSON → unknown, status needs_review (никогда bad)", async () => {
    const { deps, recorded } = makeDeps({
      getVision: () => ({
        config: visionConfig,
        caller: async () => "не json",
      }),
    });
    const out = await runCleaningCheck({ chatId: "-100", fileIds: ["a"] }, deps);
    assert.equal(out.ok, true);
    assert.match(out.text, /^Вердикт: не видно$/m);
    assert.equal(recorded[0].verdict, "unknown");
    assert.equal(recorded[0].status, "needs_review");
  });

  it("vision не настроен → unknown без вызова", async () => {
    const { deps, recorded } = makeDeps({ getVision: () => null });
    const out = await runCleaningCheck({ chatId: "-100", fileIds: ["a"] }, deps);
    assert.equal(out.ok, false);
    assert.equal(out.error, "vision-not-configured");
    assert.equal(recorded[0].status, "needs_review");
  });

  it("дневной лимит → vision не вызывается", async () => {
    let called = false;
    const { deps } = makeDeps({
      countToday: () => 100,
      getVision: () => ({
        config: visionConfig,
        caller: async () => {
          called = true;
          return "{}";
        },
      }),
    });
    const out = await runCleaningCheck({ chatId: "-100", fileIds: ["a"] }, deps);
    assert.equal(out.ok, false);
    assert.equal(out.error, "daily-limit");
    assert.equal(called, false);
  });

  it("ошибка download → unknown, не бросает", async () => {
    const { deps } = makeDeps({
      downloadImage: async () => {
        throw new Error("connect timeout");
      },
    });
    const out = await runCleaningCheck({ chatId: "-100", fileIds: ["a"] }, deps);
    assert.equal(out.ok, false);
    assert.match(out.text, /^Вердикт: не видно$/m);
    assert.equal(out.error, "connect timeout");
  });

  it("ошибка vision → unknown, не бросает", async () => {
    const { deps } = makeDeps({
      getVision: () => ({
        config: visionConfig,
        caller: async () => {
          throw new Error("vision 500");
        },
      }),
    });
    const out = await runCleaningCheck({ chatId: "-100", fileIds: ["a"] }, deps);
    assert.equal(out.ok, false);
    assert.equal(out.error, "vision 500");
    assert.match(out.text, /^Вердикт: не видно$/m);
  });

  it("lookupMedia прокидывает storageKey/fileUniqueId в запись", async () => {
    const { deps, recorded } = makeDeps({
      lookupMedia: () => ({ fileUniqueId: "u1", storageKey: "k1" }),
    });
    await runCleaningCheck({ chatId: "-100", fileIds: ["a"] }, deps);
    assert.equal(recorded[0].fileUniqueId, "u1");
    assert.equal(recorded[0].storageKey, "k1");
  });

  it("startOfMskDay: граница суток по Москве", () => {
    assert.equal(startOfMskDay(new Date("2026-12-01T20:30:00Z")), "2026-11-30T21:00:00.000Z");
    assert.equal(startOfMskDay(new Date("2026-12-01T22:30:00Z")), "2026-12-01T21:00:00.000Z");
  });
});
