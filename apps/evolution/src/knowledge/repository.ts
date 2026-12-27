import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";

export interface KnowledgeRecord extends Record<string, unknown> {
  record_id: string;
  kind: string;
  title: string;
  content: string;
  commit_sha: string | null;
  provenance_json: string;
  artifact_id: string | null;
  tags_json: string;
  created_at: string;
}

export class KnowledgeRepository {
  constructor(private readonly db: Database) {}

  add(input: {
    kind: "architecture" | "business_rule" | "finding" | "root_cause" | "decision" | "false_positive" | "regression" | "task_contract";
    title: string;
    content: string;
    commitSha?: string | null;
    provenance?: Record<string, unknown>;
    artifactId?: string | null;
    tags?: string[];
  }): KnowledgeRecord {
    const id = newId("knw");
    const now = nowIso();
    this.db.execute(
      `INSERT INTO knowledge_records (record_id, kind, title, content, commit_sha, provenance_json, artifact_id, tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.kind,
        input.title,
        input.content,
        input.commitSha ?? null,
        JSON.stringify(input.provenance ?? {}),
        input.artifactId ?? null,
        JSON.stringify(input.tags ?? []),
        now,
      ],
    );
    return this.get(id)!;
  }

  get(recordId: string): KnowledgeRecord | null {
    return this.db.get<KnowledgeRecord>("SELECT * FROM knowledge_records WHERE record_id = ?", [recordId]) ?? null;
  }

  list(filters: { kind?: string; commit?: string; limit?: number } = {}): KnowledgeRecord[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.kind) {
      where.push("kind = ?");
      params.push(filters.kind);
    }
    if (filters.commit) {
      where.push("commit_sha = ?");
      params.push(filters.commit);
    }
    params.push(Math.min(Math.max(filters.limit ?? 100, 1), 500));
    return this.db.all<KnowledgeRecord>(
      `SELECT * FROM knowledge_records ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY created_at DESC LIMIT ?`,
      params,
    );
  }

  search(query: string, limit = 20): KnowledgeRecord[] {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (terms.length === 0) return this.list({ limit });
    const clauses = terms.map(() => "(lower(title) LIKE ? OR lower(content) LIKE ? OR lower(tags_json) LIKE ?)").join(" AND ");
    const params: unknown[] = [];
    for (const term of terms) {
      const like = `%${term}%`;
      params.push(like, like, like);
    }
    params.push(Math.min(Math.max(limit, 1), 100));
    return this.db.all<KnowledgeRecord>(`SELECT * FROM knowledge_records WHERE ${clauses} ORDER BY created_at DESC LIMIT ?`, params);
  }
}
