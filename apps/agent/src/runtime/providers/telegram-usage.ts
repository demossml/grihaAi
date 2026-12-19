/**
 * R-08: Telegram runtime usage ledger and daily budgets.
 *
 * Every pi.dev assistant message with `usage` is recorded locally (QuotaStore:
 * provider_usage + provider_usage_daily) and, when the API ledger ingest is
 * configured, posted to `POST /api/app/usage/record` so Telegram spend shows up
 * in the same ledger as the PWA (no direct reads of the API SQLite file).
 */
import fs from "node:fs";
import path from "node:path";
import { QuotaStore, defaultQuotaDbPath, usageDayKey, type UsageReportRow } from "./quota-store.js";

export interface TelegramUsageRecord {
  providerId: string;
  model: string;
  account?: string;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens?: number;
  costUsd?: number;
  /** Optional attribution for the API ledger. */
  telegramId?: string;
  userId?: string;
}

export interface TelegramDailyUsage {
  day: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  budget: number;
  exceeded: boolean;
}

function estimateCost(model: string, inputTokens: number, outputTokens: number, cacheHitTokens: number): number {
  // Conservative peak pricing for the DeepSeek models used by the bot; the API
  // ledger recomputes cost from the shared price list when it ingests the row.
  const prices: Record<string, { miss: number; hit: number; out: number }> = {
    "deepseek-flash": { miss: 0.3, hit: 0.006, out: 1.2 },
    "deepseek-v4-flash": { miss: 0.3, hit: 0.006, out: 1.2 },
    "deepseek-v4-pro": { miss: 0.99, hit: 0.02, out: 3.96 },
  };
  const price = prices[model];
  if (!price) return 0;
  const hit = Math.min(inputTokens, Math.max(0, cacheHitTokens));
  const miss = Math.max(0, inputTokens - hit);
  return Math.round(((miss * price.miss + hit * price.hit + outputTokens * price.out) / 1_000_000) * 1e8) / 1e8;
}

export class TelegramUsageLedger {
  private readonly store: QuotaStore;
  private readonly now: () => Date;
  private readonly apiUrl?: string;
  private readonly apiToken?: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly account?: string;

  constructor(options: {
    filePath?: string;
    now?: () => Date;
    apiUrl?: string;
    apiToken?: string;
    fetchImpl?: typeof fetch;
    account?: string;
  } = {}) {
    this.now = options.now ?? (() => new Date());
    const filePath = options.filePath ?? defaultQuotaDbPath();
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    } catch {
      /* the DB open below reports a clearer error */
    }
    this.store = new QuotaStore({ filePath, now: this.now });
    this.apiUrl = options.apiUrl?.replace(/\/+$/, "");
    this.apiToken = options.apiToken;
    this.fetchImpl = options.fetchImpl;
    this.account = options.account;
  }

  recordUsage(record: TelegramUsageRecord): void {
    const costUsd = record.costUsd ?? estimateCost(record.model, record.inputTokens, record.outputTokens, record.cacheHitTokens ?? 0);
    this.store.recordUsage({
      providerId: record.providerId,
      model: record.model,
      ...(record.account ?? this.account ? { account: record.account ?? this.account } : {}),
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      costUsd,
    });
    void this.forwardToApiLedger({ ...record, costUsd });
  }

  private async forwardToApiLedger(record: TelegramUsageRecord): Promise<void> {
    if (!this.apiUrl || !this.apiToken) return;
    const fetchFn = this.fetchImpl ?? fetch;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        await fetchFn(`${this.apiUrl}/api/app/usage/record`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiToken}` },
          body: JSON.stringify({
            source: "telegram",
            providerId: record.providerId,
            model: record.model,
            inputTokens: record.inputTokens,
            outputTokens: record.outputTokens,
            cacheHitTokens: record.cacheHitTokens ?? 0,
            costUsd: record.costUsd,
            ...(record.telegramId ? { telegramId: record.telegramId } : {}),
            ...(record.userId ? { userId: record.userId } : {}),
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // The API ledger is an additional sink; the local ledger already has the row.
    }
  }

  dailyBudget(): number {
    const raw = Number(process.env.GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET ?? "");
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  }

  dailyUsage(day: string = usageDayKey(this.now())): TelegramDailyUsage {
    const usage = this.store.dailyUsage(day);
    const budget = this.dailyBudget();
    const totalTokens = usage.inputTokens + usage.outputTokens;
    return {
      day,
      calls: usage.calls,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens,
      costUsd: usage.costUsd,
      budget,
      exceeded: budget > 0 && totalTokens >= budget,
    };
  }

  isBudgetExceeded(): boolean {
    return this.dailyUsage().exceeded;
  }

  budgetExceededMessage(): string {
    const usage = this.dailyUsage();
    return `Дневной лимит токенов в Telegram исчерпан (${usage.totalTokens}/${usage.budget}). Попробуйте завтра.`;
  }

  report(): UsageReportRow[] {
    return this.store.report();
  }

  close(): void {
    this.store.close();
  }
}

export function createTelegramUsageLedgerFromEnv(options: { filePath?: string; now?: () => Date; fetchImpl?: typeof fetch } = {}): TelegramUsageLedger {
  return new TelegramUsageLedger({
    ...options,
    ...(process.env.GRIHA_API_URL ? { apiUrl: process.env.GRIHA_API_URL } : {}),
    ...(process.env.GRIHA_USAGE_INGEST_TOKEN ? { apiToken: process.env.GRIHA_USAGE_INGEST_TOKEN } : {}),
  });
}

let sharedLedger: TelegramUsageLedger | null = null;

/** Process-wide ledger (lazily created). Returns null when accounting is disabled. */
export function getTelegramUsageLedger(): TelegramUsageLedger | null {
  if (process.env.GRIHA_TELEGRAM_USAGE === "0") return null;
  if (!sharedLedger) sharedLedger = createTelegramUsageLedgerFromEnv();
  return sharedLedger;
}

export function resetTelegramUsageLedgerForTests(): void {
  sharedLedger?.close();
  sharedLedger = null;
}

export interface AssistantUsageLike {
  role?: string;
  model?: string;
  provider?: string;
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
}

/**
 * Extract usage from a pi.dev `message_end` event message and record it.
 * Returns true when a usage row was written.
 */
export function recordAssistantMessageUsage(
  message: AssistantUsageLike | undefined,
  attribution: { telegramId?: string; userId?: string } = {},
): boolean {
  const ledger = getTelegramUsageLedger();
  if (!ledger) return false;
  if (!message || message.role !== "assistant" || !message.usage) return false;
  const input = Number(message.usage.input ?? 0);
  const output = Number(message.usage.output ?? 0);
  if (!Number.isFinite(input) || !Number.isFinite(output) || input + output <= 0) return false;
  const model = message.model || message.provider || "unknown";
  ledger.recordUsage({
    providerId: message.provider || "deepseek",
    model,
    inputTokens: input,
    outputTokens: output,
    cacheHitTokens: Number(message.usage.cacheRead ?? 0),
    ...(attribution.telegramId ? { telegramId: attribution.telegramId } : {}),
    ...(attribution.userId ? { userId: attribution.userId } : {}),
  });
  return true;
}

/** Fallback when a turn produced text but no usage events: estimate by length. */
export function recordEstimatedTurnUsage(input: {
  prompt: string;
  reply: string;
  model?: string;
  provider?: string;
  attribution?: { telegramId?: string; userId?: string };
}): boolean {
  const ledger = getTelegramUsageLedger();
  if (!ledger) return false;
  const inputTokens = Math.max(1, Math.ceil(input.prompt.length / 4));
  const outputTokens = Math.max(1, Math.ceil(input.reply.length / 4));
  ledger.recordUsage({
    providerId: input.provider ?? "deepseek",
    model: input.model ?? "unknown",
    inputTokens,
    outputTokens,
    ...(input.attribution?.telegramId ? { telegramId: input.attribution.telegramId } : {}),
    ...(input.attribution?.userId ? { userId: input.attribution.userId } : {}),
  });
  return true;
}
