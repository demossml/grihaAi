/**
 * Phase C — tool-calling agent loop (Pi-style turns).
 *
 * Each model answer is either a tool call  {"tool": "<name>", "args": {...}}
 * or a final answer {"done": true, "summary": "..."}. Tool results are appended
 * to the transcript and the model is asked again, until done or limits hit.
 */
import type { LLMProvider } from "../analysis/analyst.js";
import type { SessionStore } from "../core/sessions.js";
import type { ToolFn } from "./tools.js";

export interface AgentStep {
  iteration: number;
  tool?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  done?: boolean;
  text?: string;
}

export interface AgentLoopResult {
  ok: boolean;
  steps: AgentStep[];
  final: string;
  tokens: number;
  stopReason: "done" | "max_iterations" | "budget" | "bad_output";
}

export interface AgentLoopOptions {
  llm: LLMProvider;
  system: string;
  user: string;
  tools: Record<string, ToolFn>;
  maxIterations?: number;
  maxTokensPerCall?: number;
  tokenBudget?: number;
  onStep?: (step: AgentStep) => void;
  /** Optional session recording: each step becomes a tree entry. */
  session?: { store: SessionStore; sessionId: string };
}

function parseReply(text: string): Record<string, unknown> | null {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const obj = JSON.parse(text.slice(s, e + 1));
    return obj && typeof obj === "object" ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class AgentLoop {
  async run(opts: AgentLoopOptions): Promise<AgentLoopResult> {
    const maxIterations = opts.maxIterations ?? 12;
    const maxTokens = opts.maxTokensPerCall ?? 4000;
    const budget = opts.tokenBudget ?? 30_000;
    const steps: AgentStep[] = [];
    let tokens = 0;
    let transcript = opts.user;

    const record = (step: AgentStep) => {
      steps.push(step);
      opts.onStep?.(step);
      if (opts.session) {
        opts.session.store.append(opts.session.sessionId, {
          role: step.tool ? "tool" : "assistant",
          kind: step.tool ? "tool_call" : step.done ? "final" : "message",
          payload: step,
        });
      }
    };

    for (let i = 1; i <= maxIterations; i++) {
      if (tokens >= budget) {
        return { ok: false, steps, final: "", tokens, stopReason: "budget" };
      }
      const remaining = Math.max(1, budget - tokens);
      const { text, tokens: used } = await opts.llm.complete(opts.system, transcript, Math.min(maxTokens, remaining));
      tokens += used || 0;
      const reply = parseReply(text);
      if (tokens >= budget && !(reply && reply.done === true)) {
        return { ok: false, steps, final: "", tokens, stopReason: "budget" };
      }
      if (!reply) {
        record({ iteration: i, text: text.slice(0, 500), error: "bad_output" });
        return { ok: false, steps, final: text, tokens, stopReason: "bad_output" };
      }
      if (reply.done === true) {
        const summary = String(reply.summary ?? reply.text ?? "");
        record({ iteration: i, done: true, text: summary });
        return { ok: true, steps, final: summary, tokens, stopReason: "done" };
      }
      const tool = String(reply.tool ?? "");
      const args = (reply.args as Record<string, unknown>) ?? {};
      const fn = opts.tools[tool];
      if (!fn) {
        record({ iteration: i, tool, args, error: `unknown_tool: ${tool}` });
        transcript += `\nASSISTANT: ${JSON.stringify(reply)}\nTOOL ERROR: unknown tool "${tool}". Available: ${Object.keys(opts.tools).join(", ")}`;
        continue;
      }
      try {
        const result = await fn(args);
        record({ iteration: i, tool, args, result });
        transcript += `\nASSISTANT: ${JSON.stringify(reply)}\nTOOL RESULT (${tool}): ${JSON.stringify(result).slice(0, 8000)}`;
      } catch (err) {
        record({ iteration: i, tool, args, error: String(err) });
        transcript += `\nASSISTANT: ${JSON.stringify(reply)}\nTOOL ERROR: ${String(err)}`;
      }
    }
    return { ok: false, steps, final: "", tokens, stopReason: "max_iterations" };
  }
}
