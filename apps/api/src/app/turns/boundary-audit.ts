import type { BoundaryFinding, BoundaryMode } from "@griha/core";
import type { SecretaryStore } from "@griha/secretary-data";

export interface BoundaryAuditTarget {
  tenantId: string;
  userId: string;
  turnId?: string;
  conversationId?: string;
}

export interface BoundaryAuditScan {
  findings: readonly BoundaryFinding[];
  mode: BoundaryMode;
  redacted: boolean;
  blocked: boolean;
}

/**
 * Единая точка записи аудита BoundaryGuard: и warn, и redact, и block
 * оставляют след `security.boundary`. Пустые findings — не пишем.
 */
export function recordBoundaryAudit(
  store: Pick<SecretaryStore, "appendAudit">,
  target: BoundaryAuditTarget,
  scan: BoundaryAuditScan,
  meta: { destination: string; direction: "llm_cloud" | "tool_args" },
): void {
  if (scan.findings.length === 0) return;
  store.appendAudit({
    tenantId: target.tenantId,
    userId: target.userId,
    action: "security.boundary",
    targetType: target.turnId ? "turn" : "provider_call",
    targetId: target.turnId ?? target.conversationId ?? "provider_call",
    meta: {
      mode: scan.mode,
      destination: meta.destination,
      direction: meta.direction,
      labels: [...new Set(scan.findings.map((finding) => finding.label))],
      kinds: [...new Set(scan.findings.map((finding) => finding.kind))],
      redacted: scan.redacted,
      blocked: scan.blocked,
    },
  });
}
