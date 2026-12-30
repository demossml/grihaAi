import { describe, it, expect } from "vitest";
import { AgentLoop } from "../src/codegen/agentLoop.js";
import type { LLMProvider } from "../src/analysis/analyst.js";

function scriptedLLM(replies: string[]): LLMProvider & { calls: number } {
  let i = 0;
  const llm = {
    calls: 0,
    async complete() {
      llm.calls += 1;
      const text = replies[Math.min(i, replies.length - 1)];
      i += 1;
      return { text, tokens: 10 };
    },
  };
  return llm as LLMProvider & { calls: number };
}

describe("Phase C — agent loop", () => {
  it("runs tool calls until done", async () => {
    const llm = scriptedLLM([
      JSON.stringify({ tool: "read_file", args: { path: "a.ts" } }),
      JSON.stringify({ tool: "write_file", args: { path: "a.ts", content: "x" } }),
      JSON.stringify({ done: true, summary: "fixed" }),
    ]);
    const seen: string[] = [];
    const loop = new AgentLoop();
    const res = await loop.run({
      llm,
      system: "sys",
      user: "task",
      tools: {
        read_file: (a) => ({ content: `file:${a.path}`, seen: seen.push("read") }),
        write_file: () => ({ ok: true, seen: seen.push("write") }),
      },
    });
    expect(res.ok).toBe(true);
    expect(res.stopReason).toBe("done");
    expect(res.final).toBe("fixed");
    expect(seen).toEqual(["read", "write"]);
    expect(res.tokens).toBe(30);
  });

  it("stops at max iterations when the model never finishes", async () => {
    const llm = scriptedLLM([JSON.stringify({ tool: "noop", args: {} })]);
    const res = await new AgentLoop().run({
      llm,
      system: "s",
      user: "u",
      tools: { noop: () => ({ ok: true }) },
      maxIterations: 3,
    });
    expect(res.ok).toBe(false);
    expect(res.stopReason).toBe("max_iterations");
    expect(res.steps).toHaveLength(3);
  });

  it("stops on token budget", async () => {
    const llm = scriptedLLM([JSON.stringify({ tool: "noop", args: {} })]);
    const res = await new AgentLoop().run({
      llm, system: "s", user: "u", tools: { noop: () => ({ ok: true }) }, maxIterations: 10, tokenBudget: 25,
    });
    expect(res.stopReason).toBe("budget");
    expect(llm.calls).toBe(3); // stops right after the call that exceeded the budget
  });

  it("reports unknown tools without crashing and returns bad_output on garbage", async () => {
    const llm = scriptedLLM([JSON.stringify({ tool: "hack", args: {} }), "not json at all"]);
    const res = await new AgentLoop().run({ llm, system: "s", user: "u", tools: {} });
    expect(res.stopReason).toBe("bad_output");
    expect(res.steps[0].error).toContain("unknown_tool");
  });
});
