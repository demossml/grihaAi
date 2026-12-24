import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { extractTarGzSafe } from "./archive.js";
import { applySkillImportPlan, previewGitHubSkill } from "./importer.js";

function tarHeader(name: string, size: number, type = "0", linkname = ""): Buffer {
  const header = Buffer.alloc(512);
  header.write(name.slice(0, 100), 0, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write(type, 156, "ascii");
  if (linkname) header.write(linkname.slice(0, 100), 157, "utf8");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

function makeTar(entries: Array<{ path: string; content?: string | Buffer; type?: string; linkname?: string }>): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const data = entry.content === undefined ? Buffer.alloc(0) : Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content);
    chunks.push(tarHeader(entry.path, data.length, entry.type ?? "0", entry.linkname ?? ""));
    if (data.length > 0) {
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function tarGz(entries: Array<{ path: string; content?: string | Buffer; type?: string; linkname?: string }>): Buffer {
  return gzipSync(makeTar(entries));
}

describe("safe tar extraction and GitHub skill import", () => {
  it("extracts regular files and rejects traversal and links", () => {
    const ok = extractTarGzSafe(tarGz([{ path: "./skills/demo/SKILL.md", content: "---\nname: demo\ndescription: Demo\n---\n" }]));
    assert.equal(ok.length, 1);
    assert.equal(ok[0]!.path, "skills/demo/SKILL.md");
    assert.throws(() => extractTarGzSafe(tarGz([{ path: "../evil.txt", content: "x" }])), /unsafe/);
    assert.throws(() => extractTarGzSafe(tarGz([{ path: "skills/demo/link", type: "2", linkname: "/etc/passwd" }])), /unsupported tar entry/);
  });

  it("previews and applies a pinned GitHub skill with scripts gated", async () => {
    const sha = "a".repeat(40);
    const tarball = tarGz([
      { path: `repo-${sha}/skills/demo/SKILL.md`, content: "---\nname: demo\ndescription: Demo skill\nrequired_capabilities: [tools:read]\nallowed-tools: [task_create, task_list]\n---\n# Demo\n" },
      { path: `repo-${sha}/skills/demo/references/ref.md`, content: "ref" },
      { path: `repo-${sha}/skills/demo/scripts/run.sh`, content: "#!/bin/sh\necho hi\n" },
    ]);
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/commits/")) return new Response(JSON.stringify({ sha }), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("codeload.github.com")) return new Response(new Uint8Array(tarball), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const plan = await previewGitHubSkill({ repo: "owner/repo", path: "skills/demo", ref: "main", fetchImpl, now: () => new Date("2026-01-01T00:00:00Z") });
    assert.equal(plan.name, "demo");
    assert.equal(plan.commit, sha);
    assert.equal(plan.trustTier, "unreviewed");
    assert.deepEqual(plan.requiredCapabilities, ["tools:read"]);
    assert.deepEqual(plan.allowedTools, ["task_create", "task_list"]);
    assert.deepEqual(plan.scripts, ["scripts/run.sh"]);
    assert.equal(plan.manifestHash, createHash("sha256").update(JSON.stringify({
      repo: "owner/repo",
      commit: sha,
      path: "skills/demo",
      name: "demo",
      description: "Demo skill",
      requiredCapabilities: ["tools:read"],
      allowedTools: ["task_create", "task_list"],
      files: plan.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    })).digest("hex"));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-import-"));
    try {
      const noScripts = applySkillImportPlan({ plan, root: dir, allowScripts: false });
      assert.equal(fs.existsSync(path.join(noScripts.targetPath, "scripts")), false);
      assert.equal(fs.existsSync(path.join(noScripts.targetPath, "references/ref.md")), true);
      const source = JSON.parse(fs.readFileSync(path.join(noScripts.targetPath, ".source.json"), "utf8")) as { commit: string; trustTier: string };
      assert.equal(source.commit, sha);
      assert.equal(source.trustTier, "unreviewed");
      assert.throws(() => applySkillImportPlan({ plan, root: dir }), /already installed/);
      const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "skills-import-scripts-"));
      try {
        const withScripts = applySkillImportPlan({ plan, root: dir2, allowScripts: true });
        assert.equal(fs.existsSync(path.join(withScripts.targetPath, "scripts/run.sh")), true);
      } finally {
        fs.rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
