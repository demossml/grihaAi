/**
 * Phase 4 — PROPOSE → BUILD → TEST → PR (never merge).
 * Wires LLM → PatchPlanner → SandboxRunner → GitHubPublisher.publishPatch.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import type { LLMProvider } from "../analysis/analyst.js";
import type { GitHubPublisher } from "../github/publisher.js";
import { PatchPlanner, type PatchRequest } from "./patchPlanner.js";
import { SandboxRunner, type SandboxResult } from "./sandbox.js";

export interface CodegenInput {
  findingId: string;
  title: string;
  spec: string;
  targetPaths: string[];
  acceptanceTest: string;
  context?: string;
}

export interface CodegenOutcome {
  request: PatchRequest;
  sandbox: SandboxResult | null;
  pr: Record<string, unknown> | null;
  reason?: string;
}

export function parseCodegenResponse(text: string): Record<string, string> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(text.slice(start, end + 1)) as { files?: unknown };
    if (!obj.files || typeof obj.files !== "object" || Array.isArray(obj.files)) return null;
    const files: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.files as Record<string, unknown>)) {
      if (typeof v === "string") files[k] = v;
    }
    return files;
  } catch {
    return null;
  }
}

export class CodegenWorker {
  constructor(
    private readonly deps: {
      llm: LLMProvider;
      planner: PatchPlanner;
      sandbox: SandboxRunner;
      publisher: GitHubPublisher;
      promptPath?: string;
      maxAttempts?: number;
      llmConfigured?: () => boolean;
    },
  ) {}

  private systemPrompt(): string {
    const p = this.deps.promptPath ?? resolve(process.cwd(), "prompts/codegen.md");
    if (existsSync(p)) return readFileSync(p, "utf8");
    return "Output ONLY JSON {\"files\": {path: content}} within limits.";
  }

  async propose(input: CodegenInput): Promise<CodegenOutcome> {
    const request = this.deps.planner.plan(input);
    if (this.deps.llmConfigured && !this.deps.llmConfigured()) {
      request.status = "failed";
      return { request, sandbox: null, pr: null, reason: "llm_not_configured" };
    }
    const maxAttempts = this.deps.maxAttempts ?? 3;
    const user = JSON.stringify({
      finding_id: input.findingId,
      title: input.title,
      spec: input.spec,
      target_paths: input.targetPaths,
      acceptance_test: input.acceptanceTest,
      context: input.context ?? "",
    });

    let last: SandboxResult | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      request.attempts = attempt;
      request.status = "building";
      const { text } = await this.deps.llm.complete(this.systemPrompt(), user);
      const files = parseCodegenResponse(text);
      if (!files || Object.keys(files).length === 0) {
        last = { ok: false, reason: "unparsable_or_empty_response", filesChanged: 0, linesChanged: 0, testOutput: "" };
        continue;
      }
      request.status = "testing";
      const res = await this.deps.sandbox.applyAndTest(request.id, files);
      last = res;
      request.testResult = res.ok ? "passed" : `failed: ${res.reason ?? "tests failed"}`;
      if (res.ok) {
        request.status = "ready_for_review";
        request.filesChanged = res.filesChanged;
        request.linesChanged = res.linesChanged;
        request.branch = `evolution/${request.id}`;
        const pr = this.deps.publisher.publishPatch({
          requestId: request.id,
          title: request.title,
          spec: request.spec,
          diff: Object.entries(files).map(([f]) => `+++ ${f}`).join("\n"),
          testResult: res.testOutput || "passed",
          files: Object.keys(files),
        });
        request.prUrl = String(pr.branch ?? "");
        return { request, sandbox: res, pr };
      }
    }
    request.status = "failed";
    return { request, sandbox: last, pr: null, reason: last?.reason ?? "failed" };
  }
}
