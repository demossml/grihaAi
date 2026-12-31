import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeSuggestions, suggestionsMessageHtml } from "./suggestions.js";

test("suggestions: санитайзер и рендер", () => {
  assert.equal(sanitizeSuggestions({ type: "suggestions", items: [] }), null);
  assert.equal(sanitizeSuggestions(null), null);
  const payload = sanitizeSuggestions({ type: "suggestions", items: [{ label: "Свести бюджет", prompt: "Сведи бюджет на Q1" }, { label: "", prompt: "x" }, { label: "a", prompt: "b" }, { label: "c", prompt: "d" }, { label: "e", prompt: "f" }, { label: "g", prompt: "h" }, { label: "i", prompt: "j" }] });
  assert.equal(payload?.items.length, 6);
  const html = suggestionsMessageHtml({ type: "suggestions", items: [{ label: "Свести <b>бюджет</b>", prompt: 'Сведи "бюджет"' }] });
  assert.match(html, /class="suggestions suggest"/);
  assert.match(html, /data-action="composer-set"/);
  assert.match(html, /Свести &lt;b&gt;бюджет&lt;\/b&gt;/);
  assert.match(html, /data-text="Сведи &quot;бюджет&quot;"/);
  assert.doesNotMatch(html, /<b>/);
});
