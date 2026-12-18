import { Hono } from "hono";
import { z } from "zod";
import {
  buildWidgetFromTemplate,
  validateWidgetDocument,
  isValidTemplateId,
  type WidgetDocument,
  type WidgetRepository,
  type WidgetRecord,
} from "@griha/widgets";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateSchema = z.object({
  title: z.string().max(160).optional(),
  description: z.string().max(1000).optional(),
  document: z.unknown().optional(),
  template: z.string().optional(),
  data: z.unknown().optional(),
  chatId: z.string().optional(),
  expiresAt: z.string().datetime().optional(),
});

function buildDocument(input: z.infer<typeof CreateSchema>): WidgetDocument {
  if (input.document !== undefined) {
    const res = validateWidgetDocument(input.document);
    if (!res.ok || !res.document) throw new AppError(400, "widget_invalid", { errors: res.errors });
    return res.document;
  }
  if (input.template && isValidTemplateId(input.template)) {
    const data: Record<string, unknown> = input.data && typeof input.data === "object" && !Array.isArray(input.data) ? { ...input.data } : {};
    if (input.chatId) data.chatId = input.chatId;
    if (input.title) data.title = input.title;
    if (input.description) data.description = input.description;
    const res = buildWidgetFromTemplate(input.template, data);
    if (!res.ok || !res.document) throw new AppError(400, "widget_invalid", { errors: res.errors });
    return res.document;
  }
  const res = validateWidgetDocument({
    schemaVersion: 1,
    kind: "custom",
    title: input.title ?? "Виджет",
    ...(input.description ? { description: input.description } : {}),
    access: { mode: input.chatId ? "chat" : "owner", ...(input.chatId ? { chatId: input.chatId } : {}) },
    blocks: [{ type: "callout", tone: "default", text: input.description || input.title || "Виджет" }],
  });
  if (!res.ok || !res.document) throw new AppError(400, "widget_invalid", { errors: res.errors });
  return res.document;
}

function summary(widget: WidgetRecord) {
  return {
    id: widget.id,
    title: widget.document.title,
    description: widget.document.description ?? "",
    kind: widget.document.kind,
    status: widget.status,
    version: widget.version,
    access: widget.access,
    chatId: widget.access.chatId ?? null,
    updatedAt: widget.updatedAt,
    createdAt: widget.createdAt,
  };
}

export function createAppWidgetRoutes(store: { appendAudit: (e: { tenantId?: string; userId?: string; action: string; targetType?: string; targetId?: string; meta?: Record<string, unknown> }) => void }, repo: WidgetRepository): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const widgets = repo.list(user.id).map(summary);
      return c.json({ ok: true, widgets });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = CreateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const document = buildDocument(parsed.data);
      const widget = repo.create({
        ownerUserId: user.id,
        document,
        ...(parsed.data.expiresAt ? { expiresAt: parsed.data.expiresAt } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "widget.create", targetType: "widget", targetId: widget.id });
      return c.json({ ok: true, widget: summary(widget) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const widget = repo.get(c.req.param("id"));
      if (!widget || widget.ownerUserId !== user.id) throw new AppError(404, "widget_not_found");
      return c.json({ ok: true, widget: { ...summary(widget), document: widget.document } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const ok = repo.delete(c.req.param("id"), user.id);
      if (!ok) throw new AppError(404, "widget_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
