/**
 * W11: поручения в комнатах — общая точка правды для HTTP-роутов и инструментов агента.
 */
import type { SecretaryStore } from "@griha/secretary-data";
import type { TaskRecord } from "@griha/secretary-core";
import { notifyTaskEvent } from "./task-notify.js";

export interface RoomTaskActor {
  tenantId: string;
  userId: string;
  timezone?: string;
  displayName?: string;
}

export interface CreateRoomTaskInput {
  roomId: string;
  assigneeId: string;
  title: string;
  details?: string;
  dueDate?: string;
  dueAt?: string;
  sourceMessageId?: string;
}

export type CreateRoomTaskError = "invalid_title" | "room_not_found" | "forbidden" | "assignee_not_in_room" | "assignee_not_found" | "assignee_ambiguous";

export type CreateRoomTaskResult =
  | { ok: true; task: TaskRecord; deduplicated: boolean }
  | { ok: false; error: CreateRoomTaskError; candidates?: string[] };

export function createRoomTask(store: SecretaryStore, actor: RoomTaskActor, input: CreateRoomTaskInput): CreateRoomTaskResult {
  const title = input.title.trim();
  if (!title) return { ok: false, error: "invalid_title" };
  const conv = store.getConversation(input.roomId);
  if (!conv || conv.tenantId !== actor.tenantId) return { ok: false, error: "room_not_found" };
  const role = store.getConversationRole(input.roomId, actor.userId);
  if (role === null || role === "viewer") return { ok: false, error: "forbidden" };
  const members = store.listConversationMembers(input.roomId).map((member) => member.userId);
  if (!members.includes(input.assigneeId)) return { ok: false, error: "assignee_not_in_room" };
  if (input.sourceMessageId) {
    const existing = store.findTaskBySourceMessage(actor.tenantId, input.roomId, input.sourceMessageId);
    if (existing) return { ok: true, task: existing, deduplicated: true };
  }
  const task = store.createTask({
    tenantId: actor.tenantId,
    userId: actor.userId,
    title: title.slice(0, 300),
    ...(input.details ? { details: input.details.slice(0, 4000) } : {}),
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.dueAt ? { dueAt: input.dueAt } : {}),
    ...(input.dueDate && !input.dueAt ? { allDay: true } : {}),
    kind: "order",
    roomId: input.roomId,
    assignerId: actor.userId,
    assigneeId: input.assigneeId,
    visibility: "room",
    ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    timezone: actor.timezone ?? "Europe/Moscow",
    source: "room",
  });
  store.addTaskEvent({ taskId: task.id, tenantId: actor.tenantId, actorId: actor.userId, type: "created" });
  store.addTaskEvent({ taskId: task.id, tenantId: actor.tenantId, actorId: actor.userId, type: "assigned", payload: { assigneeId: input.assigneeId } });
  store.appendAudit({ tenantId: actor.tenantId, userId: actor.userId, action: "room_task.create", targetType: "task", targetId: task.id });
  notifyTaskEvent(store, task, "assigned", { actorId: actor.userId });
  return { ok: true, task, deduplicated: false };
}

/** Резолв исполнителя по имени, @username/telegramId или id среди участников комнаты. */
export function resolveRoomAssignee(store: SecretaryStore, roomId: string, needle: string): { ok: true; userId: string } | { ok: false; error: "assignee_not_found" | "assignee_ambiguous"; candidates: string[] } {
  const raw = needle.trim().replace(/^@/, "").toLowerCase();
  const members = store.listConversationMembers(roomId);
  const byId = members.filter((member) => member.userId.toLowerCase() === raw);
  if (byId.length === 1) return { ok: true, userId: byId[0]!.userId };
  const byTelegram = members.filter((member) => (member.telegramId ?? "").toLowerCase() === raw);
  if (byTelegram.length === 1) return { ok: true, userId: byTelegram[0]!.userId };
  const byName = members.filter((member) => (member.displayName ?? "").trim().toLowerCase() === raw);
  const pool = byName.length > 0 ? byName : members.filter((member) => (member.displayName ?? "").trim().toLowerCase().startsWith(raw));
  if (pool.length === 1) return { ok: true, userId: pool[0]!.userId };
  if (pool.length > 1) return { ok: false, error: "assignee_ambiguous", candidates: pool.map((member) => `@${(member.displayName ?? member.telegramId ?? member.userId).replace(/\s+/g, "")}`) };
  return { ok: false, error: "assignee_not_found", candidates: [] };
}
