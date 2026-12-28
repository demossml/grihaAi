import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SecretaryStore } from "@griha/secretary-data";

export interface SkillArtifactRef {
  artifactId: string;
  relativePath: string;
  bytes: number;
}

function safeSegment(value: string): string {
  const out = value.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "");
  if (!out) throw new Error("invalid_artifact_path");
  return out;
}

export class SkillArtifactStore {
  private readonly root: string;

  constructor(
    private readonly store: SecretaryStore,
    root: string,
  ) {
    this.root = path.resolve(root);
  }

  save(input: { tenantId: string; executionId?: string; content: string }): SkillArtifactRef {
    const artifactId = `art_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const execution = safeSegment(input.executionId ?? "general");
    const relativePath = path.join(safeSegment(input.tenantId), execution, `${artifactId}.json`);
    const target = path.resolve(this.root, relativePath);
    if (!target.startsWith(`${this.root}${path.sep}`)) throw new Error("invalid_artifact_path");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, input.content, "utf8");
    const bytes = Buffer.byteLength(input.content, "utf8");
    this.store.recordCliSkillArtifact({
      artifactId,
      tenantId: input.tenantId,
      ...(input.executionId ? { executionId: input.executionId } : {}),
      relativePath,
      bytes,
    });
    return { artifactId, relativePath, bytes };
  }

  read(tenantId: string, artifactId: string): { content: string; relativePath: string; bytes: number } | null {
    const row = this.store.getCliSkillArtifact(tenantId, artifactId);
    if (!row) return null;
    const relativePath = String(row.relative_path ?? "");
    const target = path.resolve(this.root, relativePath);
    if (!target.startsWith(`${this.root}${path.sep}`)) return null;
    if (!fs.existsSync(target)) return null;
    const content = fs.readFileSync(target, "utf8");
    return { content, relativePath, bytes: Buffer.byteLength(content, "utf8") };
  }
}
