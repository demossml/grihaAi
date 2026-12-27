import { createHash } from "node:crypto";
import type { Database } from "../storage/database.js";

export class AuditLog {
  constructor(private readonly db: Database) {}

  record(
    action: string,
    opts: { actor?: string; details?: Record<string, unknown> | string; success?: boolean; targetType?: string; targetId?: string; policyVersion?: string; decision?: string } = {},
  ): void {
    const detailStr =
      typeof opts.details === "object" ? JSON.stringify(opts.details) : (opts.details ?? null);
    const previous = this.db.get<{ entry_hash: string | null }>("SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1")?.entry_hash ?? "genesis";
    const actor = opts.actor ?? "evolution";
    const success = opts.success === false ? 0 : 1;
    const timestamp = new Date().toISOString();
    const entryHash = createHash("sha256")
      .update(`${previous}|${timestamp}|${action}|${actor}|${detailStr ?? ""}|${success}|${opts.targetType ?? ""}|${opts.targetId ?? ""}|${opts.policyVersion ?? ""}|${opts.decision ?? ""}`)
      .digest("hex");
    this.db.execute(
      "INSERT INTO audit_log (timestamp, action, actor, details, success, target_type, target_id, policy_version, decision, prev_hash, entry_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [timestamp, action, actor, detailStr, success, opts.targetType ?? null, opts.targetId ?? null, opts.policyVersion ?? null, opts.decision ?? null, previous, entryHash],
    );
  }
}
