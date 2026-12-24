import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import type { SecretaryAppConfig } from "../../app/config.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertRoomAttachmentRead } from "../../app/room-access.js";

const SAFE_INLINE_IMAGE_MIMES: Record<string, true> = {
  "image/jpeg": true,
  "image/jpg": true,
  "image/png": true,
  "image/webp": true,
  "image/gif": true,
  "image/avif": true,
};
const MAX_THUMBNAIL_BYTES = 512 * 1024;

function thumbnailPath(originalPath: string): string {
  return `${originalPath}.thumb.jpg`;
}

function attachmentKind(mime: string, name: string): string {
  const lower = name.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf" || lower.endsWith(".pdf")) return "pdf";
  if (mime.includes("spreadsheet") || /\.(xlsx?|csv)$/i.test(lower)) return "spreadsheet";
  if (mime.includes("word") || /\.(docx?|rtf)$/i.test(lower)) return "document";
  if (mime.startsWith("text/") || /\.(txt|md|markdown|json|log)$/i.test(lower)) return "text";
  return "file";
}

function safeFileName(raw: string): string {
  const base = path.basename(raw || "file");
  const cleaned = base.replace(/[^\w.\-() ]+/g, "_").trim().slice(0, 120);
  return cleaned || "file";
}

async function extractText(mime: string, name: string, data: Buffer): Promise<string | undefined> {
  const textLike = mime.startsWith("text/") || mime === "application/json" || mime === "text/csv" || /\.(txt|md|markdown|csv|json|log)$/i.test(name);
  if (textLike) {
    const text = data.toString("utf8").replace(/\u0000/g, "").trim();
    return text ? text.slice(0, 500_000) : undefined;
  }
  if (mime.includes("pdf") || /\.pdf$/i.test(name)) {
    try {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = pdfjs.getDocument({ data: new Uint8Array(data), useWorkerFetch: false, stopAtErrors: true });
      const doc = await task.promise;
      try {
        const parts: string[] = [];
        for (let i = 1; i <= Math.min(doc.numPages, 20); i++) {
          const page = await doc.getPage(i);
          const content = await page.getTextContent();
          parts.push(content.items.map((item) => ("str" in item ? String(item.str) : "")).join(" "));
        }
        const text = parts.join("\n").trim();
        return text ? text.slice(0, 500_000) : undefined;
      } finally {
        await task.destroy();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function publicAttachment(record: {
  id: string;
  name: string;
  mime: string;
  kind: string;
  sizeBytes: number;
  textContent?: string;
}): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    mime: record.mime,
    kind: record.kind,
    sizeBytes: record.sizeBytes,
    url: `/api/app/attachments/${record.id}`,
    ...(record.textContent ? { hasText: true } : {}),
  };
}

export function createAttachmentRoutes(store: SecretaryStore, config: SecretaryAppConfig, repositories: Repositories = createSqliteRepositories(store)): Hono {
  // R-42: attachments go through the repository interface.
  const { attachments } = repositories;
  const app = new Hono();

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      if (user.role === "viewer") throw new AppError(403, "conversation_read_only");
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new AppError(400, "attachment_file_required");
      if (file.size <= 0) throw new AppError(400, "attachment_empty");
      if (file.size > config.maxAttachmentBytes) throw new AppError(413, "attachment_too_large", { maxBytes: config.maxAttachmentBytes });
      const data = Buffer.from(await file.arrayBuffer());
      if (data.length > config.maxAttachmentBytes) throw new AppError(413, "attachment_too_large", { maxBytes: config.maxAttachmentBytes });
      const name = safeFileName(file.name);
      const mime = file.type || "application/octet-stream";
      const kind = attachmentKind(mime, name);
      const id = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const ext = path.extname(name).slice(0, 16).replace(/[^a-zA-Z0-9.]/g, "");
      const thumbField = form.get("thumbnail");
      let thumbnailData: Buffer | null = null;
      if (kind === "image" && thumbField instanceof File && thumbField.type === "image/jpeg" && thumbField.size > 0 && thumbField.size <= MAX_THUMBNAIL_BYTES) {
        const candidate = Buffer.from(await thumbField.arrayBuffer());
        if (candidate.length > 0 && candidate.length <= MAX_THUMBNAIL_BYTES) thumbnailData = candidate;
      }
      fs.mkdirSync(config.attachmentsDir, { recursive: true, mode: 0o700 });
      const filePath = path.join(config.attachmentsDir, `${id}${ext}`);
      // R-24: async write — large uploads must not block the event loop.
      await fs.promises.writeFile(filePath, data, { mode: 0o600 });
      if (thumbnailData) {
        try {
          await fs.promises.writeFile(thumbnailPath(filePath), thumbnailData, { mode: 0o600 });
        } catch {
          thumbnailData = null;
        }
      }
      const textContent = await extractText(mime, name, data);
      let record;
      try {
        record = attachments.create({
          id,
          tenantId: user.tenantId,
          userId: user.id,
          name,
          mime,
          kind,
          sizeBytes: data.length,
          path: filePath,
          ...(textContent ? { textContent } : {}),
        });
      } catch (error) {
        try { fs.unlinkSync(filePath); } catch { /* ignore */ }
        if (thumbnailData) {
          try { fs.unlinkSync(thumbnailPath(filePath)); } catch { /* ignore */ }
        }
        throw error;
      }
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "attachment.upload",
        targetType: "attachment",
        targetId: record.id,
        meta: { name: record.name, mime: record.mime, sizeBytes: record.sizeBytes },
      });
      return c.json({ ok: true, attachment: publicAttachment(record) }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", async (c) => {
    try {
      const user = appUser(c);
      const record = assertRoomAttachmentRead(store, user, c.req.param("id"));
      const inlineImage = SAFE_INLINE_IMAGE_MIMES[(record.mime || "").toLowerCase()] === true;
      const wantsThumb = inlineImage && c.req.query("variant") === "thumb";
      const thumbPath = thumbnailPath(record.path);
      const useThumb = wantsThumb && fs.existsSync(thumbPath);
      const data = await fs.promises.readFile(useThumb ? thumbPath : record.path).catch(() => null);
      if (!data) throw new AppError(404, "attachment_not_found");
      const encoded = encodeURIComponent(record.name);
      const disposition = inlineImage && c.req.query("download") !== "1" ? "inline" : "attachment";
      return new Response(new Uint8Array(data), {
        headers: {
          "Content-Type": useThumb ? "image/jpeg" : record.mime || "application/octet-stream",
          "Content-Disposition": `${disposition}; filename*=UTF-8''${encoded}`,
          "Cache-Control": inlineImage ? "private, max-age=3600" : "private, max-age=300",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const record = attachments.get(c.req.param("id"));
      if (!record || record.tenantId !== user.tenantId || record.userId !== user.id) throw new AppError(404, "attachment_not_found");
      if (record.status === "attached" || record.conversationId) throw new AppError(409, "attachment_in_use");
      try { if (fs.existsSync(record.path)) fs.unlinkSync(record.path); } catch { /* ignore */ }
      try { if (fs.existsSync(thumbnailPath(record.path))) fs.unlinkSync(thumbnailPath(record.path)); } catch { /* ignore */ }
      attachments.delete(record.id, user.tenantId, user.id);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "attachment.delete", targetType: "attachment", targetId: record.id });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
