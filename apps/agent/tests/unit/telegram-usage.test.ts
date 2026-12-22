import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TelegramUsageLedger,
  getTelegramUsageLedger,
  recordAssistantMessageUsage,
  recordEstimatedTurnUsage,
  resetTelegramUsageLedgerForTests,
} from "../../src/runtime/providers/telegram-usage.js";
import { usageDayKey } from "../../src/runtime/providers/quota-store.js";
import { openSecretaryStore } from "@griha/secretary-data";

function tempDir(): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-telegram-usage-"));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe("Telegram runtime usage ledger (R-08)", () => {
  it("records usage locally, aggregates today, forwards to the API ledger and enforces the daily budget", () => {
    const { dir, cleanup } = tempDir();
    const previousBudget = process.env.GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET;
    try {
      const now = new Date("2026-12-19T09:00:00.000Z");
      const forwarded: Array<{ url: string; body: Record<string, unknown>; auth?: string }> = [];
      const ledger = new TelegramUsageLedger({
        filePath: path.join(dir, "providers.sqlite"),
        now: () => now,
        apiUrl: "https://griha.local",
        apiToken: "ingest-token",
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          forwarded.push({
            url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
            body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
            auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
          });
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }) as typeof fetch,
      });
      process.env.GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET = "1000";
      try {
        ledger.recordUsage({ providerId: "deepseek", model: "deepseek-flash", inputTokens: 300, outputTokens: 100, cacheHitTokens: 100, telegramId: "777000111" });
        ledger.recordUsage({ providerId: "deepseek", model: "deepseek-v4-pro", inputTokens: 400, outputTokens: 100 });
        const today = ledger.dailyUsage();
        assert.equal(today.calls, 2);
        assert.equal(today.inputTokens, 700);
        assert.equal(today.outputTokens, 200);
        assert.equal(today.totalTokens, 900);
        assert.equal(today.budget, 1000);
        assert.equal(today.exceeded, false);
        assert.ok(today.costUsd > 0);
        assert.equal(ledger.report().length, 2, "/usage report is no longer empty");

        ledger.recordUsage({ providerId: "deepseek", model: "deepseek-flash", inputTokens: 200, outputTokens: 100 });
        assert.equal(ledger.isBudgetExceeded(), true);
        assert.match(ledger.budgetExceededMessage(), /1200\/1000/);

        // API ledger ingest is fire-and-forget but issued once per call.
        assert.equal(forwarded.length, 3);
        assert.equal(forwarded[0]?.url, "https://griha.local/api/app/usage/record");
        assert.equal(forwarded[0]?.auth, "Bearer ingest-token");
        assert.equal(forwarded[0]?.body.model, "deepseek-flash");
        assert.equal(forwarded[0]?.body.inputTokens, 300);
        assert.equal(forwarded[0]?.body.telegramId, "777000111");
        assert.equal(typeof forwarded[0]?.body.costUsd, "number");
      } finally {
        ledger.close();
      }
    } finally {
      if (previousBudget === undefined) delete process.env.GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET;
      else process.env.GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET = previousBudget;
      cleanup();
    }
  });

  it("mirrors Telegram usage into the canonical secretary.sqlite ledger for mapped users", async () => {
    const { dir, cleanup } = tempDir();
    const previousHome = process.env.GRISH_AI_HOME;
    try {
      process.env.GRISH_AI_HOME = dir;
      const store = openSecretaryStore();
      const owner = store.ensureOwner("777000111", "Owner");
      store.close();
      const ledger = new TelegramUsageLedger({
        filePath: path.join(dir, "providers.sqlite"),
        canonical: true,
      });
      try {
        ledger.recordUsage({ providerId: "deepseek", model: "deepseek-v4-pro", inputTokens: 100, outputTokens: 25, telegramId: "777000111" });
      } finally {
        ledger.close();
      }
      const verify = openSecretaryStore();
      try {
        const usage = verify.getUsageSummary(owner.tenantId, owner.id);
        assert.equal(usage.today.calls, 1);
        assert.equal(usage.today.totalTokens, 125);
        const row = verify.db.prepare("SELECT mode FROM provider_usage LIMIT 1").get() as { mode?: string } | undefined;
        assert.equal(row?.mode, "telegram");
        verify.setDailyTokenBudget(owner.id, 100);
      } finally {
        verify.close();
      }
      const budgetCheck = new TelegramUsageLedger({
        filePath: path.join(dir, "providers.sqlite"),
        canonical: true,
      });
      try {
        assert.equal(budgetCheck.isBudgetExceededFor("777000111"), true);
        assert.match(budgetCheck.budgetExceededMessage("777000111"), /125\/100/);
      } finally {
        budgetCheck.close();
      }
    } finally {
      if (previousHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previousHome;
      cleanup();
    }
  });

  it("rolls the daily counter over at local midnight (Europe/Moscow)", () => {
    const { dir, cleanup } = tempDir();
    try {
      let current = new Date("2026-12-19T20:50:00.000Z"); // 23:50 MSK, 19 Dec
      const ledger = new TelegramUsageLedger({ filePath: path.join(dir, "providers.sqlite"), now: () => current });
      try {
        assert.equal(usageDayKey(current), "2026-12-19");
        ledger.recordUsage({ providerId: "deepseek", model: "deepseek-flash", inputTokens: 100, outputTokens: 0 });
        assert.equal(ledger.dailyUsage().totalTokens, 100);
        current = new Date("2026-12-19T21:10:00.000Z"); // 00:10 MSK, 20 Dec
        assert.equal(usageDayKey(current), "2026-12-20");
        assert.equal(ledger.dailyUsage().totalTokens, 0);
        assert.equal(ledger.dailyUsage("2026-12-19").totalTokens, 100);
        ledger.recordUsage({ providerId: "deepseek", model: "deepseek-flash", inputTokens: 50, outputTokens: 0 });
        assert.equal(ledger.dailyUsage().totalTokens, 50);
      } finally {
        ledger.close();
      }
    } finally {
      cleanup();
    }
  });

  it("records pi message_end usage and falls back to an estimate when usage is missing", () => {
    const { dir, cleanup } = tempDir();
    const previousHome = process.env.GRISH_AI_HOME;
    const previousOff = process.env.GRIHA_TELEGRAM_USAGE;
    try {
      process.env.GRISH_AI_HOME = dir;
      delete process.env.GRIHA_TELEGRAM_USAGE;
      resetTelegramUsageLedgerForTests();
      const recorded = recordAssistantMessageUsage(
        { role: "assistant", model: "deepseek-v4-pro", provider: "deepseek", usage: { input: 120, output: 30, cacheRead: 20 } },
        { telegramId: "777000111" },
      );
      assert.equal(recorded, true);
      // Non-assistant / zero-usage messages are ignored.
      assert.equal(recordAssistantMessageUsage({ role: "user", usage: { input: 1, output: 1 } }), false);
      assert.equal(recordAssistantMessageUsage({ role: "assistant", usage: { input: 0, output: 0 } }), false);
      // Fallback estimate for a turn that produced text without usage events.
      assert.equal(recordEstimatedTurnUsage({ prompt: "x".repeat(40), reply: "y".repeat(20), model: "deepseek-flash" }), true);
      const ledger = getTelegramUsageLedger();
      assert.ok(ledger);
      const today = ledger.dailyUsage();
      assert.equal(today.calls, 2);
      assert.equal(today.inputTokens, 120 + 10);
      assert.equal(today.outputTokens, 30 + 5);

      // Disabled flag returns null (no accounting).
      process.env.GRIHA_TELEGRAM_USAGE = "0";
      resetTelegramUsageLedgerForTests();
      assert.equal(getTelegramUsageLedger(), null);
      assert.equal(recordAssistantMessageUsage({ role: "assistant", usage: { input: 5, output: 5 } }), false);
    } finally {
      resetTelegramUsageLedgerForTests();
      if (previousHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = previousHome;
      if (previousOff === undefined) delete process.env.GRIHA_TELEGRAM_USAGE;
      else process.env.GRIHA_TELEGRAM_USAGE = previousOff;
      cleanup();
    }
  });
});
