/**
 * U05 — owner digest: pure aggregation + formatting.
 *
 * Only counts and sums: no raw message text, no user names, no client data.
 * Data collection lives in the `owner_digest` tool (workspace extension).
 */
export type CleaningVerdict = "ok" | "remarks" | "bad" | "unknown";

export interface CleaningCounts {
  ok: number;
  remarks: number;
  bad: number;
  unknown: number;
}

export interface ChatDigestCounts {
  chatId: string;
  /** Название группы (не ПДн) — для узнаваемости точки. */
  chatTitle?: string;
  messages: number;
  media: number;
  expensesCount: number;
  expensesSum: number;
  cleaning: CleaningCounts;
}

export interface WorkspaceDigest {
  workspaceId: string;
  name: string;
  chats: ChatDigestCounts[];
}

export const DEFAULT_DIGEST_HOURS = 24;
export const MAX_DIGEST_HOURS = 168;

/** sinceHours: default 24, максимум 168 (7 дней), минимум 1. */
export function clampSinceHours(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_DIGEST_HOURS;
  return Math.min(Math.max(Math.floor(value), 1), MAX_DIGEST_HOURS);
}

export function emptyCleaningCounts(): CleaningCounts {
  return { ok: 0, remarks: 0, bad: 0, unknown: 0 };
}

export interface ChatTotals {
  chats: number;
  messages: number;
  media: number;
  expensesCount: number;
  expensesSum: number;
  cleaning: CleaningCounts;
}

export function sumWorkspace(ws: WorkspaceDigest): ChatTotals {
  const totals: ChatTotals = {
    chats: ws.chats.length,
    messages: 0,
    media: 0,
    expensesCount: 0,
    expensesSum: 0,
    cleaning: emptyCleaningCounts(),
  };
  for (const chat of ws.chats) {
    totals.messages += chat.messages;
    totals.media += chat.media;
    totals.expensesCount += chat.expensesCount;
    totals.expensesSum += chat.expensesSum;
    totals.cleaning.ok += chat.cleaning.ok;
    totals.cleaning.remarks += chat.cleaning.remarks;
    totals.cleaning.bad += chat.cleaning.bad;
    totals.cleaning.unknown += chat.cleaning.unknown;
  }
  return totals;
}

const money = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });

function cleanTitle(title: string | undefined, max = 40): string {
  if (!title) return "";
  const flat = title.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export interface FormatDigestOptions {
  sinceHours: number;
  /** Метка времени для заголовка (ISO или Date). */
  generatedAt?: Date;
}

/** Текст для владельца. Пустые workspace/секции не печатаются. */
export function formatOwnerDigest(
  workspaces: WorkspaceDigest[],
  opts: FormatDigestOptions,
): string {
  const hours = clampSinceHours(opts.sinceHours);
  const lines: string[] = [`Сводка за ${hours} ч (Europe/Moscow)`];

  let printed = 0;
  for (const ws of workspaces) {
    const t = sumWorkspace(ws);
    const hasData =
      t.messages > 0 ||
      t.media > 0 ||
      t.expensesCount > 0 ||
      t.cleaning.ok + t.cleaning.remarks + t.cleaning.bad + t.cleaning.unknown > 0;
    if (!hasData) continue;
    printed++;
    lines.push(`Workspace: ${ws.name} (${ws.workspaceId}) — чатов ${t.chats}`);
    lines.push(`Сообщений: ${t.messages}, медиа: ${t.media}`);
    if (t.expensesCount > 0) {
      lines.push(`Расходы: ${t.expensesCount} док. на ${money.format(t.expensesSum)} ₽`);
    }
    const c = t.cleaning;
    if (c.ok + c.remarks + c.bad + c.unknown > 0) {
      lines.push(
        `Уборка: ok ${c.ok} · замечания ${c.remarks} · плохо ${c.bad} · не видно ${c.unknown}`,
      );
    }
    for (const chat of ws.chats) {
      const parts: string[] = [];
      if (chat.messages > 0) parts.push(`${chat.messages} сообщ.`);
      if (chat.media > 0) parts.push(`${chat.media} медиа`);
      if (chat.expensesCount > 0) {
        parts.push(`расходы ${chat.expensesCount} на ${money.format(chat.expensesSum)} ₽`);
      }
      const cc = chat.cleaning;
      if (cc.ok + cc.remarks + cc.bad + cc.unknown > 0) {
        parts.push(`уборка ok ${cc.ok}/замеч. ${cc.remarks}/плохо ${cc.bad}/? ${cc.unknown}`);
      }
      if (parts.length === 0) continue;
      const title = cleanTitle(chat.chatTitle) || chat.chatId;
      lines.push(`  ${title}: ${parts.join(", ")}`);
    }
  }

  if (printed === 0) lines.push("Данных за период нет.");
  return lines.join("\n");
}

/** Пустая структура workspace-агрегата (для tool). */
export function emptyChatDigest(chatId: string, chatTitle?: string): ChatDigestCounts {
  return {
    chatId,
    ...(chatTitle ? { chatTitle } : {}),
    messages: 0,
    media: 0,
    expensesCount: 0,
    expensesSum: 0,
    cleaning: emptyCleaningCounts(),
  };
}
