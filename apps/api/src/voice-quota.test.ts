import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { MockTtsProvider } from "@griha/tts";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 12);

describe("TTS daily character quota and accounting (R-23)", () => {
  it("returns 429 tts_daily_quota_exceeded after the daily limit and records chars", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-tts-quota-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const runtime = createSecretaryRuntime({
        store,
        config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice"), ttsDailyChars: 25 },
        tts: new MockTtsProvider(),
      });
      const app = new Hono().route("/api/app", runtime.routes);
      const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const tts = (text: string) =>
        app.request("/api/app/voice/tts", {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify({ text, format: "wav" }),
        });

      const first = await tts("1234567890"); // 10 chars
      assert.equal(first.status, 200);
      const second = await tts("123456789012345"); // 15 chars -> 25/25
      assert.equal(second.status, 200);
      const third = await tts("ещё текст"); // would exceed 25
      assert.equal(third.status, 429);
      const body = (await third.json()) as { error: string; limit: number; used: number };
      assert.equal(body.error, "tts_daily_quota_exceeded");
      assert.equal(body.limit, 25);
      assert.equal(body.used, 25);

      const owner = store.getUserByTelegramId(OWNER)!;
      assert.equal(store.ttsCharsToday(owner.tenantId, owner.id), 25);
      const usage = await app.request("/api/app/usage", { headers: { Cookie: cookie } });
      const usageBody = (await usage.json()) as { ttsCharsToday: number; ttsDailyChars: number };
      assert.equal(usageBody.ttsCharsToday, 25);
      assert.equal(usageBody.ttsDailyChars, 25);

      // A long single request is rejected before synthesis as well.
      const huge = await tts("я".repeat(100));
      assert.equal(huge.status, 429);
      const audit = store.listAudit({ tenantId: owner.tenantId, limit: 50, action: "voice.tts" });
      assert.equal(audit.length, 2, "rejected requests must not be audited as synthesized");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
