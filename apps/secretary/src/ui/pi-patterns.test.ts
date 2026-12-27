import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ActionRunner, createHold, holdData, holdMessage, holdReady } from "./hold.js";
import { NamedRegistry, SlotRegistry, createUiRegistries } from "./registry.js";
import { normalizeTranscriptParts, transcriptPartsHtml } from "./transcript-parts.js";
import { composerDraftKey, createComposerSlots, mergeComposerQueue, parseComposerMentions, parsePromptTemplates } from "./composer-parts.js";

describe("Pi Roam style UI holds and registries", () => {
  it("holds loading, ready, unavailable and failed states", () => {
    const hold = createHold<string[]>();
    assert.equal(holdReady(hold), false);
    hold.set(["a"]);
    assert.equal(holdReady(hold), true);
    assert.deepEqual(holdData(hold), ["a"]);
    hold.unavailable("offline");
    assert.equal(holdMessage(hold.read()), "offline");
    hold.fail(new Error("boom"));
    assert.equal(holdMessage(hold.read()), "boom");
  });

  it("runs actions with overlap/refusal semantics", async () => {
    const actions = new ActionRunner();
    const value = await actions.run(async () => 42);
    assert.equal(value, 42);
    assert.equal(actions.read().running, false);
    assert.equal(actions.read().attempts, 1);
    actions.refuse("not allowed");
    assert.equal(actions.read().refusal, "not allowed");
  });

  it("registers components and slots with replacement priority", () => {
    const registries = createUiRegistries<string>();
    registries.components.register({ id: "composer", value: "base", priority: 1 });
    const dispose = registries.components.replace("composer", "override");
    assert.equal(registries.components.get("composer"), "override");
    dispose();
    assert.equal(registries.components.get("composer"), "base");
    const slots = new SlotRegistry<string>();
    slots.add("transcript:after", { id: "a", value: "A", priority: 2 });
    slots.add("transcript:after", { id: "b", value: "B", priority: 1 });
    assert.deepEqual(slots.at("transcript:after"), ["B", "A"]);
    const named = new NamedRegistry<string>();
    named.register({ id: "token", value: "v" });
    assert.equal(named.entriesFor("token").length, 1);
  });
});

describe("transcript and composer parts", () => {
  it("normalizes transcript parts and renders cards safely", () => {
    const parts = normalizeTranscriptParts([
      { type: "text", id: "t1", text: "Привет <script>" },
      { type: "reasoning", id: "r1", text: "think", collapsed: true },
      { type: "tool", id: "tool1", name: "task_create", status: "running", summary: "Создаю" },
      { type: "approval", id: "a1", approvalId: "ap1", toolName: "finance_pay", status: "pending", risk: "high" },
      { type: "artifact", id: "art1", artifactId: "art1", title: "Отчёт", kind: "report" },
      { type: "run-line", id: "run1", label: "Шаги", steps: ["plan", "tool"] },
      { type: "file", id: "f1", name: "file.pdf", url: "/api/app/attachments/1" },
      { type: "mention", id: "m1", label: "Гриша", target: "agent" },
      { type: "compaction", id: "c1", summary: "сжато" },
      { type: "handoff", id: "h1", from: "main", to: "researcher" },
      { type: "error", id: "e1", message: "fail", retryable: true },
      { type: "unknown", id: "x1" },
    ]);
    assert.equal(parts.length, 11);
    const html = transcriptPartsHtml(parts);
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes('data-part="approval"'));
    assert.ok(html.includes("data-action=\"approval-approve\""));
    assert.ok(html.includes('data-part="run-line"'));
    assert.ok(html.includes("Шаги"));
  });

  it("parses mentions and prompt templates and queues composer input", () => {
    assert.equal(parseComposerMentions("привет @griha и @task_1").length, 2);
    assert.equal(parsePromptTemplates("/daily 5")[0]?.name, "daily");
    assert.equal(parsePromptTemplates("hello /daily").length, 0);
    assert.equal(composerDraftKey({ roomId: "r1", deviceId: "iphone" }), "draft:r1:iphone");
    assert.deepEqual(mergeComposerQueue([], " hi "), { queued: ["hi"], sendNow: true });
    assert.deepEqual(mergeComposerQueue(["a"], "b"), { queued: ["a", "b"], sendNow: false });
    const slots = createComposerSlots();
    slots.footer.push("model");
    assert.equal(slots.footer[0], "model");
  });
});
