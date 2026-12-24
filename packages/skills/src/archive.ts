import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";

export class SkillArchiveError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SkillArchiveError";
    this.code = code;
  }
}

export interface ExtractedFile {
  path: string;
  data: Buffer;
  sha256: string;
}

export interface ExtractLimits {
  maxBytes?: number;
  maxFiles?: number;
}

function readString(buf: Buffer, offset: number, length: number): string {
  const raw = buf.subarray(offset, offset + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
}

function readOctal(buf: Buffer, offset: number, length: number): number {
  const raw = buf.subarray(offset, offset + length);
  if (raw.length > 0 && (raw[0]! & 0x80) !== 0) {
    // GNU base-256 encoding.
    let value = 0;
    for (const byte of raw.subarray(1)) value = value * 256 + byte;
    return value;
  }
  const text = raw.toString("ascii").replace(/\0.*$/, "").trim();
  if (!text) return 0;
  const parsed = Number.parseInt(text, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) break;
    const record = data.subarray(space + 1, offset + length).toString("utf8").replace(/\n$/, "");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return out;
}

export function normalizeArchivePath(input: string): string {
  const replaced = input.replace(/\\/g, "/");
  if (!replaced || replaced.startsWith("/") || /^[A-Za-z]:/.test(replaced)) {
    throw new SkillArchiveError("skill_archive_unsafe", `absolute archive path: ${input}`);
  }
  const parts = replaced.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) {
    throw new SkillArchiveError("skill_archive_unsafe", `unsafe archive path: ${input}`);
  }
  return parts.join("/");
}

/** Extract a gzipped tar without ever touching the filesystem. Rejects links and unsafe paths. */
export function extractTarGzSafe(input: Buffer, limits: ExtractLimits = {}): ExtractedFile[] {
  const maxBytes = limits.maxBytes ?? 20 * 1024 * 1024;
  const maxFiles = limits.maxFiles ?? 500;
  let tar: Buffer;
  try {
    tar = gunzipSync(input, { maxOutputLength: maxBytes + 1024 * 1024 });
  } catch (error) {
    throw new SkillArchiveError("skill_archive_unsafe", `gzip failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (tar.length > maxBytes + 1024 * 1024) {
    throw new SkillArchiveError("skill_tarball_too_large", "archive exceeds uncompressed limit");
  }

  const files: ExtractedFile[] = [];
  let totalBytes = 0;
  let offset = 0;
  let nextPath: string | undefined;
  let nextSize: number | undefined;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const nameRaw = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const type = String.fromCharCode(header[156] ?? 0);
    const headerSize = readOctal(header, 124, 12);
    const size = nextSize ?? headerSize;
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new SkillArchiveError("skill_archive_unsafe", "truncated tar entry");
    const data = tar.subarray(dataStart, dataEnd);
    const blockEnd = dataStart + Math.ceil(size / 512) * 512;
    offset = blockEnd;

    if (type === "x" || type === "g") {
      const pax = parsePax(data);
      if (pax.path) nextPath = pax.path;
      if (pax.size) nextSize = Number.parseInt(pax.size, 10);
      continue;
    }
    if (type === "L") {
      nextPath = data.toString("utf8").replace(/\0.*$/, "");
      continue;
    }
    if (type === "K") {
      // PAX linkpath header — the entry itself will be rejected if it is a link.
      continue;
    }

    const fullName = nextPath ?? (prefix ? `${prefix}/${nameRaw}` : nameRaw);
    nextPath = undefined;
    nextSize = undefined;

    if (type === "5") continue; // directory
    if (type === "0" || type === "\0") {
      const path = normalizeArchivePath(fullName);
      totalBytes += data.length;
      if (totalBytes > maxBytes) throw new SkillArchiveError("skill_tarball_too_large", "archive exceeds size limit");
      if (files.length >= maxFiles) throw new SkillArchiveError("skill_archive_unsafe", "archive has too many files");
      files.push({
        path,
        data: Buffer.from(data),
        sha256: createHash("sha256").update(data).digest("hex"),
      });
      continue;
    }
    throw new SkillArchiveError("skill_archive_unsafe", `unsupported tar entry type ${JSON.stringify(type)} at ${fullName}`);
  }

  if (files.length === 0) throw new SkillArchiveError("skill_archive_unsafe", "archive contains no files");
  return files;
}
