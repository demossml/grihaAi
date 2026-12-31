/**
 * Доменные правила задач/поручений: статус-машина, права, валидация переходов.
 * Чистые функции — покрыты unit-тестами, используются API-роутами.
 */
import type { TaskRecord, TaskStatus } from "./index.js";

export type TaskAction = "accept" | "decline" | "start" | "complete" | "reopen" | "cancel";

export interface TaskPermissionFlags {
  canAccept: boolean;
  canDecline: boolean;
  canComplete: boolean;
  canEdit: boolean;
  canCancel: boolean;
  canComment: boolean;
}

export interface TaskActorContext {
  userId: string;
  roomRole?: "owner" | "editor" | "viewer" | null;
}

const ACTIVE: TaskStatus[] = ["open", "accepted", "in_progress"];

export function isActiveStatus(status: TaskStatus): boolean {
  return ACTIVE.includes(status);
}

export function taskPermissions(task: TaskRecord, ctx: TaskActorContext): TaskPermissionFlags {
  const isAssignee = Boolean(task.assigneeId && task.assigneeId === ctx.userId);
  const isAuthor = task.userId === ctx.userId || task.assignerId === ctx.userId;
  const isRoomAdmin = ctx.roomRole === "owner" || ctx.roomRole === "editor";
  const isOrder = task.kind === "order";
  const active = isActiveStatus(task.status);
  return {
    canAccept: isOrder && isAssignee && task.status === "open",
    canDecline: isOrder && isAssignee && task.status === "open",
    canComplete: active && (isAssignee || isAuthor || (isOrder && isRoomAdmin)),
    canEdit: active && (isAuthor || isAssignee || isRoomAdmin),
    canCancel: isActiveStatus(task.status) && (isAuthor || isRoomAdmin),
    canComment: isAuthor || isAssignee || isRoomAdmin,
  };
}

export interface TransitionResult {
  ok: true;
  next: TaskStatus;
  patch: Partial<Pick<TaskRecord, "status" | "acceptedAt" | "declinedAt" | "declineReason">>;
}

export interface TransitionError {
  ok: false;
  code: "forbidden" | "invalid_transition" | "reason_required";
}

export function applyTaskAction(task: TaskRecord, action: TaskAction, ctx: TaskActorContext, now: string, reason?: string): TransitionResult | TransitionError {
  const perms = taskPermissions(task, ctx);
  switch (action) {
    case "accept": {
      if (!perms.canAccept) return { ok: false, code: "forbidden" };
      return { ok: true, next: "accepted", patch: { status: "accepted", acceptedAt: now, declinedAt: undefined, declineReason: undefined } };
    }
    case "decline": {
      if (!perms.canDecline) return { ok: false, code: "forbidden" };
      if (!reason || !reason.trim()) return { ok: false, code: "reason_required" };
      return { ok: true, next: "declined", patch: { status: "declined", declinedAt: now, declineReason: reason.trim() } };
    }
    case "start": {
      if (!perms.canEdit) return { ok: false, code: "forbidden" };
      if (task.status !== "accepted" && task.status !== "open") return { ok: false, code: "invalid_transition" };
      return { ok: true, next: "in_progress", patch: { status: "in_progress" } };
    }
    case "complete": {
      if (!perms.canComplete) return { ok: false, code: "forbidden" };
      if (!isActiveStatus(task.status)) return { ok: false, code: "invalid_transition" };
      return { ok: true, next: "done", patch: { status: "done" } };
    }
    case "reopen": {
      if (!perms.canEdit) return { ok: false, code: "forbidden" };
      if (task.status !== "done" && task.status !== "declined") return { ok: false, code: "invalid_transition" };
      return { ok: true, next: "open", patch: { status: "open", declinedAt: undefined, declineReason: undefined } };
    }
    case "cancel": {
      if (!perms.canCancel) return { ok: false, code: "forbidden" };
      if (!isActiveStatus(task.status)) return { ok: false, code: "invalid_transition" };
      return { ok: true, next: "cancelled", patch: { status: "cancelled" } };
    }
  }
}

/** Уникальность и корректность входных данных поручения. */
export function validateOrderInput(input: { title: string; assigneeId?: string; roomId?: string }): { ok: true } | { ok: false; code: "title_required" | "assignee_required" | "room_required" } {
  if (!input.title.trim()) return { ok: false, code: "title_required" };
  if (!input.assigneeId) return { ok: false, code: "assignee_required" };
  if (!input.roomId) return { ok: false, code: "room_required" };
  return { ok: true };
}
