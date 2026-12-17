/**
 * H2 — moderation contracts for U06/U07 (type-only, no runtime).
 *
 * Live moderation is intentionally NOT implemented: real `deleteMessage` /
 * `restrictChatMember` calls must first pass staging, dry-run and an audit
 * channel. This file exists so the future step has a fixed shape and so the
 * offline guard test can assert "nothing here executes anything".
 */
export type ModerationRuleKind = "links" | "flood" | "keyword";

export type ModerationActionKind = "delete" | "restrict" | "notify_owner";

export type ModerationDecisionStatus =
  | "queued"
  | "approved"
  | "rejected"
  | "executed"
  | "failed";

export interface ModerationRule {
  id: string;
  workspaceId: string;
  chatId: string;
  kind: ModerationRuleKind;
  /** keyword/regex payload; пусто для flood. */
  pattern?: string;
  /** flood: сообщений за окно. */
  threshold?: number;
  /** flood: окно в секундах. */
  windowSeconds?: number;
  action: ModerationActionKind;
  enabled: boolean;
}

/** Что нашла проверка: только факт, без текста сообщения. */
export interface ModerationCandidate {
  workspaceId: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  userId: string;
  ruleId: string;
  reason: string;
}

export interface ModerationDecision extends ModerationCandidate {
  id: string;
  status: ModerationDecisionStatus;
  /** Action selected by the rule; execution requires explicit approval. */
  action: ModerationActionKind;
  /** true → действие НЕ выполняется, только логируется. */
  dryRun: boolean;
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  executedAt?: string;
}

/** Аудит: пишется в audit-канал/obs, без текста сообщения. */
export interface ModerationAuditEvent {
  workspaceId: string;
  chatId: string;
  decisionId: string;
  action: ModerationActionKind;
  actor: "system" | "owner";
  dryRun: boolean;
  ok: boolean;
  retryAfterMs?: number;
}

/**
 * Единственная точка, где появятся реальные Telegram-действия (U06).
 * В offline-прогоне реализаций нет — только тестовые fake-executor'ы.
 */
export interface ModerationExecutor {
  execute(decision: ModerationDecision): Promise<{ ok: boolean; retryAfterMs?: number }>;
}
