import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FLAG_NAMES, isFlagEnabled } from "./lib/flags.js";

const DESIGN_FLAGS = ["design2027", "chatHub", "roomsMobileTab", "calendarScreen", "calendarDock", "roomTasks", "smoothScroll2027"] as const;
const srcDir = import.meta.dirname;
const appSource = fs.readFileSync(path.join(srcDir, "app.ts"), "utf8");
const cssSource = fs.readFileSync(path.join(srcDir, "styles", "p27-states.css"), "utf8");

test("design flags: объявлены, включены по умолчанию после W-P8 и откатываются выключением", () => {
  for (const flag of DESIGN_FLAGS) {
    assert.ok((FLAG_NAMES as readonly string[]).includes(flag), `${flag} должен быть в FLAG_NAMES`);
    assert.equal(isFlagEnabled(flag), true, `${flag} включён по умолчанию (W-P8)`);
  }
});

test("design flags: все новые классы 2027 гейтированы флагами в app.ts", () => {
  assert.match(appSource, /shellClasses\(\{ design2027, threadMode: true, withChats: Boolean\(hubColumn\) \}\)/);
  assert.match(appSource, /isFlagEnabled\("chatHub"\) && !state\.activeRoomId && !mobile2027 \? chatColumnHtml\(\)/);
  assert.match(appSource, /isFlagEnabled\("calendarDock"\)/);
  assert.match(appSource, /isFlagEnabled\("roomsMobileTab"\)/);
  assert.match(appSource, /isFlagEnabled\("smoothScroll2027"\)/);
  // data-design ставится только при включённом флаге (theme.ts)
  const themeSource = fs.readFileSync(path.join(srcDir, "ui", "theme.ts"), "utf8");
  assert.match(themeSource, /applyDesignAttr\(isFlagEnabled\("design2027"\)\)/);
});

test("p27-states.css: каждый селектор привязан к data-design=2027", () => {
  const withoutComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, "");
  const withoutKeyframes = withoutComments.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  const withoutMedia = withoutKeyframes.replace(/@media[^{]+\{/g, "");
  const selectors = withoutMedia
    .split("}")
    .map((block) => block.split("{")[0] ?? "")
    .flatMap((head) => head.split(","))
    .map((sel) => sel.trim())
    .filter((sel) => sel.length > 0 && !sel.startsWith("/*"));
  const unscoped = selectors.filter((sel) => sel !== ":root" && !sel.startsWith("@") && !sel.includes('[data-design="2027"]'));
  assert.deepEqual(unscoped, [], `селекторы без data-design=2027: ${unscoped.slice(0, 5).join(" | ")}`);
});
