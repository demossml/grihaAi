import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { extractTarGzSafe, normalizeArchivePath, SkillArchiveError } from "./archive.js";
import { parseFrontmatter, parseStringList } from "./parse.js";
import { getImportedSkillsRoot } from "./paths.js";
import { hasDangerousCapabilities, normalizeSkillCapabilities } from "./trust.js";
import { parseToolManifest, validateApiSkillManifest } from "./api-skills.js";
import type { SkillTrustTier } from "./types.js";

export class SkillImportError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message?: string, status?: number) {
    super(message ?? code);
    this.name = "SkillImportError";
    this.code = code;
    this.status = status;
  }
}

export interface SkillImportPlanFile {
  path: string;
  sha256: string;
  contentBase64: string;
}

export interface SkillImportPlan {
  planId: string;
  source: "github";
  repo: string;
  ref?: string;
  commit: string;
  path: string;
  name: string;
  version?: string;
  description: string;
  license?: string;
  compatibility?: string;
  manifestHash: string;
  planHash: string;
  trustTier: SkillTrustTier;
  files: SkillImportPlanFile[];
  scripts: string[];
  requiredCapabilities: string[];
  allowedTools: string[];
  warnings: string[];
  expiresAt: string;
}

export interface PreviewGitHubSkillInput {
  source?: "github";
  repo: string;
  path: string;
  ref?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  maxTarballBytes?: number;
  maxUncompressedBytes?: number;
  maxFiles?: number;
}

const NAME_RE = /^[a-z0-9](?:[a-z0-9]|-(?!-))*[a-z0-9]$|^[a-z0-9]$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function parseGitHubRepo(repo: string): { owner: string; name: string; slug: string } {
  const trimmed = repo.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  if (!REPO_RE.test(trimmed)) throw new SkillImportError("skill_repo_invalid", `invalid repo: ${repo}`, 400);
  const [owner, name] = trimmed.split("/") as [string, string];
  return { owner, name, slug: `${owner.toLowerCase()}__${name.toLowerCase()}` };
}

export function normalizeSkillRelativePath(input: string): string {
  const trimmed = input.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!trimmed) throw new SkillImportError("skill_path_invalid", "path is required", 400);
  try {
    return normalizeArchivePath(trimmed);
  } catch (error) {
    if (error instanceof SkillArchiveError) throw new SkillImportError("skill_path_invalid", "path must stay inside the repository", 400);
    throw error;
  }
}

function parseSkillMarkdown(raw: string): {
  name: string;
  description: string;
  version?: string;
  license?: string;
  compatibility?: string;
  requiredCapabilities: string[];
  allowedTools: string[];
  warnings: string[];
} {
  const fm = parseFrontmatter(raw);
  if (typeof fm.name !== "string" || !fm.name.trim()) throw new SkillImportError("skill_parse_failed", "SKILL.md is missing name", 400);
  if (typeof fm.description !== "string" || !fm.description.trim()) throw new SkillImportError("skill_parse_failed", "SKILL.md is missing description", 400);
  const name = fm.name.trim();
  const description = fm.description.trim();
  if (!NAME_RE.test(name) || name.length > 64) throw new SkillImportError("skill_parse_failed", "invalid skill name", 400);
  if (description.length > 1024) throw new SkillImportError("skill_parse_failed", "description is too long", 400);
  const compatibility = typeof fm.compatibility === "string" ? fm.compatibility.trim() : undefined;
  if (compatibility && compatibility.length > 500) throw new SkillImportError("skill_parse_failed", "compatibility is too long", 400);
  const requiredRaw = parseStringList(fm.requiredCapabilities ?? fm.required_capabilities);
  const normalized = normalizeSkillCapabilities(requiredRaw);
  const warnings: string[] = [];
  if (normalized.unknown.length) warnings.push(`unknown required capabilities: ${normalized.unknown.join(", ")}`);
  for (const alias of normalized.aliases) warnings.push(`capability alias ${alias.from} -> ${alias.to}`);
  const dangerous = hasDangerousCapabilities(normalized.capabilities);
  if (dangerous.length) warnings.push(`dangerous capabilities requested: ${dangerous.join(", ")}`);
  return {
    name,
    description,
    ...(typeof fm.version === "string" && fm.version.trim() ? { version: fm.version.trim() } : {}),
    ...(typeof fm.license === "string" && fm.license.trim() ? { license: fm.license.trim() } : {}),
    ...(compatibility ? { compatibility } : {}),
    requiredCapabilities: normalized.capabilities,
    allowedTools: parseStringList(fm.allowedTools ?? fm["allowed-tools"]) ?? [],
    warnings,
  };
}

function findSkillRoot(files: ReturnType<typeof extractTarGzSafe>, requestedPath: string): { base: string; entries: ReturnType<typeof extractTarGzSafe> } {
  const suffix = `/${requestedPath}/SKILL.md`;
  const matches = files.filter((file) => file.path === `${requestedPath}/SKILL.md` || file.path.endsWith(suffix));
  if (matches.length === 0) throw new SkillImportError("skill_md_missing", `SKILL.md not found at ${requestedPath}`, 400);
  if (matches.length > 1) throw new SkillImportError("skill_parse_failed", "multiple SKILL.md files matched the requested path", 400);
  const match = matches[0]!;
  const base = match.path.slice(0, -"/SKILL.md".length);
  const entries = files
    .filter((file) => file.path.startsWith(`${base}/`))
    .map((file) => ({ ...file, path: file.path.slice(base.length + 1) }));
  return { base, entries };
}

export async function previewGitHubSkill(input: PreviewGitHubSkillInput): Promise<SkillImportPlan> {
  const { owner, name: repoName, slug } = parseGitHubRepo(input.repo);
  const requestedPath = normalizeSkillRelativePath(input.path);
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? (() => new Date());
  const maxTarballBytes = input.maxTarballBytes ?? 10 * 1024 * 1024;
  const maxUncompressedBytes = input.maxUncompressedBytes ?? 20 * 1024 * 1024;
  const maxFiles = input.maxFiles ?? 500;
  const headers = { "User-Agent": "griha-skills", Accept: "application/vnd.github+json" };

  let commit: string;
  try {
    const commitUrl = `https://api.github.com/repos/${owner}/${repoName}/commits/${encodeURIComponent(input.ref || "HEAD")}`;
    const res = await fetchImpl(commitUrl, { headers });
    if (!res.ok) throw new SkillImportError(res.status === 404 ? "skill_ref_not_found" : "skill_source_unreachable", `GitHub commit lookup failed: ${res.status}`, 400);
    const body = (await res.json()) as { sha?: unknown };
    if (typeof body.sha !== "string" || !/^[0-9a-f]{7,64}$/i.test(body.sha)) throw new SkillImportError("skill_ref_not_found", "commit sha missing", 400);
    commit = body.sha;
  } catch (error) {
    if (error instanceof SkillImportError) throw error;
    throw new SkillImportError("skill_source_unreachable", error instanceof Error ? error.message : "GitHub request failed", 502);
  }

  let tarball: Buffer;
  try {
    const res = await fetchImpl(`https://codeload.github.com/${owner}/${repoName}/tar.gz/${commit}`, { headers: { "User-Agent": "griha-skills" } });
    if (!res.ok) throw new SkillImportError("skill_source_unreachable", `GitHub tarball failed: ${res.status}`, 502);
    const length = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(length) && length > maxTarballBytes) throw new SkillImportError("skill_tarball_too_large", "tarball exceeds limit", 400);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxTarballBytes) throw new SkillImportError("skill_tarball_too_large", "tarball exceeds limit", 400);
    tarball = buffer;
  } catch (error) {
    if (error instanceof SkillImportError) throw error;
    throw new SkillImportError("skill_source_unreachable", error instanceof Error ? error.message : "GitHub tarball failed", 502);
  }

  let files: ReturnType<typeof extractTarGzSafe>;
  try {
    files = extractTarGzSafe(tarball, { maxBytes: maxUncompressedBytes, maxFiles });
  } catch (error) {
    if (error instanceof SkillArchiveError) throw new SkillImportError(error.code, error.message, 400);
    throw error;
  }

  const { entries } = findSkillRoot(files, requestedPath);
  const skillMd = entries.find((entry) => entry.path === "SKILL.md");
  if (!skillMd) throw new SkillImportError("skill_md_missing", "SKILL.md missing", 400);
  const meta = parseSkillMarkdown(skillMd.data.toString("utf8"));
  const toolEntry = entries.find((entry) => entry.path === "tool.yaml");
  if (toolEntry) {
    try {
      const manifest = parseToolManifest(toolEntry.data.toString("utf8"));
      if (manifest.name !== meta.name) throw new Error("tool.yaml name must match SKILL.md name");
      validateApiSkillManifest(manifest);
    } catch (error) {
      throw new SkillImportError("skill_manifest_invalid", error instanceof Error ? error.message : "invalid tool.yaml", 400);
    }
  }
  const scripts = entries.filter((entry) => entry.path.startsWith("scripts/")).map((entry) => entry.path).sort();
  const planFiles: SkillImportPlanFile[] = entries
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((entry) => ({ path: entry.path, sha256: entry.sha256, contentBase64: entry.data.toString("base64") }));
  const manifest = {
    repo: `${owner}/${repoName}`,
    commit,
    path: requestedPath,
    name: meta.name,
    ...(meta.version ? { version: meta.version } : {}),
    description: meta.description,
    ...(meta.license ? { license: meta.license } : {}),
    ...(meta.compatibility ? { compatibility: meta.compatibility } : {}),
    requiredCapabilities: meta.requiredCapabilities,
    allowedTools: meta.allowedTools,
    files: planFiles.map((file) => ({ path: file.path, sha256: file.sha256 })),
  };
  const manifestHash = sha256(JSON.stringify(manifest));
  const planHash = sha256(JSON.stringify({ repo: `${owner}/${repoName}`, commit, path: requestedPath, name: meta.name, manifestHash }));
  return {
    planId: randomUUID(),
    source: "github",
    repo: `${owner}/${repoName}`,
    ...(input.ref ? { ref: input.ref } : {}),
    commit,
    path: requestedPath,
    name: meta.name,
    ...(meta.version ? { version: meta.version } : {}),
    description: meta.description,
    ...(meta.license ? { license: meta.license } : {}),
    ...(meta.compatibility ? { compatibility: meta.compatibility } : {}),
    manifestHash,
    planHash,
    trustTier: "unreviewed",
    files: planFiles,
    scripts,
    requiredCapabilities: meta.requiredCapabilities,
    allowedTools: meta.allowedTools,
    warnings: meta.warnings,
    expiresAt: new Date(now().getTime() + 60 * 60_000).toISOString(),
  };
}

export interface ApplySkillPlanOptions {
  root?: string;
  allowScripts?: boolean;
  plan: SkillImportPlan;
  importedBy?: string;
  now?: () => Date;
}

export function applySkillImportPlan(options: ApplySkillPlanOptions): { targetPath: string } {
  const { plan } = options;
  const root = options.root ?? getImportedSkillsRoot();
  const { slug } = parseGitHubRepo(plan.repo);
  const repoRoot = path.join(root, slug);
  const target = path.join(repoRoot, plan.name);
  if (fs.existsSync(target)) throw new SkillImportError("skill_already_installed", "skill is already installed", 409);
  fs.mkdirSync(repoRoot, { recursive: true, mode: 0o700 });
  const staging = path.join(repoRoot, `.staging-${plan.planId}`);
  try {
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    for (const file of plan.files) {
      const rel = normalizeArchivePath(file.path);
      if (rel.startsWith("scripts/") && options.allowScripts !== true) continue;
      if (rel === "tool.yaml") {
        try {
          validateApiSkillManifest(parseToolManifest(Buffer.from(file.contentBase64, "base64").toString("utf8")));
        } catch (error) {
          throw new SkillImportError("skill_manifest_invalid", error instanceof Error ? error.message : "invalid tool.yaml", 400);
        }
      }
      const dest = path.join(staging, rel);
      if (!path.resolve(dest).startsWith(`${path.resolve(staging)}${path.sep}`)) {
        throw new SkillImportError("skill_archive_unsafe", "file escapes staging directory", 400);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      fs.writeFileSync(dest, Buffer.from(file.contentBase64, "base64"), { mode: 0o600 });
    }
    const source = {
      source: "github",
      repo: plan.repo,
      ...(plan.ref ? { ref: plan.ref } : {}),
      commit: plan.commit,
      path: plan.path,
      sha256: plan.manifestHash,
      manifestHash: plan.manifestHash,
      trustTier: plan.trustTier,
      importedAt: (options.now ?? (() => new Date()))().toISOString(),
      ...(options.importedBy ? { importedBy: options.importedBy } : {}),
    };
    fs.writeFileSync(path.join(staging, ".source.json"), JSON.stringify(source, null, 2), { mode: 0o600 });
    fs.renameSync(staging, target);
    return { targetPath: target };
  } catch (error) {
    try {
      fs.rmSync(staging, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    throw error;
  }
}

/** Remove an imported skill directory (never touches bundled skills). */
export function removeImportedSkillDir(name: string, root = getImportedSkillsRoot()): boolean {
  const safeName = name.trim();
  if (!safeName || safeName.includes("/") || safeName.includes("\\") || safeName === "." || safeName === "..") {
    throw new SkillImportError("skill_parse_failed", "invalid skill name", 400);
  }
  if (!fs.existsSync(root)) return false;
  let removed = false;
  for (const owner of fs.readdirSync(root, { withFileTypes: true })) {
    if (!owner.isDirectory()) continue;
    const candidate = path.join(root, owner.name, safeName);
    if (!fs.existsSync(candidate)) continue;
    fs.rmSync(candidate, { recursive: true, force: true });
    removed = true;
  }
  return removed;
}
