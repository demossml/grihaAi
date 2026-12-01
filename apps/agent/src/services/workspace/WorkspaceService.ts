/**
 * Workspace registry (U01).
 *
 * Workspace = фирма/контур владельца. Chat bindings map existing Telegram
 * chat_id → workspace without changing session keys or chat-setup.json.
 * Additive SQLite: ~/.grish-ai/workspaces.sqlite.
 */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { emit } from "@griha/observability";

export const DEFAULT_WORKSPACE_ID = "default";

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface ChatBinding {
  chatId: string;
  workspaceId: string;
  chatTitle?: string;
  chatType?: string;
  boundAt: string;
}

export interface WorkspaceSkillRecord {
  workspaceId: string;
  skillId: string;
  enabled: boolean;
  updatedAt: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_bindings (
  chat_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  chat_title TEXT,
  chat_type TEXT,
  bound_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_bindings_workspace
  ON chat_bindings(workspace_id);
CREATE TABLE IF NOT EXISTS workspace_skills (
  workspace_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, skill_id)
);
`;

interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  created_at: string;
  updated_at: string;
}
interface BindingRow {
  chat_id: string;
  workspace_id: string;
  chat_title: string | null;
  chat_type: string | null;
  bound_at: string;
}
interface SkillRow {
  workspace_id: string;
  skill_id: string;
  enabled: number;
  updated_at: string;
}

function rowToWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status === "archived" ? "archived" : "active",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function rowToBinding(row: BindingRow): ChatBinding {
  return {
    chatId: row.chat_id,
    workspaceId: row.workspace_id,
    chatTitle: row.chat_title ?? undefined,
    chatType: row.chat_type ?? undefined,
    boundAt: row.bound_at,
  };
}

export function slugifyWorkspace(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || `workspace-${randomUUID().slice(0, 8)}`;
}

export function getWorkspacesDbPath(): string {
  return path.join(getConfigDir(), "workspaces.sqlite");
}

export class WorkspaceService {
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
    if (!this.db) throw new Error("WorkspaceService not initialized — call init() first");
    return this.db;
  }

  ensureDefault(): Workspace {
    const existing = this.get(DEFAULT_WORKSPACE_ID);
    if (existing) return existing;
    const now = new Date().toISOString();
    this.requireDb()
      .prepare(
        `INSERT INTO workspaces (id, name, slug, status, created_at, updated_at)
         VALUES (?, ?, ?, 'active', ?, ?)`,
      )
      .run(DEFAULT_WORKSPACE_ID, "Default", "default", now, now);
    emit({
      component: "workspace",
      event: "workspace.created",
      ok: true,
      data: { workspaceId: DEFAULT_WORKSPACE_ID },
    });
    return this.get(DEFAULT_WORKSPACE_ID)!;
  }

  create(name: string, opts: { id?: string } = {}): Workspace {
    const clean = name.trim();
    if (!clean) throw new Error("workspace name is required");
    const db = this.requireDb();
    let id = (opts.id ?? slugifyWorkspace(clean)).trim();
    let slug = slugifyWorkspace(id);
    let suffix = 2;
    while (db.prepare(`SELECT 1 FROM workspaces WHERE id = ? OR slug = ?`).get(id, slug)) {
      id = `${slug}-${suffix}`;
      slug = slugifyWorkspace(id);
      suffix++;
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO workspaces (id, name, slug, status, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?)`,
    ).run(id, clean, slug, now, now);
    emit({
      component: "workspace",
      event: "workspace.created",
      ok: true,
      data: { workspaceId: id },
    });
    return this.get(id)!;
  }

  list(): Workspace[] {
    const rows = this.requireDb()
      .prepare(`SELECT * FROM workspaces ORDER BY created_at ASC`)
      .all() as WorkspaceRow[];
    return rows.map(rowToWorkspace);
  }

  get(id: string): Workspace | undefined {
    const row = this.requireDb()
      .prepare(`SELECT * FROM workspaces WHERE id = ?`)
      .get(id) as WorkspaceRow | undefined;
    return row ? rowToWorkspace(row) : undefined;
  }

  getBinding(chatId: string): ChatBinding | undefined {
    const row = this.requireDb()
      .prepare(`SELECT * FROM chat_bindings WHERE chat_id = ?`)
      .get(String(chatId)) as BindingRow | undefined;
    return row ? rowToBinding(row) : undefined;
  }

  getByChat(chatId: string): Workspace | undefined {
    const binding = this.getBinding(chatId);
    return binding ? this.get(binding.workspaceId) : undefined;
  }

  bindChat(input: {
    chatId: string;
    workspaceId: string;
    chatTitle?: string;
    chatType?: string;
  }): ChatBinding {
    const chatId = String(input.chatId).trim();
    if (!chatId) throw new Error("chatId is required");
    if (!this.get(input.workspaceId)) throw new Error(`unknown workspace ${input.workspaceId}`);
    const now = new Date().toISOString();
    this.requireDb()
      .prepare(
        `INSERT INTO chat_bindings (chat_id, workspace_id, chat_title, chat_type, bound_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           chat_title = COALESCE(excluded.chat_title, chat_bindings.chat_title),
           chat_type = COALESCE(excluded.chat_type, chat_bindings.chat_type),
           bound_at = excluded.bound_at`,
      )
      .run(chatId, input.workspaceId, input.chatTitle ?? null, input.chatType ?? null, now);
    emit({
      component: "workspace",
      event: "workspace.bound",
      chatId,
      ok: true,
      data: { workspaceId: input.workspaceId },
    });
    return this.getBinding(chatId)!;
  }

  unbindChat(chatId: string): boolean {
    const info = this.requireDb()
      .prepare(`DELETE FROM chat_bindings WHERE chat_id = ?`)
      .run(String(chatId));
    if (info.changes > 0) {
      emit({
        component: "workspace",
        event: "workspace.unbound",
        chatId: String(chatId),
        ok: true,
      });
    }
    return info.changes > 0;
  }

  listBindings(workspaceId?: string): ChatBinding[] {
    const rows = workspaceId
      ? (this.requireDb()
          .prepare(`SELECT * FROM chat_bindings WHERE workspace_id = ? ORDER BY bound_at ASC`)
          .all(workspaceId) as BindingRow[])
      : (this.requireDb()
          .prepare(`SELECT * FROM chat_bindings ORDER BY bound_at ASC`)
          .all() as BindingRow[]);
    return rows.map(rowToBinding);
  }

  /** U01 migration: bind existing chat-setup chats to default (idempotent). */
  migrateChats(
    chats: Array<{ chatId: string; title?: string; chatType?: string }>,
  ): number {
    this.ensureDefault();
    let bound = 0;
    for (const chat of chats) {
      if (this.getBinding(chat.chatId)) continue;
      this.bindChat({
        chatId: chat.chatId,
        workspaceId: DEFAULT_WORKSPACE_ID,
        chatTitle: chat.title,
        chatType: chat.chatType,
      });
      bound++;
    }
    return bound;
  }

  setSkill(workspaceId: string, skillId: string, enabled: boolean): WorkspaceSkillRecord {
    if (!this.get(workspaceId)) throw new Error(`unknown workspace ${workspaceId}`);
    const id = skillId.trim();
    if (!id) throw new Error("skillId is required");
    const now = new Date().toISOString();
    this.requireDb()
      .prepare(
        `INSERT INTO workspace_skills (workspace_id, skill_id, enabled, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(workspace_id, skill_id) DO UPDATE SET
           enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(workspaceId, id, enabled ? 1 : 0, now);
    emit({
      component: "workspace",
      event: "workspace.skill.toggled",
      ok: true,
      data: { workspaceId, skillId: id, enabled },
    });
    return { workspaceId, skillId: id, enabled, updatedAt: now };
  }

  listSkills(workspaceId: string): WorkspaceSkillRecord[] {
    const rows = this.requireDb()
      .prepare(`SELECT * FROM workspace_skills WHERE workspace_id = ? ORDER BY skill_id ASC`)
      .all(workspaceId) as SkillRow[];
    return rows.map((r) => ({
      workspaceId: r.workspace_id,
      skillId: r.skill_id,
      enabled: r.enabled === 1,
      updatedAt: r.updated_at,
    }));
  }

  /** undefined = workspace has no explicit config → legacy "all skills". */
  enabledSkillIds(workspaceId: string): string[] | undefined {
    const rows = this.listSkills(workspaceId);
    if (rows.length === 0) return undefined;
    return rows.filter((r) => r.enabled).map((r) => r.skillId);
  }
}

let singleton: WorkspaceService | null = null;

export function getWorkspaceService(): WorkspaceService {
  if (!singleton) {
    singleton = new WorkspaceService(getWorkspacesDbPath());
    singleton.init();
  }
  return singleton;
}

export function resetWorkspaceServiceForTests(): void {
  singleton?.close();
  singleton = null;
}
