import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-e2e-"));
process.env.GRISH_AI_HOME = home;
process.env.GRIHA_SECRETARY_WORKER = "1";
process.env.GRIHA_MINI_OWNER_IDS = "777000111";
process.env.GRIHA_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
process.env.GRIHA_STT_PROVIDER = "mock";
process.env.GRIHA_TTS_PROVIDER = "mock";
// Media-notes e2e exercises video circles explicitly; production default keeps video notes off.
process.env.GRIHA_VIDEO_NOTES = "1";
process.env.GRIHA_SECRETARY_REALTIME = "1";
// The e2e suite shares one IP across every test; keep the default-app limiter generous.
process.env.GRIHA_RATE_LIMIT_DEFAULT_PER_MINUTE = "10000";
process.env.GRIHA_RATE_LIMIT_AUTH_DEV_LIMIT = "10000";
delete process.env.DEEPSEEK_API_KEY;
delete process.env.DEEPSEEK_BASE_URL;

const { createAppWithRuntime } = await import("../apps/api/dist/index.js");
const { attachLiveVoiceWebSocket } = await import("../apps/api/dist/app/voice/live/ws.js");
const { app, secretaryRuntime } = createAppWithRuntime({
  // AUTH-03/V4-30: dev-login is forbidden when PWA is enabled in config, so the e2e
  // fixture leaves `enabled` unset (createAppWithRuntime still mounts the secretary
  // shell by default) and uses devMode overrides on loopback.
  secretary: { config: { devMode: true } },
});
const server = serve({ fetch: app.fetch, port: 8795, hostname: "127.0.0.1" });
if (secretaryRuntime) attachLiveVoiceWebSocket(server, secretaryRuntime);
console.log(`E2E server ready (${home})`);

function shutdown() {
  server.close(() => {
    fs.rmSync(home, { recursive: true, force: true });
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2_000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
