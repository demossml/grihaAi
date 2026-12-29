/** Per-chat composer drafts persisted in localStorage. */

const DRAFTS_KEY = "griha_secretary_drafts_v1";
let storageUser = "";

/** FU-A-06: привязка хранилища черновиков к текущему пользователю. */
export function setDraftsUser(userId: string | null | undefined): void {
  storageUser = String(userId ?? "").trim();
}

function draftsStorageKey(): string {
  return `${DRAFTS_KEY}:${storageUser || "anon"}`;
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function draftKey(conversationId: string | null, activeRoomId: string | null): string {
  if (activeRoomId) return `room:${activeRoomId}`;
  if (conversationId) return `chat:${conversationId}`;
  return "new";
}

function migrateLegacyDrafts(storage: Pick<DraftStorage, "getItem"> & Partial<Pick<DraftStorage, "setItem" | "removeItem">>): void {
  try {
    if (typeof storage.setItem !== "function") return;
    // Пока пользователь не известен (/me ещё не ответил), не переносим старый
    // глобальный ключ в anon-бакет — иначе после логина черновики не найдутся.
    if (!storageUser) return;
    const legacy = storage.getItem(DRAFTS_KEY);
    if (!legacy) return;
    const targetKey = draftsStorageKey();
    if (!storage.getItem(targetKey)) storage.setItem(targetKey, legacy);
    if (typeof storage.removeItem === "function") storage.removeItem(DRAFTS_KEY);
    else storage.setItem(DRAFTS_KEY, "");
  } catch {
    /* migration must not break storage access */
  }
}

function readDrafts(storage: Pick<DraftStorage, "getItem">): Record<string, string> {
  try {
    migrateLegacyDrafts(storage);
    const raw = storage.getItem(draftsStorageKey());
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function readDraft(key: string, storage: Pick<DraftStorage, "getItem"> = localStorage): string {
  return readDrafts(storage)[key] ?? "";
}

export function writeDraft(key: string, text: string, storage: DraftStorage = localStorage): void {
  try {
    const drafts = readDrafts(storage);
    if (text.trim().length === 0) delete drafts[key];
    else drafts[key] = text;
    storage.setItem(draftsStorageKey(), JSON.stringify(drafts));
  } catch {
    /* storage full or unavailable */
  }
}

export function removeDraft(key: string, storage: DraftStorage = localStorage): void {
  try {
    const drafts = readDrafts(storage);
    if (!(key in drafts)) return;
    delete drafts[key];
    storage.setItem(draftsStorageKey(), JSON.stringify(drafts));
  } catch {
    /* storage full or unavailable */
  }
}
