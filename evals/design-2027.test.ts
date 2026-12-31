import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getToolCatalogEntry } from "@griha/tool-catalog";

const file = path.join(import.meta.dirname, "design-2027.jsonl");
const lines = fs.readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
const cases = lines.map((line) => JSON.parse(line) as { id: string; prompt: string; tool: string; args: Record<string, unknown>; why: string });

test("design-2027 golden-evals: 12 кейсов, уникальные id, инструменты из каталога", () => {
  assert.equal(cases.length, 12);
  assert.equal(new Set(cases.map((c) => c.id)).size, 12);
  for (const item of cases) {
    assert.ok(item.prompt.length > 5, item.id);
    assert.ok(item.why.length > 3, item.id);
    assert.ok(getToolCatalogEntry(item.tool), `${item.id}: инструмент ${item.tool} должен быть в каталоге`);
    assert.equal(typeof item.args, "object", item.id);
  }
});

test("design-2027 golden-evals: обязательные аргументы инструментов присутствуют", () => {
  const required: Record<string, string[]> = {
    task_create: ["title"],
    task_update: ["id"],
    room_task_create: ["title", "assignee"],
    event_create: ["title", "startsAt", "endsAt"],
    calendar_list: ["from", "to"],
    reminder_create: ["text", "at"],
  };
  for (const item of cases) {
    for (const key of required[item.tool] ?? []) {
      assert.ok(key in item.args, `${item.id}: нет обязательного аргумента ${key}`);
    }
  }
});
