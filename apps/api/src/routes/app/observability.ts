import { Hono, type Context } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const FeedbackSchema = z.object({
  rating: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
  note: z.string().trim().max(1000).optional(),
});

export function createFeedbackRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.post("/turns/:id/feedback", async (c) => {
    try {
      const user = appUser(c);
      const parsed = FeedbackSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const turn = store.getTurn(c.req.param("id"));
      if (!turn || turn.tenantId !== user.tenantId || turn.userId !== user.id) throw new AppError(404, "turn_not_found");
      const feedback = store.recordTurnFeedback({
        tenantId: user.tenantId,
        userId: user.id,
        turnId: turn.id,
        rating: parsed.data.rating,
        ...(parsed.data.note ? { note: parsed.data.note } : {}),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "turn.feedback",
        targetType: "turn",
        targetId: turn.id,
        meta: { rating: parsed.data.rating },
      });
      return c.json({ ok: true, feedback });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}

export function createObservabilityRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  const summary = (c: Context) => {
    try {
      const user = appUser(c);
      const since = c.req.query("since")?.trim() || undefined;
      const until = c.req.query("until")?.trim() || undefined;
      return c.json({
        ok: true,
        summary: store.getObservabilitySummary(user.tenantId, user.id, {
          ...(since ? { since } : {}),
          ...(until ? { until } : {}),
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  };
  app.get("/summary", summary);
  app.get("/traces", summary);
  return app;
}
