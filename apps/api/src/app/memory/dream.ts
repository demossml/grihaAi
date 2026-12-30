import type { MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

export interface DreamChange {
  op: "add" | "update" | "supersede";
  memoryId?: string;
  kind: MemoryKind;
  key?: string;
  text: string;
  reason: string;
}

const MEMORY_KINDS: MemoryKind[] = [
  "preference",
  "fact",
  "decision",
  "task_context",
  "contact",
  "summary",
  "lesson",
  "directive",
];

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export async function previewDream(
  store: SecretaryStore,
  input: { tenantId: string; userId: string; windowHours?: number },
): Promise<{ plan: DreamChange[] }> {
  const windowHours = Number.isFinite(input.windowHours) && (input.windowHours ?? 0) > 0 ? Math.min(720, input.windowHours!) : 24;
  const cutoff = new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString();
  const episodic = store.listEpisodicMemories(input.tenantId, input.userId, 500);
  const existing = new Set(
    store
      .listAllMemory(input.tenantId, input.userId)
      .filter((item) => item.status !== "superseded")
      .map((item) => normalizeText(item.text)),
  );
  const plan: DreamChange[] = [];
  for (const row of episodic) {
    const status = String(row.status ?? "candidate");
    if (status !== "candidate" && status !== "consolidated") continue;
    const stamp = String(row.updated_at ?? row.created_at ?? "");
    if (stamp && stamp < cutoff) continue;
    const text = String(row.summary ?? row.title ?? "").trim();
    if (!text) continue;
    const normalized = normalizeText(text);
    if (existing.has(normalized)) continue;
    existing.add(normalized);
    const rawKind = String(row.kind ?? "fact") as MemoryKind;
    plan.push({
      op: "add",
      kind: MEMORY_KINDS.includes(rawKind) ? rawKind : "fact",
      text,
      reason: "episodic_consolidation",
    });
  }
  return { plan };
}

export async function applyDream(
  store: SecretaryStore,
  input: {
    tenantId: string;
    userId: string;
    plan: DreamChange[];
    approvalId?: string;
    runId?: string;
  },
): Promise<{ applied: DreamChange[]; runId: string }> {
  const applied: DreamChange[] = [];
  for (const change of input.plan) {
    if (!change || typeof change.text !== "string" || !change.text.trim()) continue;
    if (change.op === "add") {
      store.addMemory({
        tenantId: input.tenantId,
        userId: input.userId,
        kind: change.kind,
        text: change.text,
        ...(change.key ? { key: change.key } : {}),
        sourceChannel: "pwa",
      });
      applied.push(change);
    } else if (change.op === "update" && change.memoryId) {
      const updated = store.updateMemory(change.memoryId, input.tenantId, input.userId, {
        text: change.text,
        kind: change.kind,
      });
      if (updated) applied.push(change);
    } else if (change.op === "supersede" && change.memoryId) {
      const updated = store.updateMemory(change.memoryId, input.tenantId, input.userId, { status: "superseded" });
      if (updated) applied.push(change);
    }
  }
  const runId = input.runId ?? String(store.createMemoryDreamRun({ tenantId: input.tenantId, userId: input.userId, status: "applied", plan: input.plan }).id);
  return { applied, runId };
}
