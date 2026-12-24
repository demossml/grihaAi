import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { CliToolError, type CliInstallPlan } from "./types.js";
import { extractArchive, listExtractedFiles } from "./archive.js";
import { downloadBuffer } from "./source.js";
import { probeCliBinary, type CliProbeResult } from "./executor.js";
import { sha256Hex } from "./hash.js";

const DEFAULT_MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

export function verifyPlanChecksum(buffer: Buffer, plan: Pick<CliInstallPlan, "checksumType" | "checksum" | "assetName">): void {
  if (plan.checksumType === "none") {
    throw new CliToolError("cli_checksum_missing", "no checksum is available for this release asset; set allowUnverified to proceed");
  }
  if (!plan.checksum) throw new CliToolError("cli_checksum_missing", "checksum value is missing");
  if (plan.checksumType === "sha256") {
    const actual = sha256Hex(buffer);
    if (actual !== plan.checksum.toLowerCase()) {
      throw new CliToolError("cli_checksum_mismatch", `checksum mismatch for ${plan.assetName}`, { expected: plan.checksum, actual });
    }
    return;
  }
  if (plan.checksumType === "sri") {
    const first = plan.checksum.trim().split(/\s+/)[0] ?? "";
    const match = /^(sha512|sha256|sha1)-([A-Za-z0-9+/=]+)$/.exec(first);
    if (!match) throw new CliToolError("cli_checksum_missing", "unsupported SRI integrity value");
    const actual = createHash(match[1]!).update(buffer).digest("base64");
    if (actual !== match[2]) {
      throw new CliToolError("cli_checksum_mismatch", `integrity mismatch for ${plan.assetName}`, { expected: first, actual: `${match[1]}-${actual}` });
    }
    return;
  }
  throw new CliToolError("cli_checksum_missing", "unsupported checksum type");
}

function isExecutableFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const header = Buffer.alloc(4);
      const read = fs.readSync(fd, header, 0, 4, 0);
      if (read >= 2 && header[0] === 0x23 && header[1] === 0x21) return true; // shebang
      if (read >= 4 && header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46) return true; // ELF
      if (read >= 4) {
        const magic = header.readUInt32BE(0);
        if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)) return true; // Mach-O
      }
      if (read >= 2 && header[0] === 0x4d && header[1] === 0x5a) return true; // PE/COFF
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
  return false;
}

function scoreCandidate(relative: string, root: string, hints: readonly string[], slug: string): number {
  const lower = relative.toLowerCase();
  const base = path.basename(lower);
  if (["package.json", "readme", "readme.md", "license", "license.txt", "changelog", "changelog.md"].includes(base)) return -1;
  if (/\.(md|txt|json|yml|yaml|toml|cfg|ini|conf|1|man)$/i.test(base)) return -1;
  let score = 1;
  if (hints.some((hint) => lower.includes(hint.toLowerCase()))) score += 12;
  if (base === slug.toLowerCase() || base === `${slug.toLowerCase()}.exe`) score += 10;
  if (base.startsWith(slug.toLowerCase())) score += 4;
  if (lower.startsWith("bin/") || lower.includes("/bin/")) score += 5;
  if (!path.extname(base)) score += 3;
  if (isExecutableFile(path.join(root, relative))) score += 6;
  score -= Math.min(5, relative.split("/").length - 1);
  return score;
}

export function detectBinary(root: string, input: { slug: string; hints?: readonly string[]; strategy?: string }): string {
  const hints = [input.slug, ...(input.hints ?? [])];
  if (input.strategy === "npm_tarball") {
    const pkgFile = path.join(root, "package", "package.json");
    if (fs.existsSync(pkgFile)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8")) as { bin?: string | Record<string, string> };
        const entries: Array<{ key: string; value: string }> = [];
        if (typeof pkg.bin === "string" && pkg.bin.trim()) {
          entries.push({ key: input.slug, value: pkg.bin.trim() });
        } else if (pkg.bin && typeof pkg.bin === "object") {
          for (const [key, value] of Object.entries(pkg.bin)) {
            if (typeof value === "string" && value.trim()) entries.push({ key, value: value.trim() });
          }
        }
        const wanted = new Set([input.slug.toLowerCase(), ...hints.map((hint) => hint.toLowerCase())]);
        const chosen =
          entries.find((entry) => wanted.has(entry.key.toLowerCase())) ??
          (entries.length === 1 ? entries[0] : undefined);
        if (!chosen && entries.length > 1) {
          throw new CliToolError("cli_binary_ambiguous", "npm package exposes multiple bins; add a recipe with explicit binary hints", {
            bins: entries.map((entry) => entry.key),
          });
        }
        if (chosen) {
          const rel = path.posix.normalize(path.posix.join("package", chosen.value));
          if (!rel.startsWith("../") && !path.posix.isAbsolute(rel) && fs.existsSync(path.join(root, rel))) {
            const full = path.join(root, rel);
            const stat = fs.statSync(full);
            if (stat.isFile()) {
              try {
                fs.chmodSync(full, 0o500);
              } catch {
                /* best effort */
              }
              return rel;
            }
          }
        }
      } catch (error) {
        if (error instanceof CliToolError) throw error;
        // fall through to heuristic
      }
    }
  }
  const files = listExtractedFiles(root);
  const scored = files
    .map((relative) => ({ relative, score: scoreCandidate(relative, root, hints, input.slug) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.relative.length - b.relative.length || a.relative.localeCompare(b.relative));
  if (scored.length === 0) throw new CliToolError("cli_binary_not_found", "no executable binary found in the release archive");
  return scored[0]!.relative;
}

function finalizePermissions(root: string, binaryRelpath: string): void {
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        try {
          fs.chmodSync(full, 0o700);
        } catch {
          /* best effort */
        }
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        try {
          fs.chmodSync(full, rel === binaryRelpath ? 0o500 : 0o400);
        } catch {
          /* best effort */
        }
      }
    }
  };
  try {
    fs.chmodSync(root, 0o700);
  } catch {
    /* best effort */
  }
  walk(root);
}

function removeDirIfExists(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

export interface InstallResult {
  installDir: string;
  binaryRelpath: string;
  binarySha256: string;
  probe: CliProbeResult;
  backupDir?: string;
}

export async function installPlanArtifact(input: {
  plan: CliInstallPlan;
  cliRoot: string;
  fetchImpl?: typeof fetch;
  githubToken?: string;
  baseEnv?: NodeJS.ProcessEnv;
  maxDownloadBytes?: number;
  allowUnverified?: boolean;
  signal?: AbortSignal;
  now?: () => Date;
}): Promise<InstallResult> {
  const { plan, cliRoot } = input;
  const maxDownloadBytes = input.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
  const stagingRoot = path.join(cliRoot, "staging", plan.id);
  const stagingExtract = path.join(stagingRoot, "extracted");
  const slug = plan.slug ?? planSourceSlug(plan);
  if (!slug) throw new CliToolError("cli_install_failed", "plan is missing the application slug");
  const installDir = path.join(cliRoot, "apps", slug, plan.version);
  const configDir = path.join(cliRoot, "config", slug);
  const smokeRunDir = path.join(cliRoot, "runs", `install-${plan.id}`);
  fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(installDir), { recursive: true, mode: 0o700 });
  try {
    const downloaded = await downloadBuffer({
      url: plan.assetUrl,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      maxBytes: maxDownloadBytes,
      timeoutMs: 120_000,
      headers: {
        Accept: "application/octet-stream",
        ...(plan.sourceKind === "github_release" && input.githubToken ? { Authorization: `Bearer ${input.githubToken}` } : {}),
      },
    });
    if (plan.checksumType === "none") {
      if (!input.allowUnverified) {
        throw new CliToolError("cli_checksum_missing", "no checksum is available for this release asset; set allowUnverified to proceed");
      }
    } else {
      verifyPlanChecksum(downloaded.buffer, plan);
    }
    fs.writeFileSync(path.join(stagingRoot, "download.bin"), downloaded.buffer, { mode: 0o600 });
    const extracted = extractArchive({
      buffer: downloaded.buffer,
      assetName: plan.assetName,
      destDir: stagingExtract,
    });
    void extracted;
    let binaryRelpath = plan.binaryRelpath;
    if (binaryRelpath) {
      const candidate = path.resolve(stagingExtract, binaryRelpath);
      const rel = path.relative(stagingExtract, candidate);
      if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
        binaryRelpath = undefined;
      }
    }
    if (!binaryRelpath) {
      binaryRelpath = detectBinary(stagingExtract, { slug, hints: plan.binaryHints ?? [], strategy: plan.strategy });
    }
    const stagingBinary = path.join(stagingExtract, binaryRelpath);
    finalizePermissions(stagingExtract, binaryRelpath);
    fs.mkdirSync(path.dirname(installDir), { recursive: true, mode: 0o700 });
    let backupDir: string | undefined;
    if (fs.existsSync(installDir)) {
      if (fs.readdirSync(installDir).length === 0) {
        fs.rmdirSync(installDir);
      } else {
        backupDir = path.join(path.dirname(installDir), `.backup-${plan.id}-${Date.now()}`);
        fs.renameSync(installDir, backupDir);
      }
    }
    try {
      fs.renameSync(stagingExtract, installDir);
    } catch (error) {
      if (backupDir && fs.existsSync(backupDir) && !fs.existsSync(installDir)) {
        try {
          fs.renameSync(backupDir, installDir);
        } catch {
          /* best effort */
        }
      }
      throw error;
    }
    try {
      const installedBinary = path.join(installDir, binaryRelpath);
      const binarySha256 = sha256Hex(fs.readFileSync(installedBinary));
      const probe = await probeCliBinary({
        binaryPath: installedBinary,
        installDir,
        configDir,
        runDir: smokeRunDir,
        ...(input.baseEnv ? { baseEnv: input.baseEnv } : {}),
        timeoutMs: 15_000,
      });
      if (!probe.ok) {
        throw new CliToolError("cli_smoke_failed", probe.error ?? "binary failed --version/--help smoke test", {
          errorCode: probe.errorCode,
          versionOk: probe.versionOk,
          helpOk: probe.helpOk,
        });
      }
      void stagingBinary;
      return { installDir, binaryRelpath, binarySha256, probe, ...(backupDir ? { backupDir } : {}) };
    } catch (error) {
      removeDirIfExists(installDir);
      if (backupDir && fs.existsSync(backupDir)) {
        try {
          fs.renameSync(backupDir, installDir);
        } catch {
          /* best effort */
        }
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof CliToolError) throw error;
    throw new CliToolError("cli_install_failed", error instanceof Error ? error.message : String(error));
  } finally {
    removeDirIfExists(stagingRoot);
    removeDirIfExists(smokeRunDir);
  }
}

/**
 * The slug is kept in the manifestJson as `app` (recipes always ship a
 * manifest). Plans for unknown repositories carry the slug inside the source
 * URL/repo name; the service normalizes it before calling the installer and
 * stores it in binaryHints? No: to keep plans immutable we derive it from the
 * plan's source URL `owner/repo`.
 */
function planSourceSlug(plan: CliInstallPlan): string {
  if (plan.slug) return plan.slug;
  if (plan.manifestJson) {
    try {
      const manifest = JSON.parse(plan.manifestJson) as { app?: string };
      if (manifest.app) return manifest.app;
    } catch {
      /* fall through */
    }
  }
  if (plan.sourceKind === "github_release") {
    const match = /github\.com\/([^/]+)\/([^/?#]+)/i.exec(plan.sourceUrl);
    if (match) {
      return (match[2]!.replace(/\.git$/i, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24)) || "cli";
    }
  }
  if (plan.sourceKind === "npm") {
    const spec = plan.sourceUrl.replace(/^npm:/i, "");
    const base = spec.startsWith("@") ? spec.split("/")[1]?.split("@")[0] ?? "cli" : spec.split("@")[0] ?? "cli";
    return base.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "cli";
  }
  return "cli";
}
