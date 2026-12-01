/**
 * Cleaning media retention (P08). Dry-run by default; deletion only with
 * explicit confirm. Never touches expenses/receipts.
 */
import type { CleaningCheckRecord } from "./types.js";

export const DEFAULT_CLEANING_RETENTION_DAYS = 30;

export interface RetentionCandidate {
  id: string;
  chatId: string;
  storageKey: string;
  fileUniqueId?: string;
  createdAt: string;
}

export type RetentionDecision = RetentionCandidate & {
  action: "delete" | "protect";
  reason?: "referenced" | "recent";
};

export interface RetentionPlan {
  cutoff: string;
  decisions: RetentionDecision[];
  deletable: RetentionDecision[];
  protected: RetentionDecision[];
}

export function planCleaningRetention(opts: {
  records: CleaningCheckRecord[];
  retentionDays?: number;
  now?: Date;
  isReferenced: (record: RetentionCandidate) => boolean;
}): RetentionPlan {
  const days = opts.retentionDays ?? DEFAULT_CLEANING_RETENTION_DAYS;
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  const decisions: RetentionDecision[] = [];

  for (const r of opts.records) {
    if (!r.storageKey) continue;
    const candidate: RetentionCandidate = {
      id: r.id,
      chatId: r.chatId,
      storageKey: r.storageKey,
      fileUniqueId: r.fileUniqueId,
      createdAt: r.createdAt,
    };
    if (r.createdAt >= cutoff) {
      decisions.push({ ...candidate, action: "protect", reason: "recent" });
      continue;
    }
    if (opts.isReferenced(candidate)) {
      decisions.push({ ...candidate, action: "protect", reason: "referenced" });
      continue;
    }
    decisions.push({ ...candidate, action: "delete" });
  }

  return {
    cutoff,
    decisions,
    deletable: decisions.filter((d) => d.action === "delete"),
    protected: decisions.filter((d) => d.action === "protect"),
  };
}

export interface ApplyRetentionDeps {
  confirm: boolean;
  deleteFile: (storageKey: string) => Promise<void>;
  deleteMediaRow: (chatId: string, storageKey: string) => void;
  clearStorageKey: (checkId: string) => void;
}

export interface ApplyRetentionResult {
  dryRun: boolean;
  deleted: number;
  failed: number;
  protected: number;
}

export async function applyCleaningRetention(
  plan: RetentionPlan,
  deps: ApplyRetentionDeps,
): Promise<ApplyRetentionResult> {
  const result: ApplyRetentionResult = {
    dryRun: !deps.confirm,
    deleted: 0,
    failed: 0,
    protected: plan.protected.length,
  };
  if (!deps.confirm) return result;

  for (const item of plan.deletable) {
    try {
      await deps.deleteFile(item.storageKey);
      deps.deleteMediaRow(item.chatId, item.storageKey);
      deps.clearStorageKey(item.id);
      result.deleted++;
    } catch {
      result.failed++;
    }
  }
  return result;
}

export function formatRetentionPlan(
  plan: RetentionPlan,
  result?: ApplyRetentionResult,
  opts: { retentionDays?: number } = {},
): string {
  const days = opts.retentionDays ?? DEFAULT_CLEANING_RETENTION_DAYS;
  const head = result?.dryRun === false ? "Retention выполнен" : "Retention (dry-run)";
  const lines = [
    `${head}: порог ${days} дн. (cutoff ${plan.cutoff.slice(0, 10)}).`,
    `К удалению: ${plan.deletable.length}. Защищено: ${plan.protected.length}.`,
  ];
  const referenced = plan.protected.filter((p) => p.reason === "referenced").length;
  if (referenced > 0) lines.push(`Из защищённых: ${referenced} используются в архиве/расходах.`);
  if (result) {
    lines.push(
      result.dryRun
        ? "Файлы не удалялись. Для удаления: confirm=true."
        : `Удалено: ${result.deleted}, ошибок: ${result.failed}.`,
    );
  }
  return lines.join("\n");
}
