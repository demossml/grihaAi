import type BetterSqlite3 from "better-sqlite3";

export interface OrphanTableCount {
  table: string;
  rows: number;
}

export interface OrphanCleanupPlan {
  orphan_user_ids: string[];
  orphan_conversation_ids: string[];
  orphan_turn_ids: string[];
  orphan_message_ids: string[];
  orphan_live_session_ids: string[];
  tables: OrphanTableCount[];
  total_rows: number;
}

interface TempIds {
  users: string[];
  conversations: string[];
  turns: string[];
  messages: string[];
  liveSessions: string[];
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, "\"\"")}"`;
}

function tableColumns(db: BetterSqlite3.Database, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

function createTempTables(db: BetterSqlite3.Database): void {
  db.exec("DROP TABLE IF EXISTS temp.orphan_cleanup_user_ids");
  db.exec("DROP TABLE IF EXISTS temp.orphan_cleanup_conversation_ids");
  db.exec("DROP TABLE IF EXISTS temp.orphan_cleanup_turn_ids");
  db.exec("DROP TABLE IF EXISTS temp.orphan_cleanup_message_ids");
  db.exec("DROP TABLE IF EXISTS temp.orphan_cleanup_live_session_ids");
  db.exec("CREATE TEMP TABLE orphan_cleanup_user_ids (user_id TEXT PRIMARY KEY)");
  db.exec("CREATE TEMP TABLE orphan_cleanup_conversation_ids (conversation_id TEXT PRIMARY KEY)");
  db.exec("CREATE TEMP TABLE orphan_cleanup_turn_ids (turn_id TEXT PRIMARY KEY)");
  db.exec("CREATE TEMP TABLE orphan_cleanup_message_ids (message_id TEXT PRIMARY KEY)");
  db.exec("CREATE TEMP TABLE orphan_cleanup_live_session_ids (session_id TEXT PRIMARY KEY)");
  db.exec(`
    INSERT OR IGNORE INTO temp.orphan_cleanup_user_ids (user_id)
    SELECT DISTINCT sm.user_id FROM space_members sm
    LEFT JOIN users u ON u.id = sm.user_id WHERE u.id IS NULL
    UNION
    SELECT DISTINCT cm.user_id FROM conversation_members cm
    LEFT JOIN users u ON u.id = cm.user_id WHERE u.id IS NULL
    UNION
    SELECT DISTINCT c.user_id FROM conversations c
    LEFT JOIN users u ON u.id = c.user_id WHERE u.id IS NULL
    UNION
    SELECT DISTINCT t.user_id FROM turns t
    LEFT JOIN users u ON u.id = t.user_id WHERE u.id IS NULL
    UNION
    SELECT DISTINCT ls.user_id FROM live_sessions ls
    LEFT JOIN users u ON u.id = ls.user_id WHERE u.id IS NULL
  `);
  db.exec(`
    INSERT OR IGNORE INTO temp.orphan_cleanup_conversation_ids (conversation_id)
    SELECT DISTINCT c.id FROM conversations c
    WHERE c.user_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)
       OR (
         EXISTS (
           SELECT 1 FROM conversation_members cm
           WHERE cm.conversation_id = c.id
             AND cm.user_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)
         )
         AND NOT EXISTS (
           SELECT 1 FROM conversation_members cm2
           JOIN users u ON u.id = cm2.user_id
           WHERE cm2.conversation_id = c.id
         )
       )
  `);
  db.exec(`
    INSERT OR IGNORE INTO temp.orphan_cleanup_turn_ids (turn_id)
    SELECT DISTINCT t.id FROM turns t
    WHERE t.user_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)
       OR t.conversation_id IN (SELECT conversation_id FROM temp.orphan_cleanup_conversation_ids)
  `);
  db.exec(`
    INSERT OR IGNORE INTO temp.orphan_cleanup_message_ids (message_id)
    SELECT DISTINCT m.id FROM messages m
    WHERE m.author_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)
       OR m.conversation_id IN (SELECT conversation_id FROM temp.orphan_cleanup_conversation_ids)
       OR m.turn_id IN (SELECT turn_id FROM temp.orphan_cleanup_turn_ids)
  `);
  db.exec(`
    INSERT OR IGNORE INTO temp.orphan_cleanup_live_session_ids (session_id)
    SELECT DISTINCT ls.session_id FROM live_sessions ls
    WHERE ls.user_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)
  `);
}

function idsFromTemp(db: BetterSqlite3.Database, table: string, column: string): string[] {
  const rows = db.prepare(`SELECT ${column} AS id FROM temp.${table} ORDER BY ${column}`).all() as Array<{ id: string }>;
  return rows.map((row) => String(row.id));
}

function deletePredicateForTable(
  table: string,
  columns: string[],
  has: (name: string) => boolean,
): string | null {
  const clauses: string[] = [];
  if (has("user_id")) clauses.push("user_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)");
  if (table !== "conversations" && has("conversation_id")) clauses.push("conversation_id IN (SELECT conversation_id FROM temp.orphan_cleanup_conversation_ids)");
  if (table !== "turns" && has("turn_id")) clauses.push("turn_id IN (SELECT turn_id FROM temp.orphan_cleanup_turn_ids)");
  if (has("message_id")) clauses.push("message_id IN (SELECT message_id FROM temp.orphan_cleanup_message_ids)");
  if (table === "messages" && columns.includes("author_id")) clauses.push("author_id IN (SELECT user_id FROM temp.orphan_cleanup_user_ids)");
  if (table === "live_session_events" && columns.includes("session_id")) clauses.push("session_id IN (SELECT session_id FROM temp.orphan_cleanup_live_session_ids)");
  if (table === "conversations" && has("id")) clauses.push("id IN (SELECT conversation_id FROM temp.orphan_cleanup_conversation_ids)");
  if (table === "turns" && has("id")) clauses.push("id IN (SELECT turn_id FROM temp.orphan_cleanup_turn_ids)");
  if (table === "live_sessions" && has("session_id")) clauses.push("session_id IN (SELECT session_id FROM temp.orphan_cleanup_live_session_ids)");
  if (clauses.length === 0) return null;
  return clauses.join(" OR ");
}

function deletableTables(db: BetterSqlite3.Database): string[] {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((row) => String(row.name));
  return names.filter((name) => name !== "users" && name !== "audit_events");
}

function targetTables(db: BetterSqlite3.Database): Array<{ table: string; where: string }> {
  const baseLast: Record<string, true> = { conversations: true, turns: true, live_sessions: true, space_members: true, conversation_members: true };
  const targets: Array<{ table: string; where: string }> = [];
  for (const table of deletableTables(db)) {
    if (table.startsWith("orphan_cleanup_")) continue;
    const columns = tableColumns(db, table);
    if (columns.length === 0) continue;
    const where = deletePredicateForTable(table, columns, (name) => columns.includes(name));
    if (where) targets.push({ table, where });
  }
  targets.sort((a, b) => Number(Boolean(baseLast[a.table])) - Number(Boolean(baseLast[b.table])));
  return targets;
}

export function planOrphanCleanup(db: BetterSqlite3.Database): OrphanCleanupPlan {
  createTempTables(db);
  const ids: TempIds = {
    users: idsFromTemp(db, "orphan_cleanup_user_ids", "user_id"),
    conversations: idsFromTemp(db, "orphan_cleanup_conversation_ids", "conversation_id"),
    turns: idsFromTemp(db, "orphan_cleanup_turn_ids", "turn_id"),
    messages: idsFromTemp(db, "orphan_cleanup_message_ids", "message_id"),
    liveSessions: idsFromTemp(db, "orphan_cleanup_live_session_ids", "session_id"),
  };
  const counts: OrphanTableCount[] = [];
  for (const { table, where } of targetTables(db)) {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(table)} WHERE ${where}`).get() as { c: number };
    if (row.c > 0) counts.push({ table, rows: Number(row.c) });
  }
  const total = counts.reduce((sum, item) => sum + item.rows, 0);
  return {
    orphan_user_ids: ids.users,
    orphan_conversation_ids: ids.conversations,
    orphan_turn_ids: ids.turns,
    orphan_message_ids: ids.messages,
    orphan_live_session_ids: ids.liveSessions,
    tables: counts,
    total_rows: total,
  };
}

export function applyOrphanCleanup(db: BetterSqlite3.Database): { deleted: OrphanTableCount[]; total_rows: number; plan: OrphanCleanupPlan } {
  const plan = planOrphanCleanup(db);
  let total = 0;
  const deleted: OrphanTableCount[] = [];
  const run = db.transaction(() => {
    for (const { table, where } of targetTables(db)) {
      const info = db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE ${where}`).run();
      if (info.changes > 0) {
        deleted.push({ table, rows: Number(info.changes) });
        total += Number(info.changes);
      }
    }
  });
  run();
  return { deleted, total_rows: total, plan };
}

export async function backupSqliteDatabase(db: BetterSqlite3.Database, backupPath: string): Promise<void> {
  await db.backup(backupPath);
}
