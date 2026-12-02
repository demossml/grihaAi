/**
 * Owner-guarded deletion of personal notes.
 *
 * Заметки попадают в system prompt каждого хода (`formatPersonalContext`),
 * поэтому устаревшая заметка «залипает» в поведении бота. Удаление — только
 * owner/admin; id владелец видит через `list_client_notes`.
 */
import type { ClientNote } from "../../types/index.js";

export interface NotesAccessDeps {
  canManage: (userId: string) => Promise<boolean>;
  listOwnerNotes: () => Promise<ClientNote[]>;
  deleteNote: (id: string) => Promise<void>;
}

export interface DeleteNoteResult {
  ok: boolean;
  reason?: "no-user" | "forbidden" | "invalid" | "not-found";
  text: string;
}

export async function deleteOwnerNote(
  input: { userId?: string; noteId?: string },
  deps: NotesAccessDeps,
): Promise<DeleteNoteResult> {
  if (!input.userId) return { ok: false, reason: "no-user", text: "Нет контекста пользователя." };
  if (!(await deps.canManage(input.userId))) {
    return {
      ok: false,
      reason: "forbidden",
      text: "Удалять заметки может только владелец или админ.",
    };
  }
  const noteId = String(input.noteId ?? "").trim();
  if (!noteId) {
    return { ok: false, reason: "invalid", text: "Нужен id заметки (см. list_client_notes)." };
  }

  const notes = await deps.listOwnerNotes();
  const match = notes.find((n) => n.id === noteId || n.id.startsWith(noteId));
  if (!match) return { ok: false, reason: "not-found", text: `Заметка "${noteId}" не найдена.` };

  await deps.deleteNote(match.id);
  return { ok: true, text: `Заметка ${match.id.slice(0, 8)} удалена.` };
}
