import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { highlightCode, highlightedCodeBlock, messageTextHtml } from "./code-highlight.js";
import { resetFlagsForTests, setFlagOverride } from "../lib/flags.js";

describe("code highlight", () => {
  it("highlights keywords, strings and numbers", () => {
    const { html, lang } = highlightCode('const x = "hi" + 42;', "ts");
    assert.equal(lang, "ts");
    assert.match(html, /<span class="hl-keyword">const<\/span>/);
    assert.match(html, /<span class="hl-string">&quot;hi&quot;<\/span>/);
    assert.match(html, /<span class="hl-number">42<\/span>/);
  });

  it("escapes markup in code", () => {
    const { html } = highlightCode("<script>alert(1)</script>", "html");
    assert.equal(html, "&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("normalises language aliases", () => {
    assert.equal(highlightCode("x", "typescript").lang, "ts");
    assert.equal(highlightCode("x", "sh").lang, "bash");
    assert.equal(highlightCode("x", "unknown-lang").lang, "text");
  });

  it("wraps in a code block with a copy button", () => {
    const block = highlightedCodeBlock("def f(): pass", "python");
    assert.match(block, /^<div class="code-wrap code">/);
    assert.match(block, /data-action="code-copy"/);
    assert.match(block, /<pre class="code-block"><code class="lang-python">/);
    assert.match(block, /hl-keyword">def</);
  });

  it("comments are highlighted", () => {
    assert.match(highlightCode("// note", "ts").html, /hl-comment/);
  });
});

describe("message text with code fences", () => {
  it("returns escaped text when flags are off", () => {
    resetFlagsForTests();
    setFlagOverride("design2027", false);
    setFlagOverride("shikiCode", false);
    assert.equal(messageTextHtml("hi <b>```ts\nconst x = 1\n```"), "hi &lt;b&gt;```ts\nconst x = 1\n```");
    setFlagOverride("design2027", null);
    setFlagOverride("shikiCode", null);
  });

  it("q1: markdown-lite и подсветка кода при включённых флагах", () => {
    resetFlagsForTests();
    const html = messageTextHtml("**Готово**\n```ts\nconst x = 1\n```");
    assert.match(html, /<strong>Готово<\/strong>/);
    assert.match(html, /<pre class="code-block"><code class="lang-ts">/);
  });
});
