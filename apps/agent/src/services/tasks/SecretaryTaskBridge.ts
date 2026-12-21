import type { Commitment, CommitmentStatus } from "../../../src/types/index.js";
import { openSharedSecretaryUser } from "../memory/SecretaryMemoryBridge.js";

function mapTaskStatus(status: string, dueAt?: string): CommitmentStatus {
  if (status === "done") return "completed";
  if (status === "cancelled") return "cancelled";
  if (dueAt && new Date(dueAt).getTime() < Date.now()) return "overdue";
  return "open";
}

function mapTask(task: { id: string; title: string; details?: string; status: string; dueAt?: string; createdAt: string; updatedAt: string; completedAt?: string }, publicUserId: string): Commitment {
  const status = mapTaskStatus(task.status, task.dueAt);
  return {
    id: task.id,
    userId: publicUserId,
    text: task.title,
    action: task.title,
    ...(task.details ? { provenance: task.details } : {}),
    ...(task.dueAt ? { dueDate: task.dueAt, deadline: task.dueAt } : {}),
    status,
    confidence: 1,
    ...(task.completedAt ? { completedAt: task.completedAt } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function normalizeCommitmentStatus(status: CommitmentStatus | undefined): "open" | "in_progress" | "done" | "cancelled" | undefined {
  if (!status) return undefined;
  if (status === "completed") return "done";
  if (status === "cancelled") return "cancelled";
  return "open";
}

export function addSharedCommitment(telegramId: string, input: { text: string; dueDate?: string; details?: string }): Commitment | null {
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) return null;
  try {
    const task = shared.store.createTask({
      tenantId: shared.user.tenantId,
      userId: shared.user.id,
      title: input.text,
      ...(input.details ? { details: input.details } : {}),
      ...(input.dueDate ? { dueAt: input.dueDate } : {}),
      timezone: shared.user.timezone ?? "Europe/Moscow",
      source: "telegram",
    });
    return mapTask(task, telegramId);
  } finally {
    shared.store.close();
  }
}

export function listSharedCommitments(telegramId: string, status?: CommitmentStatus): Commitment[] | null {
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) return null;
  try {
    const filter = status === "completed" ? "done" : status === "cancelled" ? "cancelled" : undefined;
    return shared.store
      .listTasks(shared.user.tenantId, shared.user.id, filter)
      .map((task) => mapTask(task, telegramId))
      .filter((commitment) => !status || commitment.status === status);
  } finally {
    shared.store.close();
  }
}

export function updateSharedCommitment(telegramId: string, id: string, patch: { text?: string; status?: CommitmentStatus; dueDate?: string }): Commitment | null {
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) return null;
  try {
    const task = shared.store.updateTask(id, shared.user.tenantId, shared.user.id, {
      ...(patch.text ? { title: patch.text } : {}),
      ...(patch.status ? { status: normalizeCommitmentStatus(patch.status) ?? "open" } : {}),
      ...(patch.dueDate ? { dueAt: patch.dueDate } : {}),
    });
    return task ? mapTask(task, telegramId) : null;
  } finally {
    shared.store.close();
  }
}
