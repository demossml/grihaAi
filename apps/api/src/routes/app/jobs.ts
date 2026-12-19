import { Hono } from "hono";
import { z } from "zod";
import { hasCapability, type BackgroundJob } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateJobSchema = z.object({
  kind: z.enum(["noop", "reminder_dispatch", "digest", "subagent"]),
  input: z.record(z.string(), z.unknown()).optional(),
  availableAt: z.string().datetime().optional(),
  parentJobId: z.string().optional(),
});

export function createJobRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, jobs: store.listJobs(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => null);
      const parsed = CreateJobSchema.safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.kind === "subagent") {
        if (!hasCapability(user.role, "jobs.subagent")) throw new AppError(403, "capability_denied");
        if (typeof parsed.data.input?.prompt !== "string") throw new AppError(400, "prompt_required");
        if (parsed.data.input.prompt.length > 4000) throw new AppError(400, "prompt_too_long");
        const active = store
          .listJobs(user.tenantId, user.id, 100)
          .filter((job) => job.kind === "subagent" && (job.status === "queued" || job.status === "running"));
        if (active.length >= 2) throw new AppError(429, "too_many_subagents");
      }
      if (parsed.data.parentJobId) {
        const parent = store.getJob(parsed.data.parentJobId);
        if (!parent || parent.tenantId !== user.tenantId || parent.userId !== user.id) throw new AppError(404, "parent_job_not_found");
      }
      const job = store.createJob({
        tenantId: user.tenantId,
        userId: user.id,
        kind: parsed.data.kind,
        ...(parsed.data.input ? { input: parsed.data.input } : {}),
        ...(parsed.data.availableAt ? { availableAt: parsed.data.availableAt } : {}),
        ...(parsed.data.parentJobId ? { parentJobId: parsed.data.parentJobId } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "job.create", targetType: "job", targetId: job.id, meta: { kind: job.kind } });
      return c.json({ ok: true, job });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const job = store.getJob(c.req.param("id"));
      if (!job || job.tenantId !== user.tenantId || job.userId !== user.id) throw new AppError(404, "job_not_found");
      return c.json({ ok: true, job });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/cancel", (c) => {
    try {
      const user = appUser(c);
      const job = store.cancelJob(c.req.param("id"), user.tenantId, user.id);
      if (!job) throw new AppError(404, "job_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "job.cancel", targetType: "job", targetId: job.id });
      return c.json({ ok: true, job });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
