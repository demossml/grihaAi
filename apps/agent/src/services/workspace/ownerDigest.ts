/**
 * U05 — owner digest orchestration (owner/admin only).
 *
 * Собирает счётчики по workspace/чатам и отдаёт текст. Никаких сырых
 * сообщений, имён и ПДн: только агрегаты. Data access — через deps, чтобы
 * покрывать ACL и пустые данные тестами без БД.
 */
import type { ExpenseDocument } from "../documents/types.js";
import {
  clampSinceHours,
  emptyChatDigest,
  formatOwnerDigest,
  type CleaningCounts,
  type WorkspaceDigest,
} from "./digest.js";
import { emit } from "@griha/observability";

export interface OwnerDigestInput {
  userId?: string;
  chatId?: string;
  sinceHours?: number;
  workspaceId?: string;
}

export interface OwnerDigestDeps {
  canManage: (userId: string) => Promise<boolean>;
  listWorkspaces: () => Array<{ id: string; name: string; status: string }>;
  listBindings: (workspaceId: string) => Array<{ chatId: string; chatTitle?: string }>;
  archiveCounts: (
    chatIds: string[],
    sinceIso: string,
  ) => Array<{ chatId: string; messages: number; media: number }>;
  expenses: (q: { chatId: string; fromDate: string; limit: number }) => ExpenseDocument[];
  cleaningChecks: (q: { chatId: string; from: string; limit: number }) => Array<{ verdict: string }>;
  now?: () => Date;
}

export interface OwnerDigestResult {
  ok: boolean;
  reason?: "no-user" | "forbidden";
  text: string;
  hours: number;
  workspaces: number;
}

/** YYYY-MM-DD в Europe/Moscow (для docDate-фильтра расходов). */
export function mskDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function tallyCleaning(verdict: string): keyof CleaningCounts {
  if (verdict === "ok" || verdict === "remarks" || verdict === "bad") return verdict;
  return "unknown";
}

export async function runOwnerDigest(
  input: OwnerDigestInput,
  deps: OwnerDigestDeps,
): Promise<OwnerDigestResult> {
  const hours = clampSinceHours(input.sinceHours);
  if (!input.userId) {
    return { ok: false, reason: "no-user", text: "Нет контекста пользователя — сводка недоступна.", hours, workspaces: 0 };
  }
  if (!(await deps.canManage(input.userId))) {
    emit({
      component: "workspace",
      event: "owner.digest.denied",
      chatId: input.chatId,
      userId: input.userId,
      ok: false,
    });
    return {
      ok: false,
      reason: "forbidden",
      text: "Сводка доступна только владельцу или админу.",
      hours,
      workspaces: 0,
    };
  }

  const now = deps.now ? deps.now() : new Date();
  const sinceIso = new Date(now.getTime() - hours * 3_600_000).toISOString();
  const fromDate = mskDate(sinceIso);

  const targets = deps
    .listWorkspaces()
    .filter((w) => w.status === "active")
    .filter((w) => !input.workspaceId || w.id === input.workspaceId);

  const digests: WorkspaceDigest[] = targets.map((ws) => {
    const bindings = deps.listBindings(ws.id);
    const chatIds = bindings.map((b) => b.chatId);
    let archiveCounts: Array<{ chatId: string; messages: number; media: number }> = [];
    try {
      archiveCounts = deps.archiveCounts(chatIds, sinceIso);
    } catch {
      archiveCounts = [];
    }
    const byChat = new Map(archiveCounts.map((c) => [c.chatId, c]));

    const chats = bindings.map((binding) => {
      const chat = emptyChatDigest(binding.chatId, binding.chatTitle);
      const counts = byChat.get(binding.chatId);
      if (counts) {
        chat.messages = counts.messages;
        chat.media = counts.media;
      }
      try {
        const inRange = deps
          .expenses({ chatId: binding.chatId, fromDate, limit: 500 })
          .filter((e) => e.createdAt >= sinceIso);
        chat.expensesCount = inRange.length;
        chat.expensesSum = inRange.reduce((sum, e) => sum + (e.total ?? 0), 0);
      } catch {
        /* нет таблицы/данных — честные нули */
      }
      try {
        for (const check of deps.cleaningChecks({ chatId: binding.chatId, from: sinceIso, limit: 500 })) {
          chat.cleaning[tallyCleaning(check.verdict)] += 1;
        }
      } catch {
        /* нет cleaning-БД — честные нули */
      }
      return chat;
    });

    return { workspaceId: ws.id, name: ws.name, chats };
  });

  const text = formatOwnerDigest(digests, { sinceHours: hours, generatedAt: now });
  emit({
    component: "workspace",
    event: "owner.digest.sent",
    chatId: input.chatId,
    userId: input.userId,
    ok: true,
    data: { workspaces: digests.length, hours },
  });

  return { ok: true, text, hours, workspaces: digests.length };
}
