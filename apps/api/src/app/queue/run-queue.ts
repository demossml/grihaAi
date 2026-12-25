import type { SecretaryStore } from "@griha/secretary-data";

export interface RunQueueAdmission {
  runId: string;
  queuePosition: number;
  acceptedAt: string;
  maxPending: number;
}

export function maxPendingRuns(): number {
  const raw = Number(process.env.GRIHA_RUN_QUEUE_MAX_PENDING ?? "32");
  return Number.isFinite(raw) && raw >= 1 ? Math.min(1000, Math.floor(raw)) : 32;
}

export function queueDepthForConversation(store: SecretaryStore, conversationId: string): number {
  return store.listTurns(conversationId, 200).filter((turn) => turn.status === "queued").length;
}

export function pendingRunsForConversation(store: SecretaryStore, conversationId: string): number {
  return store.listTurns(conversationId, 200).filter((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval").length;
}

export function checkRunQueueCapacity(store: SecretaryStore, conversationId: string): { ok: boolean; pending: number; maxPending: number; retryAfterSec: number } {
  const maxPending = maxPendingRuns();
  const pending = pendingRunsForConversation(store, conversationId);
  if (pending < maxPending) return { ok: true, pending, maxPending, retryAfterSec: 0 };
  return { ok: false, pending, maxPending, retryAfterSec: 2 };
}

export function describeRunAdmission(store: SecretaryStore, conversationId: string, turnId: string, acceptedAt: string): RunQueueAdmission {
  const turns = store.listTurns(conversationId, 200);
  const queued = turns.filter((turn) => turn.status === "queued");
  const index = queued.findIndex((turn) => turn.id === turnId);
  const position = index >= 0 ? index + 1 : Math.max(1, queued.length);
  return { runId: turnId, queuePosition: position, acceptedAt, maxPending: maxPendingRuns() };
}

export function getRunForUser(store: SecretaryStore, turnId: string, user: { id: string; tenantId: string }) {
  const turn = store.getTurn(turnId);
  if (!turn || turn.tenantId !== user.tenantId || turn.userId !== user.id) return null;
  return {
    runId: turn.id,
    conversationId: turn.conversationId,
    status: turn.status,
    attempts: turn.attempts,
    createdAt: turn.createdAt,
    ...(turn.startedAt ? { startedAt: turn.startedAt } : {}),
    ...(turn.finishedAt ? { finishedAt: turn.finishedAt } : {}),
    ...(turn.error ? { error: turn.error } : {}),
  };
}
