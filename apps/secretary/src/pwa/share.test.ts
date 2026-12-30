import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { shareOutbound, sharePayloadToData, sharePayloadToText } from "./share.js";

describe("outbound Web Share API", () => {
  it("uses navigator.share when available", async () => {
    let shared: ShareData | null = null;
    const outcome = await shareOutbound(
      { title: "Гриша", text: "Текст ответа", url: "https://app.example/chat" },
      { share: async (data) => { shared = data; } },
    );
    assert.equal(outcome, "shared");
    assert.deepEqual(shared, { title: "Гриша", text: "Текст ответа", url: "https://app.example/chat" });
  });

  it("falls back to clipboard when share is unavailable or fails", async () => {
    let copied = "";
    const outcome = await shareOutbound(
      { title: "Гриша", text: "Ответ" },
      { writeText: async (text) => { copied = text; } },
    );
    assert.equal(outcome, "copied");
    assert.equal(copied, "Гриша\n\nОтвет");
    let failedCopy = "";
    const fallback = await shareOutbound(
      { text: "Ответ" },
      { share: async () => { throw new Error("not supported"); }, writeText: async (text) => { failedCopy = text; } },
    );
    assert.equal(fallback, "copied");
    assert.equal(failedCopy, "Ответ");
  });

  it("treats AbortError as cancelled and avoids empty shares", async () => {
    const aborted = await shareOutbound({ text: "Ответ" }, { share: async () => { const error = new Error("cancel"); error.name = "AbortError"; throw error; } });
    assert.equal(aborted, "cancelled");
    assert.equal(await shareOutbound({ text: "   " }, {}), "failed");
    assert.deepEqual(sharePayloadToData({ text: "  " }), {});
    assert.equal(sharePayloadToText({ title: "A", text: "", url: "https://x" }), "A\n\nhttps://x");
  });
});
