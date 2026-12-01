/**
 * P05: pure handler for `cl:<checkId>:confirm|dismiss` callbacks.
 * ACL (canManage) and storage are injected; controller stays thin.
 */
import type { CleaningCheckRecord, CleaningCheckStatus } from "./types.js";

export interface CleaningCallbackDeps {
  canManage: (userId: string) => boolean | Promise<boolean>;
  get: (id: string) => CleaningCheckRecord | undefined;
  setStatus: (id: string, status: CleaningCheckStatus) => unknown;
  answer: (text: string) => Promise<unknown>;
  edit: (text: string, opts: { removeKeyboard: true }) => Promise<unknown>;
  originalText?: string;
}

const CALLBACK_RE = /^cl:(.+):(confirm|dismiss)$/;

export async function handleCleaningCallback(
  data: string,
  actorId: string | undefined,
  deps: CleaningCallbackDeps,
): Promise<boolean> {
  const match = CALLBACK_RE.exec(data);
  if (!match) return false;

  if (!actorId) {
    await deps.answer("Недоступно.").catch(() => undefined);
    return true;
  }
  if (!(await deps.canManage(actorId))) {
    await deps.answer("Нет доступа.").catch(() => undefined);
    return true;
  }

  const record = deps.get(match[1]);
  if (!record) {
    await deps.answer("Проверка не найдена.").catch(() => undefined);
    return true;
  }

  const status: CleaningCheckStatus = match[2] === "confirm" ? "confirmed" : "dismissed";
  deps.setStatus(record.id, status);
  await deps
    .answer(status === "confirmed" ? "Подтверждено." : "Отклонено.")
    .catch(() => undefined);
  const suffix = status === "confirmed" ? "✅ Подтверждено" : "❌ Отклонено";
  const text = deps.originalText?.trim() ? `${deps.originalText.trim()}\n\n${suffix}` : suffix;
  await deps.edit(text, { removeKeyboard: true }).catch(() => undefined);
  return true;
}
