import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const RunSchema = z.object({
  suite: z.string().trim().min(1).max(120),
  commitSha: z.string().trim().max(80).optional(),
  model: z.string().trim().max(160).optional(),
});

const ResultSchema = z.object({
  caseId: z.string().min(1).max(200),
  category: z.string().max(120).optional(),
  status: z.enum(["passed", "failed", "skipped", "error"]),
  score: z.number().finite().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const FinishSchema = z.object({
  status: z.enum(["completed", "failed", "cancelled"]),
  metrics: z.record(z.string(), z.unknown()),
  costUsd: z.number().nonnegative().optional(),
  error: z.string().max(2000).optional(),
});

function requireEvalRun(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "evals.run")) throw new AppError(403, "capability_denied", { capability: "evals.run" });
}

export function createEvalRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/runs", (c) => {
    try {
      const user = appUser(c);
      const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "50") || 50));
      return c.json({ ok: true, runs: store.listEvalRuns(user.tenantId, limit) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/runs/:id", (c) => {
    try {
      const user = appUser(c);
      const run = store.getEvalRun(c.req.param("id"));
      if (!run || String(run.tenant_id) !== user.tenantId) throw new AppError(404, "eval_run_not_found");
      return c.json({ ok: true, run, results: store.listEvalResults(String(run.id)) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/runs", async (c) => {
    try {
      const user = appUser(c);
      requireEvalRun(user);
      const parsed = RunSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const created = store.createEvalRun({
        tenantId: user.tenantId,
        userId: user.id,
        suite: parsed.data.suite,
        ...(parsed.data.commitSha ? { commitSha: parsed.data.commitSha } : {}),
        ...(parsed.data.model ? { model: parsed.data.model } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "eval.run.start", targetType: "eval_run", targetId: created.id, meta: { suite: parsed.data.suite } });
      return c.json({ ok: true, run: { id: created.id, startedAt: created.startedAt, status: "running" } }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/runs/:id/results", async (c) => {
    try {
      const user = appUser(c);
      requireEvalRun(user);
      const run = store.getEvalRun(c.req.param("id"));
      if (!run || String(run.tenant_id) !== user.tenantId) throw new AppError(404, "eval_run_not_found");
      const parsed = ResultSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      store.addEvalResult({
        runId: String(run.id),
        caseId: parsed.data.caseId,
        ...(parsed.data.category ? { category: parsed.data.category } : {}),
        status: parsed.data.status,
        ...(parsed.data.score !== undefined ? { score: parsed.data.score } : {}),
        ...(parsed.data.details ? { details: parsed.data.details } : {}),
      });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/runs/:id/finish", async (c) => {
    try {
      const user = appUser(c);
      requireEvalRun(user);
      const run = store.getEvalRun(c.req.param("id"));
      if (!run || String(run.tenant_id) !== user.tenantId) throw new AppError(404, "eval_run_not_found");
      const parsed = FinishSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const finished = store.finishEvalRun(String(run.id), {
        status: parsed.data.status,
        metrics: parsed.data.metrics,
        ...(parsed.data.costUsd !== undefined ? { costUsd: parsed.data.costUsd } : {}),
        ...(parsed.data.error ? { error: parsed.data.error } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "eval.run.finish", targetType: "eval_run", targetId: String(run.id), meta: { status: parsed.data.status } });
      return c.json({ ok: true, run: finished });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
