import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";

export interface ArtifactRecord extends Record<string, unknown> {
  artifact_id: string;
  kind: string;
  uri_or_path: string | null;
  sha256: string | null;
  size_bytes: number;
  retention_class: string;
  metadata_json: string;
  created_at: string;
}

export class ArtifactStore {
  private readonly root: string;

  constructor(
    private readonly db: Database,
    opts: { root?: string } = {},
  ) {
    this.root = resolve(opts.root ?? join(process.cwd(), "data", "artifacts"));
    mkdirSync(this.root, { recursive: true });
  }

  put(input: {
    kind: string;
    data: string | Buffer | Record<string, unknown> | unknown[];
    mime?: string;
    retentionClass?: "ephemeral" | "standard" | "permanent";
    metadata?: Record<string, unknown>;
    filenameHint?: string;
  }): ArtifactRecord {
    const buffer = Buffer.isBuffer(input.data)
      ? input.data
      : typeof input.data === "string"
        ? Buffer.from(input.data, "utf8")
        : Buffer.from(JSON.stringify(input.data, null, 2), "utf8");
    const id = newId("art");
    const safeName = `${id}_${(input.filenameHint ?? input.kind).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 60)}`;
    const target = join(this.root, safeName);
    writeFileSync(target, buffer);
    const sha = createHash("sha256").update(buffer).digest("hex");
    const now = nowIso();
    this.db.execute(
      `INSERT INTO artifacts (artifact_id, kind, uri_or_path, sha256, size_bytes, retention_class, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.kind, target, sha, buffer.byteLength, input.retentionClass ?? "standard", JSON.stringify({ ...(input.metadata ?? {}), ...(input.mime ? { mime: input.mime } : {}) }), now],
    );
    return this.get(id)!;
  }

  get(recordId: string): ArtifactRecord | null {
    return this.db.get<ArtifactRecord>("SELECT * FROM artifacts WHERE artifact_id = ?", [recordId]) ?? null;
  }

  list(limit = 100): ArtifactRecord[] {
    return this.db.all<ArtifactRecord>("SELECT * FROM artifacts ORDER BY created_at DESC LIMIT ?", [Math.min(Math.max(limit, 1), 500)]);
  }

  read(recordId: string): Buffer | null {
    const record = this.get(recordId);
    if (!record?.uri_or_path || !existsSync(String(record.uri_or_path))) return null;
    return readFileSync(String(record.uri_or_path));
  }

  delete(recordId: string): boolean {
    const record = this.get(recordId);
    if (!record) return false;
    if (record.uri_or_path && existsSync(String(record.uri_or_path))) {
      try { rmSync(String(record.uri_or_path), { force: true }); } catch { /* best effort */ }
    }
    return this.db.execute("DELETE FROM artifacts WHERE artifact_id = ?", [recordId]).changes > 0;
  }

  verify(recordId: string): { ok: boolean; expected?: string; actual?: string } {
    const record = this.get(recordId);
    const content = this.read(recordId);
    if (!record || !content) return { ok: false };
    const actual = createHash("sha256").update(content).digest("hex");
    return { ok: actual === record.sha256, expected: record.sha256 ?? undefined, actual };
  }
}
