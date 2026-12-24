import fs from "node:fs";
import path from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { CliToolError } from "./types.js";

export interface ArchiveLimits {
  maxFiles: number;
  maxUncompressedBytes: number;
  maxFileBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxFiles: 2000,
  maxUncompressedBytes: 500 * 1024 * 1024,
  maxFileBytes: 256 * 1024 * 1024,
};

export type ArchiveKind = "tar.gz" | "tar" | "zip" | "raw";

export function detectArchiveKind(buffer: Buffer, assetName = ""): ArchiveKind {
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)) return "zip";
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) return "tar.gz";
  const lower = assetName.toLowerCase();
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".tar")) return "tar";
  return "raw";
}

function unsafe(message: string, details?: Record<string, unknown>): never {
  throw new CliToolError("cli_archive_unsafe", message, details);
}

function safeRelativePath(rawName: string): { relative: string; isDirectory: boolean } {
  if (!rawName || rawName.includes("\0")) unsafe("archive entry has an empty or invalid name");
  const normalized = rawName.replace(/^\.\//, "");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.includes("\\")) unsafe(`archive entry has an absolute or unsafe path: ${rawName}`);
  const isDirectory = normalized.endsWith("/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) unsafe(`archive entry has no path: ${rawName}`);
  for (const part of parts) {
    if (part === "." || part === "..") unsafe(`archive entry escapes destination: ${rawName}`);
  }
  if (normalized.length > 1024) unsafe("archive entry path is too long");
  return { relative: parts.join("/"), isDirectory };
}

function writeEntry(root: string, relative: string, data: Buffer, mode: number, state: { files: number; bytes: number }, limits: ArchiveLimits, executable: boolean): void {
  state.files += 1;
  state.bytes += data.length;
  if (state.files > limits.maxFiles) unsafe("archive contains too many files");
  if (data.length > limits.maxFileBytes) unsafe("archive entry is too large");
  if (state.bytes > limits.maxUncompressedBytes) unsafe("archive expands beyond the allowed size");
  const target = path.resolve(root, relative);
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) unsafe(`archive entry escapes destination: ${relative}`);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) unsafe("archive would overwrite a symlink");
  fs.writeFileSync(target, data, { mode: 0o600 });
  try {
    fs.chmodSync(target, executable ? 0o700 : 0o600);
  } catch {
    /* best effort */
  }
  void mode;
}

function parseOctal(buffer: Buffer, start: number, length: number): number {
  const raw = buffer.subarray(start, start + length).toString("ascii").replace(/\0.*$/, "").trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) unsafe(`invalid octal field in tar header: ${raw}`);
  const value = Number.parseInt(raw, 8);
  if (!Number.isFinite(value) || value < 0) unsafe("invalid numeric value in tar header");
  return value;
}

function verifyTarChecksum(buffer: Buffer, offset: number): void {
  const expected = parseOctal(buffer, offset + 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    const byte = i >= 148 && i < 156 ? 0x20 : buffer[offset + i]!;
    sum += byte;
  }
  if (sum !== expected) unsafe("tar header checksum mismatch");
}

function extractTar(data: Buffer, root: string, limits: ArchiveLimits, state: { files: number; bytes: number }): void {
  let offset = 0;
  let nextLongName: string | null = null;
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    verifyTarChecksum(data, offset);
    const nameRaw = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    let name = prefix ? `${prefix}/${nameRaw}` : nameRaw;
    if (nextLongName) {
      name = nextLongName;
      nextLongName = null;
    }
    const mode = parseOctal(data, offset + 100, 8);
    const size = parseOctal(data, offset + 124, 12);
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (size > limits.maxFileBytes) unsafe("tar entry is too large");
    if (dataEnd > data.length) unsafe("truncated tar archive");
    if (typeFlag === "L") {
      nextLongName = data.subarray(dataStart, dataEnd).toString("utf8").replace(/\0+$/, "");
    } else if (typeFlag === "x" || typeFlag === "g") {
      // POSIX extended/global header: skip metadata block; the following entry is still validated.
    } else if (typeFlag === "1" || typeFlag === "2") {
      unsafe("tar symlinks and hardlinks are not allowed");
    } else if (typeFlag === "3" || typeFlag === "4" || typeFlag === "6") {
      unsafe("tar device/fifo entries are not allowed");
    } else if (typeFlag === "5") {
      const { relative, isDirectory } = safeRelativePath(name);
      if (!isDirectory) {
        const target = path.resolve(root, relative);
        const rel = path.relative(root, target);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) unsafe("tar directory escapes destination");
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
      }
    } else if (typeFlag === "0" || typeFlag === "\0") {
      const { relative, isDirectory } = safeRelativePath(name);
      if (!isDirectory) {
        const payload = data.subarray(dataStart, dataEnd);
        const executable = (mode & 0o111) !== 0;
        writeEntry(root, relative, payload, mode, state, limits, executable);
      }
    } else {
      unsafe(`unsupported tar entry type: ${typeFlag}`);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
}

function extractZip(data: Buffer, root: string, limits: ArchiveLimits, state: { files: number; bytes: number }): void {
  const minEocd = 22;
  if (data.length < minEocd) unsafe("zip archive is too small");
  let eocd = -1;
  for (let i = data.length - minEocd; i >= Math.max(0, data.length - 65_557); i -= 1) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) unsafe("zip end-of-central-directory not found");
  const entryCount = data.readUInt16LE(eocd + 10);
  const centralOffset = data.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || centralOffset === 0xffffffff) unsafe("zip64 archives are not supported");
  if (entryCount > limits.maxFiles) unsafe("zip archive contains too many entries");
  let offset = centralOffset;
  let extracted = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > data.length) unsafe("truncated zip central directory");
    if (data.readUInt32LE(offset) !== 0x02014b50) unsafe("invalid zip central directory signature");
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const compSize = data.readUInt32LE(offset + 20);
    const uncompSize = data.readUInt32LE(offset + 24);
    const nameLen = data.readUInt16LE(offset + 28);
    const extraLen = data.readUInt16LE(offset + 30);
    const commentLen = data.readUInt16LE(offset + 32);
    const localOffset = data.readUInt32LE(offset + 42);
    if ((flags & 0x1) !== 0) unsafe("encrypted zip entries are not supported");
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) unsafe("zip64 entries are not supported");
    const name = data.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;
    if (uncompSize > limits.maxFileBytes) unsafe("zip entry is too large");
    if (state.bytes + uncompSize > limits.maxUncompressedBytes) unsafe("zip archive expands beyond the allowed size");
    const { relative, isDirectory } = safeRelativePath(name);
    if (isDirectory) continue;
    if (localOffset + 30 > data.length || data.readUInt32LE(localOffset) !== 0x04034b50) unsafe("invalid zip local header");
    const localNameLen = data.readUInt16LE(localOffset + 26);
    const localExtraLen = data.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > data.length) unsafe("truncated zip entry");
    const compressed = data.subarray(dataStart, dataEnd);
    let payload: Buffer;
    if (method === 0) {
      payload = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        payload = inflateRawSync(compressed, { maxOutputLength: Math.min(limits.maxFileBytes, limits.maxUncompressedBytes - state.bytes) });
      } catch {
        unsafe("zip entry failed to decompress or exceeds limits");
      }
    } else {
      unsafe(`unsupported zip compression method: ${method}`);
    }
    if (payload.length !== uncompSize) unsafe("zip entry size mismatch");
    const unixMode = (data.readUInt32LE(offset - 46 - nameLen - extraLen - commentLen + 38) >>> 16) & 0o777;
    writeEntry(root, relative, payload, unixMode, state, limits, (unixMode & 0o111) !== 0);
    extracted += 1;
  }
  if (extracted === 0) unsafe("zip archive contains no files");
}

export function extractArchive(input: {
  buffer: Buffer;
  assetName?: string;
  destDir: string;
  limits?: Partial<ArchiveLimits>;
}): { kind: ArchiveKind; files: number; bytes: number; extractedDir: string } {
  const limits: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...(input.limits ?? {}) };
  const kind = detectArchiveKind(input.buffer, input.assetName ?? "");
  fs.mkdirSync(input.destDir, { recursive: true, mode: 0o700 });
  if (kind === "raw") {
    const name = path.basename(input.assetName || "binary").replace(/[^A-Za-z0-9._-]/g, "_") || "binary";
    const state = { files: 0, bytes: 0 };
    writeEntry(input.destDir, name, input.buffer, 0o755, state, limits, true);
    return { kind, files: state.files, bytes: state.bytes, extractedDir: input.destDir };
  }
  const state = { files: 0, bytes: 0 };
  if (kind === "zip") {
    extractZip(input.buffer, input.destDir, limits, state);
  } else {
    let tarData = input.buffer;
    if (kind === "tar.gz") {
      try {
        tarData = gunzipSync(input.buffer, { maxOutputLength: limits.maxUncompressedBytes });
      } catch {
        unsafe("gzip archive failed to decompress or exceeds limits");
      }
    }
    extractTar(tarData, input.destDir, limits, state);
  }
  if (state.files === 0) unsafe("archive contains no files");
  return { kind, files: state.files, bytes: state.bytes, extractedDir: input.destDir };
}

export function listExtractedFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}
