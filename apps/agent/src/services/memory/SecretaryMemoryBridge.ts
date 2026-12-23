import { openSecretaryStore, SqliteSecretaryMemoryPort, type MemoryRememberInput } from "@griha/secretary-data";

export type CanonicalStoreMode = "off" | "shadow" | "enforce";

export function canonicalStoreMode(env: NodeJS.ProcessEnv = process.env, key = "GRIHA_CANONICAL_MEMORY"): CanonicalStoreMode {
  const raw = (env[key] ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "shadow" || raw === "enforce") return raw;
  return "enforce";
}

/** When true, enforce mode does not silently fall back to legacy stores if the user cannot be mapped. */
export function isCanonicalStrict(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.GRIHA_CANONICAL_STRICT ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export class CanonicalMemoryMappingError extends Error {
  readonly code = "canonical_memory_user_unmapped";
  constructor(telegramId: string) {
    super(`Canonical memory is enforced but telegram user "${telegramId}" is not mapped to secretary.sqlite`);
    this.name = "CanonicalMemoryMappingError";
  }
}

export type SharedMemoryKind = "preference" | "fact" | "decision" | "task_context" | "contact" | "lesson" | "summary";

export function mapSharedMemoryKind(category: string): SharedMemoryKind {
  if (category === "preference") return "preference";
  if (category === "decision") return "decision";
  if (category === "insight" || category === "procedure") return "lesson";
  if (category === "user_profile") return "contact";
  return "fact";
}

export function openSharedSecretaryUser(telegramId: string) {
  const store = openSecretaryStore();
  const user = store.getUserByTelegramId(telegramId);
  if (!user) {
    store.close();
    return null;
  }
  return { store, user };
}

export function recallSharedMemoryPort(
  telegramId: string,
  input: { query: string; conversationId?: string; isGroup?: boolean; limit?: number },
): Array<{ id: string; text: string; kind: MemoryRememberInput["kind"]; sourceConversationId?: string; sourceMessageId?: string }> {
  if (canonicalStoreMode() !== "enforce") return [];
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) {
    if (isCanonicalStrict()) throw new CanonicalMemoryMappingError(telegramId);
    return [];
  }
  try {
    const port = new SqliteSecretaryMemoryPort(shared.store);
    const result = port.recallSync({
      scope: {
        tenantId: shared.user.tenantId,
        userId: shared.user.id,
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        scope: input.isGroup ? "group" : "personal",
      },
      query: input.query,
      limit: input.limit ?? 6,
      maxChars: 1000,
    });
    return result.records.map((record) => ({
      id: record.id,
      text: record.text,
      kind: record.kind,
      ...(record.sourceConversationId ? { sourceConversationId: record.sourceConversationId } : {}),
      ...(record.sourceMessageId ? { sourceMessageId: record.sourceMessageId } : {}),
    }));
  } finally {
    shared.store.close();
  }
}

export async function addSharedMemoryCandidate(
  telegramId: string,
  input: {
    text: string;
    kind: MemoryRememberInput["kind"];
    confidence: number;
    scope: "personal" | "group";
    conversationId?: string;
    sourceMessageId?: string;
  },
): Promise<string | null> {
  if (canonicalStoreMode() !== "enforce") return null;
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) {
    if (isCanonicalStrict()) throw new CanonicalMemoryMappingError(telegramId);
    return null;
  }
  try {
    const item = shared.store.addMemory({
      tenantId: shared.user.tenantId,
      userId: shared.user.id,
      kind: input.kind,
      text: input.text,
      confidence: input.confidence,
      importance: input.kind === "decision" || input.kind === "preference" ? 0.7 : 0.5,
      sourceChannel: "telegram",
      ...(input.scope === "group" && input.conversationId ? { sourceConversationId: input.conversationId } : {}),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    });
    return item.id;
  } finally {
    shared.store.close();
  }
}

export function addSharedMemory(telegramId: string, input: { text: string; category: string; conversationId?: string; sourceMessageId?: string }): string | null {
  if (canonicalStoreMode() !== "enforce") return null;
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) {
    if (isCanonicalStrict()) throw new CanonicalMemoryMappingError(telegramId);
    return null;
  }
  try {
    const item = shared.store.addMemory({
      tenantId: shared.user.tenantId,
      userId: shared.user.id,
      kind: mapSharedMemoryKind(input.category),
      text: input.text,
      sourceChannel: "telegram",
      ...(input.conversationId ? { sourceConversationId: input.conversationId } : {}),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    });
    return item.id;
  } finally {
    shared.store.close();
  }
}

export function searchSharedMemory(telegramId: string, query: string): Array<{ id: string; content: string; category: string }> {
  if (canonicalStoreMode() !== "enforce") return [];
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) {
    if (isCanonicalStrict()) throw new CanonicalMemoryMappingError(telegramId);
    return [];
  }
  try {
    return shared.store.listMemory(shared.user.tenantId, shared.user.id, query).map((item) => ({
      id: item.id,
      content: item.text,
      category: item.kind,
    }));
  } finally {
    shared.store.close();
  }
}

export function deleteSharedMemory(telegramId: string, id: string): boolean {
  if (canonicalStoreMode() !== "enforce") return false;
  const shared = openSharedSecretaryUser(telegramId);
  if (!shared) {
    if (isCanonicalStrict()) throw new CanonicalMemoryMappingError(telegramId);
    return false;
  }
  try {
    const item = shared.store.getMemory(id);
    if (!item || item.tenantId !== shared.user.tenantId || item.userId !== shared.user.id) return false;
    return shared.store.deleteMemory(id, shared.user.tenantId, shared.user.id);
  } finally {
    shared.store.close();
  }
}
