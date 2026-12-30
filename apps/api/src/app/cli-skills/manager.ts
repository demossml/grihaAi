import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { actionHash } from "@griha/secretary-core";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import type { HttpToolClient } from "@griha/http-client";
import {
  buildCoffee67SkillInput,
  cliSkillNameValid,
  convertMcpToolsToSkill,
  convertOpenApiToSkill,
  generateCliSkillPackage,
  hashCliSkillFiles,
  importApiSkillManifestToV2,
  nextCliSkillVersion,
  removeCliSkillPackage,
  writeCliSkillPackage,
  type ApiSkillManifest,
  type CapturedApiCall,
  type CliSkillManifestV2,
  type McpToolDescriptor,
  type SandboxReport,
  type SkillLimits,
  type SkillOperationV2,
  type SkillSourceType,
} from "@griha/skills";
import { CliSkillRuntime } from "./runtime.js";
import { cliSkillsV2Enabled } from "./pipeline.js";
import { SkillSandboxExecutor } from "./executor.js";

export interface CliSkillManagerOptions {
  root?: string;
  artifactsRoot?: string;
  defaultTimeoutMs?: number;
  defaultMaxOutputBytes?: number;
  httpClient?: HttpToolClient;
  executor?: SkillSandboxExecutor;
  now?: () => Date;
  testMode?: boolean;
  testBaseUrl?: string;
}

export interface CreateCliSkillInput {
  tenantId: string;
  userId: string;
  name?: string;
  displayName?: string;
  description?: string;
  secretRef?: string;
  authPlacement?: "bearer" | "header";
  authHeader?: string;
  baseUrl?: string;
  allowedHosts?: string[];
  operations?: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }>;
  calls?: CapturedApiCall[];
  version?: string;
  risk?: CliSkillManifestV2["risk"];
  limits?: Partial<SkillLimits>;
  scopeType?: "tenant" | "workspace" | "user";
  scopeId?: string;
  sourceType?: SkillSourceType;
  sourceMeta?: Record<string, unknown>;
}

export interface CliSkillSummary extends Record<string, unknown> {
  tenant_id: string;
  skill_name: string;
  version: string;
  scope_type: string;
  scope_id: string;
  display_name: string | null;
  description: string | null;
  risk: string;
  status: string;
  source_type: string;
  operations: Array<{ id: string; method: string; path: string; summary?: string; risk?: string; requires_approval?: boolean }>;
  operation_count: number;
  package_dir: string;
  package_hash: string;
  created_at: string;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function safeTenantDir(tenantId: string): string {
  const value = tenantId.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "");
  if (!value) throw new Error("invalid_tenant_id");
  return value;
}

function hashPackageDirectory(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const files: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const relative = path.relative(dir, full).split(path.sep).join("/");
        files[relative] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(dir);
  return hashCliSkillFiles(files);
}

function skillSummary(row: Record<string, unknown>): CliSkillSummary {
  const manifest = parseJson<CliSkillManifestV2 | null>(row.manifest_json, null);
  const operations = (manifest?.operations ?? []).map((op) => ({
    id: op.id,
    method: op.method,
    path: op.path,
    ...(op.summary ? { summary: op.summary } : {}),
    ...(op.risk ? { risk: op.risk } : {}),
    ...(op.requires_approval ? { requires_approval: true } : {}),
  }));
  return {
    tenant_id: String(row.tenant_id),
    skill_name: String(row.skill_name),
    version: String(row.version),
    scope_type: String(row.scope_type ?? "tenant"),
    scope_id: String(row.scope_id ?? ""),
    display_name: row.display_name ? String(row.display_name) : null,
    description: row.description ? String(row.description) : null,
    risk: manifest?.risk ?? "read_only",
    status: String(row.status),
    source_type: String(row.source_type ?? "explicit"),
    operations,
    operation_count: operations.length,
    package_dir: String(row.package_dir),
    package_hash: String(row.package_hash ?? row.content_hash ?? ""),
    created_at: String(row.created_at),
  };
}

/** A9-01: контекст пользователя для проверки области видимости навыка. */
export interface CliSkillScopeCtx {
  userId?: string;
  workspaceId?: string;
  userRole?: string;
}

export class CliSkillManager {
  readonly runtime: CliSkillRuntime;
  private readonly root: string;
  private readonly executor: SkillSandboxExecutor;
  private readonly now: () => Date;

  constructor(
    private readonly store: SecretaryStore,
    private readonly vault: AppSecretVault,
    opts: CliSkillManagerOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.runtime = new CliSkillRuntime(store, vault, {
      ...(opts.root ? { root: opts.root } : {}),
      ...(opts.artifactsRoot ? { artifactsRoot: opts.artifactsRoot } : {}),
      ...(opts.httpClient ? { httpClient: opts.httpClient } : {}),
      ...(opts.executor ? { executor: opts.executor } : {}),
      now: this.now,
      ...(opts.testMode !== undefined ? { testMode: opts.testMode } : {}),
      ...(opts.testBaseUrl !== undefined ? { testBaseUrl: opts.testBaseUrl } : {}),
    });
    this.root = this.runtime.root;
    this.executor = this.runtime.sandboxExecutor();
  }

  private v2Disabled(): Record<string, unknown> | null {
    return cliSkillsV2Enabled() ? null : { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "CLI skills v2 disabled by GRIHA_CLI_SKILLS_V2=0" };
  }

  private roleFor(userId: string, userRole?: string): string {
    return userRole ?? this.store.getUser(userId)?.role ?? "member";
  }

  private isAdmin(role: string): boolean {
    return role === "owner" || role === "admin";
  }

  private contextRole(ctx?: CliSkillScopeCtx): string | undefined {
    if (ctx?.userRole) return ctx.userRole;
    if (ctx?.userId) return this.store.getUser(ctx.userId)?.role;
    return undefined;
  }

  private isAdminContext(ctx?: CliSkillScopeCtx): boolean {
    const role = this.contextRole(ctx);
    return typeof role === "string" && this.isAdmin(role);
  }

  /**
   * F-01 / V4-18: workspace-scoped скиллы доступны только участникам workspace.
   * В модели хранения участник — владелец host_workspace (owner/admin тенанта
   * сохраняют доступ для администрирования).
   */
  private workspaceAccessAllowed(tenantId: string, ctx?: CliSkillScopeCtx): boolean {
    const workspaceId = ctx?.workspaceId?.trim();
    if (!workspaceId) return false;
    if (this.isAdminContext(ctx)) return true;
    const userId = ctx?.userId?.trim();
    if (!userId) return false;
    const workspace = this.store.getHostWorkspace(workspaceId, tenantId);
    return Boolean(workspace && workspace.userId === userId);
  }

  private packageRoot(tenantId: string, name: string, version: string): string {
    const target = path.resolve(this.root, safeTenantDir(tenantId), name, version);
    if (!target.startsWith(`${this.root}${path.sep}`)) throw new Error("invalid_skill_path");
    return target;
  }

  create(input: CreateCliSkillInput): Record<string, unknown> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    const calls = input.calls?.filter((call) => typeof call.url === "string") ?? [];
    const operations = input.operations ?? [];
    if (calls.length === 0 && operations.length === 0) {
      return { ok: false, error: "skill_source_required", message: "Нужны успешные captured HTTP calls или явный список operations." };
    }
    const requestedName = input.name?.trim() ?? "";
    const versionsBefore = requestedName ? this.store.listCliSkillVersions(input.tenantId, requestedName, true).map((row) => String(row.version)) : [];
    const version = input.version?.trim() || nextCliSkillVersion(versionsBefore);
    let pkg;
    try {
      pkg = generateCliSkillPackage({
        ...(input.name ? { name: input.name } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.description ? { description: input.description } : {}),
        ...(input.secretRef ? { secretRef: input.secretRef } : {}),
        ...(input.authPlacement ? { authPlacement: input.authPlacement } : {}),
        ...(input.authHeader ? { authHeader: input.authHeader } : {}),
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        ...(input.allowedHosts?.length ? { allowedHosts: input.allowedHosts } : {}),
        ...(operations.length ? { operations } : {}),
        ...(calls.length ? { calls } : {}),
        ...(input.risk ? { risk: input.risk } : {}),
        ...(input.limits ? { limits: input.limits } : {}),
        ...(input.sourceType ? { sourceType: input.sourceType } : {}),
        version,
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "skill_generation_failed" };
    }
    const name = pkg.manifest.name;
    if (!cliSkillNameValid(name)) return { ok: false, error: "invalid_skill_name" };
    // Recompute version when the name was inferred from the base URL.
    const existingAll = this.store.listCliSkillVersions(input.tenantId, name, true);
    const finalVersion = input.version?.trim() || nextCliSkillVersion(existingAll.map((row) => String(row.version)));
    if (finalVersion !== version) {
      try {
        pkg = generateCliSkillPackage({
          ...(input.name ? { name: input.name } : {}),
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.description ? { description: input.description } : {}),
          ...(input.secretRef ? { secretRef: input.secretRef } : {}),
          ...(input.authPlacement ? { authPlacement: input.authPlacement } : {}),
          ...(input.authHeader ? { authHeader: input.authHeader } : {}),
          ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
          ...(input.allowedHosts?.length ? { allowedHosts: input.allowedHosts } : {}),
          ...(operations.length ? { operations } : {}),
          ...(calls.length ? { calls } : {}),
          ...(input.risk ? { risk: input.risk } : {}),
          ...(input.limits ? { limits: input.limits } : {}),
          ...(input.sourceType ? { sourceType: input.sourceType } : {}),
          version: finalVersion,
        });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "skill_generation_failed" };
      }
    }
    const packageDir = this.packageRoot(input.tenantId, name, finalVersion);
    const contentHash = hashCliSkillFiles(pkg.files);
    try {
      writeCliSkillPackage(packageDir, pkg);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "skill_write_failed" };
    }
    const scopeType = input.scopeType ?? "tenant";
    const scopeId = input.scopeId ?? (scopeType === "user" ? input.userId : input.tenantId);
    this.store.upsertCliSkillVersion({
      tenantId: input.tenantId,
      skillName: name,
      version: finalVersion,
      scopeType,
      scopeId,
      displayName: pkg.manifest.display_name,
      description: pkg.manifest.description ?? "",
      manifestJson: JSON.stringify(pkg.manifest),
      toolYaml: pkg.files["tool.yaml"] ?? "",
      skillMd: pkg.files["SKILL.md"] ?? "",
      inputSchemaJson: JSON.stringify(Object.fromEntries(pkg.manifest.operations.map((op) => [op.id, op.input_schema]))),
      outputSchemaJson: JSON.stringify(Object.fromEntries(pkg.manifest.operations.map((op) => [op.id, op.output_schema]))),
      packageDir,
      entrypoint: path.join(packageDir, pkg.manifest.runtime.entrypoint),
      contentHash,
      packageHash: contentHash,
      sourceType: input.sourceType ?? pkg.manifest.provenance.source_type,
      sourceMetaJson: JSON.stringify(input.sourceMeta ?? { generator: "cli-skills", generator_version: 2, captures: calls.length, version: finalVersion }),
      status: "draft",
      createdBy: input.userId,
    });
    this.store.appendAudit({
      tenantId: input.tenantId,
      userId: input.userId,
      action: "skill.draft.created",
      targetType: "cli_skill",
      targetId: name,
      meta: { version: finalVersion, operations: pkg.manifest.operations.length, risk: pkg.manifest.risk, package_dir: packageDir, scope_type: scopeType },
    });
    const row = this.store.getCliSkillVersion(input.tenantId, name, finalVersion);
    return {
      ok: true,
      skill: row ? skillSummary(row) : { skill_name: name, version: finalVersion, status: "draft" },
      version: finalVersion,
      status: "draft",
      next_step: "skill_test",
      warnings: pkg.warnings,
    };
  }

  list(tenantId: string, ctx?: { userId?: string; workspaceId?: string; userRole?: string }): Record<string, unknown> {
    const inScope = (row: Record<string, unknown>): boolean => {
      const scopeType = String(row.scope_type ?? "tenant");
      if (scopeType === "tenant") return true;
      if (scopeType === "user") return Boolean(ctx?.userId) && String(row.scope_id ?? "") === ctx!.userId;
      if (scopeType === "workspace") {
        return Boolean(ctx?.workspaceId) && String(row.scope_id ?? "") === ctx!.workspaceId && this.workspaceAccessAllowed(tenantId, ctx);
      }
      return false;
    };
    // CLI-09: одна строка на навык — активная версия, иначе последняя неактивная (draft/tested/rejected).
    const latest = new Map<string, Record<string, unknown>>();
    const active = new Map<string, Record<string, unknown>>();
    for (const row of this.store.listAllCliSkillRows(tenantId)) {
      if (String(row.status ?? "") === "deleted" || !inScope(row)) continue;
      const skillName = String(row.skill_name ?? "");
      if (String(row.status ?? "") === "active") active.set(skillName, row);
      latest.set(skillName, row);
    }
    const items = [...latest.keys()]
      .sort((left, right) => left.localeCompare(right))
      .map((skillName) => skillSummary(active.get(skillName) ?? latest.get(skillName)!));
    return { ok: true, skills: items, count: items.length };
  }

  private scopeVisible(row: Record<string, unknown>, ctx: CliSkillScopeCtx | undefined, tenantId: string): boolean {
    if (this.isAdminContext(ctx)) return true;
    const scopeType = String(row.scope_type ?? "tenant");
    if (scopeType === "tenant") return true;
    if (scopeType === "user") return Boolean(ctx?.userId) && String(row.scope_id ?? "") === ctx!.userId;
    if (scopeType === "workspace") {
      return Boolean(ctx?.workspaceId) && String(row.scope_id ?? "") === ctx!.workspaceId && this.workspaceAccessAllowed(tenantId, ctx);
    }
    return false;
  }

  versions(tenantId: string, name: string, ctx?: CliSkillScopeCtx): Record<string, unknown> {
    if (!cliSkillNameValid(name)) return { ok: false, error: "validation-error", message: "invalid skill name" };
    const all = this.store.listCliSkillVersions(tenantId, name);
    const visible = all.filter((row) => this.scopeVisible(row, ctx, tenantId));
    if (all.length > 0 && visible.length === 0) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    const rows = visible.map(skillSummary);
    return { ok: true, skill_name: name, versions: rows, count: rows.length };
  }

  show(tenantId: string, name: string, version?: string, ctx?: CliSkillScopeCtx): Record<string, unknown> {
    if (!cliSkillNameValid(name)) return { ok: false, error: "validation-error", message: "invalid skill name" };
    const row = version
      ? this.store.getCliSkillVersion(tenantId, name, version)
      : (this.store.getActiveCliSkill(tenantId, name) ?? this.findVersionRow(tenantId, name));
    if (!row || !this.scopeVisible(row, ctx, tenantId)) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    const manifest = parseJson<CliSkillManifestV2 | null>(row.manifest_json, null);
    const ownOnly = ctx?.userRole !== "owner" && ctx?.userRole !== "admin";
    const userId = ownOnly ? ctx?.userId : undefined;
    return {
      ok: true,
      skill: skillSummary(row),
      manifest,
      tool_yaml: String(row.tool_yaml ?? ""),
      skill_md: String(row.skill_md ?? "").slice(0, 12_000),
      tests: this.store.listCliSkillTests(tenantId, name, String(row.version), 20),
      executions: this.store.listCliSkillExecutionsForSkill(tenantId, name, 10, userId),
      runs: this.store.listCliSkillRuns(tenantId, name, 10, userId),
    };
  }

  private findVersionRow(tenantId: string, name: string, version?: string): Record<string, unknown> | null {
    if (version) return this.store.getCliSkillVersion(tenantId, name, version);
    const rows = this.store.listCliSkillVersions(tenantId, name);
    return rows[0] ?? null;
  }

  async test(tenantId: string, userId: string, name: string, version?: string): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    if (!cliSkillNameValid(name)) return { ok: false, error: "validation-error", message: "invalid skill name" };
    const row = this.findVersionRow(tenantId, name, version);
    if (!row) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    await Promise.resolve();
    const rowVersion = String(row.version);
    const manifest = parseJson<CliSkillManifestV2 | null>(row.manifest_json, null);
    if (!manifest) return { ok: false, error: "validation-error", message: "invalid manifest" };
    const packageDir = String(row.package_dir ?? "");
    const entrypoint = String(row.entrypoint ?? "");
    if (!packageDir || !entrypoint || !fs.existsSync(entrypoint)) {
      this.store.updateCliSkillStatus(tenantId, name, rowVersion, "rejected");
      return { ok: false, error: "skill_entrypoint_missing", errorCode: "validation-error", status: "rejected" };
    }
    this.store.updateCliSkillStatus(tenantId, name, rowVersion, "testing");
    const onDiskHash = hashPackageDirectory(packageDir);
    const storedHash = String(row.package_hash ?? row.content_hash ?? "");
    const limits = {
      timeoutMs: Math.min(15_000, Math.max(1_000, manifest.limits.timeout_ms)),
      memoryMb: 256,
      maxOutputBytes: Math.min(512_000, Math.max(16_000, manifest.limits.max_output_bytes)),
    };
    const execCheck = async (caseName: string, args: string[]) => {
      const runOnce = () =>
        this.executor.runPackageCommand({
          packageDir,
          entrypoint,
          args,
          limits,
        });
      const interruptedResult = (r: Awaited<ReturnType<typeof runOnce>>): boolean => r.exitCode === null || r.errorCode === "missing_final_output";
      let result = await runOnce();
      const wasInterrupted = interruptedResult(result);
      let attempts = 1;
      // CLI-11: a killed/interrupted process gets one retry (it is not a failed assertion).
      if (wasInterrupted && result.ok !== true) {
        attempts = 2;
        result = await runOnce();
      }
      const passed = result.ok && result.output?.ok === true;
      this.store.recordCliSkillTest({
        testRunId: `skt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        tenantId,
        skillName: name,
        version: rowVersion,
        caseName,
        status: passed ? "passed" : "failed",
        exitCode: result.exitCode ?? undefined,
        reportJson: JSON.stringify({ output: result.output, error: result.error, errorCode: result.errorCode, interrupted: wasInterrupted, attempts, stdout: result.stdout.slice(0, 2000), stderr: result.stderr.slice(0, 2000), sandbox: result.sandbox }),
      });
      return {
        passed,
        exitCode: result.exitCode,
        output: result.output,
        error: result.error,
        errorCode: result.errorCode,
        interrupted: wasInterrupted,
        attempts,
        sandbox: result.sandbox,
        durationMs: result.durationMs,
      };
    };
    const validate = await execCheck("validate", ["--validate"]);
    const list = await execCheck("list", ["--list"]);
    const describe = await execCheck("describe", ["--describe"]);
    const selfTest = await execCheck("self_test", ["--self-test"]);
    const hashOk = Boolean(onDiskHash) && onDiskHash === storedHash;
    if (!hashOk) {
      this.store.recordCliSkillTest({
        testRunId: `skt_${Date.now()}_hash`,
        tenantId,
        skillName: name,
        version: rowVersion,
        caseName: "package_hash",
        status: "failed",
        reportJson: JSON.stringify({ expected: storedHash, actual: onDiskHash }),
      });
    }
    const describeOps = Array.isArray(describe.output?.operations) ? (describe.output!.operations as Array<Record<string, unknown>>) : [];
    const schemasOk =
      describeOps.length === manifest.operations.length &&
      manifest.operations.every((op) => {
        const found = describeOps.find((item) => item.id === op.id);
        return Boolean(found && found.input_schema && found.output_schema);
      });
    const listOps = Array.isArray(list.output?.operations) ? (list.output!.operations as unknown[]) : [];
    const listOk = listOps.length === manifest.operations.length;
    const passed = validate.passed && list.passed && describe.passed && selfTest.passed && hashOk && schemasOk && listOk;
    const report = {
      passed,
      checks: {
        package_hash: { passed: hashOk, expected: storedHash, actual: onDiskHash },
        validate,
        list: { ...list, passed: list.passed && listOk, operationCount: listOps.length },
        describe: { ...describe, passed: describe.passed && schemasOk },
        self_test: selfTest,
      },
      sandbox: selfTest.sandbox as SandboxReport,
      testedAt: this.now().toISOString(),
    };
    const status = passed ? "tested" : "rejected";
    this.store.updateCliSkillStatus(tenantId, name, rowVersion, status, JSON.stringify(report));
    this.store.appendAudit({
      tenantId,
      userId,
      action: passed ? "skill.test.passed" : "skill.test.failed",
      targetType: "cli_skill",
      targetId: name,
      meta: { version: rowVersion, status, checks: Object.fromEntries(Object.entries(report.checks).map(([key, value]) => [key, Boolean((value as { passed?: boolean }).passed)])) },
    });
    return { ok: passed, skill_name: name, version: rowVersion, status, report };
  }

  activate(tenantId: string, userId: string, name: string, version?: string, opts: { userRole?: string; approvalId?: string } = {}): Record<string, unknown> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    if (!cliSkillNameValid(name)) return { ok: false, error: "validation-error", message: "invalid skill name" };
    const row = this.findVersionRow(tenantId, name, version);
    if (!row) return { ok: false, error: "skill-version-not-found", errorCode: "skill-version-not-found" };
    if (String(row.status) === "deleted") return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    const manifest = parseJson<CliSkillManifestV2 | null>(row.manifest_json, null);
    const role = this.roleFor(userId, opts.userRole);
    const mustApprove = manifest ? manifest.risk !== "read_only" : false;
    const approvalId = typeof opts.approvalId === "string" ? opts.approvalId.trim() : "";
    // V4-14 / D7: активация write/mixed-навыка — всегда только owner/admin.
    // approvalId подтверждает конкретное действие, но не заменяет роль.
    if (mustApprove && !this.isAdmin(role)) {
      if (approvalId) {
        const pending = this.validateActivationApproval(tenantId, userId, name, String(row.version), approvalId);
        if (pending.error) return pending.error;
        return { ok: false, error: "forbidden", errorCode: "forbidden", message: "activating write/mixed skill requires owner/admin" };
      }
      return { ok: false, error: "approval-required", errorCode: "approval-required", message: "activating write/mixed skill requires owner/admin approval" };
    }
    if (String(row.status) === "active") {
      if (approvalId && mustApprove) {
        const pending = this.validateActivationApproval(tenantId, userId, name, String(row.version), approvalId);
        if (pending.error) return pending.error;
        if (!this.store.consumeApproval(pending.approvalId!, pending.expected!)) {
          return { ok: false, error: "approval-not-found", errorCode: "approval-not-found" };
        }
      }
      return { ok: true, skill: skillSummary(row), version: String(row.version), alreadyActive: true };
    }
    if (String(row.status) !== "tested") {
      return { ok: false, error: "skill-not-tested", errorCode: "skill-not-tested", message: `version status is ${String(row.status)}; run skill_test first` };
    }
    if (!manifest) return { ok: false, error: "validation-error", message: "invalid manifest" };
    if (!mustApprove && !this.isAdmin(role) && String(row.created_by ?? "") !== userId) {
      return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "not allowed to activate this skill" };
    }
    // V4-32: approval проверяется заранее, но расходуется только после проверок пакета,
    // чтобы сбой валидации (hash mismatch / missing files) не сжигал одобрение.
    let pendingApproval: { approvalId: string; expected: string } | undefined;
    if (mustApprove && approvalId) {
      const pending = this.validateActivationApproval(tenantId, userId, name, String(row.version), approvalId);
      if (pending.error) return pending.error;
      pendingApproval = { approvalId: pending.approvalId!, expected: pending.expected! };
    }
    const packageDir = String(row.package_dir ?? "");
    const entrypoint = String(row.entrypoint ?? "");
    const onDiskHash = hashPackageDirectory(packageDir);
    const storedHash = String(row.package_hash ?? row.content_hash ?? "");
    if (!onDiskHash || !fs.existsSync(entrypoint)) return { ok: false, error: "validation-error", message: "package files missing" };
    if (onDiskHash !== storedHash) return { ok: false, error: "validation-error", message: "package hash mismatch" };
    if (pendingApproval && !this.store.consumeApproval(pendingApproval.approvalId, pendingApproval.expected)) {
      return { ok: false, error: "approval-not-found", errorCode: "approval-not-found" };
    }
    const previous = this.store.getActiveCliSkill(tenantId, name);
    const rowVersion = String(row.version);
    this.store.activateCliSkillVersion(tenantId, name, rowVersion);
    this.store.appendAudit({
      tenantId,
      userId,
      action: "skill.activated",
      targetType: "cli_skill",
      targetId: name,
      meta: { version: rowVersion, risk: manifest.risk, superseded: previous ? String(previous.version) : null },
    });
    const active = this.store.getActiveCliSkill(tenantId, name);
    return {
      ok: true,
      skill: active ? skillSummary(active) : skillSummary(row),
      version: rowVersion,
      ...(previous && String(previous.version) !== rowVersion ? { superseded: String(previous.version) } : {}),
    };
  }

  private validateActivationApproval(
    tenantId: string,
    userId: string,
    name: string,
    version: string,
    approvalId: string,
  ): { error: Record<string, unknown> | null; approvalId?: string; expected?: string } {
    const expected = actionHash({ scope: "skill_route", tool: "skill_activate", payload: { skillName: name, version } });
    const approval = this.store.getApproval(approvalId);
    const expiresAtMs = approval?.expiresAt ? Date.parse(String(approval.expiresAt)) : NaN;
    const expired = approval?.expiresAt ? (!Number.isFinite(expiresAtMs) || expiresAtMs <= this.now().getTime()) : false;
    if (!approval || approval.tenantId !== tenantId || approval.userId !== userId || approval.toolName !== "skill_activate" || approval.status !== "approved" || expired) {
      return { error: { ok: false, error: "approval-not-found", errorCode: "approval-not-found" } };
    }
    if (approval.actionHash !== expected) {
      return { error: { ok: false, error: "approval-invalid", errorCode: "approval-invalid", message: "approval payload does not match this activation" } };
    }
    return { error: null, approvalId: approval.id, expected };
  }

  rollback(tenantId: string, userId: string, name: string, version?: string, opts: { userRole?: string } = {}): Record<string, unknown> {
    if (!cliSkillNameValid(name)) return { ok: false, error: "validation-error", message: "invalid skill name" };
    const role = this.roleFor(userId, opts.userRole);
    if (!this.isAdmin(role)) return { ok: false, error: "forbidden", errorCode: "forbidden", message: "rollback requires owner/admin" };
    const active = this.store.getActiveCliSkill(tenantId, name);
    if (!active) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    const target = version
      ? this.store.getCliSkillVersion(tenantId, name, version)
      : this.store.getPreviousCliSkillVersion(tenantId, name, String(active.version));
    if (!target) return { ok: false, error: "skill-version-not-found", errorCode: "skill-version-not-found" };
    const status = String(target.status);
    if (!["superseded", "tested", "deprecated", "active"].includes(status)) {
      return { ok: false, error: "validation-error", message: `version status ${status} cannot be activated` };
    }
    const targetVersion = String(target.version);
    if (targetVersion === String(active.version)) return { ok: true, skill: skillSummary(active), version: targetVersion, alreadyActive: true };
    const manifest = parseJson<CliSkillManifestV2 | null>(target.manifest_json, null);
    if (!manifest) return { ok: false, error: "validation-error", message: "invalid manifest" };
    const packageDir = String(target.package_dir ?? "");
    const entrypoint = String(target.entrypoint ?? "");
    const onDiskHash = hashPackageDirectory(packageDir);
    const storedHash = String(target.package_hash ?? target.content_hash ?? "");
    if (!onDiskHash || !fs.existsSync(entrypoint)) return { ok: false, error: "validation-error", message: "package files missing" };
    if (onDiskHash !== storedHash) return { ok: false, error: "validation-error", message: "package hash mismatch" };
    this.store.activateCliSkillVersion(tenantId, name, targetVersion);
    this.store.appendAudit({
      tenantId,
      userId,
      action: "skill.rolled_back",
      targetType: "cli_skill",
      targetId: name,
      meta: { from: String(active.version), to: targetVersion },
    });
    const activeAfter = this.store.getActiveCliSkill(tenantId, name);
    return { ok: true, skill: activeAfter ? skillSummary(activeAfter) : skillSummary(target), version: targetVersion, rolledBackFrom: String(active.version) };
  }

  delete(tenantId: string, userId: string, name: string, opts: { userRole?: string } = {}): Record<string, unknown> {
    if (!cliSkillNameValid(name)) return { ok: false, error: "validation-error", message: "invalid skill name" };
    const role = this.roleFor(userId, opts.userRole);
    if (!this.isAdmin(role)) return { ok: false, error: "forbidden", errorCode: "forbidden", message: "delete requires owner/admin" };
    const versions = this.store.listCliSkillVersions(tenantId, name);
    if (versions.length === 0) return { ok: false, error: "skill-not-found", errorCode: "skill-not-found" };
    // Cancel pending/paused executions for this skill before deleting packages.
    const paused = this.store.listCliSkillExecutions(tenantId, { skillName: name, status: "paused", limit: 200 });
    const cancelledExecutions: string[] = [];
    for (const execution of paused) {
      const executionId = String(execution.execution_id);
      const approval = this.store.getPendingCliSkillApproval(executionId);
      if (approval) this.store.decideCliSkillApproval(String(approval.approval_id), "rejected", userId);
      for (const entry of this.store.listCliSkillExecutionLog(executionId)) {
        if (["pending", "executing"].includes(String(entry.state))) {
          this.store.markCliSkillLogState({ executionId, seq: Number(entry.seq), state: "error", errorCode: "skill_deleted" });
        }
      }
      this.store.updateCliSkillExecution(executionId, { status: "rejected", errorCode: "skill_deleted", finishedAt: this.now().toISOString() });
      cancelledExecutions.push(executionId);
    }
    const removedPaths: string[] = [];
    for (const row of versions) {
      const packageDir = String(row.package_dir ?? "");
      if (!packageDir) continue;
      const resolved = path.resolve(packageDir);
      if (!resolved.startsWith(`${this.root}${path.sep}`)) continue;
      if (removeCliSkillPackage(resolved)) removedPaths.push(resolved);
    }
    // Remove the now-empty per-skill directory so deletion leaves no orphan scaffolding.
    const skillDir = path.resolve(this.root, safeTenantDir(tenantId), name);
    if (skillDir.startsWith(`${this.root}${path.sep}`) && fs.existsSync(skillDir)) {
      try {
        if (fs.readdirSync(skillDir).length === 0) fs.rmdirSync(skillDir);
      } catch {
        /* best effort */
      }
    }
    this.store.markCliSkillsDeleted(tenantId, name);
    this.store.appendAudit({
      tenantId,
      userId,
      action: "skill.deleted",
      targetType: "cli_skill",
      targetId: name,
      meta: { versions: versions.map((row) => String(row.version)), removed_paths: removedPaths, cancelled_executions: cancelledExecutions },
    });
    return {
      ok: true,
      deleted: true,
      skill_name: name,
      versions: versions.map((row) => String(row.version)),
      removed_paths: removedPaths,
      cancelled_executions: cancelledExecutions,
    };
  }

  prune(tenantId: string, userId: string, opts: { keepSuperseded?: number; draftTtlDays?: number; executionTtlHours?: number; retentionDays?: number; now?: Date } = {}): Record<string, unknown> {
    const nowMs = (opts.now ?? this.now()).getTime();
    const keep = Math.max(0, opts.keepSuperseded ?? Number(process.env.GRIHA_SKILL_KEEP_SUPERSEDED ?? 3));
    const draftTtlDays = opts.draftTtlDays ?? Number(process.env.GRIHA_SKILL_DRAFT_TTL_DAYS ?? 7);
    const retentionDays = opts.retentionDays ?? Number(process.env.GRIHA_SKILL_RETENTION_DAYS ?? 30);
    const executionTtlHours = opts.executionTtlHours ?? 24;
    const rows = this.store.listAllCliSkillRows(tenantId);
    const prunedVersions: Array<{ name: string; version: string; status: string }> = [];
    const removedPaths: string[] = [];
    const removeVersion = (row: Record<string, unknown>) => {
      const packageDir = String(row.package_dir ?? "");
      if (packageDir) {
        const resolved = path.resolve(packageDir);
        if (resolved.startsWith(`${this.root}${path.sep}`) && removeCliSkillPackage(resolved)) removedPaths.push(resolved);
      }
      this.store.deleteCliSkillVersionRow(tenantId, String(row.skill_name), String(row.version));
      prunedVersions.push({ name: String(row.skill_name), version: String(row.version), status: String(row.status) });
    };
    // 1. Keep only the newest N superseded/deprecated versions per skill.
    const groups = new Map<string, Array<Record<string, unknown>>>();
    for (const row of rows) {
      const name = String(row.skill_name);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name)!.push(row);
    }
    for (const group of groups.values()) {
      const oldActive = group
        .filter((row) => ["superseded", "deprecated"].includes(String(row.status)))
        .sort((a, b) => Number(b.rowid ?? 0) - Number(a.rowid ?? 0));
      for (const row of oldActive.slice(keep)) removeVersion(row);
    }
    // 2. Expire stale drafts/rejected versions.
    const draftCutoff = new Date(nowMs - draftTtlDays * 24 * 60 * 60_000).toISOString();
    for (const row of rows) {
      if (!["draft", "rejected", "testing"].includes(String(row.status))) continue;
      if (String(row.updated_at ?? row.created_at ?? "") < draftCutoff) removeVersion(row);
    }
    // 3. Hard-delete long-deleted rows.
    if (retentionDays >= 0) {
      const retentionCutoff = new Date(nowMs - retentionDays * 24 * 60 * 60_000).toISOString();
      for (const row of rows) {
        if (String(row.status) !== "deleted") continue;
        if (String(row.updated_at ?? row.created_at ?? "") < retentionCutoff) {
          this.store.deleteCliSkillVersionRow(tenantId, String(row.skill_name), String(row.version));
          prunedVersions.push({ name: String(row.skill_name), version: String(row.version), status: "deleted_purged" });
        }
      }
    }
    // 4. Expire paused executions.
    const executionCutoff = new Date(nowMs - executionTtlHours * 60 * 60_000).toISOString();
    const expiredExecutions = this.store.expirePendingCliSkillExecutions(tenantId, executionCutoff);
    this.store.appendAudit({
      tenantId,
      userId,
      action: "skill.pruned",
      targetType: "cli_skill",
      targetId: "prune",
      meta: { pruned_versions: prunedVersions.length, removed_paths: removedPaths.length, expired_executions: expiredExecutions.length, keep_superseded: keep },
    });
    return {
      ok: true,
      pruned_versions: prunedVersions,
      removed_paths: removedPaths,
      expired_executions: expiredExecutions.map((row) => String(row.execution_id)),
    };
  }

  createFromOpenApi(input: {
    tenantId: string;
    userId: string;
    spec: unknown;
    baseUrl?: string;
    name?: string;
    displayName?: string;
    secretRef?: string;
    allowedHosts?: string[];
    authPlacement?: "bearer" | "header";
    authHeader?: string;
    scopeType?: "tenant" | "workspace" | "user";
    scopeId?: string;
  }): Record<string, unknown> {
    let converted;
    try {
      converted = convertOpenApiToSkill({
        spec: input.spec,
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.secretRef ? { secretRef: input.secretRef } : {}),
        ...(input.allowedHosts?.length ? { allowedHosts: input.allowedHosts } : {}),
      });
    } catch (error) {
      return { ok: false, error: "validation-error", errorCode: "validation-error", message: error instanceof Error ? error.message : "openapi_conversion_failed" };
    }
    const created = this.create({
      tenantId: input.tenantId,
      userId: input.userId,
      name: converted.name,
      displayName: converted.displayName,
      baseUrl: converted.baseUrl,
      allowedHosts: converted.allowedHosts,
      ...(converted.secretRef ? { secretRef: converted.secretRef } : {}),
      ...(input.authPlacement ? { authPlacement: input.authPlacement } : {}),
      ...(input.authHeader ? { authHeader: input.authHeader } : {}),
      operations: converted.operations,
      sourceType: "openapi",
      sourceMeta: { connector: "openapi", operations: converted.operations.length, warnings: converted.warnings },
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
    });
    return { ...created, ...(converted.warnings.length ? { warnings: converted.warnings } : {}) };
  }

  createFromMcp(input: {
    tenantId: string;
    userId: string;
    tools: McpToolDescriptor[];
    baseUrl: string;
    pathPrefix?: string;
    name?: string;
    displayName?: string;
    secretRef?: string;
    allowedHosts?: string[];
    scopeType?: "tenant" | "workspace" | "user";
    scopeId?: string;
  }): Record<string, unknown> {
    let converted;
    try {
      converted = convertMcpToolsToSkill({
        tools: input.tools,
        baseUrl: input.baseUrl,
        ...(input.pathPrefix ? { pathPrefix: input.pathPrefix } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.secretRef ? { secretRef: input.secretRef } : {}),
        ...(input.allowedHosts?.length ? { allowedHosts: input.allowedHosts } : {}),
      });
    } catch (error) {
      return { ok: false, error: "validation-error", errorCode: "validation-error", message: error instanceof Error ? error.message : "mcp_conversion_failed" };
    }
    const created = this.create({
      tenantId: input.tenantId,
      userId: input.userId,
      name: converted.name,
      displayName: converted.displayName,
      baseUrl: converted.baseUrl,
      allowedHosts: converted.allowedHosts,
      ...(converted.secretRef ? { secretRef: converted.secretRef } : {}),
      operations: converted.operations,
      sourceType: "mcp",
      sourceMeta: { connector: "mcp", tools: input.tools.length, warnings: converted.warnings },
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
    });
    return { ...created, ...(converted.warnings.length ? { warnings: converted.warnings } : {}) };
  }

  importApiSkillManifest(input: { tenantId: string; userId: string; manifest: ApiSkillManifest; scopeType?: "tenant" | "workspace" | "user"; scopeId?: string }): Record<string, unknown> {
    const converted = importApiSkillManifestToV2(input.manifest);
    return this.create({
      tenantId: input.tenantId,
      userId: input.userId,
      name: converted.name,
      displayName: converted.displayName,
      baseUrl: converted.baseUrl,
      allowedHosts: converted.allowedHosts,
      ...(converted.secretRef ? { secretRef: converted.secretRef } : {}),
      operations: converted.operations,
      sourceType: "import",
      sourceMeta: { connector: "api-skill-v1-import" },
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
    });
  }

  /** Migration path for 6.7 Coffee: expose built-in coffee tools as a universal CLI skill `coffee67`. */
  seedCoffeeSkill(input: { tenantId: string; userId: string; baseUrl?: string; secretRef?: string; scopeType?: "tenant" | "workspace" | "user"; scopeId?: string }): Record<string, unknown> {
    const coffee = buildCoffee67SkillInput({ ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}), ...(input.secretRef ? { secretRef: input.secretRef } : {}) });
    return this.create({
      tenantId: input.tenantId,
      userId: input.userId,
      name: coffee.name,
      displayName: coffee.displayName,
      baseUrl: coffee.baseUrl,
      allowedHosts: coffee.allowedHosts,
      ...(coffee.secretRef ? { secretRef: coffee.secretRef } : {}),
      operations: coffee.operations,
      sourceType: "explicit",
      sourceMeta: { connector: "coffee67", migrated_from: ["coffee_sales_sellers", "coffee_timesheet_get", "coffee_timesheet_periods", "coffee_timesheet_status"] },
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
    });
  }

  // ---- Runtime delegation ----

  async run(input: {
    tenantId: string;
    userId: string;
    userRole?: string;
    workspaceId?: string;
    name: string;
    operation: string;
    params?: Record<string, unknown>;
    version?: string;
    timeoutMs?: number;
    idempotencyKey?: string;
    parentExecutionId?: string;
    subagentRunId?: string;
    signal?: AbortSignal;
  }): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    const role = this.roleFor(input.userId, input.userRole);
    if (input.workspaceId && !this.workspaceAccessAllowed(input.tenantId, { userId: input.userId, userRole: role, workspaceId: input.workspaceId })) {
      return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "skill is outside current scope" };
    }
    return this.runtime.runOperation({
      tenantId: input.tenantId,
      userId: input.userId,
      userRole: role,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      skillName: input.name,
      operation: input.operation,
      ...(input.params ? { params: input.params } : {}),
      ...(input.version ? { version: input.version } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.subagentRunId ? { subagentRunId: input.subagentRunId } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  async runCode(input: {
    tenantId: string;
    userId: string;
    userRole?: string;
    workspaceId?: string;
    code: string;
    input?: Record<string, unknown>;
    timeoutMs?: number;
    idempotencyKey?: string;
    parentExecutionId?: string;
    subagentRunId?: string;
    signal?: AbortSignal;
  }): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    const role = this.roleFor(input.userId, input.userRole);
    if (input.workspaceId && !this.workspaceAccessAllowed(input.tenantId, { userId: input.userId, userRole: role, workspaceId: input.workspaceId })) {
      return { ok: false, error: "policy-denied", errorCode: "policy-denied", message: "skill is outside current scope" };
    }
    return this.runtime.runCode({
      tenantId: input.tenantId,
      userId: input.userId,
      userRole: role,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      code: input.code,
      ...(input.input ? { input: input.input } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.subagentRunId ? { subagentRunId: input.subagentRunId } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  async approveExecution(input: { tenantId: string; userId: string; userRole?: string; executionId: string }): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    return this.runtime.approveExecution({
      tenantId: input.tenantId,
      userId: input.userId,
      userRole: this.roleFor(input.userId, input.userRole),
      executionId: input.executionId,
    });
  }

  async rejectExecution(input: { tenantId: string; userId: string; userRole?: string; executionId: string; reason?: string }): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    return this.runtime.rejectExecution({
      tenantId: input.tenantId,
      userId: input.userId,
      userRole: this.roleFor(input.userId, input.userRole),
      executionId: input.executionId,
      ...(input.reason ? { reason: input.reason } : {}),
    });
  }

  async rollbackExecution(input: { tenantId: string; userId: string; userRole?: string; executionId: string }): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    return this.runtime.rollbackExecution({
      tenantId: input.tenantId,
      userId: input.userId,
      userRole: this.roleFor(input.userId, input.userRole),
      executionId: input.executionId,
    });
  }

  executionDetails(tenantId: string, executionId: string): Record<string, unknown> | null {
    return this.runtime.executionDetails(tenantId, executionId);
  }

  listExecutions(tenantId: string, filters: { skillName?: string; status?: string; limit?: number } = {}): Record<string, unknown> {
    const rows = this.store.listCliSkillExecutions(tenantId, filters);
    return { ok: true, executions: rows, count: rows.length };
  }

  saveSnippet(input: { tenantId: string; userId: string; name: string; description?: string; code: string; inputSchema?: Record<string, unknown>; connectors?: string[] }): Record<string, unknown> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    return this.runtime.saveSnippet(input);
  }

  listSnippets(tenantId: string): Record<string, unknown> {
    return this.runtime.listSnippets(tenantId);
  }

  async runSnippet(input: { tenantId: string; userId: string; userRole?: string; name: string; input?: Record<string, unknown>; signal?: AbortSignal }): Promise<Record<string, unknown>> {
    const disabled = this.v2Disabled();
    if (disabled) return disabled;
    return this.runtime.runSnippet({
      tenantId: input.tenantId,
      userId: input.userId,
      userRole: this.roleFor(input.userId, input.userRole),
      name: input.name,
      ...(input.input ? { input: input.input } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }
}
