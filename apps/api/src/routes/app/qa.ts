import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const execFileAsync = promisify(execFile);
const RunSchema = z.object({
  target: z.string().min(1).max(1000),
  skill: z.string().max(80).optional(),
  args: z.record(z.string(), z.unknown()).optional(),
});

export interface QaRunner {
  run(input: { target: string; args: Record<string, unknown>; timeoutMs: number }): Promise<{ result: unknown; artifacts: unknown[] }>;
}

const ALLOWED_TARGET_PATTERN = /^[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/;

export function targetAllowed(target: string, allowlistRaw: string | undefined): boolean {
  if (!ALLOWED_TARGET_PATTERN.test(target)) return false;
  const allowlist = (allowlistRaw ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  return allowlist.some((entry) => (entry.endsWith("*") ? target.startsWith(entry.slice(0, -1)) : target === entry));
}

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "qa.run")) throw new AppError(403, "capability_denied");
}

async function defaultRunner(input: { target: string; args: Record<string, unknown>; timeoutMs: number }): Promise<{ result: unknown; artifacts: unknown[] }> {
  const harness = process.env.GRIHA_QA_HARNESS?.trim();
  if (!harness) throw new Error("qa_harness_missing");
  const env: NodeJS.ProcessEnv = {
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
    GRIHA_QA_TARGET: input.target,
  };
  const { stdout } = await execFileAsync(process.execPath, [harness, input.target, JSON.stringify(input.args)], { timeout: input.timeoutMs, maxBuffer: 1_000_000, env });
  let parsed: unknown = stdout;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    // non-JSON harness output is kept as text result
  }
  return { result: parsed, artifacts: [] };
}

export function createQaRoutes(store: SecretaryStore, options: { runner?: QaRunner } = {}): Hono {
  const app = new Hono();

  app.get("/runs", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, runs: store.listQaRuns(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/runs/:id", (c) => {
    try {
      const user = appUser(c);
      const run = store.getQaRun(c.req.param("id"), user.tenantId);
      if (!run) throw new AppError(404, "qa_run_not_found");
      return c.json({ ok: true, run });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/runs", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      if (process.env.GRIHA_QA_RUNNER !== "1" && !options.runner) throw new AppError(403, "qa_runner_disabled");
      const parsed = RunSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (!targetAllowed(parsed.data.target, process.env.GRIHA_QA_ALLOWED_TARGETS)) throw new AppError(400, "qa_target_not_allowed");
      const run = store.createQaRun({ tenantId: user.tenantId, userId: user.id, target: parsed.data.target, ...(parsed.data.skill ? { skill: parsed.data.skill } : {}), ...(parsed.data.args ? { args: parsed.data.args } : {}) });
      const timeoutMs = 30_000;
      try {
        const runner = options.runner ?? { run: defaultRunner };
        const output = await runner.run({ target: parsed.data.target, args: parsed.data.args ?? {}, timeoutMs });
        store.finishQaRun(String(run.id), user.tenantId, { status: "completed", result: output.result, artifacts: output.artifacts });
        return c.json({ ok: true, run: store.getQaRun(String(run.id), user.tenantId) }, 201);
      } catch (error) {
        store.finishQaRun(String(run.id), user.tenantId, { status: "failed", error: error instanceof Error ? error.message : "qa_failed" });
        throw new AppError(502, "qa_run_failed", { message: error instanceof Error ? error.message : String(error) });
      }
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
