import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const UpsertSchema = z.object({
  sessionId: z.string().min(1).max(160),
  conversationId: z.string().min(1).max(160).nullable().optional(),
  desired: z.record(z.string(), z.unknown()).optional(),
  status: z.string().min(1).max(40).optional(),
  workerId: z.string().min(1).max(160).nullable().optional(),
  incarnation: z.number().int().nonnegative().optional(),
});

const ObserveSchema = z.object({
  workerId: z.string().min(1).max(160),
  incarnation: z.number().int().nonnegative(),
  seq: z.number().int().positive(),
  observed: z.record(z.string(), z.unknown()),
  status: z.string().min(1).max(40).optional(),
});

export function createSessionStateRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const state = store.getSessionState(c.req.param("id"), user.tenantId);
      if (!state || state.user_id !== user.id) throw new AppError(404, "session_state_not_found");
      return c.json({ ok: true, state });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = UpsertSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const state = store.upsertSessionState({
        sessionId: parsed.data.sessionId,
        tenantId: user.tenantId,
        userId: user.id,
        conversationId: parsed.data.conversationId ?? null,
        ...(parsed.data.desired ? { desired: parsed.data.desired } : {}),
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
        workerId: parsed.data.workerId ?? null,
        ...(parsed.data.incarnation !== undefined ? { incarnation: parsed.data.incarnation } : {}),
      });
      return c.json({ ok: true, state }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/observe", async (c) => {
    try {
      const user = appUser(c);
      const parsed = ObserveSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const current = store.getSessionState(c.req.param("id"), user.tenantId);
      if (!current || current.user_id !== user.id) throw new AppError(404, "session_state_not_found");
      const result = store.recordSessionObservation({
        sessionId: c.req.param("id"),
        tenantId: user.tenantId,
        workerId: parsed.data.workerId,
        incarnation: parsed.data.incarnation,
        seq: parsed.data.seq,
        observed: parsed.data.observed,
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
      });
      if (!result.ok) throw new AppError(409, result.reason ?? "observation_rejected");
      return c.json({ ok: true, state: result.state });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/stop", (c) => {
    try {
      const user = appUser(c);
      const state = store.markSessionStopped({ sessionId: c.req.param("id"), tenantId: user.tenantId, userId: user.id });
      if (!state) throw new AppError(404, "session_state_not_found");
      return c.json({ ok: true, state });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
