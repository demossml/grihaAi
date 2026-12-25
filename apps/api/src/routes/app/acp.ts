import { createHash } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { AcpProcessClient } from "../../app/acp/service.js";

const BackendSchema = z.object({
  name: z.string().min(1).max(80),
  command: z.string().min(1).max(500),
  args: z.array(z.string().max(1000)).max(30).default([]),
  cwd: z.string().max(1000).optional(),
  enabled: z.boolean().optional(),
});
const SessionSchema = z.object({ backendId: z.string().min(1).max(120), conversationId: z.string().max(120).optional(), workspaceRoot: z.string().max(1000).optional() });
const PromptSchema = z.object({ text: z.string().min(1).max(20_000) });
const RemoteSchema = z.object({ name: z.string().min(1).max(100), endpoint: z.string().min(1).max(500), publicKey: z.string().max(500).optional(), capabilities: z.record(z.string(), z.unknown()).optional() });
const RemoteJobSchema = z.object({
  command: z.string().min(1).max(500),
  args: z.array(z.string().max(1000)).max(50).default([]),
  cwd: z.string().max(1000).optional(),
  timeoutMs: z.number().int().min(100).max(600_000).optional(),
  idempotencyKey: z.string().min(1).max(160).optional(),
});
const ExecutorHeartbeatSchema = z.object({ status: z.string().max(40).optional(), capabilities: z.record(z.string(), z.unknown()).optional() });
const ExecutorResultSchema = z.object({ status: z.enum(["completed", "failed"]), result: z.unknown().optional(), error: z.string().max(2000).optional(), leaseToken: z.string().max(160).optional() });

function executorFromBearer(store: SecretaryStore, auth: string | undefined): Record<string, unknown> | null {
  const raw = (auth ?? "").trim();
  if (!raw.toLowerCase().startsWith("bearer ")) return null;
  const token = raw.slice(7).trim();
  if (token.length < 16) return null;
  return store.findRemoteExecutorByTokenHash(createHash("sha256").update(token).digest("hex"));
}

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "acp.manage")) throw new AppError(403, "capability_denied");
}

export function createAcpRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  const clients = new Map<string, AcpProcessClient>();

  app.get("/backends", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, backends: store.listAcpBackends(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/backends", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = BackendSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const backend = store.upsertAcpBackend({ tenantId: user.tenantId, ...parsed.data });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "acp.backend.upsert", targetType: "acp_backend", targetId: String(backend.id), meta: { name: parsed.data.name } });
      return c.json({ ok: true, backend }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/sessions", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = SessionSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const backend = store.getAcpBackend(parsed.data.backendId, user.tenantId);
      if (!backend || Number(backend.enabled ?? 1) !== 1) throw new AppError(404, "acp_backend_not_found");
      const args = JSON.parse(String(backend.args_json ?? "[]")) as string[];
      const client = new AcpProcessClient({ command: String(backend.command), args, ...(backend.cwd ? { cwd: String(backend.cwd) } : {}) });
      const session = store.createAcpSession({ tenantId: user.tenantId, userId: user.id, backendId: String(backend.id), ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}) });
      try {
        await client.initialize();
        const remote = await client.sessionNew(parsed.data.workspaceRoot);
        if (remote.sessionId) store.updateAcpSession(String(session.id), user.tenantId, { externalSessionId: remote.sessionId, status: "active" });
        clients.set(String(session.id), client);
        return c.json({ ok: true, session: store.getAcpSession(String(session.id), user.tenantId) }, 201);
      } catch (error) {
        client.close();
        store.updateAcpSession(String(session.id), user.tenantId, { status: "failed", error: error instanceof Error ? error.message : "acp_start_failed" });
        throw new AppError(502, "acp_start_failed", { message: error instanceof Error ? error.message : String(error) });
      }
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/sessions/:id/prompt", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const session = store.getAcpSession(c.req.param("id"), user.tenantId);
      if (!session) throw new AppError(404, "acp_session_not_found");
      const client = clients.get(String(session.id));
      if (!client) throw new AppError(409, "acp_session_not_attached");
      const parsed = PromptSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const result = await client.prompt(String(session.external_session_id ?? ""), parsed.data.text);
      return c.json({ ok: true, result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/sessions/:id/cancel", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const session = store.getAcpSession(c.req.param("id"), user.tenantId);
      if (!session) throw new AppError(404, "acp_session_not_found");
      const client = clients.get(String(session.id));
      if (client && session.external_session_id) await client.cancel(String(session.external_session_id));
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/sessions/:id", (c) => {
    try {
      const user = appUser(c);
      const session = store.getAcpSession(c.req.param("id"), user.tenantId);
      if (!session) throw new AppError(404, "acp_session_not_found");
      clients.get(String(session.id))?.close();
      clients.delete(String(session.id));
      store.updateAcpSession(String(session.id), user.tenantId, { status: "ended" });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/sessions/:id/resume", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const session = store.getAcpSession(c.req.param("id"), user.tenantId);
      if (!session) throw new AppError(404, "acp_session_not_found");
      if (!session.external_session_id) throw new AppError(409, "acp_session_not_initialized");
      if (clients.has(String(session.id))) return c.json({ ok: true, session });
      const backend = store.getAcpBackend(String(session.backend_id), user.tenantId);
      if (!backend || Number(backend.enabled ?? 1) !== 1) throw new AppError(404, "acp_backend_not_found");
      const args = JSON.parse(String(backend.args_json ?? "[]")) as string[];
      const client = new AcpProcessClient({ command: String(backend.command), args, ...(backend.cwd ? { cwd: String(backend.cwd) } : {}) });
      try {
        await client.initialize();
        await client.sessionLoad(String(session.external_session_id));
        clients.set(String(session.id), client);
        store.updateAcpSession(String(session.id), user.tenantId, { status: "active" });
        return c.json({ ok: true, session: store.getAcpSession(String(session.id), user.tenantId) });
      } catch (error) {
        client.close();
        throw new AppError(502, "acp_resume_failed", { message: error instanceof Error ? error.message : String(error) });
      }
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/remote-executors", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, executors: store.listRemoteExecutors(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/remote-executors", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = RemoteSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const executor = store.registerRemoteExecutor({ tenantId: user.tenantId, ...parsed.data });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "remote.executor.register", targetType: "remote_executor", targetId: String(executor.id), meta: { name: parsed.data.name } });
      return c.json({ ok: true, executor }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/remote-executors/:id/jobs", (c) => {
    try {
      const user = appUser(c);
      const executor = store.listRemoteExecutors(user.tenantId).find((row) => String(row.id) === c.req.param("id"));
      if (!executor) throw new AppError(404, "remote_executor_not_found");
      return c.json({ ok: true, jobs: store.listRemoteExecutorJobs(user.tenantId, String(executor.id)) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/remote-executors/:id/jobs", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const executor = store.listRemoteExecutors(user.tenantId).find((row) => String(row.id) === c.req.param("id"));
      if (!executor) throw new AppError(404, "remote_executor_not_found");
      const parsed = RemoteJobSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const job = store.createRemoteExecutorJob({
        tenantId: user.tenantId,
        executorId: String(executor.id),
        userId: user.id,
        ...parsed.data,
        ...(parsed.data.idempotencyKey ? { idempotencyKey: parsed.data.idempotencyKey } : {}),
      });
      if (!job) throw new AppError(404, "remote_executor_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "remote.job.enqueue", targetType: "remote_executor", targetId: String(executor.id), meta: { jobId: job.id, command: parsed.data.command } });
      return c.json({ ok: true, job }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/executor/heartbeat", async (c) => {
    try {
      const executor = executorFromBearer(store, c.req.header("authorization"));
      if (!executor) throw new AppError(401, "executor_auth_required");
      const parsed = ExecutorHeartbeatSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      store.touchRemoteExecutor(String(executor.id), String(executor.tenant_id), { ...(parsed.data.status ? { status: parsed.data.status } : {}), ...(parsed.data.capabilities ? { capabilities: parsed.data.capabilities } : {}) });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/executor/claim", async (c) => {
    try {
      const executor = executorFromBearer(store, c.req.header("authorization"));
      if (!executor) throw new AppError(401, "executor_auth_required");
      const body = (await c.req.json().catch(() => ({}))) as { leaseMs?: unknown };
      const leaseMs = Number.isFinite(Number(body?.leaseMs)) ? Math.min(600_000, Math.max(1000, Number(body.leaseMs))) : 120_000;
      const job = store.claimRemoteExecutorJob({ tenantId: String(executor.tenant_id), executorId: String(executor.id), leaseMs });
      store.touchRemoteExecutor(String(executor.id), String(executor.tenant_id), { status: "active" });
      if (!job) return c.json({ ok: true, job: null });
      const command = JSON.parse(String(job.command_json ?? "{}")) as { command?: string; args?: string[]; cwd?: string; timeoutMs?: number };
      return c.json({ ok: true, job: { id: job.id, kind: job.kind, command: command.command ?? "", args: Array.isArray(command.args) ? command.args : [], ...(command.cwd ? { cwd: command.cwd } : {}), ...(command.timeoutMs ? { timeoutMs: command.timeoutMs } : {}), ...(job.lease_token ? { leaseToken: String(job.lease_token) } : {}) } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/executor/jobs/:id/result", async (c) => {
    try {
      const executor = executorFromBearer(store, c.req.header("authorization"));
      if (!executor) throw new AppError(401, "executor_auth_required");
      const parsed = ExecutorResultSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const job = store.completeRemoteExecutorJob({
        id: c.req.param("id"),
        tenantId: String(executor.tenant_id),
        executorId: String(executor.id),
        status: parsed.data.status,
        ...(parsed.data.result !== undefined ? { result: parsed.data.result } : {}),
        ...(parsed.data.error ? { error: parsed.data.error } : {}),
        ...(parsed.data.leaseToken ? { leaseToken: parsed.data.leaseToken } : {}),
      });
      if (!job) throw new AppError(404, "remote_job_not_found");
      store.appendAudit({ tenantId: String(executor.tenant_id), userId: String(executor.id), action: "remote.job.result", targetType: "remote_job", targetId: String(job.id), meta: { status: parsed.data.status } });
      return c.json({ ok: true, job });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
