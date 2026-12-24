import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CliInstallPlan, CliOwner } from "./types.js";

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function sha256FileSync(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function hashJson(value: unknown): string {
  return sha256Hex(stableStringify(value));
}

export function planHashFor(plan: Omit<CliInstallPlan, "id" | "planHash" | "status" | "createdAt" | "error" | "approvalId" | "completedAt">): string {
  return hashJson({
    tenantId: plan.tenantId,
    userId: plan.userId,
    kind: plan.kind,
    sourceKind: plan.sourceKind,
    sourceUrl: plan.sourceUrl,
    requestedRef: plan.requestedRef ?? null,
    resolvedRef: plan.resolvedRef ?? null,
    resolvedCommit: plan.resolvedCommit ?? null,
    version: plan.version,
    strategy: plan.strategy,
    platform: plan.platform,
    arch: plan.arch,
    libc: plan.libc,
    hostId: plan.hostId,
    slug: plan.slug ?? null,
    displayName: plan.displayName ?? null,
    description: plan.description ?? null,
    repoOwner: plan.repoOwner ?? null,
    repoName: plan.repoName ?? null,
    assetName: plan.assetName,
    assetUrl: plan.assetUrl,
    binaryRelpath: plan.binaryRelpath ?? null,
    binaryHints: plan.binaryHints ?? [],
    checksumType: plan.checksumType,
    checksum: plan.checksum ?? null,
    risk: plan.risk,
    manifestJson: plan.manifestJson ?? null,
    manifestHash: plan.manifestHash ?? null,
    warnings: plan.warnings,
    expiresAt: plan.expiresAt ?? null,
  });
}

export function defaultCliRoot(env: NodeJS.ProcessEnv = process.env, home: string = process.env.HOME ?? process.cwd()): string {
  if (env.GRIHA_CLI_ROOT?.trim()) return path.resolve(env.GRIHA_CLI_ROOT.trim());
  const base = env.GRISH_AI_HOME?.trim() || home || process.cwd();
  return path.join(base, ".grish-ai", "cli");
}

export function resolveHostId(input: {
  cliRoot: string;
  platform: string;
  arch: string;
  libc: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = input.env ?? process.env;
  let runtimeId = env.GRIHA_RUNTIME_ID?.trim() ?? "";
  if (!runtimeId) {
    const file = path.join(input.cliRoot, "runtime-id");
    try {
      runtimeId = fs.readFileSync(file, "utf8").trim();
    } catch {
      runtimeId = "";
    }
    if (!runtimeId) {
      runtimeId = randomUUID();
      try {
        fs.mkdirSync(input.cliRoot, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, runtimeId, { encoding: "utf8", mode: 0o600 });
      } catch {
        // best effort: a stable per-process id still prevents cross-host confusion
        runtimeId = `${process.pid}-${Date.now()}`;
      }
    }
  }
  return sha256Hex(`${runtimeId}|${input.platform}|${input.arch}|${input.libc}|${input.cliRoot}`).slice(0, 24);
}

export function ownerKey(owner: CliOwner): string {
  return `${owner.tenantId}:${owner.userId}`;
}

export function normalizeSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 24);
  if (!slug) return "cli";
  if (slug.length === 1) return `${slug}-cli`;
  return slug;
}
