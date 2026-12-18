import { Hono } from "hono";
import { z } from "zod";
import type { MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const KINDS = ["preference", "fact", "decision", "task_context", "contact", "summary", "lesson"] as const;
const CreateSchema = z.object({
  text: z.string().trim().min(2).max(2000),
  kind: z.enum(KINDS).optional(),
  importance: z.number().min(0).max(1).optional(),
});
const PatchSchema = z.object({
  text: z.string().trim().min(2).max(2000).optional(),
  kind: z.enum(KINDS).optional(),
  status: z.enum(["active", "candidate", "archived", "superseded"]).optional(),
  importance: z.number().min(0).max(1).optional(),
});

export function createMemoryRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const query = c.req.query("query");
      const kind = c.req.query("kind") as MemoryKind | undefined;
      const items = store.listMemory(user.tenantId, user.id, query, kind && KINDS.includes(kind as (typeof KINDS)[number]) ? kind : undefined);
      return c.json({ ok: true, items });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = CreateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (/sk-[a-z0-9_-]{8,}|password|пароль/i.test(parsed.data.text)) throw new AppError(400, "secret_not_allowed");
      const item = store.addMemory({
        tenantId: user.tenantId,
        userId: user.id,
        kind: parsed.data.kind ?? "fact",
        text: parsed.data.text,
        ...(parsed.data.importance !== undefined ? { importance: parsed.data.importance } : {}),
        sourceChannel: "pwa",
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.add", targetType: "memory", targetId: item.id });
      return c.json({ ok: true, item });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = PatchSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const item = store.updateMemory(c.req.param("id"), user.tenantId, user.id, parsed.data);
      if (!item) throw new AppError(404, "memory_not_found");
      return c.json({ ok: true, item });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const ok = store.deleteMemory(c.req.param("id"), user.tenantId, user.id);
      if (!ok) throw new AppError(404, "memory_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
