import { Hono, type Context } from "hono";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import type { HttpToolClient } from "@griha/http-client";
import type { CapturedApiCall, SkillOperationV2 } from "@griha/skills";
import { CliSkillManager } from "../../app/cli-skills/manager.js";
import type { SkillSandboxExecutor } from "../../app/cli-skills/executor.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export interface CliSkillRoutesOptions {
  secretVault?: AppSecretVault;
  httpClient?: HttpToolClient;
  now?: () => Date;
  root?: string;
  artifactsRoot?: string;
  executor?: SkillSandboxExecutor;
  manager?: CliSkillManager;
  testMode?: boolean;
  testBaseUrl?: string;
}

function isAdmin(user: { role: string }): boolean {
  return user.role === "owner" || user.role === "admin";
}

function statusFor(result: Record<string, unknown>): number {
  if (result.ok === true) return 200;
  const error = String(result.error ?? "");
  if (error === "forbidden" || error === "policy-denied" || error === "permission_denied" || error === "approval-invalid") return 403;
  if (error === "skill-not-found" || error === "skill-version-not-found" || error === "execution-not-found" || error === "approval-not-found") return 404;
  // V4-33/D20: approval-required (например, активация write-навыка) — 409;
  // paused write-execution сохраняет свой статус 200 (клиент ждёт executionId/approval).
  if (error === "skill-not-tested" || error === "idempotency-conflict" || (error === "approval-required" && result.status !== "paused")) return 409;
  if (error === "validation-error") return 400;
  return 200;
}

function assertWorkspaceAccess(store: SecretaryStore, user: { id: string; tenantId: string; role: string }, workspaceId: string | undefined): void {
  if (!workspaceId) return;
  const workspace = store.getHostWorkspace(workspaceId, user.tenantId);
  if (!workspace || (!isAdmin(user) && workspace.userId !== user.id)) {
    throw new AppError(403, "workspace_forbidden");
  }
}

function parseOperations(value: unknown): Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }> {
  if (!Array.isArray(value)) return [];
  const out: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }> = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.method !== "string" || typeof item.path !== "string") continue;
    const method = item.method.toUpperCase() as SkillOperationV2["method"];
    const write = method !== "GET" && method !== "HEAD";
    out.push({
      id: item.id,
      method,
      path: item.path,
      ...(typeof item.summary === "string" ? { summary: item.summary } : {}),
      ...(item.input_schema && typeof item.input_schema === "object" ? { input_schema: item.input_schema as Record<string, unknown> } : {}),
      ...(item.output_schema && typeof item.output_schema === "object" ? { output_schema: item.output_schema as Record<string, unknown> } : {}),
      ...(item.risk === "write" || item.risk === "read_only" ? { risk: item.risk } : {}),
      ...(typeof item.revert_ref === "string" ? { revert_ref: item.revert_ref } : {}),
      ...(typeof item.cache_ttl_sec === "number" ? { cache_ttl_sec: item.cache_ttl_sec } : {}),
      ...(item.idempotency_key === "required" || item.idempotency_key === "optional" ? { idempotency_key: item.idempotency_key } : {}),
      ...(write ? { requires_approval: true } : {}),
    });
  }
  return out;
}

export function createCliSkillRoutes(store: SecretaryStore, options: CliSkillRoutesOptions = {}): Hono {
  const app = new Hono();
  const manager = options.manager ?? (options.secretVault
    ? new CliSkillManager(store, options.secretVault, {
        ...(options.root ? { root: options.root } : {}),
        ...(options.artifactsRoot ? { artifactsRoot: options.artifactsRoot } : {}),
        ...(options.httpClient ? { httpClient: options.httpClient } : {}),
        ...(options.executor ? { executor: options.executor } : {}),
        ...(options.now ? { now: options.now } : {}),
        ...(options.testMode !== undefined ? { testMode: options.testMode } : {}),
        ...(options.testBaseUrl !== undefined ? { testBaseUrl: options.testBaseUrl } : {}),
      })
    : null);
  if (!manager) {
    app.all("*", (c) => appErrorResponse(new AppError(503, "cli_skills_unavailable", { message: "CLI skill runtime is not configured" })));
    return app;
  }

  const respond = (c: Context, result: Record<string, unknown>, successStatus?: number) => {
    const status = statusFor(result);
    return c.json(result, (status === 200 && result.ok === true && successStatus ? successStatus : status) as 200);
  };

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const workspaceId = c.req.query("workspaceId") ? String(c.req.query("workspaceId")) : undefined;
      assertWorkspaceAccess(store, user, workspaceId);
      return c.json(manager.list(user.tenantId, { userId: user.id, userRole: user.role, ...(workspaceId ? { workspaceId } : {}) }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/snippets", (c) => {
    try {
      const user = appUser(c);
      return c.json(manager.listSnippets(user.tenantId));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/snippets", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = manager.saveSnippet({
        tenantId: user.tenantId,
        userId: user.id,
        name: typeof body.name === "string" ? body.name : "",
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        code: typeof body.code === "string" ? body.code : "",
        ...(body.inputSchema && typeof body.inputSchema === "object" && !Array.isArray(body.inputSchema) ? { inputSchema: body.inputSchema as Record<string, unknown> } : {}),
        ...(Array.isArray(body.connectors) ? { connectors: body.connectors.filter((item): item is string => typeof item === "string") } : {}),
      });
      return respond(c, result, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/snippets/:name/run", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = await manager.runSnippet({
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        name: c.req.param("name"),
        ...(body.input && typeof body.input === "object" && !Array.isArray(body.input) ? { input: body.input as Record<string, unknown> } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/draft", async (c) => {
    try {
      const user = appUser(c);
      if (!isAdmin(user)) throw new AppError(403, "forbidden");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      if (body.source === "openapi") {
        if (!body.spec || typeof body.spec !== "object") throw new AppError(400, "validation-error", { message: "spec is required for OpenAPI source" });
        const result = manager.createFromOpenApi({
          tenantId: user.tenantId,
          userId: user.id,
          spec: body.spec,
          ...(typeof body.baseUrl === "string" && body.baseUrl.trim() ? { baseUrl: body.baseUrl.trim() } : {}),
          ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
          ...(typeof body.displayName === "string" && body.displayName.trim() ? { displayName: body.displayName.trim() } : {}),
          ...(typeof body.secretRef === "string" && body.secretRef.trim() ? { secretRef: body.secretRef.trim() } : {}),
          ...(Array.isArray(body.allowedHosts) ? { allowedHosts: body.allowedHosts.filter((host): host is string => typeof host === "string" && host.length > 0) } : {}),
          ...(body.authPlacement === "header" || body.authPlacement === "bearer" ? { authPlacement: body.authPlacement } : {}),
          ...(typeof body.authHeader === "string" && body.authHeader.trim() ? { authHeader: body.authHeader.trim() } : {}),
          ...(body.scopeType === "tenant" || body.scopeType === "workspace" || body.scopeType === "user" ? { scopeType: body.scopeType } : {}),
          ...(typeof body.scopeId === "string" && body.scopeId.trim() ? { scopeId: body.scopeId.trim() } : {}),
        });
        return respond(c, result, 201);
      }
      if (body.source === "mcp") {
        if (!Array.isArray(body.tools) || typeof body.baseUrl !== "string") throw new AppError(400, "validation-error", { message: "tools and baseUrl are required for MCP source" });
        const result = manager.createFromMcp({
          tenantId: user.tenantId,
          userId: user.id,
          tools: body.tools as Array<{ name: string; description?: string; inputSchema?: Record<string, unknown>; risk?: "read_only" | "write" }>,
          baseUrl: body.baseUrl,
          ...(typeof body.pathPrefix === "string" ? { pathPrefix: body.pathPrefix } : {}),
          ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
          ...(typeof body.displayName === "string" && body.displayName.trim() ? { displayName: body.displayName.trim() } : {}),
          ...(typeof body.secretRef === "string" && body.secretRef.trim() ? { secretRef: body.secretRef.trim() } : {}),
          ...(Array.isArray(body.allowedHosts) ? { allowedHosts: body.allowedHosts.filter((host): host is string => typeof host === "string" && host.length > 0) } : {}),
          ...(body.scopeType === "tenant" || body.scopeType === "workspace" || body.scopeType === "user" ? { scopeType: body.scopeType } : {}),
          ...(typeof body.scopeId === "string" && body.scopeId.trim() ? { scopeId: body.scopeId.trim() } : {}),
        });
        return respond(c, result, 201);
      }
      if (body.source === "import") {
        if (!body.manifest || typeof body.manifest !== "object") throw new AppError(400, "validation-error", { message: "manifest is required for import source" });
        const result = manager.importApiSkillManifest({
          tenantId: user.tenantId,
          userId: user.id,
          manifest: body.manifest as import("@griha/skills").ApiSkillManifest,
        });
        return respond(c, result, 201);
      }
      const operations = parseOperations(body.operations);
      const calls = Array.isArray(body.calls) ? body.calls.filter((call): call is CapturedApiCall => Boolean(call) && typeof call === "object" && !Array.isArray(call)) : [];
      const result = manager.create({
        tenantId: user.tenantId,
        userId: user.id,
        ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
        ...(typeof body.displayName === "string" && body.displayName.trim() ? { displayName: body.displayName.trim() } : {}),
        ...(typeof body.description === "string" && body.description.trim() ? { description: body.description.trim() } : {}),
        ...(typeof body.secretRef === "string" && body.secretRef.trim() ? { secretRef: body.secretRef.trim() } : {}),
        ...(body.authPlacement === "header" || body.authPlacement === "bearer" ? { authPlacement: body.authPlacement } : {}),
        ...(typeof body.authHeader === "string" && body.authHeader.trim() ? { authHeader: body.authHeader.trim() } : {}),
        ...(typeof body.baseUrl === "string" && body.baseUrl.trim() ? { baseUrl: body.baseUrl.trim() } : {}),
        ...(Array.isArray(body.allowedHosts) ? { allowedHosts: body.allowedHosts.filter((host): host is string => typeof host === "string" && host.length > 0) } : {}),
        ...(operations.length ? { operations } : {}),
        ...(calls.length ? { calls } : {}),
        ...(body.scopeType === "tenant" || body.scopeType === "workspace" || body.scopeType === "user" ? { scopeType: body.scopeType } : {}),
        ...(typeof body.scopeId === "string" && body.scopeId.trim() ? { scopeId: body.scopeId.trim() } : {}),
        ...(typeof body.sourceType === "string" ? { sourceType: body.sourceType as "captures" | "explicit" | "openapi" | "mcp" | "import" } : {}),
      });
      return respond(c, result, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/code/run", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      assertWorkspaceAccess(store, user, typeof body.workspaceId === "string" ? body.workspaceId : undefined);
      const result = await manager.runCode({
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        ...(typeof body.workspaceId === "string" ? { workspaceId: body.workspaceId } : {}),
        code: typeof body.code === "string" ? body.code : "",
        ...(body.input && typeof body.input === "object" && !Array.isArray(body.input) ? { input: body.input as Record<string, unknown> } : {}),
        ...(typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? { timeoutMs: body.timeoutMs } : {}),
        ...(typeof body.idempotencyKey === "string" && body.idempotencyKey.trim() ? { idempotencyKey: body.idempotencyKey.trim() } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/executions", (c) => {
    try {
      const user = appUser(c);
      const result = manager.listExecutions(user.tenantId, {
        ...(c.req.query("skillName") ? { skillName: c.req.query("skillName") } : {}),
        ...(c.req.query("status") ? { status: c.req.query("status") } : {}),
        limit: Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 50) || 50)),
      });
      const executions = Array.isArray(result.executions)
        ? (result.executions as Array<Record<string, unknown>>).filter((row) => isAdmin(user) || String(row.user_id) === user.id)
        : [];
      return c.json({ ok: true, executions, count: executions.length });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/executions/:id", (c) => {
    try {
      const user = appUser(c);
      const details = manager.executionDetails(user.tenantId, c.req.param("id"));
      if (!details) return c.json({ ok: false, error: "execution-not-found" }, 404);
      if (!isAdmin(user) && String(details.userId ?? "") && String(details.userId) !== user.id) {
        return c.json({ ok: false, error: "forbidden" }, 403);
      }
      return c.json({ ok: true, execution: details });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/executions/:id/approve", async (c) => {
    try {
      const user = appUser(c);
      const result = await manager.approveExecution({ tenantId: user.tenantId, userId: user.id, userRole: user.role, executionId: c.req.param("id") });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/executions/:id/reject", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = await manager.rejectExecution({
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        executionId: c.req.param("id"),
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/executions/:id/rollback", async (c) => {
    try {
      const user = appUser(c);
      const result = await manager.rollbackExecution({ tenantId: user.tenantId, userId: user.id, userRole: user.role, executionId: c.req.param("id") });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/prune", async (c) => {
    try {
      const user = appUser(c);
      if (!isAdmin(user)) throw new AppError(403, "forbidden");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = manager.prune(user.tenantId, user.id, {
        ...(typeof body.keepSuperseded === "number" ? { keepSuperseded: body.keepSuperseded } : {}),
        ...(typeof body.draftTtlDays === "number" ? { draftTtlDays: body.draftTtlDays } : {}),
      });
      return c.json(result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:name", (c) => {
    try {
      const user = appUser(c);
      const workspaceId = c.req.query("workspaceId") ? String(c.req.query("workspaceId")) : undefined;
      assertWorkspaceAccess(store, user, workspaceId);
      const result = manager.show(user.tenantId, c.req.param("name"), c.req.query("version") || undefined, {
        userId: user.id,
        userRole: user.role,
        ...(workspaceId ? { workspaceId } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:name/versions", (c) => {
    try {
      const user = appUser(c);
      const workspaceId = c.req.query("workspaceId") ? String(c.req.query("workspaceId")) : undefined;
      assertWorkspaceAccess(store, user, workspaceId);
      const result = manager.versions(user.tenantId, c.req.param("name"), {
        userId: user.id,
        userRole: user.role,
        ...(workspaceId ? { workspaceId } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:name/test", async (c) => {
    try {
      const user = appUser(c);
      if (!isAdmin(user)) throw new AppError(403, "forbidden");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = await manager.test(user.tenantId, user.id, c.req.param("name"), typeof body.version === "string" && body.version.trim() ? body.version.trim() : undefined);
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:name/activate", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = manager.activate(user.tenantId, user.id, c.req.param("name"), typeof body.version === "string" && body.version.trim() ? body.version.trim() : undefined, {
        userRole: user.role,
        ...(typeof body.approvalId === "string" && body.approvalId.trim() ? { approvalId: body.approvalId.trim() } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:name/rollback", async (c) => {
    try {
      const user = appUser(c);
      if (!isAdmin(user)) throw new AppError(403, "forbidden");
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = manager.rollback(user.tenantId, user.id, c.req.param("name"), typeof body.version === "string" && body.version.trim() ? body.version.trim() : undefined, { userRole: user.role });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:name", (c) => {
    try {
      const user = appUser(c);
      if (!isAdmin(user)) throw new AppError(403, "forbidden");
      const result = manager.delete(user.tenantId, user.id, c.req.param("name"), { userRole: user.role });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:name/run", async (c) => {
    try {
      const user = appUser(c);
      const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
      const result = await manager.run({
        tenantId: user.tenantId,
        userId: user.id,
        userRole: user.role,
        name: c.req.param("name"),
        operation: typeof body.operation === "string" ? body.operation : "",
        ...(body.params && typeof body.params === "object" && !Array.isArray(body.params) ? { params: body.params as Record<string, unknown> } : {}),
        ...(typeof body.version === "string" && body.version.trim() ? { version: body.version.trim() } : {}),
        ...(typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? { timeoutMs: body.timeoutMs } : {}),
        ...(typeof body.idempotencyKey === "string" && body.idempotencyKey.trim() ? { idempotencyKey: body.idempotencyKey.trim() } : {}),
      });
      return respond(c, result);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
