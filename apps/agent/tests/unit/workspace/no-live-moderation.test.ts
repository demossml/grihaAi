/**
 * H2 — hard offline invariant: no live Telegram moderation calls exist.
 *
 * The universal layer must not be able to delete/restrict/ban a message at
 * all until U06 lands behind dry-run + approval + audit. This test scans the
 * workspace/moderation sources and fails if anyone adds such a call or a
 * runtime Telegram client import.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const AGENT_ROOT = path.resolve(here, "../../..");
const SCAN_DIRS = [
  path.join(AGENT_ROOT, "src/services/workspace"),
  path.join(AGENT_ROOT, "src/services/moderation"),
  path.join(AGENT_ROOT, ".pi/extensions/workspace"),
];

const FORBIDDEN_CALLS = [
  "deleteMessage",
  "restrictChatMember",
  "banChatMember",
  "kickChatMember",
  "unbanChatMember",
];
const FORBIDDEN_IMPORTS = ["grammy", "node-telegram-bot-api", "telegraf"];

function tsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules") continue;
      out.push(...tsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

const files = SCAN_DIRS.flatMap(tsFiles);

/** Комментарии описывают запрет — проверяем только код. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("H2 — нет live-модерации в универсальном слое", () => {
  it("исходники workspace/moderation существуют (скан не пустой)", () => {
    assert.ok(files.length >= 3, `ожидались исходники, найдено ${files.length}`);
  });

  it("нет вызовов deleteMessage / restrict / ban", () => {
    for (const file of files) {
      const src = stripComments(fs.readFileSync(file, "utf8"));
      for (const call of FORBIDDEN_CALLS) {
        assert.ok(
          !src.includes(call),
          `${path.relative(AGENT_ROOT, file)} содержит ${call}: live-модерация запрещена до staging`,
        );
      }
    }
  });

  it("нет runtime-импорта Telegram-клиентов", () => {
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8");
      for (const dep of FORBIDDEN_IMPORTS) {
        assert.ok(
          !new RegExp(`from\\s+["']${dep}["']`).test(src),
          `${path.relative(AGENT_ROOT, file)} импортирует ${dep}`,
        );
      }
    }
  });

  it("moderation/types.ts — только типы, без исполняемого кода", () => {
    const src = fs.readFileSync(path.join(AGENT_ROOT, "src/services/moderation/types.ts"), "utf8");
    assert.doesNotMatch(src, /^export\s+(function|const|class|async function)/m);
    assert.doesNotMatch(src, /^\s*(function|class)\s/m);
    assert.doesNotMatch(src, /\bnew\s+[A-Z]/);
  });
});
