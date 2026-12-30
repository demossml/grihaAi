import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseAutomationDeepLink } from "../lib/automation-deeplink.js";
import { automationsScreenHtml } from "./control.js";

describe("G5-09 automation deep links", () => {
  it("parses valid deep link", () => {
    const parsed = parseAutomationDeepLink("#automation/new?name=%D0%A1%D0%B2%D0%BE%D0%B4%D0%BA%D0%B0&cron=0%209%20*%20*%201-5&prompt=%D0%A1%D0%BE%D0%B1%D0%B5%D1%80%D0%B8&tz=Europe%2FMoscow&notify=always");
    assert.deepEqual(parsed, {
      name: "Сводка",
      cron: "0 9 * * 1-5",
      prompt: "Собери",
      tz: "Europe/Moscow",
      notify: "always",
    });
  });

  it("returns null for unrelated hashes", () => {
    assert.equal(parseAutomationDeepLink("#invite=ABC"), null);
    assert.equal(parseAutomationDeepLink(""), null);
    assert.equal(parseAutomationDeepLink("#automation/edit?name=x"), null);
  });

  it("ignores unknown params and clamps long values", () => {
    const parsed = parseAutomationDeepLink(`#automation/new?name=${"a".repeat(300)}&prompt=${"b".repeat(25000)}&tz=${"c".repeat(100)}&unknown=1&notify=maybe`);
    assert.ok(parsed);
    assert.equal(parsed?.name?.length, 200);
    assert.equal(parsed?.prompt?.length, 20000);
    assert.equal(parsed?.tz?.length, 80);
    assert.equal(parsed?.notify, undefined);
    assert.equal("unknown" in (parsed ?? {}), false);
  });

  it("prefills form fields without creating automation", () => {
    const html = automationsScreenHtml({
      automations: [],
      goals: [],
      progress: null,
      draft: { name: "Утренняя сводка", cron: "0 9 * * 1-5", prompt: "Собери задачи", tz: "Europe/Moscow", notify: "on_condition" },
    });
    assert.match(html, /id="ctrl-auto-name"[^>]*value="Утренняя сводка"/);
    assert.match(html, /id="ctrl-auto-cron"[^>]*value="0 9 \* \* 1-5"/);
    assert.match(html, /id="ctrl-auto-tz"[^>]*value="Europe\/Moscow"/);
    assert.match(html, /id="ctrl-auto-prompt"[^>]*>Собери задачи</);
    assert.match(html, /<option value="on_condition" selected>/);
    assert.equal(html.includes("Automation created"), false);
  });
});
