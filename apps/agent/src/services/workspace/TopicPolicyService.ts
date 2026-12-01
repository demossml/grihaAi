/**
 * Topic policy overrides (U02).
 *
 * Stored per (chat_id, thread_id) in workspaces.sqlite. Applied AFTER chat
 * rules, so the last value wins (topic > chat). Empty policy = 1:1 per-chat.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { UserRule } from "@griha/shared-types";
import { getConfigDir } from "@griha/config";
import { emit } from "@griha/observability";

export interface TopicRuleInput {
  key: string;
  value: string | boolean | number;
  kind?: "hard" | "soft";
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS topic_policies (
  chat_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  rules_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, thread_id)
);
`;

interface TopicRow {
  chat_id: string;
  thread_id: string;
  rules_json: string;
  version: number;
  updated_at: string;
}

export function getTopicPoliciesDbPath(): string {
  return path.join(getConfigDir(), "workspaces.sqlite");
}

export class TopicPolicyService {
  private db: Database.Database | null = null;

  constructor(private readonly dbPath: string) {}

  init(): void {
    if (this.db) this.db.close();
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private requireDb(): Database.Database {
    if (!this.db) throw new Error("TopicPolicyService not initialized — call init() first");
    return this.db;
  }

  set(chatId: string, threadId: string, rules: TopicRuleInput[]): void {
    const chat = String(chatId).trim();
    const thread = String(threadId).trim();
    if (!chat || !thread) throw new Error("chatId and threadId are required");
    const clean = rules
      .filter((r) => r && typeof r.key === "string" && r.key.trim())
      .map((r) => ({
        key: r.key.trim(),
        value: r.value,
        kind: r.kind === "soft" ? "soft" : "hard",
      }));
    const now = new Date().toISOString();
    const existing = this.requireDb()
      .prepare(`SELECT version FROM topic_policies WHERE chat_id = ? AND thread_id = ?`)
      .get(chat, thread) as { version: number } | undefined;
    const version = (existing?.version ?? 0) + 1;
    this.requireDb()
      .prepare(
        `INSERT INTO topic_policies (chat_id, thread_id, rules_json, version, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(chat_id, thread_id) DO UPDATE SET
           rules_json = excluded.rules_json,
           version = excluded.version,
           updated_at = excluded.updated_at`,
      )
      .run(chat, thread, JSON.stringify(clean), version, now);
    emit({
      component: "workspace",
      event: "topic.policy.set",
      chatId: chat,
      ok: true,
      data: { threadId: thread, version, rules: clean.length },
    });
  }

  get(chatId: string, threadId?: string): UserRule[] {
    if (!threadId) return [];
    const row = this.requireDb()
      .prepare(`SELECT * FROM topic_policies WHERE chat_id = ? AND thread_id = ?`)
      .get(String(chatId), String(threadId)) as TopicRow | undefined;
    if (!row) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.rules_json);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is { key: string; value: string | boolean | number; kind?: string } =>
          Boolean(r) && typeof r === "object" && typeof (r as { key?: unknown }).key === "string",
      )
      .map((r) => ({
        id: `topic:${row.chat_id}:${row.thread_id}:${r.key}`,
        scope: "chat" as const,
        chatId: row.chat_id,
        text: "",
        kind: r.kind === "soft" ? ("soft" as const) : ("hard" as const),
        enabled: true,
        createdAt: row.updated_at,
        updatedAt: row.updated_at,
        key: r.key,
        value: r.value,
        source: "topic-policy",
        priority: 200,
      }));
  }

  delete(chatId: string, threadId: string): boolean {
    const info = this.requireDb()
      .prepare(`DELETE FROM topic_policies WHERE chat_id = ? AND thread_id = ?`)
      .run(String(chatId), String(threadId));
    return info.changes > 0;
  }

  list(chatId: string): Array<{ threadId: string; version: number; updatedAt: string; rules: UserRule[] }> {
    const rows = this.requireDb()
      .prepare(`SELECT * FROM topic_policies WHERE chat_id = ? ORDER BY thread_id ASC`)
      .all(String(chatId)) as TopicRow[];
    return rows.map((row) => ({
      threadId: row.thread_id,
      version: row.version,
      updatedAt: row.updated_at,
      rules: this.get(row.chat_id, row.thread_id),
    }));
  }
}

let singleton: TopicPolicyService | null = null;

export function getTopicPolicyService(): TopicPolicyService {
  if (!singleton) {
    singleton = new TopicPolicyService(getTopicPoliciesDbPath());
    singleton.init();
  }
  return singleton;
}

export function resetTopicPolicyServiceForTests(): void {
  singleton?.close();
  singleton = null;
}
