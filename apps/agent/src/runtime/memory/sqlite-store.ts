/**
 * Durable MemoryEngine implementation (SQLite).
 *
 * Uses the existing `memory.sqlite` file and an additive `memory_engine`
 * table, so the legacy RAG tables are untouched. Implements the same
 * `MemoryEngine` contract as `InMemoryMemoryStore`.
 */
import Database from "better-sqlite3";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { decidePersist } from "./pipeline.js";
import type {
  MemoryCriteria,
  MemoryEngine,
  MemoryInput,
  MemoryQuery,
  MemoryRecord,
  MemoryType,
  MemoryStatus,
} from "./types.js";

export interface SqliteMemoryEngineOptions {
  filePath?: string;
  idFactory?: () => string;
  now?: () => string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS memory_engine (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  confidence REAL NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'candidate',
  provenance TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_engine_type ON memory_engine(type, status);
`;

interface MemoryRow {
  id: string;
  type: string;
  content: string;
  source: string;
  confidence: number;
  evidence_json: string;
  status: string;
  provenance: string;
  created_at: string;
  updated_at: string;
}

function rowToRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    type: row.type as MemoryType,
    content: row.content,
    source: row.source,
    confidence: row.confidence,
    evidence: JSON.parse(row.evidence_json) as string[],
    status: row.status as MemoryStatus,
    provenance: row.provenance,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function defaultMemoryEngineDbPath(): string {
  return path.join(getConfigDir(), "memory.sqlite");
}

export class SqliteMemoryEngine implements MemoryEngine {
  private readonly db: Database.Database;
  private readonly idFactory: () => string;
  private readonly now: () => string;

  constructor(options: SqliteMemoryEngineOptions = {}) {
    this.idFactory = options.idFactory ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date().toISOString());
    const filePath = options.filePath ?? defaultMemoryEngineDbPath();
    this.db = new Database(filePath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  private all(): MemoryRecord[] {
    const rows = this.db.prepare(`SELECT * FROM memory_engine ORDER BY created_at ASC`).all() as MemoryRow[];
    return rows.map(rowToRecord);
  }

  async remember(input: MemoryInput): Promise<MemoryRecord> {
    const existing = this.all();
    const decision = decidePersist(input, existing);
    const ts = this.now();
    if (decision.action === "reject") {
      throw new Error(`memory rejected: ${decision.reason}`);
    }
    if (decision.action === "reinforce" && decision.conflictingId) {
      const existingRow = this.db
        .prepare(`SELECT * FROM memory_engine WHERE id = ?`)
        .get(decision.conflictingId) as MemoryRow | undefined;
      if (existingRow) {
        const merged = [...rowToRecord(existingRow).evidence, ...(input.evidence ?? [])];
        const confidence = Math.min(1, existingRow.confidence + 0.1);
        this.db
          .prepare(`UPDATE memory_engine SET confidence = ?, evidence_json = ?, updated_at = ? WHERE id = ?`)
          .run(confidence, JSON.stringify(merged), ts, existingRow.id);
        return { ...rowToRecord(existingRow), confidence, evidence: merged, updatedAt: ts };
      }
    }
    const record: MemoryRecord = {
      id: this.idFactory(),
      type: input.type,
      content: input.content,
      source: input.source,
      confidence: input.confidence,
      evidence: input.evidence ?? [],
      status: input.confidence >= 0.7 ? "confirmed" : "candidate",
      provenance: input.provenance ?? input.source,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO memory_engine (id, type, content, source, confidence, evidence_json, status, provenance, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.type,
        record.content,
        record.source,
        record.confidence,
        JSON.stringify(record.evidence),
        record.status,
        record.provenance,
        record.createdAt,
        record.updatedAt,
      );
    if (decision.action === "contradict" && decision.conflictingId) {
      this.db
        .prepare(`UPDATE memory_engine SET status = 'contradicted', updated_at = ? WHERE id = ?`)
        .run(ts, decision.conflictingId);
    }
    return record;
  }

  async recall(query: MemoryQuery): Promise<MemoryRecord[]> {
    const all = this.all();
    const text = query.text?.toLowerCase();
    return all.filter((r) => {
      if (query.type && r.type !== query.type) return false;
      if (query.status && r.status !== query.status) return false;
      if (text && !r.content.toLowerCase().includes(text)) return false;
      return true;
    });
  }

  async forget(criteria: MemoryCriteria): Promise<void> {
    const all = this.all();
    for (const r of all) {
      if (criteria.id && r.id !== criteria.id) continue;
      if (criteria.type && r.type !== criteria.type) continue;
      if (criteria.status && r.status !== criteria.status) continue;
      this.db.prepare(`DELETE FROM memory_engine WHERE id = ?`).run(r.id);
    }
  }

  async reinforce(id: string): Promise<void> {
    const row = this.db.prepare(`SELECT * FROM memory_engine WHERE id = ?`).get(id) as MemoryRow | undefined;
    if (!row) throw new Error(`memory record not found: ${id}`);
    this.db
      .prepare(`UPDATE memory_engine SET confidence = ?, updated_at = ? WHERE id = ?`)
      .run(Math.min(1, row.confidence + 0.1), this.now(), id);
  }

  async contradict(id: string): Promise<void> {
    const row = this.db.prepare(`SELECT * FROM memory_engine WHERE id = ?`).get(id) as MemoryRow | undefined;
    if (!row) throw new Error(`memory record not found: ${id}`);
    this.db
      .prepare(`UPDATE memory_engine SET status = 'contradicted', updated_at = ? WHERE id = ?`)
      .run(this.now(), id);
  }
}
