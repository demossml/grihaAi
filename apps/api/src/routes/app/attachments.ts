import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import type { NoteType } from "@griha/secretary-core";
import type { SecretaryAppConfig } from "../../app/config.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertRoomAttachmentRead } from "../../app/room-access.js";
import { publicAttachment } from "../../app/media/attachment-meta.js";
import type { NoteMediaService } from "../../app/media/note-media.js";

const SAFE_INLINE_IMAGE_MIMES: Record<string, true> = {
  "image/jpeg": true,
  "image/jpg": true,
  "image/png": true,
  "image/webp": true,
  "image/gif": true,
  "image/avif": true,
};
const MAX_THUMBNAIL_BYTES = 512 * 1024;
const DROPPED_PNG_CHUNKS: Record<string, true> = { eXIf: true, tEXt: true, iTXt: true, zTXt: true, tIME: true };

function thumbnailPath(originalPath: string): string {
  return `${originalPath}.thumb.jpg`;
}

function stripJpegMetadata(data: Buffer): Buffer {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return data;
  const chunks: Buffer[] = [data.subarray(0, 2)];
  let offset = 2;
  while (offset + 1 < data.length) {
    if (data[offset] !== 0xff) {
      chunks.push(data.subarray(offset));
      break;
    }
    const marker = data[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(data.subarray(offset));
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(data.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    if (offset + 4 > data.length) {
      chunks.push(data.subarray(offset));
      break;
    }
    const length = data.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > data.length) {
      chunks.push(data.subarray(offset));
      break;
    }
    const keep = marker !== 0xe1 && marker !== 0xed && marker !== 0xfe;
    if (keep) chunks.push(data.subarray(offset, offset + 2 + length));
    offset += 2 + length;
  }
  return chunks.length > 1 ? Buffer.concat(chunks) : data;
}

function stripPngMetadata(data: Buffer): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (data.length < 8 || !data.subarray(0, 8).equals(signature)) return data;
  const chunks: Buffer[] = [data.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    if (offset + 12 + length > data.length) {
      chunks.push(data.subarray(offset));
      offset = data.length;
      break;
    }
    const type = data.toString("ascii", offset + 4, offset + 8);
    if (!DROPPED_PNG_CHUNKS[type]) chunks.push(data.subarray(offset, offset + 12 + length));
    offset += 12 + length;
    if (type === "IEND") break;
  }
  if (offset < data.length) chunks.push(data.subarray(offset));
  return Buffer.concat(chunks);
}

function stripImageMetadata(mime: string, data: Buffer): Buffer {
  const lower = mime.toLowerCase();
  if (lower === "image/jpeg" || lower === "image/jpg") return stripJpegMetadata(data);
  if (lower === "image/png") return stripPngMetadata(data);
  return data;
}

function jpegExifOrientation(data: Buffer): number {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 <= data.length) {
    if (data[offset] !== 0xff) break;
    const marker = data[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = data.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > data.length) break;
    if (marker === 0xe1) {
      const start = offset + 4;
      const end = offset + 2 + length;
      if (end - start > 14 && data.toString("ascii", start, start + 6) === "Exif\0\0") {
        const tiff = start + 6;
        const little = data.toString("ascii", tiff, tiff + 2) === "II";
        const read16 = (at: number): number => (little ? data.readUInt16LE(at) : data.readUInt16BE(at));
        const read32 = (at: number): number => (little ? data.readUInt32LE(at) : data.readUInt32BE(at));
        if (read16(tiff + 2) !== 0x002a) break;
        const ifdOffset = tiff + read32(tiff + 4);
        if (ifdOffset + 2 > end) break;
        const entries = read16(ifdOffset);
        for (let index = 0; index < entries; index += 1) {
          const entry = ifdOffset + 2 + index * 12;
          if (entry + 12 > end) break;
          if (read16(entry) === 0x0112) {
            const orientation = read16(entry + 8);
            return orientation >= 1 && orientation <= 8 ? orientation : 1;
          }
        }
      }
    }
    offset += 2 + length;
  }
  return 1;
}

async function normalizeImage(mime: string, data: Buffer): Promise<{ data: Buffer; width?: number; height?: number }> {
  const lower = mime.toLowerCase();
  if (lower !== "image/jpeg" && lower !== "image/jpg") return { data };
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const image = await loadImage(data);
    const orientation = jpegExifOrientation(data);
    const width = image.width;
    const height = image.height;
    if (orientation === 1) return { data, width, height };
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, width, height);
    const encoded = Buffer.from(await canvas.encode("jpeg", 90));
    return { data: encoded, width, height };
  } catch {
    return { data };
  }
}

const PDF_MAX_RENDER_PAGES = 200;

async function pdfPageCount(data: Buffer): Promise<number | undefined> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(data), useWorkerFetch: false, stopAtErrors: true });
    try {
      const doc = await task.promise;
      return doc.numPages > 0 ? Math.min(doc.numPages, PDF_MAX_RENDER_PAGES) : undefined;
    } finally {
      await task.destroy();
    }
  } catch {
    return undefined;
  }
}

async function renderPdfPage(data: Buffer, page: number): Promise<Buffer | null> {
  if (!Number.isInteger(page) || page < 1 || page > PDF_MAX_RENDER_PAGES) return null;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useWorkerFetch: false, stopAtErrors: true });
  try {
    const doc = await task.promise;
    if (page > doc.numPages) return null;
    const pdfPage = await doc.getPage(page);
    const base = pdfPage.getViewport({ scale: 1 });
    const scale = Math.min(2, Math.max(1, 1400 / Math.max(1, base.width)));
    const viewport = pdfPage.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");
    await pdfPage.render({ canvasContext: context, viewport, canvas } as unknown as Parameters<typeof pdfPage.render>[0]).promise;
    return await canvas.encode("jpeg", 82);
  } finally {
    await task.destroy();
  }
}

function removeAttachmentFiles(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
    fs.rmSync(thumbnailPath(filePath), { force: true });
    const dir = path.dirname(filePath);
    const prefix = `${path.basename(filePath)}.page-`;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    /* ignore missing files */
  }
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

async function writeRequestToFile(body: ReadableStream<Uint8Array> | null, filePath: string, maxBytes: number): Promise<number> {
  if (!body) throw new AppError(400, "attachment_empty");
  const reader = body.getReader();
  const handle = await fs.promises.open(filePath, "wx", 0o600);
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) throw new AppError(413, "attachment_too_large");
      await handle.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    await handle.close().catch(() => undefined);
    fs.rmSync(filePath, { force: true });
    throw error;
  }
  await handle.close();
  if (total === 0) {
    fs.rmSync(filePath, { force: true });
    throw new AppError(400, "attachment_empty");
  }
  return total;
}

export function createAttachmentRoutes(
  store: SecretaryStore,
  config: SecretaryAppConfig,
  repositories: Repositories = createSqliteRepositories(store),
  options: { noteMedia?: NoteMediaService } = {},
): Hono {
  // R-42: attachments go through the repository interface.
  const { attachments } = repositories;
  const noteMedia = options.noteMedia;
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
      const normalized = kind === "image" ? await normalizeImage(mime, data) : { data };
      const storedData = kind === "image" ? stripImageMetadata(mime, normalized.data) : data;
      const widthRaw = Number(form.get("width"));
      const heightRaw = Number(form.get("height"));
      const width = normalized.width ?? (Number.isInteger(widthRaw) && widthRaw > 0 && widthRaw <= 100_000 ? widthRaw : undefined);
      const height = normalized.height ?? (Number.isInteger(heightRaw) && heightRaw > 0 && heightRaw <= 100_000 ? heightRaw : undefined);
      if (config.attachmentUserQuotaBytes > 0) {
        const used = store.sumAttachmentBytesForUser(user.tenantId, user.id);
        if (used + storedData.length > config.attachmentUserQuotaBytes) {
          throw new AppError(413, "attachment_quota_exceeded", { usedBytes: used, limitBytes: config.attachmentUserQuotaBytes });
        }
      }
      const id = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const ext = path.extname(name).slice(0, 16).replace(/[^a-zA-Z0-9.]/g, "");
      const thumbField = form.get("thumbnail");
      let thumbnailData: Buffer | null = null;
      if (kind === "image" && thumbField instanceof File && thumbField.type === "image/jpeg" && thumbField.size > 0 && thumbField.size <= MAX_THUMBNAIL_BYTES) {
        const candidate = Buffer.from(await thumbField.arrayBuffer());
        if (candidate.length >= 4 && candidate[0] === 0xff && candidate[1] === 0xd8 && candidate.length <= MAX_THUMBNAIL_BYTES) thumbnailData = candidate;
      }
      fs.mkdirSync(config.attachmentsDir, { recursive: true, mode: 0o700 });
      const filePath = path.join(config.attachmentsDir, `${id}${ext}`);
      // R-24: async write — large uploads must not block the event loop.
      await fs.promises.writeFile(filePath, storedData, { mode: 0o600 });
      if (thumbnailData) {
        try {
          await fs.promises.writeFile(thumbnailPath(filePath), thumbnailData, { mode: 0o600 });
        } catch {
          thumbnailData = null;
        }
      }
      const textContent = await extractText(mime, name, storedData);
      const pageCount = kind === "pdf" ? await pdfPageCount(storedData) : undefined;
      let record;
      try {
        record = attachments.create({
          id,
          tenantId: user.tenantId,
          userId: user.id,
          name,
          mime,
          kind,
          sizeBytes: storedData.length,
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
          ...(pageCount ? { pageCount } : {}),
          path: filePath,
          ...(textContent ? { textContent } : {}),
        });
      } catch (error) {
        removeAttachmentFiles(filePath);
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

  app.post("/notes", async (c) => {
    let tempPath: string | null = null;
    try {
      const user = appUser(c);
      if (user.role === "viewer") throw new AppError(403, "conversation_read_only");
      if (!noteMedia?.available) throw new AppError(503, "media_notes_unavailable");
      const noteTypeRaw = c.req.header("x-note-type") ?? "";
      if (noteTypeRaw !== "voice_note" && noteTypeRaw !== "video_note") throw new AppError(400, "invalid_note_type");
      const noteType = noteTypeRaw as NoteType;
      if (!noteMedia.canUpload(noteType)) throw new AppError(503, noteType === "video_note" ? "video_notes_unavailable" : "voice_notes_unavailable");
      const mime = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
      if (noteType === "voice_note" && !mime.startsWith("audio/")) throw new AppError(415, "unsupported_audio_mime");
      if (noteType === "video_note" && !mime.startsWith("video/")) throw new AppError(415, "unsupported_video_mime");
      const maxBytes = noteType === "video_note" ? config.videoNoteMaxBytes : config.voiceNoteMaxBytes;
      const contentLength = Number(c.req.header("content-length") ?? "");
      if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new AppError(413, "attachment_too_large");
      if (config.attachmentUserQuotaBytes > 0) {
        const used = store.sumAttachmentBytesForUser(user.tenantId, user.id);
        if (used + Math.max(0, Number.isFinite(contentLength) ? contentLength : 0) > config.attachmentUserQuotaBytes) {
          throw new AppError(413, "attachment_quota_exceeded");
        }
      }
      const id = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const fallbackName = noteType === "video_note" ? "circle.mp4" : "voice.m4a";
      const rawName = c.req.header("x-note-file-name") ?? "";
      const name = safeFileName(rawName || fallbackName);
      const ext = path.extname(name).slice(0, 16).replace(/[^a-zA-Z0-9.]/g, "") || (noteType === "video_note" ? ".mp4" : ".webm");
      await fs.promises.mkdir(config.mediaTempDir, { recursive: true, mode: 0o700 });
      tempPath = path.join(config.mediaTempDir, `${id}.source${ext}`);
      const sizeBytes = await writeRequestToFile(c.req.raw.body, tempPath, maxBytes);
      const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const record = attachments.create({
        id,
        tenantId: user.tenantId,
        userId: user.id,
        name,
        mime,
        kind: noteType === "video_note" ? "video" : "audio",
        sizeBytes,
        path: tempPath,
        noteType,
        processingStatus: "pending",
        transcriptStatus: "none",
        originalMime: mime,
        expiresAt,
      });
      tempPath = null;
      noteMedia.enqueue(record.id);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "media.note.upload",
        targetType: "attachment",
        targetId: record.id,
        meta: { noteType, mime, sizeBytes },
      });
      return c.json({ ok: true, attachment: publicAttachment(record) }, 201);
    } catch (error) {
      if (tempPath) fs.rmSync(tempPath, { force: true });
      return appErrorResponse(error);
    }
  });

  app.get("/:id/meta", async (c) => {
    try {
      const user = appUser(c);
      const record = assertRoomAttachmentRead(store, user, c.req.param("id"));
      return c.json({ ok: true, attachment: publicAttachment(record) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/transcribe", async (c) => {
    try {
      const user = appUser(c);
      if (!noteMedia) throw new AppError(503, "media_notes_unavailable");
      // Transcription mutates attachment state, so it stays restricted to room members.
      const record = assertRoomAttachmentRead(store, user, c.req.param("id"), { allowCrossRoom: false });
      if (!record.noteType) throw new AppError(400, "not_a_note");
      const result = await noteMedia.transcribeAttachment(record.id);
      if (result.status === "disabled") throw new AppError(503, "stt_not_configured");
      if (result.status === "failed") throw new AppError(502, "transcription_failed");
      return c.json({ ok: true, attachment: publicAttachment(result.record ?? record), transcript: result.transcript ?? "" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/pdf-info", async (c) => {
    try {
      const user = appUser(c);
      const record = assertRoomAttachmentRead(store, user, c.req.param("id"));
      if (record.kind !== "pdf") throw new AppError(400, "not_pdf");
      let pages = record.pageCount;
      if (!pages) {
        const data = await fs.promises.readFile(record.path).catch(() => null);
        if (!data) throw new AppError(404, "attachment_not_found");
        pages = await pdfPageCount(data);
      }
      return c.json({ ok: true, pages: pages ?? 1 });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/pages/:page", async (c) => {
    try {
      const user = appUser(c);
      const record = assertRoomAttachmentRead(store, user, c.req.param("id"));
      if (record.kind !== "pdf") throw new AppError(400, "not_pdf");
      const page = Number(c.req.param("page"));
      if (!Number.isInteger(page) || page < 1 || page > PDF_MAX_RENDER_PAGES) throw new AppError(400, "validation_error");
      const cachePath = `${record.path}.page-${page}.jpg`;
      let data = (await fs.promises.readFile(cachePath).catch(() => null)) as Buffer | null;
      if (!data) {
        const source = await fs.promises.readFile(record.path).catch(() => null);
        if (!source) throw new AppError(404, "attachment_not_found");
        data = (await renderPdfPage(source, page)) as Buffer | null;
        if (!data) throw new AppError(404, "pdf_page_not_found");
        await fs.promises.writeFile(cachePath, data, { mode: 0o600 }).catch(() => undefined);
      }
      return new Response(new Uint8Array(data), {
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(`${record.name}.page-${page}.jpg`)}`,
          "Cache-Control": "private, max-age=60",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", async (c) => {
    try {
      const user = appUser(c);
      const record = assertRoomAttachmentRead(store, user, c.req.param("id"));
      const inlineImage = SAFE_INLINE_IMAGE_MIMES[(record.mime || "").toLowerCase()] === true;
      const inlineMedia = inlineImage || Boolean(record.noteType);
      const wantsDownload = c.req.query("download") === "1";
      const wantsThumb = (inlineImage || record.noteType === "video_note") && !wantsDownload && c.req.query("variant") === "thumb";
      const thumbPath = thumbnailPath(record.path);
      const encoded = encodeURIComponent(record.name);
      if (wantsThumb) {
        const thumbData = await fs.promises.readFile(thumbPath).catch(() => null);
        if (thumbData) {
          return new Response(new Uint8Array(thumbData), {
            headers: {
              "Content-Type": "image/jpeg",
              "Content-Disposition": `inline; filename*=UTF-8''${encoded}`,
              "Cache-Control": "private, max-age=300",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy": "default-src 'none'; sandbox",
            },
          });
        }
        if (record.noteType) throw new AppError(404, "thumbnail_not_found");
      }
      const stat = await fs.promises.stat(record.path).catch(() => null);
      if (!stat || !stat.isFile()) throw new AppError(404, "attachment_not_found");
      const disposition = inlineMedia && !wantsDownload ? "inline" : "attachment";
      const baseHeaders: Record<string, string> = {
        "Content-Type": record.mime || "application/octet-stream",
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encoded}`,
        "Cache-Control": inlineMedia ? "private, max-age=300" : "private, max-age=300",
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      };
      const range = c.req.header("range");
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!match) {
          return new Response(null, { status: 416, headers: { ...baseHeaders, "Content-Range": `bytes */${stat.size}` } });
        }
        const start = match[1] ? Number(match[1]) : 0;
        const endRaw = match[2] ? Number(match[2]) : stat.size - 1;
        if (!Number.isInteger(start) || !Number.isInteger(endRaw) || start < 0 || start >= stat.size || endRaw < start) {
          return new Response(null, { status: 416, headers: { ...baseHeaders, "Content-Range": `bytes */${stat.size}` } });
        }
        const end = Math.min(endRaw, stat.size - 1);
        const stream = fs.createReadStream(record.path, { start, end });
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, {
          status: 206,
          headers: {
            ...baseHeaders,
            "Content-Range": `bytes ${start}-${end}/${stat.size}`,
            "Content-Length": String(end - start + 1),
          },
        });
      }
      const stream = fs.createReadStream(record.path);
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, {
        headers: {
          ...baseHeaders,
          "Content-Length": String(stat.size),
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
      removeAttachmentFiles(record.path);
      attachments.delete(record.id, user.tenantId, user.id);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "attachment.delete", targetType: "attachment", targetId: record.id });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
