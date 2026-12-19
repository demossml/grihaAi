/**
 * Durable provider usage and quota state.
 * Stores per-call token usage, per-provider cooldown/reset and produces simple
 * usage reports without holding secrets.
 */
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import type { GrihaQuotaSnapshot } from "@griha/shared-types";

export interface ProviderUsageInput {
  providerId: string;
  model: string;
  account?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface UsageReportRow {
  providerId: string;
  model: string;
  account?: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  updatedAt: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS provider_usage (
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider_id, model, account)
);
CREATE TABLE IF NOT EXISTS provider_usage_daily (
  day TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, provider_id, model, account)
);
CREATE TABLE IF NOT EXISTS provider_quota (
  provider_id TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  remaining REAL,
  limit_value REAL,
  reset_at TEXT,
  cooldown_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider_id, account)
);
`;

/** Local calendar day key (YYYY-MM-DD) in GRIHA_TZ, default Europe/Moscow. */
export function usageDayKey(date: Date = new Date(), timeZone: string = process.env.GRIHA_TZ?.trim() || "Europe/Moscow"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function defaultQuotaDbPath(): string {
  return path.join(getConfigDir(), "providers.sqlite");
}

export class QuotaStore {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(options: { filePath?: string; now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    this.db = new Database(options.filePath ?? defaultQuotaDbPath());
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  recordUsage(input: ProviderUsageInput): void {
    const now = this.now();
    const at = now.toISOString();
    const account = input.account ?? "";
    const day = usageDayKey(now);
    const write = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO provider_usage (provider_id, model, account, calls, input_tokens, output_tokens, cost_usd, updated_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?)
           ON CONFLICT(provider_id, model, account) DO UPDATE SET
             calls = calls + 1,
             input_tokens = input_tokens + excluded.input_tokens,
             output_tokens = output_tokens + excluded.output_tokens,
             cost_usd = cost_usd + excluded.cost_usd,
             updated_at = excluded.updated_at`,
        )
        .run(
          input.providerId,
          input.model,
          account,
          input.inputTokens ?? 0,
          input.outputTokens ?? 0,
          input.costUsd ?? 0,
          at,
        );
      this.db
        .prepare(
          `INSERT INTO provider_usage_daily (day, provider_id, model, account, calls, input_tokens, output_tokens, cost_usd, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
           ON CONFLICT(day, provider_id, model, account) DO UPDATE SET
             calls = calls + 1,
             input_tokens = input_tokens + excluded.input_tokens,
             output_tokens = output_tokens + excluded.output_tokens,
             cost_usd = cost_usd + excluded.cost_usd,
             updated_at = excluded.updated_at`,
        )
        .run(
          day,
          input.providerId,
          input.model,
          account,
          input.inputTokens ?? 0,
          input.outputTokens ?? 0,
          input.costUsd ?? 0,
          at,
        );
    });
    write();
  }

  /** Aggregated usage for one local day (default: today in GRIHA_TZ). */
  dailyUsage(day: string = usageDayKey(this.now())): { calls: number; inputTokens: number; outputTokens: number; costUsd: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(calls),0) AS calls, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(cost_usd),0) AS cost
         FROM provider_usage_daily WHERE day = ?`,
      )
      .get(day) as { calls?: number; input?: number; output?: number; cost?: number } | undefined;
    return {
      calls: Number(row?.calls ?? 0),
      inputTokens: Number(row?.input ?? 0),
      outputTokens: Number(row?.output ?? 0),
      costUsd: Number(row?.cost ?? 0),
    };
  }

  setQuota(snapshot: GrihaQuotaSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO provider_quota (provider_id, account, remaining, limit_value, reset_at, cooldown_until, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id, account) DO UPDATE SET
           remaining = excluded.remaining,
           limit_value = excluded.limit_value,
           reset_at = excluded.reset_at,
           cooldown_until = excluded.cooldown_until,
           updated_at = excluded.updated_at`,
      )
      .run(
        snapshot.providerId,
        snapshot.account ?? "",
        snapshot.remaining ?? null,
        snapshot.limit ?? null,
        snapshot.resetAt ?? null,
        snapshot.cooldownUntil ?? null,
        snapshot.updatedAt,
      );
  }

  getQuota(providerId: string, account = ""): GrihaQuotaSnapshot | null {
    const row = this.db
      .prepare(`SELECT * FROM provider_quota WHERE provider_id = ? AND account = ?`)
      .get(providerId, account) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      providerId: String(row.provider_id),
      account: row.account ? String(row.account) : undefined,
      remaining: typeof row.remaining === "number" ? row.remaining : undefined,
      limit: typeof row.limit_value === "number" ? row.limit_value : undefined,
      resetAt: row.reset_at ? String(row.reset_at) : undefined,
      cooldownUntil: row.cooldown_until ? String(row.cooldown_until) : undefined,
      updatedAt: String(row.updated_at),
    };
  }

  isCoolingDown(providerId: string, account = ""): boolean {
    const quota = this.getQuota(providerId, account);
    if (!quota?.cooldownUntil) return false;
    return new Date(quota.cooldownUntil).getTime() > this.now().getTime();
  }

  report(): UsageReportRow[] {
    const rows = this.db
      .prepare(
        `SELECT provider_id, model, account, calls, input_tokens, output_tokens, cost_usd, updated_at
         FROM provider_usage ORDER BY provider_id, model, account`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      providerId: String(row.provider_id),
      model: String(row.model),
      account: row.account ? String(row.account) : undefined,
      calls: Number(row.calls),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      costUsd: Number(row.cost_usd),
      updatedAt: String(row.updated_at),
    }));
  }

  close(): void {
    this.db.close();
  }
}
