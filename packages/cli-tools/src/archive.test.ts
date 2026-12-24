import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { CliToolError } from "./types.js";
import { extractArchive, listExtractedFiles } from "./archive.js";

function tarEntry(name: string, content: Buffer, options: { mode?: number; type?: string } = {}): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write((options.mode ?? 0o644).toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write(options.type ?? "0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const padding = Buffer.alloc(Math.ceil(content.length / 512) * 512 - content.length);
  return Buffer.concat([header, content, padding]);
}

function makeTarGz(entries: Array<{ name: string; content: Buffer; mode?: number; type?: string }>): Buffer {
  const tar = Buffer.concat([...entries.map((entry) => tarEntry(entry.name, entry.content, { mode: entry.mode, type: entry.type })), Buffer.alloc(1024)]);
  return gzipSync(tar);
}

function makeZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.content, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(Buffer.concat(localParts).length, 16);
  return Buffer.concat([...localParts, central, eocd]);
}

describe("CLI archive extraction", () => {
  it("extracts tar.gz files and preserves executability hints", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-archive-"));
    const dest = path.join(root, "out");
    try {
      const archive = makeTarGz([{ name: "bin/fixture", content: Buffer.from("#!/bin/sh\necho ok\n"), mode: 0o755 }]);
      const result = extractArchive({ buffer: archive, assetName: "fixture-linux-x64.tar.gz", destDir: dest });
      assert.equal(result.kind, "tar.gz");
      assert.deepEqual(listExtractedFiles(dest), ["bin/fixture"]);
      assert.ok(fs.existsSync(path.join(dest, "bin", "fixture")));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects tar traversal and symlinks", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-archive-"));
    try {
      const traversal = makeTarGz([{ name: "../escape.txt", content: Buffer.from("x") }]);
      assert.throws(
        () => extractArchive({ buffer: traversal, assetName: "x.tar.gz", destDir: path.join(root, "a") }),
        (error: unknown) => error instanceof CliToolError && error.code === "cli_archive_unsafe",
      );
      const symlink = makeTarGz([{ name: "link", content: Buffer.alloc(0), type: "2" }]);
      assert.throws(
        () => extractArchive({ buffer: symlink, assetName: "x.tar.gz", destDir: path.join(root, "b") }),
        (error: unknown) => error instanceof CliToolError && error.code === "cli_archive_unsafe",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("extracts zip files and rejects zip traversal", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-archive-"));
    try {
      const dest = path.join(root, "out");
      const archive = makeZip([{ name: "fixture.exe", content: "hello" }]);
      const result = extractArchive({ buffer: archive, assetName: "fixture.zip", destDir: dest });
      assert.equal(result.kind, "zip");
      assert.deepEqual(listExtractedFiles(dest), ["fixture.exe"]);
      const bad = makeZip([{ name: "../escape.txt", content: "x" }]);
      assert.throws(
        () => extractArchive({ buffer: bad, assetName: "bad.zip", destDir: path.join(root, "bad") }),
        (error: unknown) => error instanceof CliToolError && error.code === "cli_archive_unsafe",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces archive size limits", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-archive-"));
    try {
      const archive = makeTarGz([{ name: "big.bin", content: Buffer.alloc(4096, 1) }]);
      assert.throws(
        () => extractArchive({ buffer: archive, assetName: "x.tar.gz", destDir: path.join(root, "out"), limits: { maxFileBytes: 1024 } }),
        (error: unknown) => error instanceof CliToolError && error.code === "cli_archive_unsafe",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
