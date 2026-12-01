/**
 * U03 — memory scope guard.
 *
 * Workspace is the hard boundary: a record may only be read from the same
 * workspace. Chat/thread narrow the scope further. Cross-workspace reads are
 * denied unless the caller resolved them through an explicit admin path
 * (`assertWorkspaceAccess` with canManage).
 */
import { getWorkspaceService } from "./WorkspaceService.js";

export interface ScopeRef {
  workspaceId: string;
  chatId?: string;
  threadId?: string;
}

/** Stable key for cache/session buckets. Workspace is mandatory. */
export function buildScopeKey(ref: ScopeRef): string {
  const workspaceId = String(ref.workspaceId ?? "").trim();
  if (!workspaceId) throw new Error("buildScopeKey: workspaceId is required");
  let key = `ws:${workspaceId}`;
  const chatId = ref.chatId === undefined ? "" : String(ref.chatId).trim();
  if (chatId) key += `:chat:${chatId}`;
  const threadId = ref.threadId === undefined ? "" : String(ref.threadId).trim();
  if (chatId && threadId) key += `:thread:${threadId}`;
  return key;
}

/**
 * May `record` be shown under `requested`?
 *
 * - workspace must match exactly (no wildcard);
 * - requested.chatId restricts to that chat;
 * - requested.threadId restricts to that thread (record without thread ≠ match).
 */
export function scopeAllows(requested: ScopeRef, record: ScopeRef): boolean {
  const reqWs = String(requested.workspaceId ?? "").trim();
  const recWs = String(record.workspaceId ?? "").trim();
  if (!reqWs || !recWs || reqWs !== recWs) return false;

  if (requested.chatId !== undefined) {
    const reqChat = String(requested.chatId).trim();
    if (reqChat && String(record.chatId ?? "").trim() !== reqChat) return false;
  }
  if (requested.threadId !== undefined) {
    const reqThread = String(requested.threadId).trim();
    if (reqThread && String(record.threadId ?? "").trim() !== reqThread) return false;
  }
  return true;
}

export interface WorkspaceAccessDeps {
  canManage: (userId: string) => Promise<boolean>;
  /**
   * Пользователь имеет доступ хотя бы к одному чату этого workspace
   * (chat-scope). Не задано → fail closed (только canManage).
   */
  isMemberOfWorkspace?: (userId: string, workspaceId: string) => Promise<boolean>;
}

/** Fail closed: неизвестный workspace или отсутствие deps → deny. */
export async function assertWorkspaceAccess(
  userId: string,
  workspaceId: string,
  deps: WorkspaceAccessDeps,
): Promise<boolean> {
  const ws = String(workspaceId ?? "").trim();
  if (!ws || !String(userId ?? "").trim()) return false;
  if (await deps.canManage(userId)) return true;
  if (!deps.isMemberOfWorkspace) return false;
  return deps.isMemberOfWorkspace(userId, ws);
}

/** Scope записи для чата/темы (unbound → default workspace). */
export function resolveChatScope(chatId: string, threadId?: string): ScopeRef {
  const svc = getWorkspaceService();
  const workspace = svc.getByChat(String(chatId));
  return {
    workspaceId: (workspace ?? svc.ensureDefault()).id,
    chatId: String(chatId),
    ...(threadId === undefined || threadId === "" ? {} : { threadId: String(threadId) }),
  };
}
