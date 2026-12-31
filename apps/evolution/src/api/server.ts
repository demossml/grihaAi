import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import type { EvolutionApp } from "../app/main.js";
import type { EvolutionHttpConfig } from "./config.js";
import { buildOpenApi } from "./openapi.js";
import { IngestStorageFullError } from "../v2/service.js";
import { RoleGuard, type Actor } from "../core/roles.js";
import { PromptTemplateRegistry } from "../core/promptTemplates.js";
import { resolve } from "node:path";
import { ROOT } from "../app/config.js";

type JsonObject = Record<string, unknown>;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) throw new HttpError(413, "request_too_large");
    chunks.push(buf);
  }
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "invalid_json_object");
    }
    return parsed as JsonObject;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "invalid_json");
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function bearerToken(req: IncomingMessage): string | null {
  const raw = req.headers.authorization;
  if (!raw || !raw.startsWith("Bearer ")) return null;
  const value = raw.slice("Bearer ".length).trim();
  return value ? value : null;
}

function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function actorForToken(req: IncomingMessage, config: { ownerToken?: string; autopilotToken?: string }): Actor {
  const token = bearerToken(req) ?? "";
  if (token && config.ownerToken && sameToken(token, config.ownerToken)) return "owner";
  if (token && config.autopilotToken && sameToken(token, config.autopilotToken)) return "autopilot";
  return "agent";
}

function parseLimit(value: string | null, fallback = 100): number {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), 1), 500);
}

function queryFilters(url: URL): Record<string, string | number> {
  const keys = [
    "from",
    "to",
    "type",
    "severity",
    "module",
    "task_id",
    "trace_id",
    "conversation_id",
    "turn_id",
    "message_id",
    "q",
    "cursor",
  ];
  const out: Record<string, string | number> = {};
  for (const key of keys) {
    const value = url.searchParams.get(key);
    if (value !== null && value !== "") out[key] = value;
  }
  const limit = url.searchParams.get("limit");
  if (limit) out.limit = parseLimit(limit);
  return out;
}

function filterValues(input: JsonObject): Record<string, string | number | undefined> {
  const out: Record<string, string | number | undefined> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string" || typeof value === "number") out[key] = value;
  }
  if (typeof out.limit === "number") out.limit = parseLimit(String(out.limit));
  return out;
}

export class EvolutionApiServer {
  private server: Server | null = null;
  private readonly rateWindowStart = new Map<string, number>();
  private readonly rateCounts = new Map<string, number>();
  private lastRateSweep = 0;

  constructor(
    private readonly app: EvolutionApp,
    private readonly config: EvolutionHttpConfig,
  ) {}

  async start(): Promise<void> {
    if (this.server) return;
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch((err) => {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof HttpError ? err.message : "internal_error";
        if (!res.headersSent) sendJson(res, status, { ok: false, error: message });
        else res.destroy();
      });
    });
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.server.once("error", reject);
    this.server.listen(this.config.port, this.config.host, () => resolve());
    await promise;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    server.close(() => resolve());
    await promise;
  }

  get port(): number {
    const address = this.server?.address();
    if (address && typeof address === "object") return address.port;
    return this.config.port;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const method = req.method ?? "GET";
    const path = url.pathname;

    if (method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true, service: "grisha-evolution" });
      return;
    }

    if (path === "/api/v1/events") {
      if (method !== "POST") throw new HttpError(405, "method_not_allowed");
      this.requireToken(req, this.config.ingestToken);
      await this.ingest(req, res);
      return;
    }

    if (path === "/api/v2/events:ingest") {
      if (method !== "POST") throw new HttpError(405, "method_not_allowed");
      this.requireToken(req, this.config.ingestToken);
      await this.ingestV2(req, res);
      return;
    }

    if (path.startsWith("/api/v2/")) {
      this.requireToken(req, this.config.agentToken);
      this.enforceRateLimit(req);
      await this.handleV2(req, res, url, method, path);
      return;
    }

    if (!path.startsWith("/api/v1/")) {
      throw new HttpError(404, "not_found");
    }
    this.requireToken(req, this.config.agentToken);
    this.enforceRateLimit(req);

    if (method === "GET" && path === "/api/v1/openapi.json") {
      sendJson(res, 200, buildOpenApi());
      return;
    }

    if (method === "GET" && path === "/api/v1/status") {
      const status = await this.app.status();
      this.audit("status.read", { method, path });
      sendJson(res, 200, { ok: true, ...status, api: { ok: true } });
      return;
    }

    if (method === "GET" && path === "/api/v1/logs") {
      const filters = queryFilters(url);
      const items = this.app.logQuery.queryLogs(filters);
      const limit = typeof filters.limit === "number" ? filters.limit : 100;
      const last = items[items.length - 1];
      const nextCursor =
        items.length >= limit && last && last.timestamp && last.event_id
          ? `${String(last.timestamp)}|${String(last.event_id)}`
          : null;
      this.audit("logs.query", { method, path, count: items.length });
      sendJson(res, 200, { ok: true, items, next_cursor: nextCursor });
      return;
    }

    if (method === "POST" && path === "/api/v1/logs/query") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const items = this.app.logQuery.queryLogs(filterValues(body));
      this.audit("logs.query", { method, path, count: items.length });
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (method === "POST" && path === "/api/v1/logs/sql") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const query = typeof body.query === "string" ? body.query : "";
      try {
        const result = await this.app.logQuery.readSqlAsync(query);
        this.audit("logs.sql", {
          method,
          path,
          columns: result.columns.length,
          rows: result.rows.length,
          truncated: result.truncated,
          elapsed_ms: result.elapsed_ms,
        });
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        const message = err instanceof Error ? err.message : "sql_error";
        this.audit("logs.sql_rejected", { method, path, error: message });
        throw new HttpError(400, message);
      }
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/logs/")) {
      const eventId = decodeURIComponent(path.slice("/api/v1/logs/".length));
      const item = this.app.eventRepo.get(eventId);
      if (!item) throw new HttpError(404, "event_not_found");
      this.audit("logs.get", { method, path, event_id: eventId });
      sendJson(res, 200, { ok: true, item });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/conversations/") && path.endsWith("/messages")) {
      const parts = path.split("/");
      const conversationId = decodeURIComponent(parts[4] ?? "");
      const items = this.app.eventRepo.messagesByConversation(conversationId, parseLimit(url.searchParams.get("limit")));
      this.audit("messages.list", { method, path, conversation_id: conversationId, count: items.length });
      sendJson(res, 200, { ok: true, conversation_id: conversationId, items });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/traces/")) {
      const traceId = decodeURIComponent(path.slice("/api/v1/traces/".length));
      const items = this.app.logQuery.getTrace(traceId);
      this.audit("trace.get", { method, path, trace_id: traceId, count: items.length });
      sendJson(res, 200, { ok: true, trace_id: traceId, items });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/turns/")) {
      const turnId = decodeURIComponent(path.slice("/api/v1/turns/".length));
      const bundle = this.app.logQuery.getTurnBundle(turnId);
      this.audit("turn.get", { method, path, turn_id: turnId, events: bundle.events.length });
      sendJson(res, 200, { ok: true, ...bundle });
      return;
    }

    if (method === "GET" && path === "/api/v1/errors") {
      const items = this.app.errorRepo.list(
        parseLimit(url.searchParams.get("limit"), 50),
        url.searchParams.get("status") ?? undefined,
      );
      this.audit("errors.list", { method, path, count: items.length });
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (method === "GET" && path === "/api/v1/reports") {
      const items = this.app.analysisRepo.listReports(parseLimit(url.searchParams.get("limit"), 50));
      this.audit("reports.list", { method, path, count: items.length });
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/reports/")) {
      const reportId = decodeURIComponent(path.slice("/api/v1/reports/".length));
      const item = this.app.analysisRepo.getReport(reportId);
      if (!item) throw new HttpError(404, "report_not_found");
      this.audit("reports.get", { method, path, report_id: reportId });
      sendJson(res, 200, { ok: true, item });
      return;
    }

    if (method === "POST" && path === "/api/v1/investigations") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const trigger = typeof body.trigger === "string" ? body.trigger : "manual";
      const question = typeof body.question === "string" ? body.question : null;
      const scope = body.scope && typeof body.scope === "object" ? body.scope : null;
      const context = body.context && typeof body.context === "object" ? body.context : null;
      const budget = body.budget && typeof body.budget === "object" ? body.budget : null;
      const scopeRecord = scope as Record<string, unknown> | null;
      const contextRecord = context as Record<string, unknown> | null;
      const fingerprint =
        (scopeRecord && typeof scopeRecord.fingerprint === "string" ? scopeRecord.fingerprint : null) ??
        (contextRecord && typeof contextRecord.fingerprint === "string" ? contextRecord.fingerprint : null);
      const created = this.app.investigationRepo.create({
        trigger,
        question,
        scope: scopeRecord,
        context: contextRecord,
        budget: budget as Record<string, unknown> | null,
        fingerprint,
      });
      this.audit("investigation.start", {
        method,
        path,
        investigation_id: created.investigation_id,
        trigger,
      });
      sendJson(res, 202, { ok: true, ...created });
      return;
    }

    if (method === "GET" && path === "/api/v1/investigations") {
      const limit = parseLimit(url.searchParams.get("limit"), 50);
      const items = this.app.investigationRepo.list(limit);
      this.audit("investigations.list", { method, path, count: items.length });
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (method === "POST" && path.startsWith("/api/v1/investigations/") && path.endsWith("/cancel")) {
      const investigationId = decodeURIComponent(
        path.slice("/api/v1/investigations/".length, -"/cancel".length),
      );
      const result = this.app.investigationRepo.cancel(investigationId);
      if (!result.ok) {
        throw new HttpError(result.error === "investigation_not_found" ? 404 : 409, result.error ?? "cancel_failed");
      }
      this.audit("investigations.cancel", {
        method,
        path,
        investigation_id: investigationId,
        status: result.status,
      });
      sendJson(res, 200, { ok: true, investigation_id: investigationId, status: result.status });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/investigations/")) {
      const investigationId = decodeURIComponent(path.slice("/api/v1/investigations/".length));
      const item = this.app.investigationRepo.get(investigationId);
      if (!item) throw new HttpError(404, "investigation_not_found");
      this.audit("investigations.get", { method, path, investigation_id: investigationId });
      sendJson(res, 200, { ok: true, item });
      return;
    }

    if (method === "GET" && path === "/api/v1/sessions") {
      const items = this.app.sessionsStore.list().map((id) => {
        const meta = this.app.sessionsStore.meta(id);
        return {
          session_id: id,
          title: meta?.label ?? "",
          entries: this.app.sessionsStore.entries(id).length,
          updated_at: meta?.created_at ?? null,
          url: this.urlFor(`/api/v1/sessions/${encodeURIComponent(id)}`),
        };
      });
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/sessions/")) {
      const rest = path.slice("/api/v1/sessions/".length);
      if (rest.endsWith("/export")) {
        const sessionId = decodeURIComponent(rest.slice(0, -"/export".length));
        const meta = this.app.sessionsStore.meta(sessionId);
        if (!meta) throw new HttpError(404, "session_not_found");
        const format = url.searchParams.get("format") ?? "md";
        if (format === "jsonl") {
          res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
          res.end(this.app.sessionsStore.exportJsonl(sessionId));
          return;
        }
        const { markdown } = this.app.sessionsStore.exportMarkdown(sessionId);
        res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
        res.end(markdown);
        return;
      }
      const sessionId = decodeURIComponent(rest);
      const meta = this.app.sessionsStore.meta(sessionId);
      if (!meta) throw new HttpError(404, "session_not_found");
      sendJson(res, 200, { ok: true, item: { ...meta, entries: this.app.sessionsStore.entries(sessionId), url: this.urlFor(`/api/v1/sessions/${encodeURIComponent(sessionId)}`) } });
      return;
    }

    if (method === "GET" && path === "/api/v1/prompts/templates") {
      const reg = new PromptTemplateRegistry(resolve(ROOT, "prompts", "templates"));
      sendJson(res, 200, { ok: true, items: reg.scan().map((t) => ({ name: t.name, description: t.description })) });
      return;
    }

    if (method === "GET" && path === "/api/v1/autonomy/status") {
      sendJson(res, 200, this.app.autonomyStatus());
      return;
    }

    if (method === "POST" && (path === "/api/v1/autonomy/pause" || path === "/api/v1/autonomy/resume")) {
      const body = await readJson(req, this.config.maxBodyBytes);
      const actor = actorForToken(req, this.config);
      try {
        new RoleGuard(actor).assert("admin");
      } catch {
        throw new HttpError(403, "role_not_allowed");
      }
      const paused = path === "/api/v1/autonomy/resume" ? false : Boolean(body.paused);
      this.app.setAutonomyPaused(paused);
      this.audit("autonomy.pause", { method, path, paused });
      sendJson(res, 200, { ok: true, paused });
      return;
    }

    if (method === "POST" && path === "/api/v1/patches") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const actor = actorForToken(req, this.config);
      try {
        new RoleGuard(actor).assert("propose");
      } catch {
        throw new HttpError(403, "role_not_allowed");
      }
      const input = {
        findingId: String(body.findingId ?? ""),
        title: String(body.title ?? ""),
        spec: String(body.spec ?? ""),
        targetPaths: Array.isArray(body.targetPaths) ? body.targetPaths.map(String) : [],
        acceptanceTest: String(body.acceptanceTest ?? ""),
        context: typeof body.context === "string" ? body.context : undefined,
      };
      if (!input.title || !input.spec || !input.targetPaths.length || !input.acceptanceTest) {
        throw new HttpError(400, "invalid_patch_request");
      }
      let result: Record<string, unknown>;
      try {
        if (body.agent === true) {
          result = await this.app.proposePatchAgent(input);
        } else {
          const outcome = await this.app.proposePatch(input);
          result = { ...outcome.request, reason: outcome.reason ?? null };
        }
      } catch (err) {
        const msg = String(err);
        throw new HttpError(msg.includes("codegen_disabled") ? 503 : 400, msg.slice(0, 200));
      }
      this.audit("patches.propose", { method, path, patch_id: result.id, status: result.status });
      sendJson(res, 201, { ok: true, patch_id: result.id, status: result.status, branch: result.branch ?? null, reason: result.reason ?? null, files: result.files ?? null });
      return;
    }

    if (method === "GET" && path === "/api/v1/patches") {
      const items = this.app.listPatches();
      this.audit("patches.list", { method, path, count: items.length });
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (method === "GET" && path.startsWith("/api/v1/patches/")) {
      const patchId = decodeURIComponent(path.slice("/api/v1/patches/".length));
      const item = this.app.getPatch(patchId);
      if (!item) throw new HttpError(404, "patch_not_found");
      sendJson(res, 200, { ok: true, item: { ...item, url: this.urlFor(`/api/v1/patches/${encodeURIComponent(patchId)}`) } });
      return;
    }

    if (method === "POST" && path === "/api/v1/self-update") {
      await readJson(req, this.config.maxBodyBytes);
      const actor = actorForToken(req, this.config);
      try {
        new RoleGuard(actor).assert("merge");
      } catch {
        throw new HttpError(403, "role_not_allowed");
      }
      const result = await this.app.selfUpdateNow();
      this.audit("self_update.apply", { method, path, ok: result.ok, reason: result.reason ?? null });
      sendJson(res, 200, { ok: result.ok, reason: result.reason ?? null, to_sha: result.toSha ?? null });
      return;
    }

    if (method === "POST" && path === "/api/v1/github/sync") {
      await readJson(req, this.config.maxBodyBytes);
      const actor = actorForToken(req, this.config);
      try {
        new RoleGuard(actor).assert("admin");
      } catch {
        throw new HttpError(403, "role_not_allowed");
      }
      const result = await this.app.githubSync();
      this.audit("github.sync", { method, path, ...result });
      sendJson(res, 200, { ok: result.ok, sent: result.sent, failed: result.failed });
      return;
    }

    if (method === "POST" && path === "/api/v1/github/poll") {
      await readJson(req, this.config.maxBodyBytes);
      const actor = actorForToken(req, this.config);
      try {
        new RoleGuard(actor).assert("admin");
      } catch {
        throw new HttpError(403, "role_not_allowed");
      }
      const result = await this.app.pollGithubIssues();
      this.audit("github.poll", { method, path, started: result.started.length, failed: result.failed.length });
      sendJson(res, 200, { ok: true, started: result.started, failed: result.failed });
      return;
    }

    if (method === "POST" && path === "/api/v1/github/state") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const actor = actorForToken(req, this.config);
      try {
        new RoleGuard(actor).assert("admin");
      } catch {
        throw new HttpError(403, "role_not_allowed");
      }
      let result: Awaited<ReturnType<EvolutionApp["archiveStateNow"]>>;
      try {
        result = await this.app.archiveStateNow({
          sinceSha: typeof body.sinceSha === "string" ? body.sinceSha : undefined,
          label: typeof body.label === "string" ? body.label : undefined,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(502, `github_write_failed: ${msg.slice(0, 160)}`);
      }
      this.audit("github.state", { method, path, branch: result.branch, pushed: result.pushed });
      sendJson(res, 200, { ok: true, branch: result.branch, pushed: result.pushed, pr_url: result.prUrl ?? null });
      return;
    }

    throw new HttpError(404, "not_found");
  }

  private async ingestV2(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson(req, this.config.maxBodyBytes);
    const rawEvents = Array.isArray(body.events) ? body.events : [body];
    const requestId = typeof body.request_id === "string" ? body.request_id : undefined;
    let response;
    try {
      response = this.app.v2.ingestBatch(rawEvents, requestId);
    } catch (err) {
      if (err instanceof IngestStorageFullError) throw new HttpError(507, "storage_full");
      throw err;
    }
    sendJson(res, 202, {
      request_id: response.request_id,
      accepted_event_ids: response.accepted_event_ids,
      duplicate_event_ids: response.duplicate_event_ids,
      rejected: response.rejected,
      accepted: response.accepted_event_ids.length,
      rejected_count: response.rejected.length,
    });
  }

  private async handleV2(req: IncomingMessage, res: ServerResponse, url: URL, method: string, path: string): Promise<void> {
    const v2 = this.app.v2;
    if (method === "GET" && path === "/api/v2/health") {
      sendJson(res, 200, v2.health());
      return;
    }
    if (method === "GET" && path === "/api/v2/metrics") {
      sendJson(res, 200, { ok: true, metrics: v2.metrics() });
      return;
    }
    if (method === "GET" && path.startsWith("/api/v2/events/")) {
      const eventId = decodeURIComponent(path.slice("/api/v2/events/".length));
      const event = v2.getEvent(eventId);
      if (!event) throw new HttpError(404, "event_not_found");
      sendJson(res, 200, { ok: true, event });
      return;
    }
    if (method === "POST" && path === "/api/v2/findings") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const created = v2.createManualFinding(body);
      if (!created) throw new HttpError(400, "invalid_finding_signal");
      await v2.pollOnce();
      this.audit("v2.finding.manual", { request_id: created.response.request_id });
      sendJson(res, 202, { ok: true, ...created.response });
      return;
    }
    if (method === "GET" && path === "/api/v2/findings") {
      const items = v2.findings.findings.list({
        ...(url.searchParams.get("status") ? { status: url.searchParams.get("status")! } : {}),
        ...(url.searchParams.get("category") ? { category: url.searchParams.get("category")! } : {}),
        ...(url.searchParams.get("severity") ? { severity: url.searchParams.get("severity")! } : {}),
        limit: parseLimit(url.searchParams.get("limit"), 100),
      });
      sendJson(res, 200, { ok: true, items });
      return;
    }
    if (method === "GET" && path.startsWith("/api/v2/findings/") && !path.endsWith("/investigations") && !path.endsWith("/proposals")) {
      const findingId = decodeURIComponent(path.slice("/api/v2/findings/".length));
      const detail = v2.getFindingDetail(findingId);
      if (!detail) throw new HttpError(404, "finding_not_found");
      sendJson(res, 200, { ok: true, item: detail });
      return;
    }
    if (method === "POST" && path.startsWith("/api/v2/findings/") && path.endsWith("/investigations")) {
      const findingId = decodeURIComponent(path.slice("/api/v2/findings/".length, -"/investigations".length));
      const body = await readJson(req, this.config.maxBodyBytes);
      const created = v2.investigation.createRun({
        findingId,
        trigger: typeof body.trigger === "string" ? body.trigger : "manual",
        ...(typeof body.base_commit === "string" ? { baseCommit: body.base_commit } : {}),
        ...(body.budget && typeof body.budget === "object" && !Array.isArray(body.budget) ? { budget: body.budget as Record<string, unknown> } : {}),
      });
      this.audit("v2.investigation.start", { finding_id: findingId, run_id: created.run.run_id });
      sendJson(res, 202, { ok: true, item: created.run, work_id: created.workId });
      return;
    }
    if (method === "GET" && path.startsWith("/api/v2/investigations/")) {
      const runId = decodeURIComponent(path.slice("/api/v2/investigations/".length));
      const item = v2.investigation.getRun(runId);
      if (!item) throw new HttpError(404, "investigation_not_found");
      sendJson(res, 200, { ok: true, item });
      return;
    }
    if (method === "POST" && path.startsWith("/api/v2/findings/") && path.endsWith("/proposals")) {
      const findingId = decodeURIComponent(path.slice("/api/v2/findings/".length, -"/proposals".length));
      const body = await readJson(req, this.config.maxBodyBytes);
      const finding = v2.findings.findings.get(findingId);
      if (!finding) throw new HttpError(404, "finding_not_found");
      const proposal = body.plan === true || Object.keys(body).length === 0
        ? v2.planProposal(findingId)
        : v2.createProposal({
            finding_id: findingId,
            title: String(body.title ?? `Fix ${findingId}`),
            design: body.design as never,
            risk_level: (typeof body.risk_level === "string" ? body.risk_level : "R2") as never,
            affected_paths: Array.isArray(body.affected_paths) ? body.affected_paths.map(String) : [],
            acceptance_criteria: Array.isArray(body.acceptance_criteria) ? body.acceptance_criteria.map(String) : [],
          });
      sendJson(res, 201, { ok: true, item: proposal });
      return;
    }
    if (method === "GET" && path.startsWith("/api/v2/proposals/")) {
      const proposalId = decodeURIComponent(path.slice("/api/v2/proposals/".length));
      const item = v2.proposals.get(proposalId);
      if (!item) throw new HttpError(404, "proposal_not_found");
      sendJson(res, 200, { ok: true, item });
      return;
    }
    if (method === "POST" && path.startsWith("/api/v2/proposals/") && path.endsWith("/patch-attempts")) {
      const proposalId = decodeURIComponent(path.slice("/api/v2/proposals/".length, -"/patch-attempts".length));
      const body = await readJson(req, this.config.maxBodyBytes);
      const baseCommit = typeof body.base_commit === "string" ? body.base_commit : (v2.codeTools.snapshot().data?.base_commit ?? "");
      if (!baseCommit) throw new HttpError(409, "base_commit_unknown");
      let result;
      try {
        result = await v2.createPatchAttemptFromDiff({
          proposalId,
          baseCommit,
          diff: typeof body.diff === "string" ? body.diff : "",
          ...(typeof body.agent_profile === "string" ? { agentProfile: body.agent_profile } : {}),
        });
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("unsafe_diff:")) {
          throw new HttpError(400, "unsafe_diff");
        }
        throw error;
      }
      sendJson(res, 201, { ok: true, item: result });
      return;
    }
    if (method === "GET" && path.startsWith("/api/v2/patches/")) {
      const patchId = decodeURIComponent(path.slice("/api/v2/patches/".length));
      const patch = v2.patches.get(patchId);
      if (!patch) throw new HttpError(404, "patch_not_found");
      const validations = v2.db.all("SELECT * FROM validation_runs WHERE patch_id = ? ORDER BY started_at ASC", [patchId]);
      sendJson(res, 200, { ok: true, item: { ...patch, validation_runs: validations, publish: v2.patches.canPublishPatch(patchId) } });
      return;
    }
    if (method === "POST" && path.startsWith("/api/v2/patches/") && path.endsWith("/validate")) {
      const patchId = decodeURIComponent(path.slice("/api/v2/patches/".length, -"/validate".length));
      const result = await v2.validatePatch(patchId);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    if (method === "POST" && path.startsWith("/api/v2/patches/") && path.endsWith("/publish")) {
      const patchId = decodeURIComponent(path.slice("/api/v2/patches/".length, -"/publish".length));
      const result = await v2.publishPatch(patchId);
      if (result.ok !== true) throw new HttpError(409, typeof result.reason === "string" ? result.reason : "publish_denied");
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    if (method === "GET" && path.startsWith("/api/v2/validation-runs/")) {
      const validationId = decodeURIComponent(path.slice("/api/v2/validation-runs/".length));
      const item = v2.db.get("SELECT * FROM validation_runs WHERE validation_id = ?", [validationId]);
      if (!item) throw new HttpError(404, "validation_not_found");
      sendJson(res, 200, { ok: true, item });
      return;
    }
    if (method === "GET" && path === "/api/v2/inspections") {
      sendJson(res, 200, { ok: true, scopes: v2.inspection.listScopes(), runs: v2.inspection.listRuns(parseLimit(url.searchParams.get("limit"), 100)) });
      return;
    }
    if (method === "POST" && path === "/api/v2/inspections") {
      const body = await readJson(req, this.config.maxBodyBytes);
      const baseCommit = typeof body.base_commit === "string" ? body.base_commit : (v2.codeTools.snapshot().data?.base_commit ?? "");
      if (!baseCommit) throw new HttpError(409, "base_commit_unknown");
      let scopeId = typeof body.scope_id === "string" ? body.scope_id : "";
      if (!scopeId) {
        if (typeof body.path_glob !== "string" || !body.path_glob.trim()) throw new HttpError(400, "scope_id_or_path_glob_required");
        const scope = v2.registerScope({
          pathGlob: body.path_glob,
          ...(typeof body.purpose === "string" ? { purpose: body.purpose } : {}),
          ...(typeof body.criticality === "string" ? { criticality: body.criticality as never } : {}),
        });
        scopeId = scope.scopeId;
      }
      const run = await v2.runInspection({
        scopeId,
        baseCommit,
        ...(Array.isArray(body.changed_paths) ? { changedPaths: body.changed_paths.map(String) } : {}),
      });
      sendJson(res, 202, { ok: true, item: run });
      return;
    }
    throw new HttpError(404, "not_found");
  }

  private async ingest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.app.canAcceptIngest()) throw new HttpError(507, "storage_full");
    const body = await readJson(req, this.config.maxBodyBytes);
    const rawEvents = Array.isArray(body.events) ? body.events : [body];
    if (rawEvents.length > 100) throw new HttpError(413, "too_many_events");
    let accepted = 0;
    let rejected = 0;
    for (const raw of rawEvents) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        rejected += 1;
        continue;
      }
      if (this.app.ingest(raw as Record<string, unknown>)) accepted += 1;
      else rejected += 1;
    }
    this.audit("events.ingest", { accepted, rejected });
    sendJson(res, 202, { ok: true, accepted, rejected });
  }

  /** W7-3: everything has an address. */
  private urlFor(path: string): string {
    const base = (process.env.EVOLUTION_PUBLIC_BASE_URL ?? `http://${this.config.host === "0.0.0.0" ? "127.0.0.1" : this.config.host}:${this.port ?? this.config.port}`).replace(/\/$/, "");
    return `${base}${path}`;
  }

  private requireToken(req: IncomingMessage, expected: string): void {
    const token = bearerToken(req);
    if (!token) throw new HttpError(401, "unauthorized");
    if (sameToken(token, expected)) return;
    // W1-0: owner/autopilot tokens are accepted wherever the agent token is (actor is derived later).
    if (expected === this.config.agentToken) {
      for (const t of [this.config.ownerToken, this.config.autopilotToken]) {
        if (t && sameToken(token, t)) return;
      }
    }
    const other =
      expected === this.config.agentToken ? this.config.ingestToken : this.config.agentToken;
    if (other && sameToken(token, other)) throw new HttpError(403, "forbidden");
    throw new HttpError(401, "unauthorized");
  }

  private enforceRateLimit(req: IncomingMessage): void {
    const limit = this.config.rateLimitPerMinute ?? 300;
    if (limit <= 0) return;
    const token = bearerToken(req) ?? "";
    const tokenHash = createHash("sha256").update(token).digest("hex").slice(0, 16);
    const key = `${req.socket.remoteAddress ?? "unknown"}:${tokenHash}`;
    const now = Date.now();
    if (now - this.lastRateSweep >= 60_000) {
      this.lastRateSweep = now;
      for (const [entryKey, startedAt] of this.rateWindowStart) {
        if (now - startedAt >= 60_000) {
          this.rateWindowStart.delete(entryKey);
          this.rateCounts.delete(entryKey);
        }
      }
    }
    const windowStart = this.rateWindowStart.get(key) ?? now;
    if (now - windowStart >= 60_000) {
      this.rateWindowStart.set(key, now);
      this.rateCounts.set(key, 0);
    }
    const count = (this.rateCounts.get(key) ?? 0) + 1;
    this.rateCounts.set(key, count);
    if (count > limit) {
      this.audit("rate_limited", { limit, window_ms: 60_000 });
      throw new HttpError(429, "rate_limited");
    }
  }

  private audit(action: string, details: Record<string, unknown>): void {
    try {
      this.app.audit.record(`api.${action}`, { actor: "agent", details });
    } catch {
      // Audit must never break the response path.
    }
  }
}
