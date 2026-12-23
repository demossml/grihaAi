import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function runView(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: String(row.id),
    name: String(row.name),
    status: String(row.status),
    input: parseJson(row.input_json),
    state: parseJson(row.state_json),
    output: row.output_json ? parseJson(row.output_json) : null,
    currentStep: row.current_step ?? null,
    errorMessage: row.error_message ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ?? null,
  };
}

const SignalSchema = z.object({
  signal: z.string().trim().min(1).max(120).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export function createWorkflowRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? "20") || 20));
      return c.json({ ok: true, workflows: store.listWorkflowRuns(user.tenantId, user.id, limit).map(runView) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const id = c.req.param("id");
      const run = store.getWorkflowRun(id, user.tenantId, user.id);
      if (!run) throw new AppError(404, "workflow_not_found");
      return c.json({ ok: true, workflow: runView(run), steps: store.listWorkflowSteps(id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/cancel", (c) => {
    try {
      const user = appUser(c);
      const id = c.req.param("id");
      const run = store.getWorkflowRun(id, user.tenantId, user.id);
      if (!run) throw new AppError(404, "workflow_not_found");
      if (["completed", "failed", "cancelled"].includes(String(run.status))) throw new AppError(409, "workflow_already_finished");
      store.updateWorkflowRun(id, { status: "cancelled", completedAt: new Date().toISOString() });
      return c.json({ ok: true, id, status: "cancelled" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/signal", async (c) => {
    try {
      const user = appUser(c);
      const id = c.req.param("id");
      const run = store.getWorkflowRun(id, user.tenantId, user.id);
      if (!run) throw new AppError(404, "workflow_not_found");
      const parsed = SignalSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const signalId = store.addWorkflowSignal(id, parsed.data.signal ?? "signal", parsed.data.payload ?? {});
      return c.json({ ok: true, signalId, runId: id });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
