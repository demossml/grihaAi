import type { SecretaryStore } from "@griha/secretary-data";
import type { Message } from "@griha/secretary-core";
import { estimateTokens } from "./context-builder.js";

export interface StructuredSummary {
  version: 1;
  userIntent: string;
  decisions: string[];
  files: string[];
  errorsAndFixes: Array<{ error: string; fix?: string }>;
  pendingTasks: string[];
  currentWork: string;
  nextStep: string;
  unresolvedQuestions: string[];
}

export interface CompactionOutcome {
  compacted: boolean;
  strategy: "structured" | "hard_reset";
  beforeTokens: number;
  afterTokens: number;
  summary?: StructuredSummary;
  summaryText?: string;
}

const FILE_PATTERN = /\b(?:[A-Za-z]:)?(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}\b/g;
const ERROR_PATTERN = /(ошибк|error|exception|failed|сломал|упал|traceback)/i;
const DECISION_PATTERN = /(решил|выбрал|договор|подтверд|утверд|согласов|решение)/i;
const PENDING_PATTERN = /(надо|нужно|осталось|следующ|todo|потом|доделать|проверить)/i;

function compactText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function uniqueStrings(items: string[], limit: number): string[] {
  const out: string[] = [];
  for (const item of items) {
    const clean = compactText(item, 240);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

export function buildStructuredSummary(messages: readonly Message[]): StructuredSummary {
  const conversation = messages.filter((message) => message.role === "user" || message.role === "assistant");
  const userMessages = conversation.filter((message) => message.role === "user");
  const assistantMessages = conversation.filter((message) => message.role === "assistant");
  const lines = conversation.flatMap((message) => message.content.split(/\r?\n/)).map((line) => line.trim()).filter(Boolean);
  const files: string[] = [];
  for (const message of conversation) {
    for (const match of message.content.matchAll(FILE_PATTERN)) {
      if (match[0]) files.push(match[0]);
    }
  }
  const errors = lines.filter((line) => ERROR_PATTERN.test(line)).slice(-6);
  const decisions = lines.filter((line) => DECISION_PATTERN.test(line)).slice(-6);
  const pending = lines.filter((line) => PENDING_PATTERN.test(line)).slice(-6);
  const questions = lines.filter((line) => line.endsWith("?")).slice(-4);
  const lastUser = userMessages.at(-1)?.content ?? "";
  const lastAssistant = assistantMessages.at(-1)?.content ?? "";
  const lastAny = conversation.at(-1)?.content ?? "";
  return {
    version: 1,
    userIntent: compactText(lastUser || lastAny || "нет данных", 400) || "нет данных",
    decisions: uniqueStrings(decisions, 6),
    files: uniqueStrings(files, 12),
    errorsAndFixes: errors.map((line) => ({ error: compactText(line, 240) })),
    pendingTasks: uniqueStrings(pending, 8),
    currentWork: compactText(lastAssistant || lastAny || "нет данных", 400) || "нет данных",
    nextStep: compactText(lastUser || "Продолжить с последнего запроса", 300) || "Продолжить с последнего запроса",
    unresolvedQuestions: uniqueStrings(questions, 4),
  };
}

export function formatStructuredSummary(summary: StructuredSummary): string {
  const parts = [
    `Намерение пользователя: ${summary.userIntent}`,
    summary.decisions.length ? `Решения: ${summary.decisions.join("; ")}` : "",
    summary.files.length ? `Файлы: ${summary.files.join(", ")}` : "",
    summary.errorsAndFixes.length ? `Ошибки: ${summary.errorsAndFixes.map((item) => `${item.error}${item.fix ? ` → ${item.fix}` : ""}`).join("; ")}` : "",
    summary.pendingTasks.length ? `Незавершённые задачи: ${summary.pendingTasks.join("; ")}` : "",
    `Текущая работа: ${summary.currentWork}`,
    `Следующий шаг: ${summary.nextStep}`,
    summary.unresolvedQuestions.length ? `Вопросы: ${summary.unresolvedQuestions.join("; ")}` : "",
  ];
  return parts.filter(Boolean).join("\n");
}

function thresholdMessages(): number {
  const raw = Number(process.env.GRIHA_CONTEXT_COMPACT_AFTER_MESSAGES ?? "12");
  return Number.isFinite(raw) && raw >= 2 ? Math.min(200, Math.floor(raw)) : 12;
}

export async function compactConversation(input: {
  store: SecretaryStore;
  tenantId: string;
  userId?: string;
  conversationId: string;
  turnId?: string;
  force?: boolean;
  reason?: string;
}): Promise<CompactionOutcome> {
  const state = input.store.getDialogueState(input.conversationId);
  // R-25: check pending before reading messages so an up-to-date conversation never scans them.
  const pending = input.store.countMessagesAfter(input.conversationId, state?.lastSummarizedMessageId);
  if (!input.force && pending <= thresholdMessages()) {
    return { compacted: false, strategy: "structured", beforeTokens: state?.summaryTokens ?? 0, afterTokens: state?.summaryTokens ?? 0 };
  }
  const all = input.store.listMessages(input.conversationId, { limit: 200 }).filter((message) => !message.deletedAt);
  if (all.length <= 4 && !input.force) {
    return { compacted: false, strategy: "structured", beforeTokens: state?.summaryTokens ?? 0, afterTokens: state?.summaryTokens ?? 0 };
  }
  let start = 0;
  if (state?.lastSummarizedMessageId) {
    const idx = all.findIndex((message) => message.id === state.lastSummarizedMessageId);
    if (idx >= 0) start = idx + 1;
  }
  const keepRecent = input.force ? 2 : 8;
  const old = all.slice(start, Math.max(start, all.length - keepRecent));
  const lastOld = old.at(-1);
  if (!lastOld) {
    return { compacted: false, strategy: "structured", beforeTokens: state?.summaryTokens ?? 0, afterTokens: state?.summaryTokens ?? 0 };
  }
  const structured = buildStructuredSummary(old);
  const previousSummary = state?.summary?.trim() ?? "";
  const previousExcerpt = previousSummary ? compactText(previousSummary, 1200) : "";
  const freshText = formatStructuredSummary(structured);
  const combinedSummary = [previousExcerpt ? `Предыдущая сводка (сохранено):\n${previousExcerpt}` : "", freshText].filter(Boolean).join("\n\n");
  const maxChars = 4000;
  const summaryText = combinedSummary.length > maxChars ? combinedSummary.slice(0, maxChars - 1).trimEnd() + "..." : combinedSummary;
  const beforeTokens = old.reduce((sum, message) => sum + estimateTokens(message.content), 0) + (state?.summaryTokens ?? 0);
  const afterTokens = estimateTokens(summaryText);
  input.store.upsertDialogueState({
    conversationId: input.conversationId,
    summary: summaryText,
    summaryTokens: afterTokens,
    lastSummarizedMessageId: lastOld.id,
  });
  input.store.recordContextCompaction({
    tenantId: input.tenantId,
    ...(input.userId ? { userId: input.userId } : {}),
    conversationId: input.conversationId,
    ...(input.turnId ? { turnId: input.turnId } : {}),
    strategy: "structured",
    reason: input.reason ?? (input.force ? "context_overflow" : "threshold"),
    beforeTokens,
    afterTokens,
    summary: structured as unknown as Record<string, unknown>,
  });
  input.store.appendAudit({
    tenantId: input.tenantId,
    ...(input.userId ? { userId: input.userId } : {}),
    action: "context.compacted",
    targetType: "conversation",
    targetId: input.conversationId,
    meta: { strategy: "structured", reason: input.reason ?? "threshold", beforeTokens, afterTokens },
  });
  return { compacted: true, strategy: "structured", beforeTokens, afterTokens, summary: structured, summaryText };
}
