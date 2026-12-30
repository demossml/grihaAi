/**
 * Phase C+D — self-improvement cycle: PROPOSE → (worktree) EDIT → TEST → PR.
 * Uses the tool-calling AgentLoop with the repo checked out in a git worktree,
 * records every step in a session, and publishes a PR candidate only when the
 * tests pass and the patch stays within PatchLimits.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LLMProvider } from "../analysis/analyst.js";
import { contextFilesPrompt } from "../core/contextFiles.js";
import type { SessionStore } from "../core/sessions.js";
import type { SkillRegistry } from "../core/skills.js";
import type { GitHubPublisher } from "../github/publisher.js";
import { AgentLoop, type AgentStep } from "./agentLoop.js";
import { DEFAULT_PATCH_LIMITS, PatchPlanner, pathAllowed, type PatchLimits, type PatchRequest } from "./patchPlanner.js";
import { createWorktreeTools } from "./tools.js";
import type { WorktreeSandbox } from "./worktreeSandbox.js";

export interface AgentCodegenInput {
  findingId: string;
  title: string;
  spec: string;
  targetPaths: string[];
  acceptanceTest: string;
  context?: string;
}

export interface AgentCodegenOutcome {
  request: PatchRequest;
  ok: boolean;
  diff: string;
  files: string[];
  testOutput: string;
  steps: AgentStep[];
  tokens: number;
  sessionId?: string;
  pr: Record<string, unknown> | null;
  reason?: string;
}

export interface AgentCodegenDeps {
  llm: LLMProvider;
  worktree: WorktreeSandbox;
  publisher?: GitHubPublisher;
  sessions?: SessionStore;
  skills?: SkillRegistry;
  limits?: PatchLimits;
  maxIterations?: number;
  tokenBudget?: number;
  promptPath?: string;
  llmConfigured?: () => boolean;
  /** When true, publish via publisher.publishPatchRemote (real GitHub PR + outbox). */
  remotePublish?: boolean;
}

const TOOLS_DOC = `Tools (reply with ONE JSON object per turn):
{"tool":"read_file","args":{"path":"..."}}
{"tool":"search_files","args":{"query":"..."}}
{"tool":"write_file","args":{"path":"...","content":"..."}}
{"tool":"run_tests","args":{"args":["..."]}}
{"tool":"git_diff","args":{}}
{"done":true,"summary":"what changed"}`;

export class AgentCodegen {
  constructor(private readonly deps: AgentCodegenDeps) {}

  private limits(): PatchLimits {
    return this.deps.limits ?? DEFAULT_PATCH_LIMITS;
  }

  private systemPrompt(worktreeDir: string): string {
    const p = this.deps.promptPath ?? resolve(process.cwd(), "prompts/codegen.md");
    const base = existsSync(p) ? readFileSync(p, "utf8") : "You are the codegen agent.";
    const ctx = contextFilesPrompt(worktreeDir);
    const catalog = this.deps.skills?.catalog() ?? "";
    return `${base}\n\n${TOOLS_DOC}\n${catalog ? `\nAvailable skills:\n${catalog}\n` : ""}${ctx}`;
  }

  async propose(input: AgentCodegenInput): Promise<AgentCodegenOutcome> {
    const limits = this.limits();
    const request = new PatchPlanner(limits).plan(input);
    const empty = { diff: "", files: [], testOutput: "", steps: [], tokens: 0, pr: null };
    if (this.deps.llmConfigured && !this.deps.llmConfigured()) {
      request.status = "failed";
      return { request, ok: false, ...empty, reason: "llm_not_configured" };
    }

    const session = this.deps.sessions?.create({ label: `patch: ${request.title}` });
    if (session) {
      this.deps.sessions!.append(session.id, {
        role: "user",
        kind: "task",
        payload: { findingId: input.findingId, title: input.title, spec: input.spec, acceptanceTest: input.acceptanceTest },
      });
    }

    const { dir } = await this.deps.worktree.create(request.id);
    request.status = "building";
    request.attempts = 1;
    request.branch = this.deps.worktree.branchFor(request.id);

    let system = this.systemPrompt(dir);
    if (this.deps.skills) {
      const matched = this.deps.skills.match(`${input.title} ${input.spec}`);
      if (matched) system += `\n\n# Skill: ${matched.name}\n${matched.body}`;
    }

    const tools = createWorktreeTools(this.deps.worktree, request.id, limits);
    const loop = new AgentLoop();
    const run = await loop.run({
      llm: this.deps.llm,
      system,
      user: JSON.stringify({
        finding_id: input.findingId,
        title: input.title,
        spec: input.spec,
        target_paths: input.targetPaths,
        acceptance_test: input.acceptanceTest,
        context: input.context ?? "",
      }),
      tools,
      maxIterations: this.deps.maxIterations ?? 12,
      tokenBudget: this.deps.tokenBudget ?? 30_000,
      session: session ? { store: this.deps.sessions!, sessionId: session.id } : undefined,
    });

    const files = await this.deps.worktree.changedFiles(request.id);
    const diff = await this.deps.worktree.diff(request.id);
    const test = await this.deps.worktree.runTests(request.id);
    const diffLines = diff.split("\n").filter((l) => (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---")).length;

    const violation =
      files.length > limits.maxFiles
        ? `too_many_files: ${files.length} > ${limits.maxFiles}`
        : files.find((f) => !pathAllowed(f, limits))
          ? `path_not_allowed: ${files.find((f) => !pathAllowed(f, limits))}`
          : diffLines > limits.maxLines
            ? `too_many_lines: ${diffLines} > ${limits.maxLines}`
            : null;

    const finalize = (status: PatchRequest["status"], reason?: string): AgentCodegenOutcome => {
      request.status = status;
      request.filesChanged = files.length;
      request.linesChanged = diffLines;
      request.testResult = test.code === 0 ? "passed" : `failed: exit ${test.code}`;
      return {
        request,
        ok: status === "ready_for_review",
        diff,
        files,
        testOutput: test.output,
        steps: run.steps,
        tokens: run.tokens,
        sessionId: session?.id,
        pr: null,
        reason,
      };
    };

    if (violation) {
      await this.deps.worktree.cleanup(request.id, true);
      const out = finalize("failed", violation);
      this.closeSession(session, request.id, out);
      return out;
    }
    if (test.code !== 0 || !run.ok || files.length === 0) {
      await this.deps.worktree.cleanup(request.id, true);
      const out = finalize("failed", files.length === 0 ? "no_changes" : run.ok ? "tests_failed" : run.stopReason);
      this.closeSession(session, request.id, out);
      return out;
    }

    let pr: Record<string, unknown> | null = null;
    if (this.deps.publisher) {
      try {
        const publishOpts = {
          requestId: request.id,
          title: request.title,
          spec: request.spec,
          diff,
          testResult: test.output.slice(-4000) || "passed",
          files,
          actor: "agent" as const,
        };
        pr = this.deps.remotePublish
          ? await this.deps.publisher.publishPatchRemote(publishOpts)
          : this.deps.publisher.publishPatch(publishOpts);
        request.prUrl = String(pr.branch ?? "");
      } catch (err) {
        await this.deps.worktree.cleanup(request.id, true);
        const out = finalize("failed", `publish_failed: ${String(err).slice(0, 200)}`);
        this.closeSession(session, request.id, out);
        return out;
      }
    }
    const out = finalize("ready_for_review");
    out.pr = pr;
    this.closeSession(session, request.id, out);
    return out;
  }

  private closeSession(session: { id: string } | undefined, patchId: string, out: AgentCodegenOutcome): void {
    if (!session || !this.deps.sessions) return;
    this.deps.sessions.append(session.id, {
      role: "summary",
      kind: "patch_result",
      payload: {
        patch_id: patchId,
        status: out.request.status,
        files: out.files,
        reason: out.reason ?? null,
        tokens: out.tokens,
      },
    });
    this.deps.sessions.compact(session.id, `Patch ${patchId}: ${out.request.status} (${out.files.length} files, ${out.tokens} tokens)`);
  }
}
