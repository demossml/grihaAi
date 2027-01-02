import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { ROLE_CAPABILITIES, type User } from "@griha/secretary-core";
import { estimateCostUsd } from "@griha/providers";
import { AppSecretVault, createSqliteRepositories, openSecretaryStore, withRepositoryOverrides, type Repositories, type RepositoryOverrides, type SecretaryStore } from "@griha/secretary-data";
import { createEvolutionSinkFromEnv, type EvolutionSink } from "@griha/core";
import { createWidgetRepository, type WidgetRepository } from "@griha/widgets";
import { createSttProviderFromEnv, type SttProvider } from "@griha/stt";
import { createTtsProviderFromEnv, type TtsProvider } from "@griha/tts";
import { createStreamingSttProviderFromEnv, type StreamingSttProvider } from "./voice/live/streaming-stt.js";
import { LiveDiagnostics } from "./voice/live/diagnostics.js";
import { resolveSecretaryConfig, type SecretaryAppConfig, type SecretaryConfigOverrides } from "./config.js";
import { AppError, appErrorResponse } from "./errors.js";
import { requireAppSession, appUser } from "./auth/middleware.js";
import { requireAppCapability } from "./auth/permissions.js";
import { createAuthRoutes } from "./auth/routes.js";
import { ProviderService } from "./providers/service.js";
import { createProviderRoutes } from "./providers/routes.js";
import { TurnWorker } from "./turns/worker.js";
import { createChatRoutes } from "../routes/app/chat.js";
import { createSpaceRoutes } from "../routes/app/spaces.js";
import { createPersonaRoutes, createRoomInviteRoutes, createRoomRoutes, createSpaceRoomRoutes } from "../routes/app/rooms.js";
import { createSecretaryRoomRoutes } from "../routes/app/secretary-rooms.js";
import { createSyncRoutes } from "../routes/app/sync.js";
import { createKnowledgeRoutes } from "../routes/app/knowledge.js";
import { createDeviceRoutes } from "../routes/app/devices.js";
import { createAppMcpRoutes } from "../routes/app/mcp.js";
import { createHostRoutes } from "../routes/app/host.js";
import { createCliToolRoutes } from "../routes/app/cli-tools.js";
import { cachedSandboxMeta, publicSandboxMeta } from "./cli-skills/sandbox-probe.js";
import { createRuntimeRoutes } from "../routes/app/runtime.js";
import { createPolicyRoutes } from "../routes/app/policy.js";
import { createWorkspaceRoutes } from "../routes/app/workspaces.js";
import { createPlanRoutes, createAgentProfileRoutes } from "../routes/app/plans.js";
import { createEvalRoutes } from "../routes/app/evals.js";
import { createHookRoutes } from "../routes/app/hooks.js";
import { createAutomationRoutes } from "../routes/app/automations.js";
import { createGoalRoutes, createStandingOrderRoutes } from "../routes/app/goals.js";
import { createPermissionRoutes } from "../routes/app/permissions.js";
import { createPluginRoutes } from "../routes/app/plugins.js";
import { createProgressRoutes } from "../routes/app/progress.js";
import { createVoiceLiveRoutes } from "../routes/app/voice-live.js";
import { resolveLiveTransportConfig } from "./voice/live/transport.js";
import { createUrlContextRoutes } from "../routes/app/url-context.js";
import { createAcpRoutes } from "../routes/app/acp.js";
import { createSubagentRoutes } from "../routes/app/subagents.js";
import { createChannelRoutes } from "../routes/app/channels.js";
import { createKanbanRoutes } from "../routes/app/kanban.js";
import { createWatchRoutes } from "../routes/app/watch.js";
import { createQaRoutes } from "../routes/app/qa.js";
import { createWorkflowRoutes } from "../routes/app/workflows.js";
import { createVoiceRoutes } from "../routes/app/voice.js";
import { createMemoryRoutes } from "../routes/app/memory.js";
import { createAppSettingsRoutes } from "../routes/app/settings.js";
import { createSearchRoutes } from "../routes/app/search.js";
import { createDigestRoutes } from "../routes/app/digest.js";
import { createTaskRoutes } from "../routes/app/tasks.js";
import { createFinanceRoutes } from "../routes/app/finance.js";
import { createAppWidgetRoutes } from "../routes/app/widgets.js";
import { createPushRoutes } from "../routes/app/push.js";
import { createApprovalRoutes } from "../routes/app/approvals.js";
import { createInboxRoutes } from "../routes/app/inbox.js";
import { createToolSetRoutes } from "../routes/app/tool-sets.js";
import { createSessionStateRoutes } from "../routes/app/session-states.js";
import { createRunRoutes } from "../routes/app/runs.js";
import { createArtifactRoutes } from "../routes/app/artifacts.js";
import { createActionCenterRoutes } from "../routes/app/action-center.js";
import { ensureApiKernel, type ApiKernel } from "./kernel.js";
import { createJobRoutes } from "../routes/app/jobs.js";
import { createRateLimiter } from "./rate-limit.js";
import { ConnectorService } from "./connectors/service.js";
import { PeerLinkStore } from "../peer-links.js";
import { createEnvironmentRoutes } from "../routes/app/environments.js";
import { MCP_TOOLS } from "../routes/mcp.js";
import { createConnectorRoutes } from "../routes/app/connectors.js";
import { createInviteRoutes } from "../routes/app/invites.js";
import { createAttachmentRoutes } from "../routes/app/attachments.js";
import { NoteMediaService } from "./media/note-media.js";
import { createSkillRoutes } from "../routes/app/skills.js";
import { createSecurityRoutes } from "../routes/app/security.js";
import { createFeedbackRoutes, createObservabilityRoutes } from "../routes/app/observability.js";
import { createSecretRoutes } from "../routes/app/secrets.js";
import { createMemberRoutes } from "../routes/app/members.js";
import { createAssignmentRoutes } from "../routes/app/assignments.js";
import { createGrantRoutes } from "../routes/app/grants.js";
import { NotificationDispatcher, type NotificationDispatcherOptions } from "./notifications/dispatcher.js";
import { deriveApprovalActionKey } from "./notifications/approval-action.js";
import { resolveVapidConfig } from "./push/vapid.js";
import type { MiniAppProvider } from "../mini-app/provider.js";

export interface SecretaryRuntimeOptions {
  store?: SecretaryStore;
  config?: SecretaryConfigOverrides;
  fetchImpl?: typeof fetch;
  transcribe?: (audio: Buffer, mime: string, opts: { language?: string }) => Promise<string>;
  stt?: SttProvider;
  tts?: TtsProvider;
  streamingStt?: StreamingSttProvider;
  connectors?: ConnectorService;
  peerStore?: PeerLinkStore;
  widgetRepo?: WidgetRepository;
  notifications?: NotificationDispatcherOptions;
  now?: () => Date;
  /** R-42: repository overrides (default: SQLite adapter over the store). */
  repositories?: RepositoryOverrides;
  secretVault?: AppSecretVault;
  evolutionSink?: EvolutionSink;
  liveDiagnostics?: LiveDiagnostics;
  /** Shared assistant style (Mini App settings) exposed to the PWA settings screen. */
  miniProvider?: MiniAppProvider;
}

export interface SecretaryRuntime {
  routes: Hono;
  worker: TurnWorker;
  store: SecretaryStore;
  config: SecretaryAppConfig;
  providers: ProviderService;
  connectors: ConnectorService;
  streamingStt?: StreamingSttProvider;
  stt?: SttProvider;
  tts?: TtsProvider;
  repositories: Repositories;
  secretVault: AppSecretVault;
  noteMedia: NoteMediaService;
  kernel: ApiKernel;
  evolutionSink?: EvolutionSink;
  liveDiagnostics: LiveDiagnostics;
}

export function createSecretaryRuntime(options: SecretaryRuntimeOptions = {}): SecretaryRuntime {
  const now = options.now ?? (() => new Date());
  const store = options.store ?? openSecretaryStore(undefined, now);
  const repositories = withRepositoryOverrides(createSqliteRepositories(store), options.repositories);
  const config = resolveSecretaryConfig(options.config);
  const kernel = ensureApiKernel(store, config);
  const providers = new ProviderService(store, config, options.fetchImpl);
  const stt = options.stt ?? createSttProviderFromEnv(process.env, options.fetchImpl);
  const tts = options.tts ?? createTtsProviderFromEnv(process.env, options.fetchImpl);
  const streamingStt = options.streamingStt ?? createStreamingSttProviderFromEnv(process.env, stt);
  const streamingHealth = streamingStt?.healthCheck?.() ?? { ok: Boolean(streamingStt) };
  const sttHealth = stt?.healthCheck?.() ?? { ok: Boolean(stt) };
  const ttsHealth = tts?.healthCheck?.() ?? { ok: Boolean(tts) };
  const connectors = options.connectors ?? new ConnectorService(store, config, { fetchImpl: options.fetchImpl, now });
  const peerStore = options.peerStore ?? new PeerLinkStore();
  const approvalActionSecret = options.notifications?.approvalActionSecret ?? deriveApprovalActionKey(config.masterKey);
  const notifications = new NotificationDispatcher(store, { ...(options.notifications ?? {}), approvalActionSecret }, now);
  const secretVault = options.secretVault ?? new AppSecretVault(store, config.masterKey);
  const evolutionSink =
    options.evolutionSink ??
    createEvolutionSinkFromEnv({ ...process.env, EVOLUTION_SERVICE: "api" });
  const liveDiagnostics = options.liveDiagnostics ?? new LiveDiagnostics();
  const worker = new TurnWorker(
    store,
    providers,
    now,
    notifications,
    connectors,
    secretVault,
    evolutionSink,
    options.fetchImpl,
    config.voiceDir,
    options.fetchImpl,
    kernel,
  );
  const noteMedia = new NoteMediaService({
    store,
    config,
    ...(options.transcribe ? { transcribe: options.transcribe } : {}),
    ...(stt ? { stt } : {}),
    now,
  });
  const widgetRepo = options.widgetRepo ?? createWidgetRepository(undefined, now);
  const routes = new Hono();
  routes.use("*", createRateLimiter());

  routes.get("/meta", (c) =>
    c.json({
      ok: true,
      name: "griha-secretary",
      version: "0.1.0",
      features: {
        pwa: true,
        voice: true,
        providers: true,
        push: resolveVapidConfig(store).configured,
        widgets: true,
        dialogueMode: true,
        tokenUsage: true,
        serverStt: Boolean(options.transcribe || (stt && sttHealth.ok)),
        serverTts: Boolean(tts && ttsHealth.ok),
        continuousVoice: config.continuousVoice,
        voiceNotes: noteMedia.canUpload("voice_note"),
        videoNotes: noteMedia.canUpload("video_note"),
        mediaNotes: noteMedia.available,
        realtimeVoice: Boolean(config.realtimeVoice && streamingStt && streamingHealth.ok),
        webrtcVoice: Boolean(config.realtimeVoice && streamingStt && streamingHealth.ok && resolveLiveTransportConfig(process.env).webrtc),
        liveStt: Boolean(streamingStt && streamingHealth.ok),
        ...(streamingHealth.ok ? {} : { liveSttError: streamingHealth.detail }),
        ...(stt && !sttHealth.ok ? { serverSttError: sttHealth.detail } : {}),
        ...(tts && !ttsHealth.ok ? { serverTtsError: ttsHealth.detail } : {}),
        runtime: true,
        execPolicy: true,
        cachePolicy: true,
        connectors: true,
        environments: true,
        finance: true,
        mcp: true,
        actionCenter: config.actionCenter,
        agentKernel: config.kernelMode !== "off",
        kernelMode: config.kernelMode,
        toolRegistryMode: config.toolRegistryMode,
        runGraphMode: config.runGraphMode,
        memoryV2Mode: config.memoryV2Mode,
        subagentKernelMode: config.subagentKernelMode,
        browserWorker: config.browserWorker,
      },
      // CLI-03/V4-16: report what the sandbox can actually do; public /meta omits probe error text.
      sandbox: publicSandboxMeta(cachedSandboxMeta(process.env)),
      devLogin: config.devMode,
      ownerConfigured: Boolean(config.ownerTelegramId),
      appBaseUrl: config.appBaseUrl,
    botUsername: process.env.GRIHA_BOT_USERNAME?.trim() ?? "",
    }),
  );
  // V4-06: /auth регистрируется ПОСЛЕ middleware сессии/скоупов (ниже), иначе
  // read-only device-сессия может отозвать/разлогинить владельца.
  const sessionMiddleware = requireAppSession(store);
  // R-29: exact public-path allowlist (was substring/endsWith, so e.g.
  // /attachments/meta bypassed the session middleware). normalizeAppPath strips
  // the /api/app and /pult/api/app prefixes.
  // AUTH-01: only genuinely anonymous auth endpoints stay public.
  // /auth/pair/create, /auth/sessions*, /auth/logout require a session (+ scope check).
  const PUBLIC_AUTH_PATHS = new Set([
    "/auth/pair/claim",
    "/auth/invite/claim",
    "/auth/reentry/claim",
    "/auth/dev-login",
    "/auth/pair/request",
    "/auth/claims",
  ]);
  const isPublicAppPath = (path: string): boolean => {
    const normalized = path.replace(/^\/(?:pult\/api\/app|api\/app)(?=\/|$)/, "") || "/";
    return normalized === "/meta" || PUBLIC_AUTH_PATHS.has(normalized) || normalized === "/usage/record" || normalized === "/rooms/bridge/inbound" || normalized.startsWith("/automations/webhook/") || normalized.startsWith("/channels/ingress/") || normalized.startsWith("/acp/executor/");
  };
  routes.use("*", async (c, next) => {
    if (isPublicAppPath(c.req.path)) {
      await next();
      return;
    }
    return sessionMiddleware(c, next);
  });
  const capabilityMiddleware = requireAppCapability(store);
  routes.use("*", async (c, next) => {
    if (isPublicAppPath(c.req.path)) {
      await next();
      return;
    }
    return capabilityMiddleware(c, next);
  });
  routes.route("/auth", createAuthRoutes(store, config));

  routes.get("/me", (c) => {
    try {
      const user = appUser(c);
      return c.json({
        ok: true,
        user,
        capabilities: store.effectiveCapabilities(user),
        permissionMode: store.getPermissionMode(user.id),
        dailyTokenBudget: store.getDailyTokenBudget(user.id),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.patch("/me", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({}));
      const patch: { displayName?: string; timezone?: string } = {};
      if (typeof body.displayName === "string") patch.displayName = body.displayName.slice(0, 120);
      if (typeof body.timezone === "string") patch.timezone = body.timezone.slice(0, 80);
      // "Права только сужаются": a user can never raise their own budget or change
      // the permission mode. These fields are managed by owner/admin only.
      const canManageOwnPolicy = user.role === "owner" || user.role === "admin";
      const denySelfPolicy = (field: "permissionMode" | "dailyTokenBudget", capability: string): never => {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "capability.denied",
          targetType: "route",
          targetId: "/me",
          meta: { capability, field },
        });
        throw new AppError(403, "capability_denied", { capability, field });
      };
      if (typeof body.permissionMode === "string") {
        if (!canManageOwnPolicy) denySelfPolicy("permissionMode", "usage.manage");
        const mode = body.permissionMode;
        if (mode !== "readonly" && mode !== "strict" && mode !== "default" && mode !== "auto_safe") throw new AppError(400, "permission_mode_invalid");
        store.setPermissionMode(user.id, mode);
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "permission_mode.update", targetType: "user", targetId: user.id, meta: { mode } });
      }
      if (typeof body.dailyTokenBudget === "number" && Number.isFinite(body.dailyTokenBudget)) {
        if (!canManageOwnPolicy) denySelfPolicy("dailyTokenBudget", "usage.manage");
        if (body.dailyTokenBudget < 0) throw new AppError(400, "validation_error");
        store.setDailyTokenBudget(user.id, body.dailyTokenBudget);
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "usage_budget.update", targetType: "user", targetId: user.id, meta: { dailyTokenBudget: body.dailyTokenBudget } });
      }
      const updated = store.updateUser(user.id, patch);
      return c.json({
        ok: true,
        user: updated,
        permissionMode: store.getPermissionMode(user.id),
        dailyTokenBudget: store.getDailyTokenBudget(user.id),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  // Shared "how Grisha talks" style. The same settings power the Telegram Mini App;
  // only owner/admin may change them, everyone authenticated may read them.
  const AssistantStyleSchema = z.object({
    tone: z.enum(["business", "neutral", "friendly"]).optional(),
    length: z.enum(["short", "balanced", "detailed"]).optional(),
    language: z.enum(["auto", "ru", "en"]).optional(),
    emoji: z.enum(["none", "low", "normal"]).optional(),
    address: z.enum(["you", "formal"]).optional(),
  }).strict();

  routes.get("/assistant-style", async (c) => {
    try {
      appUser(c);
      if (!options.miniProvider) return c.json({ ok: true, style: null });
      const assistant = await options.miniProvider.getAssistant();
      return c.json({ ok: true, style: assistant.settings.style });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.patch("/assistant-style", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "capability.denied",
          targetType: "route",
          targetId: "/assistant-style",
          meta: { field: "assistantStyle" },
        });
        throw new AppError(403, "capability_denied", { field: "assistantStyle" });
      }
      const parsed = AssistantStyleSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success || Object.keys(parsed.data).length === 0) throw new AppError(400, "validation_error");
      if (!options.miniProvider) throw new AppError(503, "assistant_settings_unavailable");
      const result = await options.miniProvider.updateAssistant({ style: parsed.data }, user.id);
      return c.json({ ok: true, style: result.settings.style });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.route("/providers", createProviderRoutes(providers));
  routes.route("/secrets", createSecretRoutes(store, { secretVault }));
  routes.route("/chat", createChatRoutes(store, repositories, { secretVault, noteMedia }));
  routes.route("/spaces", createSpaceRoutes(store, repositories));
  routes.route("/spaces", createSpaceRoomRoutes(store, repositories));
  routes.route("/rooms", createRoomRoutes(store, repositories, { noteMedia, secretVault }));
  routes.route("/secretary/rooms", createSecretaryRoomRoutes(store));
  routes.route("/personas", createPersonaRoutes(store));
  routes.route("/room-invites", createRoomInviteRoutes(store));
  routes.route("/sync", createSyncRoutes(store, repositories, { secretVault }));
  routes.route("/knowledge", createKnowledgeRoutes(store));
  routes.route("/devices", createDeviceRoutes(store));
  routes.route("/app-mcp", createAppMcpRoutes(store));
  routes.route("/host", createHostRoutes(store));
  routes.route("/cli-tools", createCliToolRoutes(store, { secretVault, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), now }));
  routes.route("/runtime", createRuntimeRoutes(store));
  routes.route("/policy", createPolicyRoutes(store));
  routes.route("/workspaces", createWorkspaceRoutes(store));
  routes.route("/plans", createPlanRoutes(store));
  routes.route("/agent-profiles", createAgentProfileRoutes(store));
  routes.route("/evals", createEvalRoutes(store));
  routes.route("/hooks", createHookRoutes(store));
  routes.route("/automations", createAutomationRoutes(store, { secretVault }));
  routes.route("/goals", createGoalRoutes(store));
  routes.route("/standing-orders", createStandingOrderRoutes(store));
  routes.route("/permissions", createPermissionRoutes(store, { providers }));
  routes.route("/plugins", createPluginRoutes(store));
  routes.route("/progress", createProgressRoutes(store));
  routes.route("/voice-live", createVoiceLiveRoutes({ store, config, ...(streamingStt ? { streamingStt } : {}), ...(tts ? { tts } : {}), worker, liveDiagnostics, ...(evolutionSink ? { evolutionSink } : {}) }));
  routes.route("/url-context", createUrlContextRoutes(store));
  routes.route("/acp", createAcpRoutes(store));
  routes.route("/subagents", createSubagentRoutes(store));
  routes.route("/channels", createChannelRoutes(store));
  routes.route("/kanban", createKanbanRoutes(store));
  routes.route("/watch", createWatchRoutes(store));
  routes.route("/qa", createQaRoutes(store));
  routes.route("/workflows", createWorkflowRoutes(store));
  routes.route("/voice", createVoiceRoutes({
    store,
    config,
    ...(options.transcribe ? { transcribe: options.transcribe } : {}),
    ...(stt ? { stt } : {}),
    ...(tts ? { tts } : {}),
  }));
  routes.route("/memory", createMemoryRoutes(store, { providers }));
  routes.route("/settings", createAppSettingsRoutes(store));
  routes.route("/finance", createFinanceRoutes(store));
  routes.route("/search", createSearchRoutes(store, widgetRepo));
  routes.route("/digest", createDigestRoutes(store, now));
  routes.route("/connectors", createConnectorRoutes(connectors));
  routes.route("/invites", createInviteRoutes(store));
  routes.route("/members", createMemberRoutes(store));
  routes.route("/assignments", createAssignmentRoutes(store));
  routes.route("/grants", createGrantRoutes(store));
  routes.route("/attachments", createAttachmentRoutes(store, config, repositories, { noteMedia }));
  routes.route("/skills", createSkillRoutes(store, { secretVault, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), now }));
  routes.route("/security", createSecurityRoutes(store, { now }));
  routes.route("/observability", createObservabilityRoutes(store));
  routes.route("/chat", createFeedbackRoutes(store));
  routes.route("/environments", createEnvironmentRoutes(peerStore, store));
  routes.get("/mcp", (c) => {
    try {
      appUser(c);
      return c.json({
        ok: true,
        endpoint: "/mcp",
        tools: MCP_TOOLS,
        scopes: ["read", "mcp:call", "learning:approve"],
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  routes.route("/", createTaskRoutes(store));
  routes.post("/proposals/:id/accept", async (c) => {
    try {
      const user = appUser(c);
      const res = await worker.resolveProposal({ tenantId: user.tenantId, userId: user.id, proposalId: c.req.param("id"), decision: "accept" });
      if (!res.ok) {
        if (res.error === "not_found" || res.error === "not_pending") throw new AppError(404, "proposal_not_found");
        if (res.error === "proposal_expired") throw new AppError(410, "proposal_expired");
        if (res.error === "assignee_not_room_member") throw new AppError(400, "assignee_not_room_member");
        if (res.error === "forbidden") throw new AppError(403, "forbidden");
        throw new AppError(400, res.error);
      }
      return c.json({ ok: true, result: res.result ?? null });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.post("/proposals/:id/decline", async (c) => {
    try {
      const user = appUser(c);
      const res = await worker.resolveProposal({ tenantId: user.tenantId, userId: user.id, proposalId: c.req.param("id"), decision: "decline" });
      if (!res.ok) {
        if (res.error === "not_found" || res.error === "not_pending") throw new AppError(404, "proposal_not_found");
        if (res.error === "proposal_expired") throw new AppError(410, "proposal_expired");
        throw new AppError(400, res.error);
      }
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.route("/widgets", createAppWidgetRoutes(store, widgetRepo));
  routes.route("/push", createPushRoutes(store, { notifications }));
  routes.route("/approvals", createApprovalRoutes(store, repositories, kernel, approvalActionSecret, () => now().getTime()));
  routes.route("/inbox", createInboxRoutes(store));
  routes.route("/tool-sets", createToolSetRoutes(store));
  routes.route("/session-states", createSessionStateRoutes(store));
  routes.route("/runs", createRunRoutes(kernel, store));
  routes.route("/artifacts", createArtifactRoutes(kernel, store));
  routes.route("/action-center", createActionCenterRoutes(kernel, store));
  routes.route("/jobs", createJobRoutes(store));

  // R-08: service-to-service usage ingest for the Telegram runtime.
  // Disabled unless GRIHA_USAGE_INGEST_TOKEN is configured; authenticated by
  // that bearer token instead of a user session cookie.
  const UsageIngestSchema = z.object({
    source: z.string().min(1).max(40).optional(),
    model: z.string().min(1).max(120),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheHitTokens: z.number().int().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
    telegramId: z.string().min(1).max(64).optional(),
    userId: z.string().min(1).max(80).optional(),
    // EVR-10: если передан — обязан совпасть с тенантом сервисного токена.
    tenantId: z.string().min(1).max(80).optional(),
  });
  routes.post("/usage/record", async (c) => {
    try {
      const expected = process.env.GRIHA_USAGE_INGEST_TOKEN?.trim();
      // EVR-10: сервисный токен действует только внутри одного тенанта.
      // Без привязки (GRIHA_USAGE_INGEST_TENANT_ID) маршрут выключен — как без токена.
      const ingestTenantId = process.env.GRIHA_USAGE_INGEST_TENANT_ID?.trim();
      if (!expected || !ingestTenantId) throw new AppError(404, "not_found");
      const header = c.req.header("authorization") ?? "";
      const provided = header.replace(/^Bearer\s+/i, "").trim();
      const a = Buffer.from(provided);
      const b = Buffer.from(expected);
      if (!provided || a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(401, "ingest_unauthorized");
      const parsed = UsageIngestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const body = parsed.data;
      if (body.tenantId && body.tenantId !== ingestTenantId) throw new AppError(403, "tenant_mismatch");
      const user = body.userId
        ? store.getUser(body.userId)
        : body.telegramId
          ? store.getUserByTelegramId(body.telegramId)
          : undefined;
      if (!user) throw new AppError(404, "user_not_found");
      if (user.tenantId !== ingestTenantId) throw new AppError(403, "tenant_mismatch");
      const cacheHitTokens = Math.min(body.inputTokens, body.cacheHitTokens ?? 0);
      const computedCostUsd = estimateCostUsd(body.model, { inputTokens: body.inputTokens, outputTokens: body.outputTokens, cacheHitTokens });
      // EVR-10: клиент не может назвать произвольную стоимость — не больше двух расчётных.
      if (body.costUsd !== undefined && body.costUsd > computedCostUsd * 2) throw new AppError(400, "cost_usd_out_of_range");
      const costUsd = body.costUsd ?? computedCostUsd;
      store.recordUsage({
        tenantId: user.tenantId,
        userId: user.id,
        model: body.model,
        inputTokens: body.inputTokens,
        outputTokens: body.outputTokens,
        cacheHitTokens,
        costUsd,
        mode: `ingest:${body.source ?? "external"}`,
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "usage.ingest",
        targetType: "user",
        targetId: user.id,
        meta: { source: body.source ?? "external", model: body.model, inputTokens: body.inputTokens, outputTokens: body.outputTokens, costUsd },
      });
      return c.json({ ok: true, costUsd });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.get("/usage", (c) => {
    try {
      const user = appUser(c);
      return c.json({
        ok: true,
        usage: repositories.usage.summary(user.tenantId, user.id),
        dailyTokenBudget: store.getDailyTokenBudget(user.id),
        ttsCharsToday: store.ttsCharsToday(user.tenantId, user.id),
        ttsDailyChars: config.ttsDailyChars,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.get("/usage/efficiency", (c) => {
    try {
      const user = appUser(c);
      const since = c.req.query("since")?.trim() || undefined;
      return c.json({
        ok: true,
        efficiency: store.getTokenEfficiencyReport({
          tenantId: user.tenantId,
          userId: user.id,
          ...(since ? { since } : {}),
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.get("/audit", (c) => {
    try {
      const user = appUser(c);
      const limitRaw = Number(c.req.query("limit") ?? "50");
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200) : 50;
      const beforeRaw = Number(c.req.query("before") ?? "");
      const action = c.req.query("action")?.trim() || undefined;
      const userId = c.req.query("userId")?.trim() || undefined;
      const fromRaw = c.req.query("from")?.trim() || undefined;
      const toRaw = c.req.query("to")?.trim() || undefined;
      const fromDate = fromRaw ? new Date(fromRaw) : undefined;
      const toDate = toRaw ? new Date(toRaw) : undefined;
      if ((fromDate && Number.isNaN(fromDate.getTime())) || (toDate && Number.isNaN(toDate.getTime()))) {
        throw new AppError(400, "validation_error", { field: fromDate && Number.isNaN(fromDate.getTime()) ? "from" : "to" });
      }
      const entries = store.listAudit({
        tenantId: user.tenantId,
        limit: limit + 1,
        ...(Number.isFinite(beforeRaw) && beforeRaw > 0 ? { beforeId: beforeRaw } : {}),
        ...(action ? { action } : {}),
        ...(userId ? { userId } : {}),
        ...(fromDate ? { from: fromDate.toISOString() } : {}),
        ...(toDate ? { to: toDate.toISOString() } : {}),
      });
      const hasMore = entries.length > limit;
      const page = hasMore ? entries.slice(0, limit) : entries;
      const nextBeforeId = hasMore ? page[page.length - 1]?.id : undefined;
      return c.json({ ok: true, entries: page, hasMore, ...(nextBeforeId ? { nextBeforeId } : {}) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.post("/dev/tick", async (c) => {
    try {
      if (!config.devMode) throw new AppError(404, "not_found");
      const processed = await worker.tick();
      return c.json({ ok: true, processed });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  routes.post("/dev/reminders/dispatch", (c) => {
    try {
      if (!config.devMode) throw new AppError(404, "not_found");
      // tick() also claims turns; expose only reminder side via worker.tick? keep simple: run tick.
      void worker.tick();
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  if (config.autoStartWorker) worker.start();

  void noteMedia.recover();
  return { routes, worker, store, config, providers, connectors, repositories, secretVault, noteMedia, kernel, liveDiagnostics, ...(evolutionSink ? { evolutionSink } : {}), ...(streamingStt ? { streamingStt } : {}), ...(stt ? { stt } : {}), ...(tts ? { tts } : {}) };
}

export type { User };
