import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import type { ApiKernel } from "../../app/kernel.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

function isAdminRole(role: string): boolean {
  return role === "owner" || role === "admin";
}

export function createArtifactRoutes(kernel: ApiKernel, store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      const limitRaw = Number(c.req.query("limit") ?? "50");
      const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
      const all = await kernel.artifacts.list(user.tenantId, limit);
      const artifacts = isAdminRole(user.role) ? all : all.filter((item) => item.ownerUserId === user.id);
      return c.json({ ok: true, artifacts });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", async (c) => {
    try {
      const user = appUser(c);
      const record = await kernel.artifacts.get(c.req.param("id"), user.tenantId);
      if (!record) throw new AppError(404, "artifact_not_found");
      if (!isAdminRole(user.role) && record.ownerUserId !== user.id) throw new AppError(404, "artifact_not_found");
      if (c.req.query("raw") === "1") {
        return new Response(record.content, {
          status: 200,
          headers: {
            "Content-Type": record.mime,
            "Content-Length": String(record.content.byteLength),
            "Content-Disposition": "inline",
            "Cache-Control": "private, max-age=60",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
        });
      }
      const isText = record.mime.startsWith("text/") || record.mime.includes("json");
      return c.json({
        ok: true,
        artifact: {
          id: record.id,
          tenantId: record.tenantId,
          kind: record.kind,
          mime: record.mime,
          sizeBytes: record.sizeBytes,
          sha256: record.sha256,
          ...(record.summary ? { summary: record.summary } : {}),
          createdAt: record.createdAt,
          ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
        },
        ...(isText ? { text: record.content.toString("utf8").slice(0, 64 * 1024) } : { contentBase64: record.content.subarray(0, 64 * 1024).toString("base64") }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", async (c) => {
    try {
      const user = appUser(c);
      if (!isAdminRole(user.role)) throw new AppError(403, "capability_denied");
      const deleted = await kernel.artifacts.delete(c.req.param("id"), user.tenantId);
      if (!deleted) throw new AppError(404, "artifact_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "kernel.artifact_deleted", targetType: "artifact", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
