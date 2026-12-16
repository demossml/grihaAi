/**
 * Phase 7 (Item 7.3, матрица E8 + §11) — локальная user model
 * (аналог Honcho-диалектики без Honcho).
 *
 * §11: не превращать каждую фразу пользователя в permanent memory;
 * confidence + repeated evidence + contradiction detection +
 * expiration/deprecation + provenance.
 *
 * Durable optionally: pass `filePath` to persist insights as JSON (atomic
 * write) and reload them on restart. Without `filePath` the store is in-memory.
 */
import fs from "node:fs";
import path from "node:path";

export type UserInsightCategory =
  | "preference"
  | "workflow"
  | "communication"
  | "goal"
  | "constraint"
  | "habit";

export type UserInsightStatus = "candidate" | "confirmed" | "deprecated";

export interface UserInsight {
  id: string;
  category: UserInsightCategory;
  statement: string;
  confidence: number;
  evidenceCount: number;
  status: UserInsightStatus;
  provenance: string;
}

export interface UserModelStoreOptions {
  confirmThreshold?: number;
  candidateThreshold?: number;
  now?: () => string;
  idFactory?: () => string;
  /** Optional durable JSON file; when set, state survives restarts. */
  filePath?: string;
}

const OPPOSITE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["кратк", "подробн"],
  ["коротк", "подробн"],
  ["кратк", "детальн"],
  ["short", "detailed"],
  ["short", "long"],
  ["concise", "verbose"],
  ["всегда", "никогда"],
  ["always", "never"],
  ["включ", "выключ"],
  ["enable", "disable"],
  ["утром", "вечером"],
  ["morning", "evening"],
];

const NEGATION = /(^|\s)(не|not|never|без)\s/i;

function normalizeStatement(text: string): string {
  return text.trim().toLowerCase().replace(/[ё]/g, "е").replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ");
}

/** True when two preference statements contradict each other (not merely differ). */
export function statementsConflict(a: string, b: string): boolean {
  const na = normalizeStatement(a);
  const nb = normalizeStatement(b);
  if (!na || !nb || na === nb) return false;
  const aNeg = NEGATION.test(na);
  const bNeg = NEGATION.test(nb);
  const wordsA = new Set(na.split(" ").filter((w) => w.length >= 3));
  const wordsB = new Set(nb.split(" ").filter((w) => w.length >= 3));
  let overlap = 0;
  for (const w of wordsA) if (wordsB.has(w)) overlap++;
  for (const [x, y] of OPPOSITE_PAIRS) {
    if ((na.includes(x) && nb.includes(y)) || (na.includes(y) && nb.includes(x))) {
      if (overlap > 0 || aNeg !== bNeg) return true;
    }
  }
  if (aNeg !== bNeg && overlap > 0) return true;
  return false;
}

let seq = 0;
const defaultId = () => `ui-${++seq}`;

interface StoredInsightFile {
  version: 1;
  insights: UserInsight[];
}

export class UserModelStore {
  private readonly insights: UserInsight[] = [];
  private readonly confirmThreshold: number;
  private readonly candidateThreshold: number;
  private readonly now: () => string;
  private readonly idFactory: () => string;
  private readonly filePath?: string;

  constructor(options: UserModelStoreOptions = {}) {
    this.confirmThreshold = options.confirmThreshold ?? 0.7;
    this.candidateThreshold = options.candidateThreshold ?? 0.3;
    this.now = options.now ?? (() => new Date().toISOString());
    this.idFactory = options.idFactory ?? defaultId;
    this.filePath = options.filePath;
    this.load();
  }

  private load(): void {
    if (!this.filePath) return;
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredInsightFile>;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.insights)) {
        for (const item of parsed.insights) {
          if (
            item &&
            typeof item.id === "string" &&
            typeof item.category === "string" &&
            typeof item.statement === "string"
          ) {
            this.insights.push(item);
          }
        }
      }
    } catch {
      // missing or unreadable file — start empty
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      const payload: StoredInsightFile = { version: 1, insights: this.insights };
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, this.filePath);
    } catch {
      // best-effort durability: in-memory state remains authoritative
    }
  }

  /**
   * Наблюдение (evidence): новое → candidate; повторное → confidence растёт,
   * evidenceCount++. Ниже candidateThreshold — НЕ запоминаем.
   * Similar-but-contradictory statement deprecates the old insight first.
   */
  observe(
    category: UserInsightCategory,
    statement: string,
    provenance: string,
    delta = 0.2,
  ): UserInsight | null {
    const trimmed = statement.trim();
    if (!trimmed) return null;
    const existing = this.insights.find(
      (i) =>
        i.category === category &&
        i.statement.toLowerCase() === trimmed.toLowerCase() &&
        i.status !== "deprecated",
    );
    if (existing) {
      existing.confidence = Math.min(1, existing.confidence + delta);
      existing.evidenceCount += 1;
      if (existing.confidence >= this.confirmThreshold && existing.status === "candidate") {
        existing.status = "confirmed";
      }
      this.persist();
      return { ...existing };
    }
    if (delta < this.candidateThreshold) return null;
    for (const other of this.insights) {
      if (
        other.category === category &&
        other.status !== "deprecated" &&
        statementsConflict(other.statement, trimmed)
      ) {
        other.status = "deprecated";
      }
    }
    const insight: UserInsight = {
      id: this.idFactory(),
      category,
      statement: trimmed,
      confidence: Math.min(1, delta),
      evidenceCount: 1,
      status: delta >= this.confirmThreshold ? "confirmed" : "candidate",
      provenance,
    };
    this.insights.push(insight);
    this.persist();
    return { ...insight };
  }

  /** Противоречие: новая формулировка → старый инсайт deprecated. */
  contradict(category: UserInsightCategory, statement: string): UserInsight | null {
    const target = this.insights.find(
      (i) => i.category === category && i.status !== "deprecated" && i.statement !== statement,
    );
    if (!target) return null;
    target.status = "deprecated";
    this.persist();
    return { ...target };
  }

  list(category?: UserInsightCategory): UserInsight[] {
    const filtered = category
      ? this.insights.filter((i) => i.category === category)
      : [...this.insights];
    return filtered.map((i) => ({ ...i }));
  }
}
