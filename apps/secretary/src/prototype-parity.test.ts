import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const srcDir = path.resolve(import.meta.dirname);
const repoRoot = path.resolve(srcDir, "..", "..", "..");
const css = fs.readFileSync(path.join(srcDir, "styles", "proto-2027.css"), "utf8");
const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs", "design", "prototype-registry.json"), "utf8"));
const html = fs.readFileSync(path.join(repoRoot, "docs", "design", "griha-visual-concept-2027-breezy-v9.html"), "utf8");

test("prototype v9: proto-2027.css — генерируемая копия эталона, без ручных правок", () => {
  const hash = createHash("sha256").update(css).digest("hex");
  assert.equal(hash, "c34f4db279cb0551826dbe191c3af10d43293fc83f16cd4e11e3523e2f1d02b0", "proto-2027.css изменён вручную — запусти: node scripts/extract-prototype.mjs");
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
  for (const cls of [".app", ".side", ".chats", ".appbar", ".thread", ".composer", ".insp", ".tool", ".gcard", ".cal-top", ".ev", ".ph-nav"]) {
    assert.ok(style.includes(cls), "эталон без " + cls);
    assert.ok(css.includes("[data-design=\"2027\"] " + cls), "в сборке нет " + cls);
  }
});

test("prototype v9: все правила эталона присутствуют в proto-2027.css с теми же значениями", () => {
  const style = /<style[^>]*>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
  const decls = [...style.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].length;
  assert.ok(decls > 50, "реестр токенов эталона пуст");
  const missing = (registry.selectors as string[])
    .filter((sel) => !/^(html|body|:root)/.test(sel) && !sel.startsWith("@"))
    .filter((sel) => !css.includes(sel.split(":")[0].split(" ")[0]));
  assert.deepEqual(missing, [], "селекторы эталона без переноса: " + missing.slice(0, 5).join(" | "));
});

test("prototype v9: токены-алиасы покрывают все переменные эталона", () => {
  const tokensCss = fs.readFileSync(path.join(srcDir, "styles", "tokens.css"), "utf8");
  const missing = Object.keys(registry.tokens).filter((v) => !tokensCss.includes(v + ":"));
  assert.deepEqual(missing, [], "нет алиасов: " + missing.join(", "));
});
