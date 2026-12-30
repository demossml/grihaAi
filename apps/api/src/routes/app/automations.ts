import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { createAutomation, refreshAutomationRuns, triggerAutomation, verifyAutomationWebhook } from "../../app/automations/service.js";
import { nextCronTime } from "@griha/workflows";

const RecipeSchema = z.object({
  prompt: z.string().min(1).max(20_000),
  conversationId: z.string().max(120).optional(),
  operationMode: z.enum(["act", "plan"]).optional(),
  context: z.enum(["isolated", "conversation"]).optional(),
  attach_history: z.boolean().optional(),
  delivery: z.object({
    to: z.array(z.object({ type: z.literal("conversation"), id: z.string().min(1).max(120) })).max(10).optional(),
    notify: z.enum(["always", "on_condition"]).default("always"),
    condition: z.string().max(1000).optional(),
  }).optional(),
}).superRefine((recipe, ctx) => {
  if (recipe.delivery?.notify === "on_condition" && !recipe.delivery.condition?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["delivery", "condition"], message: "condition_required" });
  }
  if (recipe.attach_history === true && (recipe.context ?? "isolated") === "isolated") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["attach_history"], message: "attach_history_requires_conversation" });
  }
});

const CreateSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  conversationId: z.string().max(120).optional(),
  triggerType: z.enum(["manual", "schedule", "one_off", "event"]),
  trigger: z.record(z.string(), z.unknown()).optional(),
  recipe: RecipeSchema,
  timezone: z.string().max(80).optional(),
  mode: z.enum(["exclusive", "concurrent"]).optional(),
  maxBudgetUsd: z.number().min(0).max(100).nullable().optional(),
  maxIterations: z.number().int().min(1).max(100).optional(),
});

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "automation.manage")) throw new AppError(403, "capability_denied");
}

function parseRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createAutomationRoutes(store: SecretaryStore, options: { secretVault?: AppSecretVault } = {}): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, automations: store.listAutomations(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = CreateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const conversationRefs = [parsed.data.conversationId, parsed.data.recipe.conversationId].filter((id): id is string => Boolean(id));
      for (const conversationId of conversationRefs) {
        const target = store.getConversation(conversationId);
        if (target?.ephemeral) throw new AppError(400, "ephemeral_conversation_forbidden");
      }
      let automation: Record<string, unknown>;
      try {
        automation = createAutomation(store, {
          tenantId: user.tenantId,
          userId: user.id,
          data: {
            ...parsed.data,
            recipe: {
              ...parsed.data.recipe,
              ...(parsed.data.recipe.delivery ? { delivery: parsed.data.recipe.delivery } : {}),
              ...(parsed.data.recipe.attach_history !== undefined ? { attachHistory: parsed.data.recipe.attach_history } : {}),
            },
          },
        });
      } catch (error) {
        if (error instanceof Error && (error.message === "automation_condition_required" || error.message === "automation_attach_history_requires_conversation")) {
          throw new AppError(400, "validation_error");
        }
        throw error;
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "automation.created", targetType: "automation", targetId: String(automation.id), meta: { triggerType: parsed.data.triggerType } });
      return c.json({ ok: true, automation }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const automation = store.getAutomation(c.req.param("id"), user.tenantId);
      if (!automation) throw new AppError(404, "automation_not_found");
      return c.json({ ok: true, automation, runs: refreshAutomationRuns(store, String(automation.id), user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  for (const action of ["pause", "resume"] as const) {
    app.post(`/:id/${action}`, (c) => {
      try {
        const user = appUser(c);
        requireManage(user);
        const changed = store.setAutomationEnabled(c.req.param("id"), user.tenantId, action === "resume");
        if (!changed) throw new AppError(404, "automation_not_found");
        return c.json({ ok: true, enabled: action === "resume" });
      } catch (error) {
        return appErrorResponse(error);
      }
    });
  }

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const automation = store.getAutomation(c.req.param("id"), user.tenantId);
      if (!automation) throw new AppError(404, "automation_not_found");
      store.db.prepare(`DELETE FROM automation_webhook_keys WHERE automation_id = ? AND tenant_id = ?`).run(String(automation.id), user.tenantId);
      store.db.prepare(`DELETE FROM automations WHERE id = ? AND tenant_id = ?`).run(String(automation.id), user.tenantId);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "automation.deleted", targetType: "automation", targetId: String(automation.id) });
      return c.json({ ok: true, deleted: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/trigger", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const automation = store.getAutomation(c.req.param("id"), user.tenantId);
      if (!automation) throw new AppError(404, "automation_not_found");
      const result = triggerAutomation(store, { automation, tenantId: user.tenantId, userId: user.id, triggerSource: "manual" });
      if (result.skipped) throw new AppError(409, result.skipped);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "automation.triggered", targetType: "automation", targetId: String(automation.id), meta: { runId: result.run?.id ?? null } });
      return c.json({ ok: true, run: result.run, turnId: result.turnId }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/webhook-keys", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const automation = store.getAutomation(c.req.param("id"), user.tenantId);
      if (!automation) throw new AppError(404, "automation_not_found");
      if (!options.secretVault) throw new AppError(503, "secret_vault_unavailable");
      const secret = randomBytes(24).toString("hex");
      const secretName = `AUTO_WH_${Date.now()}_${secret.slice(0, 8).toUpperCase()}`;
      options.secretVault.save({ tenantId: user.tenantId, userId: user.id, name: secretName, value: secret, usageMode: "reusable" });
      const key = store.addAutomationWebhookKey({ automationId: String(automation.id), tenantId: user.tenantId, secretRef: `secret:${secretName}` });
      return c.json({ ok: true, key, secret }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/webhook/:id", async (c) => {
    try {
      const rawBody = await c.req.text();
      const rows = store.db.prepare(`SELECT * FROM automations WHERE id = ?`).all(c.req.param("id")) as Array<Record<string, unknown>>;
      const automation = rows[0];
      if (!automation) throw new AppError(404, "automation_not_found");
      const verification = verifyAutomationWebhook({
        store,
        ...(options.secretVault ? { vault: options.secretVault } : {}),
        automation,
        rawBody,
        headers: {
          "x-griha-signature": c.req.header("x-griha-signature"),
          "x-griha-timestamp": c.req.header("x-griha-timestamp"),
          "x-griha-event-id": c.req.header("x-griha-event-id"),
        },
      });
      if (!verification.ok) throw new AppError(401, verification.error);
      let prompt: string | undefined;
      try {
        const parsedBody: unknown = JSON.parse(rawBody);
        if (parsedBody && typeof parsedBody === "object" && typeof (parsedBody as { prompt?: unknown }).prompt === "string") {
          prompt = (parsedBody as { prompt: string }).prompt;
        }
      } catch {
        // non-JSON webhook body keeps the automation recipe prompt
      }
      const result = triggerAutomation(store, { automation, tenantId: String(automation.tenant_id), userId: String(automation.user_id), triggerSource: "webhook", triggerInput: { eventId: verification.eventId, body: rawBody.slice(0, 4000), ...(prompt ? { prompt } : {}) } });
      if (result.skipped) throw new AppError(409, result.skipped);
      return c.json({ ok: true, run: result.run, turnId: result.turnId }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/runs", (c) => {
    try {
      const user = appUser(c);
      const automation = store.getAutomation(c.req.param("id"), user.tenantId);
      if (!automation) throw new AppError(404, "automation_not_found");
      return c.json({ ok: true, runs: refreshAutomationRuns(store, String(automation.id), user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/next-runs", (c) => {
    try {
      const user = appUser(c);
      const automation = store.getAutomation(c.req.param("id"), user.tenantId);
      if (!automation) throw new AppError(404, "automation_not_found");
      const trigger = parseRecord(automation.trigger_json);
      const cron = typeof trigger.cron === "string" ? trigger.cron : "";
      if (!cron) return c.json({ ok: true, runs: [] });
      const starts: string[] = [];
      let cursor = new Date();
      for (let i = 0; i < 5; i += 1) {
        const next = nextCronTime(cron, cursor, String(automation.timezone ?? "Europe/Moscow"));
        starts.push(next.toISOString());
        cursor = next;
      }
      return c.json({ ok: true, runs: starts });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/runs/:runId/cancel", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const run = store.getAutomationRun(c.req.param("runId"), user.tenantId);
      if (!run) throw new AppError(404, "automation_run_not_found");
      const automation = store.getAutomation(String(run.automation_id), user.tenantId);
      if (!automation || (user.role !== "owner" && user.role !== "admin" && String(automation.user_id) !== user.id)) {
        throw new AppError(404, "automation_run_not_found");
      }
      const status = String(run.status);
      if (status === "delivering" || status === "delivered") throw new AppError(409, "automation_run_conflict");
      if (status === "cancelled") {
        return c.json({ ok: true, run });
      }
      store.db.prepare(`UPDATE automation_runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND tenant_id = ?`).run(new Date().toISOString(), String(run.id), user.tenantId);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "automation.run.cancelled", targetType: "automation_run", targetId: String(run.id), meta: { automationId: String(run.automation_id) } });
      return c.json({ ok: true, run: store.getAutomationRun(String(run.id), user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
