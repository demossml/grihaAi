/**
 * Stage 5 governance: workspace budgets/cost guard + tool registry/audit.
 * Stored in ~/.grish-ai/governance.sqlite (override: GRISH_AI_GOVERNANCE_DB).
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";

export const GOVERNANCE_DB_FILE = "governance.sqlite";

export function getGovernanceDbPath(): string {
  return process.env.GRISH_AI_GOVERNANCE_DB || path.join(getConfigDir(), GOVERNANCE_DB_FILE);
}

const MIGRATIONS = [
  {
    id: "001_governance",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS budgets (
          workspace_id TEXT PRIMARY KEY,
          monthly_limit_cents INTEGER NOT NULL DEFAULT 0,
          alert_thresholds_json TEXT NOT NULL DEFAULT '[50,80,100]',
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS spend_events (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          agent_id TEXT,
          user_id TEXT,
          provider TEXT,
          model TEXT,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          cost_cents INTEGER NOT NULL DEFAULT 0,
          turn_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_spend_workspace_time
          ON spend_events(workspace_id, created_at);
        CREATE TABLE IF NOT EXISTS tool_registry (
          tool_name TEXT PRIMARY KEY,
          provider TEXT NOT NULL DEFAULT 'internal',
          scopes_json TEXT NOT NULL DEFAULT '[]',
          risk TEXT NOT NULL DEFAULT 'low',
          requires_approval INTEGER NOT NULL DEFAULT 0,
          workspace_ids_json TEXT NOT NULL DEFAULT '[]',
          enabled INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tool_audit (
          id TEXT PRIMARY KEY,
          tool_name TEXT NOT NULL,
          user_id TEXT,
          workspace_id TEXT,
          decision TEXT NOT NULL,
          reason TEXT,
          args_hash TEXT,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
];

export interface SpendInput {
  workspaceId: string;
  agentId?: string;
  userId?: string;
  provider?: string;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  costCents?: number;
  turnId?: string;
  occurredAt?: string;
}

export interface BudgetStatus {
  workspaceId: string;
  limitCents: number;
  spentCents: number;
  percent: number;
  allowed: boolean;
  alert?: string;
}

export class CostGuard {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = getGovernanceDbPath(),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  setBudget(workspaceId: string, monthlyLimitCents: number): void {
    this.db
      .prepare(
        `INSERT INTO budgets (workspace_id, monthly_limit_cents, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           monthly_limit_cents = excluded.monthly_limit_cents,
           updated_at = excluded.updated_at`,
      )
      .run(workspaceId, Math.max(0, Math.floor(monthlyLimitCents)), this.now().toISOString());
  }

  recordSpend(input: SpendInput): void {
    const ts = input.occurredAt ?? this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO spend_events
         (id, workspace_id, agent_id, user_id, provider, model, tokens_in, tokens_out, cost_cents, turn_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.workspaceId,
        input.agentId ?? null,
        input.userId ?? null,
        input.provider ?? null,
        input.model ?? null,
        input.tokensIn ?? 0,
        input.tokensOut ?? 0,
        Math.max(0, Math.round(input.costCents ?? 0)),
        input.turnId ?? null,
        ts,
      );
  }

  monthlySpendCents(workspaceId: string, now: Date = this.now()): number {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(cost_cents), 0) AS total FROM spend_events
         WHERE workspace_id = ? AND created_at >= ?`,
      )
      .get(workspaceId, start) as { total: number };
    return Number(row.total);
  }

  checkBudget(workspaceId: string, now: Date = this.now()): BudgetStatus {
    const row = this.db
      .prepare(`SELECT monthly_limit_cents, alert_thresholds_json FROM budgets WHERE workspace_id = ?`)
      .get(workspaceId) as { monthly_limit_cents: number; alert_thresholds_json: string } | undefined;
    const limitCents = row ? Number(row.monthly_limit_cents) : 0;
    const spentCents = this.monthlySpendCents(workspaceId, now);
    if (!row || limitCents <= 0) {
      return { workspaceId, limitCents, spentCents, percent: 0, allowed: true };
    }
    const percent = Math.round((spentCents / limitCents) * 1000) / 10;
    let thresholds: number[] = [50, 80, 100];
    try {
      const parsed = JSON.parse(row.alert_thresholds_json) as unknown;
      if (Array.isArray(parsed)) thresholds = parsed.filter((n): n is number => typeof n === "number");
    } catch {
      thresholds = [50, 80, 100];
    }
    const reached = thresholds.filter((t) => percent >= t).sort((a, b) => b - a);
    const alert = reached.length > 0 ? `budget_${reached[0]}pct` : undefined;
    return {
      workspaceId,
      limitCents,
      spentCents,
      percent,
      allowed: spentCents < limitCents,
      ...(alert ? { alert } : {}),
    };
  }

  listBudgets(): BudgetStatus[] {
    const rows = this.db.prepare(`SELECT workspace_id FROM budgets ORDER BY workspace_id`).all() as Array<{
      workspace_id: string;
    }>;
    return rows.map((row) => this.checkBudget(row.workspace_id));
  }
}

export type ToolRisk = "low" | "medium" | "high";

export interface ToolDefinition {
  toolName: string;
  provider: string;
  scopes: string[];
  risk: ToolRisk;
  requiresApproval: boolean;
  workspaceIds: string[];
  enabled: boolean;
}

export interface ToolAuthorizationInput {
  toolName: string;
  userId?: string;
  workspaceId?: string;
  hasApproval?: boolean;
}

export interface ToolAuthorization {
  allowed: boolean;
  requiresApproval: boolean;
  reason?: string;
}

const DEFAULT_TOOLS: ToolDefinition[] = [
  { toolName: "system_update", provider: "internal", scopes: ["admin"], risk: "high", requiresApproval: true, workspaceIds: [], enabled: true },
  { toolName: "send_file", provider: "telegram", scopes: ["files:write"], risk: "medium", requiresApproval: false, workspaceIds: [], enabled: true },
  { toolName: "invoice_set_status", provider: "finance", scopes: ["finance:write"], risk: "high", requiresApproval: true, workspaceIds: [], enabled: true },
  { toolName: "group_memory_delete", provider: "internal", scopes: ["memory:delete"], risk: "high", requiresApproval: false, workspaceIds: [], enabled: true },
  { toolName: "expense_policy_set", provider: "documents", scopes: ["expense:policy"], risk: "medium", requiresApproval: true, workspaceIds: [], enabled: true },
];

interface ToolRow {
  tool_name: string;
  provider: string;
  scopes_json: string;
  risk: string;
  requires_approval: number;
  workspace_ids_json: string;
  enabled: number;
}

function rowToTool(row: ToolRow): ToolDefinition {
  return {
    toolName: row.tool_name,
    provider: row.provider,
    scopes: JSON.parse(row.scopes_json) as string[],
    risk: row.risk as ToolRisk,
    requiresApproval: row.requires_approval !== 0,
    workspaceIds: JSON.parse(row.workspace_ids_json) as string[],
    enabled: row.enabled !== 0,
  };
}

export class ToolRegistryService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = getGovernanceDbPath(),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, this.now);
    for (const tool of DEFAULT_TOOLS) {
      const exists = this.db
        .prepare(`SELECT 1 AS ok FROM tool_registry WHERE tool_name = ?`)
        .get(tool.toolName);
      if (!exists) this.register(tool);
    }
  }

  close(): void {
    this.db.close();
  }

  register(tool: ToolDefinition): ToolDefinition {
    this.db
      .prepare(
        `INSERT INTO tool_registry
         (tool_name, provider, scopes_json, risk, requires_approval, workspace_ids_json, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tool_name) DO UPDATE SET
           provider = excluded.provider,
           scopes_json = excluded.scopes_json,
           risk = excluded.risk,
           requires_approval = excluded.requires_approval,
           workspace_ids_json = excluded.workspace_ids_json,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        tool.toolName,
        tool.provider,
        JSON.stringify(tool.scopes),
        tool.risk,
        tool.requiresApproval ? 1 : 0,
        JSON.stringify(tool.workspaceIds),
        tool.enabled ? 1 : 0,
        this.now(),
      );
    return tool;
  }

  get(toolName: string): ToolDefinition | undefined {
    const row = this.db
      .prepare(`SELECT * FROM tool_registry WHERE tool_name = ?`)
      .get(toolName) as ToolRow | undefined;
    return row ? rowToTool(row) : undefined;
  }

  list(workspaceId?: string): ToolDefinition[] {
    const rows = this.db
      .prepare(`SELECT * FROM tool_registry ORDER BY tool_name`)
      .all() as ToolRow[];
    return rows
      .map(rowToTool)
      .filter((tool) => {
        if (!workspaceId) return true;
        return tool.workspaceIds.length === 0 || tool.workspaceIds.includes(workspaceId);
      });
  }

  authorize(input: ToolAuthorizationInput): ToolAuthorization {
    const tool = this.get(input.toolName);
    if (!tool) {
      // Unknown tools stay governed by the existing gateway policy.
      this.audit(input, "allow", "not_registered");
      return { allowed: true, requiresApproval: false };
    }
    if (!tool.enabled) {
      this.audit(input, "deny", "disabled");
      return { allowed: false, requiresApproval: false, reason: "tool_disabled" };
    }
    if (
      input.workspaceId &&
      tool.workspaceIds.length > 0 &&
      !tool.workspaceIds.includes(input.workspaceId)
    ) {
      this.audit(input, "deny", "workspace_not_allowed");
      return { allowed: false, requiresApproval: false, reason: "workspace_not_allowed" };
    }
    if (tool.requiresApproval && !input.hasApproval) {
      this.audit(input, "require_approval", "approval_required");
      return { allowed: false, requiresApproval: true, reason: "approval_required" };
    }
    this.audit(input, "allow", tool.requiresApproval ? "approved" : "ok");
    return { allowed: true, requiresApproval: tool.requiresApproval };
  }

  audit(input: ToolAuthorizationInput, decision: string, reason: string): void {
    this.db
      .prepare(
        `INSERT INTO tool_audit (id, tool_name, user_id, workspace_id, decision, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.toolName,
        input.userId ?? null,
        input.workspaceId ?? null,
        decision,
        reason,
        this.now(),
      );
  }

  listAudit(limit = 50): Array<{
    toolName: string;
    userId?: string;
    workspaceId?: string;
    decision: string;
    reason?: string;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(`SELECT * FROM tool_audit ORDER BY created_at DESC LIMIT ?`)
      .all(Math.max(1, Math.min(200, limit))) as Array<{
      tool_name: string;
      user_id: string | null;
      workspace_id: string | null;
      decision: string;
      reason: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      toolName: row.tool_name,
      ...(row.user_id ? { userId: row.user_id } : {}),
      ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
      decision: row.decision,
      ...(row.reason ? { reason: row.reason } : {}),
      createdAt: row.created_at,
    }));
  }
}

let costGuardSingleton: CostGuard | null = null;
let toolRegistrySingleton: ToolRegistryService | null = null;

export function getCostGuard(): CostGuard {
  if (!costGuardSingleton) costGuardSingleton = new CostGuard();
  return costGuardSingleton;
}

export function getToolRegistryService(): ToolRegistryService {
  if (!toolRegistrySingleton) toolRegistrySingleton = new ToolRegistryService();
  return toolRegistrySingleton;
}
