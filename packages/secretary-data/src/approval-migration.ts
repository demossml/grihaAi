import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import type { SecretaryStore } from "./store.js";

export interface LegacyApprovalMigrationReport {
  legacyPath: string;
  applied: boolean;
  totalRequests: number;
  totalPolicies: number;
  wouldMigrateRequests: number;
  wouldMigratePolicies: number;
  migratedRequests: number;
  migratedPolicies: number;
  skippedExisting: number;
  skippedNoUser: number;
  errors: string[];
}

export function defaultLegacyApprovalsPath(): string {
  return process.env.GRISH_AI_APPROVALS_DB ?? path.join(getConfigDir(), "approvals.sqlite");
}

function tableExists(db: Database.Database, name: string): boolean {
  const row = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function riskForActionClass(actionClass: unknown): "low" | "medium" | "high" {
  if (actionClass === "HIGH_RISK_IRREVERSIBLE") return "high";
  if (actionClass === "READ_ONLY" || actionClass === "REVERSIBLE_LOW_RISK") return "low";
  return "medium";
}

export function migrateLegacyApprovals(
  store: SecretaryStore,
  options: { legacyPath?: string; apply?: boolean } = {},
): LegacyApprovalMigrationReport {
  const legacyPath = options.legacyPath ?? defaultLegacyApprovalsPath();
  const apply = options.apply === true;
  const report: LegacyApprovalMigrationReport = {
    legacyPath,
    applied: apply,
    totalRequests: 0,
    totalPolicies: 0,
    wouldMigrateRequests: 0,
    wouldMigratePolicies: 0,
    migratedRequests: 0,
    migratedPolicies: 0,
    skippedExisting: 0,
    skippedNoUser: 0,
    errors: [],
  };
  if (!fs.existsSync(legacyPath)) return report;

  store.db.exec(`CREATE TABLE IF NOT EXISTS approval_migration_map (source TEXT NOT NULL, source_id TEXT NOT NULL, target_id TEXT NOT NULL, migrated_at TEXT NOT NULL, PRIMARY KEY(source, source_id))`);
  const legacy = new Database(legacyPath, { readonly: true });
  try {
    const requests = tableExists(legacy, "approval_requests")
      ? (legacy.prepare(`SELECT * FROM approval_requests`).all() as Array<Record<string, unknown>>)
      : [];
    report.totalRequests = requests.length;

    for (const row of requests) {
      const sourceId = String(row.id);
      const existing = store.db
        .prepare(`SELECT target_id FROM approval_migration_map WHERE source = 'approvals.sqlite' AND source_id = ?`)
        .get(sourceId) as { target_id?: string } | undefined;
      if (existing) {
        report.skippedExisting += 1;
        continue;
      }
      const telegramId = String(row.user_id ?? "");
      const user = store.getUserByTelegramId(telegramId);
      if (!user) {
        report.skippedNoUser += 1;
        continue;
      }
      if (!apply) {
        report.wouldMigrateRequests += 1;
        continue;
      }
      try {
        const argsJson = row.args_json ? String(row.args_json) : null;
        const payloadJson = row.payload_json ? String(row.payload_json) : null;
        const resumeJson = row.resume_state_json ? String(row.resume_state_json) : null;
        store.db
          .prepare(
            `INSERT INTO app_approvals
             (id, tenant_id, user_id, conversation_id, turn_id, tool_call_id, tool_name, action_hash, args_redacted_json, risk, status, reason, expires_at, created_at, decided_at, decided_by, session_id, action_class, target, args_json, scope, authorized_approver_ids, allow_self_approve, chat_id, message_id, payload_json, resume_state_json, consumed_at)
             VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sourceId,
            user.tenantId,
            user.id,
            row.chat_id ?? row.conversation_id ?? null,
            String(row.action ?? ""),
            row.action_hash ? String(row.action_hash) : "",
            argsJson,
            riskForActionClass(row.action_class),
            String(row.status ?? "pending"),
            row.expires_at ? String(row.expires_at) : null,
            String(row.created_at ?? new Date().toISOString()),
            row.resolved_at ? String(row.resolved_at) : null,
            row.session_id ? String(row.session_id) : null,
            row.action_class ? String(row.action_class) : "SIDE_EFFECT",
            row.target ? String(row.target) : null,
            argsJson,
            row.scope ? String(row.scope) : "ONCE",
            row.authorized_approver_ids ? String(row.authorized_approver_ids) : JSON.stringify([telegramId]),
            Number(row.allow_self_approve ?? 1) !== 0 ? 1 : 0,
            row.chat_id ? String(row.chat_id) : null,
            row.message_id ? String(row.message_id) : null,
            payloadJson,
            resumeJson,
            row.consumed_at ? String(row.consumed_at) : null,
          );
        store.db
          .prepare(`INSERT INTO approval_migration_map (source, source_id, target_id, migrated_at) VALUES ('approvals.sqlite', ?, ?, ?)`)
          .run(sourceId, sourceId, new Date().toISOString());
        report.migratedRequests += 1;
      } catch (error) {
        report.errors.push(`${sourceId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const policies = tableExists(legacy, "approval_policies")
      ? (legacy.prepare(`SELECT * FROM approval_policies`).all() as Array<Record<string, unknown>>)
      : [];
    report.totalPolicies = policies.length;
    for (const row of policies) {
      const sourceId = String(row.id);
      const existing = store.db
        .prepare(`SELECT target_id FROM approval_migration_map WHERE source = 'approvals.sqlite:policy' AND source_id = ?`)
        .get(sourceId) as { target_id?: string } | undefined;
      if (existing) {
        report.skippedExisting += 1;
        continue;
      }
      const telegramId = String(row.user_id ?? "");
      const user = store.getUserByTelegramId(telegramId);
      if (!user) {
        report.skippedNoUser += 1;
        continue;
      }
      if (!apply) {
        report.wouldMigratePolicies += 1;
        continue;
      }
      try {
        store.db
          .prepare(
            `INSERT INTO approval_policies (id, tenant_id, user_id, scope, chat_id, financial_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sourceId,
            user.tenantId,
            user.id,
            String(row.scope ?? "global"),
            row.chat_id ? String(row.chat_id) : null,
            row.financial_json ? String(row.financial_json) : JSON.stringify({ currency: "RUB" }),
            String(row.created_at ?? new Date().toISOString()),
            String(row.updated_at ?? new Date().toISOString()),
          );
        store.db
          .prepare(`INSERT INTO approval_migration_map (source, source_id, target_id, migrated_at) VALUES ('approvals.sqlite:policy', ?, ?, ?)`)
          .run(sourceId, sourceId, new Date().toISOString());
        report.migratedPolicies += 1;
      } catch (error) {
        report.errors.push(`policy:${sourceId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    legacy.close();
  }
  return report;
}
