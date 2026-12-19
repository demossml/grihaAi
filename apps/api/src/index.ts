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
import { AUTH_RATE_RULES, createRateLimiter } from "./app/rate-limit.js";

export { type AgentStatusProvider, type CreateAppOptions } from "./types.js";

export function createApp(options: CreateAppOptions = {}): Hono {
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
    secretaryRuntime = createSecretaryRuntime({ ...(options.secretary ?? {}), widgetRepo, peerStore });
    app.route("/api/app", secretaryRuntime.routes);
    app.route("/pult/api/app", secretaryRuntime.routes);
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
        const vectorIndex = secretaryRuntime.store.vectorIndexStatus();
        if (!vectorIndex.vecEnabled || vectorIndex.driftCount > 0) {
          checks.vectorIndex = {
            ok: false,
            detail: !vectorIndex.vecEnabled ? "sqlite-vec disabled (cosine fallback)" : `vector_index_drift:${vectorIndex.driftCount}`,
          };
        } else {
          checks.vectorIndex = { ok: true, detail: `sqlite-vec dim=${vectorIndex.dim}` };
        }
        const workerOk = !secretaryRuntime.config.autoStartWorker || secretaryRuntime.worker.isStarted();
        checks.worker = { ok: workerOk, ...(workerOk ? {} : { detail: "worker_not_started" }) };
        const devOk = !(secretaryRuntime.config.devMode && process.env.NODE_ENV === "production");
        checks.devMode = { ok: devOk, ...(devOk ? {} : { detail: "dev_mode_in_production" }) };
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
        .filter(([key]) => key !== "time" && key !== "vectorIndex")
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
  return app;
}

// Optional local serve.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { serve } = await import("@hono/node-server");
  serve({ fetch: createApp().fetch, port: Number(process.env.PORT) || 8787 });
}
