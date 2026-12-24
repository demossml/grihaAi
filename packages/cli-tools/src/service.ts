import fs from "node:fs";
import path from "node:path";
import {
  CliToolError,
  type CliAction,
  type CliApp,
  type CliAppVersion,
  type CliInstallPlan,
  type CliInstallPlanInput,
  type CliManifest,
  type CliOwner,
  type CliSecretResolverInput,
  type CliToolDescriptor,
  type CliToolStore,
} from "./types.js";
import { defaultCliRoot, hashJson, normalizeSlug, planHashFor, resolveHostId, sha256FileSync } from "./hash.js";
import { allToolDescriptors, actionToolDescriptor, compiledRisk, getAction, manifestHashFor, parseManifestJson, validateManifest } from "./manifest.js";
import { downloadBuffer, resolveCliSource, type SourceResolution } from "./source.js";
import { detectBinary, installPlanArtifact, type InstallResult } from "./installer.js";
import { buildCliEnv, probeCliBinary, runCliAction } from "./executor.js";
import { getRecipeForRepoUrl } from "./recipes.js";

const PLAN_TTL_MS = 30 * 60_000;

export interface CliToolServiceOptions {
  store: CliToolStore;
  resolveSecret?: (input: CliSecretResolverInput) => string | undefined;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  platform?: string;
  arch?: string;
  libc?: string;
  cliRoot?: string;
  hostId?: string;
  githubToken?: string;
  maxDownloadBytes?: number;
}

export interface CliPlanSummary {
  planId: string;
  planHash: string;
  kind: "install" | "update";
  app: string;
  displayName: string;
  version: string;
  sourceKind: string;
  sourceUrl: string;
  assetName: string;
  assetUrl: string;
  checksumType: string;
  checksum?: string;
  risk: string;
  warnings: string[];
  expiresAt?: string;
  manifestHash?: string;
  tools: Array<{ name: string; description: string; risk: string; write: boolean; requiresApproval: boolean }>;
}

function detectLibc(env: NodeJS.ProcessEnv, platform: string): string {
  if (env.GRIHA_CLI_LIBC?.trim()) return env.GRIHA_CLI_LIBC.trim().toLowerCase();
  if (platform !== "linux") return "";
  try {
    if (fs.existsSync("/etc/alpine-release")) return "musl";
  } catch {
    /* ignore */
  }
  try {
    const report = process.report?.getReport?.() as unknown as { header?: { glibcVersionRuntime?: string } } | undefined;
    if (report?.header?.glibcVersionRuntime) return "glibc";
  } catch {
    /* ignore */
  }
  return "glibc";
}

function requireOwner(owner: CliOwner): void {
  if (!owner.tenantId || !owner.userId) throw new CliToolError("cli_scope_denied", "owner identity is required");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/token|password|secret|api[_-]?key|credential/i.test(key)) out[key] = "[redacted]";
    else if (typeof value === "string") out[key] = value.length > 300 ? `${value.slice(0, 300)}…` : value;
    else if (typeof value === "number" || typeof value === "boolean" || value === null) out[key] = value;
  }
  return out;
}

function safeAppSlug(app: CliApp): string {
  if (!/^[a-z0-9][a-z0-9_-]{1,23}$/.test(app.slug)) throw new CliToolError("cli_install_failed", "stored app slug is invalid");
  return app.slug;
}

export class CliToolService {
  private readonly store: CliToolStore;
  private readonly resolveSecret?: (input: CliSecretResolverInput) => string | undefined;
  private readonly fetchImpl?: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly platform: string;
  private readonly arch: string;
  private readonly libc: string;
  private readonly cliRoot: string;
  private readonly hostId: string;
  private readonly githubToken?: string;
  private readonly maxDownloadBytes?: number;

  constructor(options: CliToolServiceOptions) {
    this.store = options.store;
    this.resolveSecret = options.resolveSecret;
    this.fetchImpl = options.fetchImpl;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.libc = options.libc ?? detectLibc(this.env, this.platform);
    this.cliRoot = options.cliRoot ?? defaultCliRoot(this.env);
    this.hostId = options.hostId ?? resolveHostId({ cliRoot: this.cliRoot, platform: this.platform, arch: this.arch, libc: this.libc, env: this.env });
    this.githubToken = options.githubToken;
    this.maxDownloadBytes = options.maxDownloadBytes;
  }

  getRoot(): string {
    return this.cliRoot;
  }

  getHostId(): string {
    return this.hostId;
  }

  private audit(owner: CliOwner, action: string, targetId: string, meta?: Record<string, unknown>): void {
    this.store.appendAudit?.({
      tenantId: owner.tenantId,
      userId: owner.userId,
      action,
      targetType: "host",
      targetId,
      ...(meta ? { meta } : {}),
    });
  }

  private startOperation(owner: CliOwner, input: { kind: string; command: Record<string, unknown>; cwd?: string; riskLevel: "low" | "medium" | "high"; approvalId?: string }): string | undefined {
    return this.store.createHostOperation?.({
      tenantId: owner.tenantId,
      userId: owner.userId,
      kind: input.kind,
      command: input.command,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      riskLevel: input.riskLevel,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
    }).id;
  }

  private finishOperation(operationId: string | undefined, result: { status: "done" | "failed"; exitCode?: number; errorMessage?: string }): void {
    if (!operationId) return;
    this.store.finishHostOperation?.(operationId, result);
  }

  private manifestForVersion(version: CliAppVersion): CliManifest | null {
    if (!version.manifestJson) return null;
    try {
      return parseManifestJson(version.manifestJson);
    } catch {
      return null;
    }
  }

  private enabledEntries(owner: CliOwner) {
    return this.store.listEnabledCliTools(owner.tenantId, owner.userId).filter((entry) => entry.app.hostId === this.hostId);
  }

  toolDescriptors(owner: CliOwner): CliToolDescriptor[] {
    const descriptors: CliToolDescriptor[] = [];
    for (const entry of this.enabledEntries(owner)) {
      const manifest = entry.manifest ?? this.manifestForVersion(entry.version);
      if (!manifest) continue;
      const hash = entry.version.manifestHash ?? manifestHashFor(manifest);
      descriptors.push(...allToolDescriptors({ manifest, manifestHash: hash, binarySha256: entry.version.binarySha256 }));
    }
    return descriptors;
  }

  toolManifestEntries(owner: CliOwner): Array<{ name: string; aliases: string[]; risk: "low" | "medium" | "high"; app: string; actionName: string; description: string }> {
    return this.toolDescriptors(owner).map((descriptor) => ({
      name: descriptor.toolName,
      aliases: [descriptor.actionName, `${descriptor.app}:${descriptor.actionName}`],
      risk: descriptor.risk,
      app: descriptor.app,
      actionName: descriptor.actionName,
      description: descriptor.description,
    }));
  }

  describeTool(owner: CliOwner, toolName: string): CliToolDescriptor | undefined {
    return this.toolDescriptors(owner).find((descriptor) => descriptor.toolName === toolName);
  }

  private resolveGithubToken(owner: CliOwner): string | undefined {
    if (this.githubToken) return this.githubToken;
    if (!this.resolveSecret) return undefined;
    try {
      return this.resolveSecret({ tenantId: owner.tenantId, userId: owner.userId, ref: "secret:GITHUB_TOKEN" });
    } catch {
      return undefined;
    }
  }

  async prepareInstall(owner: CliOwner, args: Record<string, unknown>): Promise<{ ok: true; plan: CliPlanSummary } | { ok: false; error: string; message: string; details?: Record<string, unknown> }> {
    requireOwner(owner);
    const url = typeof args.url === "string" ? args.url.trim() : "";
    const ref = typeof args.ref === "string" && args.ref.trim() ? args.ref.trim() : undefined;
    if (!url) return { ok: false, error: "url_required", message: "Укажи ссылку на GitHub-репозиторий или npm:package." };
    try {
      const githubToken = this.resolveGithubToken(owner);
      const resolution: SourceResolution = await resolveCliSource({
        url,
        ...(ref ? { ref } : {}),
        platform: this.platform,
        arch: this.arch,
        libc: this.libc,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
        ...(githubToken ? { githubToken } : {}),
        hostId: this.hostId,
      });
      const slug = normalizeSlug(resolution.slug);
      const existing = this.store.getCliAppBySlug(owner.tenantId, owner.userId, slug);
      const existingActive = existing?.activeVersionId ? this.store.getCliAppVersion(existing.activeVersionId) : null;
      const kind: "install" | "update" = existing ? "update" : "install";
      if (existingActive && existingActive.version === resolution.version && existing?.enabled) {
        return { ok: false, error: "cli_already_installed", message: `${resolution.displayName} ${resolution.version} уже установлен.`, details: { app: slug, version: resolution.version } };
      }
      let manifestJson = resolution.manifestJson;
      let manifestHash = resolution.manifestHash;
      if (!manifestJson && existingActive?.manifestJson) {
        try {
          const previous = validateManifest(JSON.parse(existingActive.manifestJson) as unknown, { expectedApp: slug });
          const next = { ...previous, version: resolution.version };
          manifestJson = JSON.stringify(next);
          manifestHash = hashJson(next);
        } catch {
          manifestJson = undefined;
          manifestHash = undefined;
        }
      }
      const createdAt = this.now().toISOString();
      const expiresAt = new Date(this.now().getTime() + PLAN_TTL_MS).toISOString();
      const basePlan = {
        tenantId: owner.tenantId,
        userId: owner.userId,
        kind,
        sourceKind: resolution.sourceKind,
        sourceUrl: resolution.sourceUrl,
        ...(resolution.requestedRef ? { requestedRef: resolution.requestedRef } : {}),
        ...(resolution.resolvedRef ? { resolvedRef: resolution.resolvedRef } : {}),
        ...(resolution.resolvedCommit ? { resolvedCommit: resolution.resolvedCommit } : {}),
        version: resolution.version,
        strategy: resolution.strategy,
        platform: resolution.platform,
        arch: resolution.arch,
        libc: resolution.libc,
        hostId: this.hostId,
        slug,
        displayName: resolution.displayName,
        ...(resolution.description ? { description: resolution.description } : {}),
        ...(resolution.repoOwner ? { repoOwner: resolution.repoOwner } : {}),
        ...(resolution.repoName ? { repoName: resolution.repoName } : {}),
        assetName: resolution.assetName,
        assetUrl: resolution.assetUrl,
        ...(resolution.binaryHints ? { binaryHints: resolution.binaryHints } : {}),
        checksumType: resolution.checksumType,
        ...(resolution.checksum ? { checksum: resolution.checksum } : {}),
        risk: resolution.risk,
        ...(manifestJson ? { manifestJson } : {}),
        ...(manifestHash ? { manifestHash } : {}),
        warnings: resolution.warnings,
        expiresAt,
      };
      const planHash = planHashFor(basePlan);
      const input: CliInstallPlanInput = {
        ...basePlan,
        planHash,
        status: "prepared",
        createdAt,
      };
      const plan = this.store.createCliInstallPlan(input);
      this.audit(owner, "cli.install.prepare", plan.id, { app: slug, version: resolution.version, sourceKind: resolution.sourceKind, checksumType: resolution.checksumType });
      const summary = this.summarizePlan(plan);
      return { ok: true, plan: summary };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
      return { ok: false, error: "cli_install_prepare_failed", message: errorMessage(error) };
    }
  }

  private summarizePlan(plan: CliInstallPlan): CliPlanSummary {
    let tools: CliPlanSummary["tools"] = [];
    if (plan.manifestJson) {
      try {
        const manifest = parseManifestJson(plan.manifestJson, plan.slug ? { expectedApp: plan.slug } : {});
        tools = manifest.actions.map((action) => ({
          name: action.name,
          description: action.description,
          risk: compiledRisk(action),
          write: action.write,
          requiresApproval: action.requiresApproval,
        }));
      } catch {
        tools = [];
      }
    }
    return {
      planId: plan.id,
      planHash: plan.planHash,
      kind: plan.kind,
      app: plan.slug ?? "unknown",
      displayName: plan.displayName ?? plan.slug ?? "unknown",
      version: plan.version,
      sourceKind: plan.sourceKind,
      sourceUrl: plan.sourceUrl,
      assetName: plan.assetName,
      assetUrl: plan.assetUrl,
      checksumType: plan.checksumType,
      ...(plan.checksum ? { checksum: plan.checksum } : {}),
      risk: plan.risk,
      warnings: plan.warnings,
      ...(plan.expiresAt ? { expiresAt: plan.expiresAt } : {}),
      ...(plan.manifestHash ? { manifestHash: plan.manifestHash } : {}),
      tools,
    };
  }

  async applyInstall(owner: CliOwner, args: Record<string, unknown>, options: { approvalId?: string } = {}): Promise<Record<string, unknown>> {
    requireOwner(owner);
    const planId = typeof args.planId === "string" ? args.planId.trim() : "";
    const planHash = typeof args.planHash === "string" ? args.planHash.trim() : "";
    const allowUnverified = args.allowUnverified === true;
    if (!planId || !planHash) return { ok: false, error: "plan_id_and_hash_required", message: "Нужны planId и planHash из cli_install_prepare." };
    const plan = this.store.getCliInstallPlan(planId, owner.tenantId, owner.userId);
    if (!plan) return { ok: false, error: "cli_plan_not_found", message: "План установки не найден." };
    if (plan.planHash !== planHash) return { ok: false, error: "cli_plan_hash_mismatch", message: "planHash не совпадает с сохранённым планом." };
    const slug = plan.slug ?? normalizeSlug(plan.sourceUrl);
    if (plan.status === "installed") {
      return { ok: true, replayed: true, planId: plan.id, app: slug, version: plan.version, manifestRegistered: Boolean(plan.manifestJson) };
    }
    if (plan.status !== "prepared") return { ok: false, error: "cli_plan_not_ready", message: `План в состоянии ${plan.status}.`, status: plan.status };
    if (plan.expiresAt && Date.parse(plan.expiresAt) <= this.now().getTime()) {
      this.store.updateCliInstallPlan(plan.id, owner.tenantId, owner.userId, { status: "expired", error: "plan_expired" });
      return { ok: false, error: "cli_plan_expired", message: "План установки истёк; создай новый через cli_install_prepare." };
    }
    if (plan.checksumType === "none" && !allowUnverified) {
      return {
        ok: false,
        error: "cli_checksum_missing",
        message: "У релиза нет checksum. Для установки непроверенного ассета явно передай allowUnverified=true после подтверждения владельца.",
      };
    }
    this.store.updateCliInstallPlan(plan.id, owner.tenantId, owner.userId, { status: "applying", ...(options.approvalId ? { approvalId: options.approvalId } : {}) });
    const operationId = this.startOperation(owner, {
      kind: plan.kind === "update" ? "cli_update" : "cli_install",
      command: { planId: plan.id, app: slug, version: plan.version, assetName: plan.assetName, checksumType: plan.checksumType, hostId: this.hostId },
      cwd: this.cliRoot,
      riskLevel: "high",
      ...(options.approvalId ? { approvalId: options.approvalId } : {}),
    });
    try {
      const installed = await installPlanArtifact({
        plan: { ...plan, slug },
        cliRoot: this.cliRoot,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
        ...(this.maxDownloadBytes ? { maxDownloadBytes: this.maxDownloadBytes } : {}),
        ...(plan.sourceKind === "github_release" && this.resolveGithubToken(owner) ? { githubToken: this.resolveGithubToken(owner) } : {}),
        allowUnverified,
        baseEnv: this.env,
        now: this.now,
      });
      const manifest = this.resolvePlanManifest(plan, slug);
      const app = this.upsertAppAfterInstall(owner, plan, slug, installed, manifest);
      const version = app.activeVersionId ? this.store.getCliAppVersion(app.activeVersionId) : null;
      this.store.updateCliInstallPlan(plan.id, owner.tenantId, owner.userId, {
        status: "installed",
        completedAt: this.now().toISOString(),
        binaryRelpath: installed.binaryRelpath,
      });
      this.finishOperation(operationId, { status: "done", exitCode: 0 });
      this.audit(owner, plan.kind === "update" ? "cli.update.apply" : "cli.install.apply", plan.id, {
        app: slug,
        version: plan.version,
        binarySha256: installed.binarySha256,
        manifestRegistered: Boolean(manifest),
      });
      return {
        ok: true,
        planId: plan.id,
        app: slug,
        displayName: plan.displayName ?? slug,
        version: plan.version,
        versionId: version?.id,
        installDir: installed.installDir,
        binarySha256: installed.binarySha256,
        manifestRegistered: Boolean(manifest),
        status: manifest ? "active" : "awaiting_manifest",
        ...(manifest ? {} : { next: "Вызови cli_tool_inspect(app), затем cli_tool_register(app, manifest)." }),
        ...(installed.probe.version ? { probeVersion: installed.probe.version } : {}),
        warnings: plan.warnings,
      };
    } catch (error) {
      const message = errorMessage(error);
      this.store.updateCliInstallPlan(plan.id, owner.tenantId, owner.userId, { status: "failed", error: message, completedAt: this.now().toISOString() });
      this.finishOperation(operationId, { status: "failed", errorMessage: message });
      this.audit(owner, "cli.install.failed", plan.id, { app: slug, error: message });
      if (error instanceof CliToolError) return { ok: false, error: error.code, message, ...(error.details ? { details: error.details } : {}) };
      return { ok: false, error: "cli_install_failed", message };
    }
  }

  private resolvePlanManifest(plan: CliInstallPlan, slug: string): { manifest: CliManifest; manifestJson: string; manifestHash: string } | null {
    if (!plan.manifestJson) return null;
    const manifest = parseManifestJson(plan.manifestJson, { expectedApp: slug });
    const manifestJson = JSON.stringify(manifest);
    const manifestHash = manifestHashFor(manifest);
    return { manifest, manifestJson, manifestHash };
  }

  private upsertAppAfterInstall(owner: CliOwner, plan: CliInstallPlan, slug: string, installed: InstallResult, manifest: { manifest: CliManifest; manifestJson: string; manifestHash: string } | null): CliApp {
    const existing = this.store.getCliAppBySlug(owner.tenantId, owner.userId, slug);
    const installedDir = path.resolve(installed.installDir);
    const relative = path.relative(this.cliRoot, installedDir);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new CliToolError("cli_install_failed", "install directory escapes CLI root");
    let app: CliApp;
    if (existing) {
      app = existing;
    } else {
      app = this.store.createCliApp({
        tenantId: owner.tenantId,
        userId: owner.userId,
        hostId: this.hostId,
        slug,
        displayName: plan.displayName ?? slug,
        ...(plan.description ? { description: plan.description } : {}),
        sourceKind: plan.sourceKind,
        sourceUrl: plan.sourceUrl,
        ...(plan.repoOwner ? { repoOwner: plan.repoOwner } : {}),
        ...(plan.repoName ? { repoName: plan.repoName } : {}),
        enabled: false,
        status: manifest ? "active" : "awaiting_manifest",
        config: {},
      });
    }
    if (existing) {
      for (const version of this.store.listCliAppVersions(existing.id)) {
        if (version.status === "active") this.store.updateCliAppVersion(version.id, { status: "previous" });
        else if (version.status === "previous") this.store.updateCliAppVersion(version.id, { status: "removed" });
      }
    }
    const createdVersion = this.store.createCliAppVersion({
      appId: app.id,
      version: plan.version,
      ...(plan.resolvedRef ? { resolvedRef: plan.resolvedRef } : {}),
      ...(plan.resolvedCommit ? { resolvedCommit: plan.resolvedCommit } : {}),
      installDir: installedDir,
      binaryRelpath: installed.binaryRelpath,
      binarySha256: installed.binarySha256,
      ...(manifest ? { manifestJson: manifest.manifestJson, manifestHash: manifest.manifestHash } : {}),
      status: "active",
    });
    this.store.updateCliApp(app.id, owner.tenantId, owner.userId, {
      activeVersionId: createdVersion.id,
      enabled: Boolean(manifest),
      status: manifest ? "active" : "awaiting_manifest",
      displayName: plan.displayName ?? app.displayName,
      ...(plan.description ? { description: plan.description } : {}),
    });
    return this.store.getCliAppById(app.id, owner.tenantId, owner.userId) ?? app;
  }

  private requireApp(owner: CliOwner, slugRaw: unknown): CliApp {
    const slug = typeof slugRaw === "string" ? slugRaw.trim().toLowerCase() : "";
    if (!slug) throw new CliToolError("cli_app_required", "app slug is required");
    const app = this.store.getCliAppBySlug(owner.tenantId, owner.userId, slug);
    if (!app) throw new CliToolError("cli_app_not_found", `CLI app not found: ${slug}`);
    return app;
  }

  private requireActiveVersion(app: CliApp): CliAppVersion {
    if (!app.activeVersionId) throw new CliToolError("cli_version_missing", "app has no active version");
    const version = this.store.getCliAppVersion(app.activeVersionId);
    if (!version) throw new CliToolError("cli_version_missing", "active version record is missing");
    return version;
  }

  private binaryPathFor(_app: CliApp, version: CliAppVersion): string {
    if (!version.binaryRelpath) throw new CliToolError("cli_binary_missing", "version has no binary recorded");
    const root = path.resolve(version.installDir);
    const binary = path.resolve(root, version.binaryRelpath);
    const rel = path.relative(root, binary);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new CliToolError("cli_binary_missing", "binary path escapes install directory");
    return binary;
  }

  async inspect(owner: CliOwner, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      if (app.hostId !== this.hostId) return { ok: false, error: "cli_host_mismatch", message: "CLI установлен на другом runtime/хосте." };
      const version = this.requireActiveVersion(app);
      const binary = this.binaryPathFor(app, version);
      const result = await probeCliBinary({
        binaryPath: binary,
        installDir: version.installDir,
        configDir: path.join(this.cliRoot, "config", app.slug),
        runDir: path.join(this.cliRoot, "runs", `inspect-${app.id}-${Date.now()}`),
        baseEnv: this.env,
        timeoutMs: 15_000,
      });
      return {
        ok: result.ok,
        app: app.slug,
        version: version.version,
        versionOutput: result.version ?? "",
        help: result.help ?? "",
        binarySha256: version.binarySha256,
        ...(result.ok ? {} : { error: result.errorCode ?? "cli_inspect_failed", message: result.error ?? "CLI did not respond to --version/--help" }),
      };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
      return { ok: false, error: "cli_inspect_failed", message: errorMessage(error) };
    }
  }

  async registerManifest(owner: CliOwner, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      const version = this.requireActiveVersion(app);
      const rawManifest = typeof args.manifest === "string" ? JSON.parse(args.manifest) : args.manifest;
      const manifest = validateManifest(rawManifest, { expectedApp: safeAppSlug(app) });
      const manifestJson = JSON.stringify(manifest);
      const manifestHash = manifestHashFor(manifest);
      if (typeof args.manifestHash === "string" && args.manifestHash.trim() && args.manifestHash.trim() !== manifestHash) {
        return { ok: false, error: "cli_manifest_hash_mismatch", message: "manifestHash не совпадает с переданным манифестом." };
      }
      this.store.updateCliAppVersion(version.id, { manifestJson, manifestHash });
      this.store.updateCliApp(app.id, owner.tenantId, owner.userId, {
        enabled: true,
        status: "active",
        displayName: manifest.displayName,
        ...(manifest.description ? { description: manifest.description } : {}),
      });
      this.audit(owner, "cli.manifest.approve", app.id, { app: app.slug, manifestHash, actions: manifest.actions.map((action) => action.name) });
      const descriptors = allToolDescriptors({ manifest, manifestHash, ...(version.binarySha256 ? { binarySha256: version.binarySha256 } : {}) });
      return {
        ok: true,
        app: app.slug,
        version: version.version,
        manifestHash,
        tools: descriptors.map((descriptor) => ({
          name: descriptor.toolName,
          description: descriptor.description,
          risk: descriptor.risk,
          write: descriptor.write,
          requiresApproval: descriptor.requiresApproval,
        })),
      };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_manifest_invalid", message: errorMessage(error) };
    }
  }

  configure(owner: CliOwner, args: Record<string, unknown>): Record<string, unknown> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      const version = this.requireActiveVersion(app);
      const manifest = this.manifestForVersion(version);
      if (!manifest) return { ok: false, error: "cli_manifest_missing", message: "Сначала зарегистрируй манифест через cli_tool_register." };
      const configInput = args.config;
      if (!configInput || typeof configInput !== "object" || Array.isArray(configInput)) return { ok: false, error: "config_required", message: "Передай config как объект ключ→значение/secretRef." };
      const declared = new Map((manifest.config ?? []).map((field) => [field.key, field]));
      const next: Record<string, string> = { ...app.config };
      for (const [key, rawValue] of Object.entries(configInput as Record<string, unknown>)) {
        const field = declared.get(key);
        if (!field) return { ok: false, error: "cli_config_unknown_key", message: `Неизвестный ключ конфигурации: ${key}` };
        if (typeof rawValue !== "string") return { ok: false, error: "cli_config_invalid", message: `Значение ${key} должно быть строкой.` };
        if (field.secretRef && !/^secret:[A-Za-z0-9_.-]{1,64}$/.test(rawValue)) {
          return { ok: false, error: "cli_config_invalid", message: `${key} принимает только secret:NAME (сам секрет сохраняется в хранилище секретов).` };
        }
        if (rawValue.includes("\0")) return { ok: false, error: "cli_config_invalid", message: `Недопустимое значение ${key}.` };
        next[key] = rawValue;
      }
      this.store.updateCliApp(app.id, owner.tenantId, owner.userId, { config: next });
      this.audit(owner, "cli.config", app.id, { app: app.slug, keys: Object.keys(configInput as Record<string, unknown>) });
      const missing = (manifest.config ?? []).filter((field) => field.required && !(next[field.key] ?? field.secretRef ?? field.value)).map((field) => field.key);
      return { ok: true, app: app.slug, configuredKeys: Object.keys(next), missingRequired: missing };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_config_failed", message: errorMessage(error) };
    }
  }

  list(owner: CliOwner): Record<string, unknown> {
    requireOwner(owner);
    const apps = this.store.listCliApps(owner.tenantId, owner.userId).map((app) => {
      const version = app.activeVersionId ? this.store.getCliAppVersion(app.activeVersionId) : null;
      const manifest = version ? this.manifestForVersion(version) : null;
      const missing = (manifest?.config ?? []).filter((field) => field.required && !(app.config[field.key] ?? field.secretRef ?? field.value)).map((field) => field.key);
      return {
        app: app.slug,
        displayName: app.displayName,
        description: app.description,
        version: version?.version,
        enabled: app.enabled,
        status: app.status,
        hostId: app.hostId,
        currentHost: app.hostId === this.hostId,
        sourceUrl: app.sourceUrl,
        actions: manifest?.actions.map((action) => ({ name: action.name, description: action.description, risk: compiledRisk(action), write: action.write, requiresApproval: action.requiresApproval })) ?? [],
        configKeys: manifest?.config?.map((field) => ({ key: field.key, required: Boolean(field.required), configured: Boolean(app.config[field.key] ?? field.secretRef ?? field.value) })) ?? [],
        missingRequired: missing,
      };
    });
    return { ok: true, apps };
  }

  describe(owner: CliOwner, args: Record<string, unknown>): Record<string, unknown> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      const version = this.requireActiveVersion(app);
      const manifest = this.manifestForVersion(version);
      return {
        ok: true,
        app: app.slug,
        displayName: app.displayName,
        version: version.version,
        enabled: app.enabled,
        status: app.status,
        manifestHash: version.manifestHash,
        actions: (manifest?.actions ?? []).map((action) => ({
          name: action.name,
          description: action.description,
          parameters: action.parameters,
          risk: compiledRisk(action),
          write: action.write,
          requiresApproval: action.requiresApproval,
        })),
        config: manifest?.config?.map((field) => ({ key: field.key, env: field.env, required: Boolean(field.required), secret: Boolean(field.secretRef) })) ?? [],
      };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_describe_failed", message: errorMessage(error) };
    }
  }

  async update(owner: CliOwner, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      const prepared = await this.prepareInstall(owner, { url: app.sourceUrl });
      if (!prepared.ok) return prepared;
      return { ok: true, plan: prepared.plan };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_update_prepare_failed", message: errorMessage(error) };
    }
  }

  rollback(owner: CliOwner, args: Record<string, unknown>): Record<string, unknown> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      const versions = this.store.listCliAppVersions(app.id);
      const previous = versions.filter((version) => version.status === "previous").sort((a, b) => b.installedAt.localeCompare(a.installedAt))[0];
      if (!previous) return { ok: false, error: "cli_rollback_unavailable", message: "Предыдущая версия не найдена." };
      const current = app.activeVersionId ? this.store.getCliAppVersion(app.activeVersionId) : null;
      if (current) this.store.updateCliAppVersion(current.id, { status: "previous" });
      this.store.updateCliAppVersion(previous.id, { status: "active" });
      const manifest = this.manifestForVersion(previous);
      this.store.updateCliApp(app.id, owner.tenantId, owner.userId, {
        activeVersionId: previous.id,
        enabled: Boolean(manifest),
        status: manifest ? "active" : "awaiting_manifest",
        displayName: manifest?.displayName ?? app.displayName,
      });
      this.audit(owner, "cli.rollback", app.id, { app: app.slug, version: previous.version });
      return { ok: true, app: app.slug, version: previous.version, enabled: Boolean(manifest) };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_rollback_failed", message: errorMessage(error) };
    }
  }

  remove(owner: CliOwner, args: Record<string, unknown>): Record<string, unknown> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      this.store.updateCliApp(app.id, owner.tenantId, owner.userId, { enabled: false, status: "removed" });
      for (const version of this.store.listCliAppVersions(app.id)) {
        this.store.updateCliAppVersion(version.id, { status: "removed", removedAt: this.now().toISOString() });
      }
      const slug = safeAppSlug(app);
      const appsDir = path.join(this.cliRoot, "apps", slug);
      const relative = path.relative(this.cliRoot, appsDir);
      if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
        try {
          fs.rmSync(appsDir, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      }
      this.audit(owner, "cli.remove", app.id, { app: slug });
      return { ok: true, app: slug, removed: true };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_remove_failed", message: errorMessage(error) };
    }
  }

  setEnabled(owner: CliOwner, args: Record<string, unknown>, enabled: boolean): Record<string, unknown> {
    requireOwner(owner);
    try {
      const app = this.requireApp(owner, args.app);
      const version = this.requireActiveVersion(app);
      const manifest = this.manifestForVersion(version);
      if (enabled && !manifest) return { ok: false, error: "cli_manifest_missing", message: "Нельзя включить инструмент без зарегистрированного манифеста." };
      this.store.updateCliApp(app.id, owner.tenantId, owner.userId, { enabled, status: enabled ? "active" : "disabled" });
      this.audit(owner, enabled ? "cli.enable" : "cli.disable", app.id, { app: app.slug });
      return { ok: true, app: app.slug, enabled };
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message };
      return { ok: false, error: "cli_state_update_failed", message: errorMessage(error) };
    }
  }

  private buildActionEnv(owner: CliOwner, app: CliApp, manifest: CliManifest): { env: Record<string, string>; secrets: string[] } {
    const env: Record<string, string> = {};
    const secrets: string[] = [];
    for (const field of manifest.config ?? []) {
      const configured = app.config[field.key];
      const ref = configured ?? field.secretRef;
      if (ref) {
        if (ref.startsWith("secret:")) {
          if (!this.resolveSecret) {
            if (field.required) throw new CliToolError("cli_config_missing", `Секрет ${field.key} не настроен (нет secret resolver).`);
            continue;
          }
          let value: string | undefined;
          try {
            value = this.resolveSecret({ tenantId: owner.tenantId, userId: owner.userId, ref });
          } catch (error) {
            if (field.required) throw new CliToolError("cli_config_missing", `Секрет ${field.key} недоступен: ${errorMessage(error)}`);
            continue;
          }
          if (!value) {
            if (field.required) throw new CliToolError("cli_config_missing", `Секрет ${field.key} не настроен.`);
            continue;
          }
          env[field.env] = value;
          secrets.push(value);
          continue;
        }
        env[field.env] = ref;
        continue;
      }
      if (field.value !== undefined) {
        env[field.env] = field.value;
        continue;
      }
      if (field.required) throw new CliToolError("cli_config_missing", `Не задан обязательный параметр конфигурации: ${field.key}`);
    }
    return { env, secrets };
  }

  async invoke(owner: CliOwner, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    requireOwner(owner);
    try {
      let app: CliApp | undefined;
      let version: CliAppVersion | undefined;
      let manifest: CliManifest | null = null;
      let action: CliAction | undefined;
      const toolName = typeof args.toolName === "string" ? args.toolName.trim() : typeof args.tool === "string" ? args.tool.trim() : "";
      if (toolName) {
        const entries = this.store.listEnabledCliTools(owner.tenantId, owner.userId);
        for (const entry of entries) {
          const candidateManifest = entry.manifest ?? this.manifestForVersion(entry.version);
          if (!candidateManifest) continue;
          const found = candidateManifest.actions.find((item) => item.name === toolName || item.name.toLowerCase() === toolName.toLowerCase());
          if (found) {
            app = entry.app;
            version = entry.version;
            manifest = candidateManifest;
            action = found;
            break;
          }
        }
        if (!app || !version || !manifest || !action) return { ok: false, error: "cli_tool_not_found", message: `Инструмент ${toolName} не найден среди включённых CLI.` };
      } else {
        app = this.requireApp(owner, args.app);
        if (!app.enabled) return { ok: false, error: "cli_app_disabled", message: `CLI ${app.slug} отключён.` };
        if (app.hostId !== this.hostId) return { ok: false, error: "cli_host_mismatch", message: "CLI установлен на другом runtime/хосте." };
        version = this.requireActiveVersion(app);
        manifest = this.manifestForVersion(version);
        if (!manifest) return { ok: false, error: "cli_manifest_missing", message: "У активной версии нет манифеста." };
        const actionName = typeof args.action === "string" ? args.action.trim() : "";
        if (!actionName) return { ok: false, error: "action_required", message: "Нужен параметр action." };
        action = getAction(manifest, actionName);
        if (!action) return { ok: false, error: "cli_action_not_found", message: `Действие ${actionName} не найдено в манифесте ${app.slug}.` };
      }
      if (app.hostId !== this.hostId) return { ok: false, error: "cli_host_mismatch", message: "CLI установлен на другом runtime/хосте." };
      const binary = this.binaryPathFor(app, version);
      if (version.binarySha256) {
        let actual = "";
        try {
          actual = sha256FileSync(binary);
        } catch {
          return { ok: false, error: "cli_binary_missing", message: "Бинарь не найден на диске." };
        }
        if (actual !== version.binarySha256) {
          return { ok: false, error: "cli_binary_tampered", message: "SHA-256 бинаря не совпадает с установленной версией." };
        }
      }
      const rawArgs = args.args && typeof args.args === "object" && !Array.isArray(args.args) ? (args.args as Record<string, unknown>) : {};
      const actionEnv = this.buildActionEnv(owner, app, manifest);
      const operationId = this.startOperation(owner, {
        kind: "cli_exec",
        command: { app: app.slug, version: version.version, action: action.name, args: redactArgs(rawArgs) },
        cwd: path.join(this.cliRoot, "runs"),
        riskLevel: compiledRisk(action),
      });
      const runDir = path.join(this.cliRoot, "runs", operationId ?? `run-${Date.now()}`);
      const result = await runCliAction({
        action,
        args: rawArgs,
        binaryPath: binary,
        installDir: version.installDir,
        runDir,
        configDir: path.join(this.cliRoot, "config", safeAppSlug(app)),
        extraEnv: actionEnv.env,
        secretValues: actionEnv.secrets,
        baseEnv: this.env,
      });
      const baseResult = {
        ok: result.ok,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        stdoutTruncated: result.stdoutTruncated,
        stderrTruncated: result.stderrTruncated,
        artifacts: result.artifacts,
        durationMs: result.durationMs,
        ...(result.parsed !== undefined ? { parsed: result.parsed } : {}),
        ...(operationId ? { operationId } : {}),
        app: app.slug,
        version: version.version,
        action: action.name,
      };
      if (result.ok) {
        this.finishOperation(operationId, { status: "done", exitCode: 0 });
        this.audit(owner, "cli.invoke", action.name, { app: app.slug, version: version.version, operationId, durationMs: result.durationMs });
        return baseResult;
      }
      const failure = {
        ...baseResult,
        error: result.errorCode ?? "cli_exec_failed",
        message: result.error ?? "CLI command failed",
      };
      this.finishOperation(operationId, {
        status: "failed",
        ...(typeof result.exitCode === "number" ? { exitCode: result.exitCode } : {}),
        errorMessage: failure.error,
      });
      this.audit(owner, "cli.invoke.failed", action.name, { app: app.slug, version: version.version, operationId, error: failure.error });
      return failure;
    } catch (error) {
      if (error instanceof CliToolError) return { ok: false, error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
      return { ok: false, error: "cli_invoke_failed", message: errorMessage(error) };
    }
  }
}

export function descriptorsFromEnabledEntries(entries: Array<{ version: CliAppVersion; manifest: CliManifest }>): CliToolDescriptor[] {
  const descriptors: CliToolDescriptor[] = [];
  for (const entry of entries) {
    if (!entry.version.manifestJson) continue;
    try {
      const manifest = parseManifestJson(entry.version.manifestJson, { expectedApp: entry.manifest.app });
      const hash = entry.version.manifestHash ?? manifestHashFor(manifest);
      descriptors.push(...allToolDescriptors({ manifest, manifestHash: hash, ...(entry.version.binarySha256 ? { binarySha256: entry.version.binarySha256 } : {}) }));
    } catch {
      // invalid stored manifest is ignored (fail closed: tool is not exposed)
    }
  }
  return descriptors;
}

export function dynamicManifestEntriesFromDescriptors(descriptors: readonly CliToolDescriptor[]): Array<{
  channels: Array<"telegram" | "pwa">;
  name: string;
  domain: "cli";
  toolset: "cli";
  risk: "low" | "medium" | "high";
  scopes: string[];
  requiresApproval: boolean;
  ownerScope: "personal";
  aliases: string[];
  keywords: string[];
}> {
  return descriptors.map((descriptor) => ({
    channels: ["telegram", "pwa"],
    name: descriptor.toolName,
    domain: "cli" as const,
    toolset: "cli",
    risk: descriptor.risk,
    scopes: ["host:exec"],
    requiresApproval: descriptor.requiresApproval,
    ownerScope: "personal" as const,
    aliases: [descriptor.actionName, `${descriptor.app}:${descriptor.actionName}`],
    keywords: descriptor.keywords,
  }));
}

export { detectBinary, getRecipeForRepoUrl, downloadBuffer, buildCliEnv, actionToolDescriptor };
