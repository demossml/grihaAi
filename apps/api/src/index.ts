import { platformMetrics } from "./app/observability/metrics.js";
import { timingSafeEqual } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Hono } from "hono";
import fs from "node:fs";
import { getConfigDir, loadConfig } from "@griha/config";
import { health } from "./routes/health.js";
import { transcribe } from "./routes/transcribe.js";
import { admin } from "./routes/admin.js";
import { control } from "./routes/control.js";
import { authRoutes } from "./routes/auth.js";
import { eventsRoutes } from "./routes/events.js";
import { mcpRoutes } from "./routes/mcp.js";
import { panelRoutes } from "./routes/panel.js";
import { peerRoutes } from "./routes/peers.js";
import { PeerLinkStore } from "./peer-links.js";
import { AuthStore } from "./auth-store.js";
import { createDefaultControlProvider } from "./control.js";
import type { CreateAppOptions } from "./types.js";
import { createDefaultSettingsProvider } from "./settings.js";
import { settingsRoutes } from "./routes/settings.js";
import { createMiniRoutes, miniStaticRoutes } from "./routes/mini.js";
import { createDefaultMiniProvider } from "./mini-app/provider.js";
import { createWidgetRoutes } from "./routes/widgets.js";
import { createWidgetRepository } from "@griha/widgets";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { appStaticRoutes } from "./routes/app-static.js";
import { createShareRoutes } from "./routes/share.js";
import { AUTH_RATE_RULES, createRateLimiter } from "./app/rate-limit.js";
import { attachLiveVoiceWebSocket } from "./app/voice/live/ws.js";

export { type AgentStatusProvider, type CreateAppOptions } from "./types.js";

export function createAppWithRuntime(options: CreateAppOptions = {}): { app: Hono; secretaryRuntime: SecretaryRuntime | null } {
  // Only consult the saved config when the caller did not pass `apiKey`
  // explicitly (an explicit `undefined` means "no key" for tests).
  const apiKey = "apiKey" in options ? options.apiKey : loadConfig()?.adminApiKey;

  const app = new Hono();
  const controlProvider = options.controlProvider ?? createDefaultControlProvider();
  const authStore = options.authStore ?? new AuthStore();
  const settingsProvider = options.settingsProvider ?? createDefaultSettingsProvider();
  const miniProvider =
    options.miniApp?.provider ??
    createDefaultMiniProvider({ settingsProvider, controlProvider });
  const widgetRepo = options.widgets?.repo ?? createWidgetRepository(undefined, options.widgets?.now);
  app.route("/health", health);
  let secretaryRuntime: SecretaryRuntime | null = null;

  app.route("/transcribe", transcribe(options.transcribe, apiKey));
  app.route("/admin", admin(options.statusProvider, apiKey));
  // R-29: the control-API auth routes are rate limited too (claims are brute-force targets).
  app.use("/api/auth/*", createRateLimiter({ rules: AUTH_RATE_RULES }));
  app.route("/api/auth", authRoutes(apiKey, authStore));
  // Mount /api/mini before generic /api middleware so owner-only Mini App auth
  // is not intercepted by the API-key guards of control/settings routes.
  const miniRoutesOptions = {
    provider: miniProvider,
    auth: options.miniApp?.auth,
    widgetRepo,
    kernelAccess: () => (secretaryRuntime ? { store: secretaryRuntime.store, kernel: secretaryRuntime.kernel } : null),
    ...(options.widgets?.telegramSender ? { widgetSender: options.widgets.telegramSender } : {}),
  };
  const widgetRoutesOptions = {
    repo: widgetRepo,
    auth: options.widgets?.auth ?? options.miniApp?.auth,
    ...(options.widgets?.now ? { now: options.widgets.now } : {}),
    ...(options.widgets?.membershipChecker ? { membershipChecker: options.widgets.membershipChecker } : {}),
    ...(options.widgets?.actionHandler ? { actionHandler: options.widgets.actionHandler } : {}),
    ...(options.widgets?.refreshHandler ? { refreshHandler: options.widgets.refreshHandler } : {}),
  };
  // Dedicated host root (`/api/...`) and shared Mini App domain subpath
  // (`/pult/api/...`) so Griha Pult can coexist with 6.7 Coffee on mini.67coffee.ru.
  app.route("/api/mini", createMiniRoutes(miniRoutesOptions));
  app.route("/api/widgets", createWidgetRoutes(widgetRoutesOptions));
  app.route("/pult/api/mini", createMiniRoutes(miniRoutesOptions));
  app.route("/pult/api/widgets", createWidgetRoutes(widgetRoutesOptions));
  const peerStore = options.peerStore ?? new PeerLinkStore();
  const secretaryRequested = options.secretary !== undefined && options.secretary !== null;
  const secretaryEnabled = secretaryRequested ? (options.secretary?.config?.enabled ?? true) : process.env.GRIHA_SECRETARY_PWA === "1";
  if (options.secretary !== null && secretaryEnabled) {
    secretaryRuntime = createSecretaryRuntime({ ...(options.secretary ?? {}), widgetRepo, peerStore, miniProvider });
    app.route("/api/app", secretaryRuntime.routes);
    app.route("/pult/api/app", secretaryRuntime.routes);
    app.route("/s", createShareRoutes(secretaryRuntime.store));
    app.route("/", appStaticRoutes());
  }
  app.route("/", miniStaticRoutes());
  app.route("/api", eventsRoutes(controlProvider, apiKey, authStore, options.environment));
  app.route("/mcp", mcpRoutes(controlProvider, apiKey, authStore));
  app.route("/api/peers", peerRoutes({
    apiKey,
    authStore,
    store: peerStore,
    relay: options.peerRelay,
  }));
  app.route("/api", control(controlProvider, apiKey, authStore));
  app.route("/api", settingsRoutes(settingsProvider, apiKey, authStore));
  app.route("/panel", panelRoutes());
  app.get("/.well-known/oauth-protected-resource", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ["read", "learning:approve", "mcp:call", "supervised", "full"],
    });
  });
  // R-34: Prometheus-style metrics (queue depth/lag, memory, uptime, usage rows).
  app.get("/metrics", async (c) => {
    if (apiKey) {
      const auth = c.req.header("Authorization") ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined;
      const provided = bearer ?? c.req.header("X-API-Key");
      const expected = Buffer.from(apiKey);
      const given = Buffer.from(provided ?? "");
      if (!provided || given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return c.json({ ok: false, error: "Unauthorized" }, 401);
      }
    }
    const lines: string[] = [];
    const add = (name: string, value: number, help: string): void => {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name} ${value}`);
    };
    add("griha_uptime_seconds", Math.round(process.uptime()), "Process uptime in seconds");
    add("griha_process_resident_memory_bytes", process.memoryUsage().rss, "Resident set size in bytes");
    if (secretaryRuntime) {
      const queue = secretaryRuntime.store.queueStats();
      add("griha_turns_queued", queue.queuedTurns, "Turns waiting in the queue");
      add("griha_turns_running", queue.runningTurns, "Turns currently executing");
      add("griha_turns_waiting_approval", queue.waitingApprovals, "Turns waiting for an approval decision");
      add("griha_jobs_queued", queue.queuedJobs, "Background jobs waiting in the queue");
      add("griha_oldest_queued_turn_age_seconds", queue.oldestQueuedTurnAt ? Math.max(0, Math.round((Date.now() - Date.parse(queue.oldestQueuedTurnAt)) / 1000)) : 0, "Age of the oldest queued turn");
      const health = secretaryRuntime.store.healthCheck();
      add("griha_db_healthy", health.ok ? 1 : 0, "1 when the SQLite quick_check passes");
      const live = secretaryRuntime.worker.liveness();
      add("griha_worker_started", live.started ? 1 : 0, "1 when the secretary worker loop is started");
      add("griha_worker_heartbeat_age_seconds", live.lastHeartbeatAgeMs === null ? -1 : Math.round(live.lastHeartbeatAgeMs / 1000), "Age of the worker heartbeat in seconds (-1 when stopped)");
      add("griha_worker_ticks", live.tickCount, "Successful worker ticks since process start");
      add("griha_worker_last_tick_ok", live.lastTickAt !== null && live.lastTickError === null ? 1 : 0, "1 when the last worker tick completed without error");
      const ops = secretaryRuntime.store.operationalStats();
      add("griha_turns_completed", ops.turnsCompleted, "Completed turns currently in the store");
      add("griha_turns_failed", ops.turnsFailed, "Failed turns currently in the store");
      add("griha_turns_cancelled", ops.turnsCancelled, "Cancelled turns currently in the store");
      add("griha_turns_stalled", ops.stalledTurns, "Running turns whose lease has expired");
      add("griha_notifications_pending", ops.notificationsPending, "Notifications waiting for delivery");
      add("griha_notifications_sending", ops.notificationsSending, "Notifications currently being delivered");
      add("griha_notifications_delivered", ops.notificationsDelivered, "Delivered notifications currently in the store");
      add("griha_notifications_partial", ops.notificationsPartial, "Partially delivered notifications currently in the store");
      add("griha_notifications_failed", ops.notificationsFailed, "Failed notifications currently in the store");
      add("griha_notifications_retrying", ops.notificationsRetrying, "Pending notifications that have already had at least one delivery attempt");
      add("griha_notifications_attempts", ops.notificationAttempts, "Total notification delivery attempts recorded in the store");
      const terminalNotifications = ops.notificationsDelivered + ops.notificationsPartial + ops.notificationsFailed;
      add("griha_notifications_delivery_ratio", terminalNotifications > 0 ? Number((ops.notificationsDelivered / terminalNotifications).toFixed(4)) : 0, "Delivered notifications divided by terminal notifications (0 when no terminal rows)");
    }
    const platformText = platformMetrics.snapshot();
    return new Response(`${lines.join("\n")}\n${platformText}`, { headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" } });
  });

  app.get("/ready", (c) => {
    try {
      const cfg = loadConfig();
      const checks: Record<string, { ok: boolean; detail?: string }> = {
        config: { ok: Boolean(cfg) || Boolean(secretaryRuntime) },
      };
      if (secretaryRuntime) {
        const db = secretaryRuntime.store.healthCheck();
        checks.database = { ok: db.ok, ...(db.error ? { detail: db.error } : db.quickCheck && db.quickCheck !== "ok" ? { detail: db.quickCheck } : {}) };
        checks.masterKey = { ok: secretaryRuntime.config.masterKey.length === 32 };
        let storageOk = true;
        try {
          const configDir = getConfigDir();
          fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
          fs.mkdirSync(secretaryRuntime.config.voiceDir, { recursive: true, mode: 0o700 });
          fs.accessSync(secretaryRuntime.config.voiceDir, fs.constants.W_OK);
          fs.accessSync(configDir, fs.constants.W_OK);
        } catch {
          storageOk = false;
        }
        checks.storage = { ok: storageOk };
        const live = secretaryRuntime.worker.liveness();
        const workerStartedOk = !secretaryRuntime.config.autoStartWorker || live.started;
        checks.worker = { ok: workerStartedOk, ...(workerStartedOk ? {} : { detail: "worker_not_started" }) };
        let workerOk = workerStartedOk;
        if (secretaryRuntime.config.autoStartWorker) {
          const maxHeartbeatMs = Math.max(1_000, Number(process.env.GRIHA_WORKER_HEARTBEAT_MAX_MS ?? 30_000) || 30_000);
          const heartbeatOk =
            live.started &&
            live.lastHeartbeatAgeMs !== null &&
            live.lastHeartbeatAgeMs <= maxHeartbeatMs &&
            live.lastTickError === null;
          const heartbeatDetail = !live.started
            ? "worker_not_started"
            : live.lastTickError
              ? `worker_tick_error:${live.lastTickError}`
              : live.lastHeartbeatAgeMs === null
                ? "worker_heartbeat_missing"
                : `heartbeat_age=${Math.round(live.lastHeartbeatAgeMs / 1000)}s,tick_count=${live.tickCount}`;
          checks.workerHeartbeat = { ok: heartbeatOk, ...(heartbeatOk ? {} : { detail: heartbeatDetail }) };
          workerOk = workerStartedOk && heartbeatOk;
        }
        if (secretaryRuntime.config.realtimeVoice) {
          const liveHealth = secretaryRuntime.streamingStt?.healthCheck?.();
          const liveOk = Boolean(secretaryRuntime.streamingStt && liveHealth?.ok && workerOk);
          checks.liveVoice = {
            ok: liveOk,
            detail: liveOk ? (liveHealth?.detail ?? "ready") : !secretaryRuntime.streamingStt ? "streaming_stt_not_configured" : !liveHealth?.ok ? (liveHealth?.detail ?? "streaming_stt_unhealthy") : "worker_not_started",
          };
        }
        if (secretaryRuntime.stt?.healthCheck) {
          const h = secretaryRuntime.stt.healthCheck();
          checks.stt = { ok: h.ok, ...(h.ok ? {} : { detail: h.detail ?? "stt_unhealthy" }) };
        }
        if (secretaryRuntime.tts?.healthCheck) {
          const h = secretaryRuntime.tts.healthCheck();
          checks.tts = { ok: h.ok, ...(h.ok ? {} : { detail: h.detail ?? "tts_unhealthy" }) };
        }
        const devOk = !(secretaryRuntime.config.devMode && process.env.NODE_ENV === "production");
        checks.devMode = { ok: devOk, ...(devOk ? {} : { detail: "dev_mode_in_production" }) };
        // R-34: free disk space (refuse to accept updates/turn writes when the volume is full).
        try {
          const stat = fs.statfsSync(getConfigDir());
          const freeBytes = Number(stat.bavail) * Number(stat.bsize);
          const totalBytes = Number(stat.blocks) * Number(stat.bsize);
          const minFree = Number(process.env.GRIHA_MIN_FREE_BYTES ?? 50 * 1024 * 1024);
          const okDisk = freeBytes >= minFree || (totalBytes > 0 && freeBytes / totalBytes >= 0.02);
          checks.disk = { ok: okDisk, detail: `free=${Math.round(freeBytes / 1024 / 1024)}MB` };
        } catch (error) {
          checks.disk = { ok: true, detail: `statfs_unavailable:${error instanceof Error ? error.message : "error"}` };
        }
        // R-34: queue lag (old queued turn stuck > 5 minutes → degraded detail, not fatal).
        const queue = secretaryRuntime.store.queueStats();
        const oldestAgeMs = queue.oldestQueuedTurnAt ? Date.now() - Date.parse(queue.oldestQueuedTurnAt) : 0;
        checks.queue = {
          ok: oldestAgeMs < 5 * 60_000,
          detail: `queued=${queue.queuedTurns},running=${queue.runningTurns},jobs=${queue.queuedJobs}${queue.oldestQueuedTurnAt ? `,oldest=${Math.round(oldestAgeMs / 1000)}s` : ""}`,
        };
        // R-34: at least one usable LLM provider (devMode mock counts).
        let providerOk = secretaryRuntime.config.devMode || Boolean(process.env.DEEPSEEK_API_KEY);
        if (!providerOk && secretaryRuntime.config.ownerTelegramId) {
          const owner = secretaryRuntime.store.getUserByTelegramId(secretaryRuntime.config.ownerTelegramId);
          providerOk = Boolean(owner && secretaryRuntime.store.listProviders(owner.tenantId, owner.id).some((provider) => provider.enabled));
        }
        checks.provider = { ok: providerOk, ...(providerOk ? {} : { detail: "no_enabled_provider" }) };
      } else {
        let storageOk = true;
        try {
          fs.accessSync(getConfigDir(), fs.constants.W_OK);
        } catch {
          storageOk = false;
        }
        checks.storage = { ok: storageOk };
      }
      checks.time = { ok: true };
      const critical = Object.entries(checks)
        .filter(([key]) => key !== "time" && key !== "queue")
        .every(([, check]) => check.ok);
      return c.json(
        {
          ok: critical,
          status: critical ? "ready" : "degraded",
          version: process.env.GRIHA_VERSION ?? "0.1.0",
          checks,
        },
        critical ? 200 : 503,
      );
    } catch {
      return c.json({ ok: false, status: "degraded", checks: { config: { ok: false } } }, 503);
    }
  });

  app.get("/.well-known/oauth-authorization-server", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/panel`,
      token_endpoint: `${origin}/api/auth/oauth/token`,
      grant_types_supported: ["pairing_code"],
      response_types_supported: ["code"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["read", "learning:approve", "mcp:call", "supervised", "full"],
    });
  });
  return { app, secretaryRuntime };
}

export function createApp(options: CreateAppOptions = {}): Hono {
  return createAppWithRuntime(options).app;
}

// Optional local serve.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { serve } = await import("@hono/node-server");
  const { app, secretaryRuntime } = createAppWithRuntime();
  const server = serve({ fetch: app.fetch, port: Number(process.env.PORT) || 8787 });
  if (secretaryRuntime) attachLiveVoiceWebSocket(server as unknown as HttpServer, secretaryRuntime);
}
