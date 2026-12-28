import type BetterSqlite3 from "better-sqlite3";

export interface AssistantThreadRepairRow {
  message_id: string;
  conversation_id: string;
  turn_id: string | null;
  thread_root_id: string;
  reply_to_message_id: string;
  created_at: string | null;
}

export interface AssistantThreadRepairPlan {
  count: number;
  message_ids: string[];
  sample: AssistantThreadRepairRow[];
}

const CORRUPTED_ASSISTANT_THREAD_WHERE = `
  m.role = 'assistant'
  AND m.thread_root_id IS NOT NULL
  AND m.reply_to_message_id IS NOT NULL
  AND m.thread_root_id = m.reply_to_message_id
  AND EXISTS (
    SELECT 1 FROM messages p
    WHERE p.id = m.reply_to_message_id
      AND p.conversation_id = m.conversation_id
      AND (p.thread_root_id IS NULL OR p.thread_root_id = '')
  )
  AND (
    m.turn_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM turns t WHERE t.id = m.turn_id)
    OR EXISTS (
      SELECT 1 FROM turns t
      WHERE t.id = m.turn_id
        AND t.conversation_id = m.conversation_id
        AND (t.thread_root_id IS NULL OR t.thread_root_id = '')
    )
  )
`;

export function planAssistantThreadRepair(db: BetterSqlite3.Database): AssistantThreadRepairPlan {
  const rows = db
    .prepare(
      `SELECT
         m.id AS message_id,
         m.conversation_id AS conversation_id,
         m.turn_id AS turn_id,
         m.thread_root_id AS thread_root_id,
         m.reply_to_message_id AS reply_to_message_id,
         m.created_at AS created_at
       FROM messages m
       WHERE ${CORRUPTED_ASSISTANT_THREAD_WHERE}
       ORDER BY m.created_at ASC, m.id ASC`,
    )
    .all() as AssistantThreadRepairRow[];
  return {
    count: rows.length,
    message_ids: rows.map((row) => String(row.message_id)),
    sample: rows.slice(0, 50),
  };
}

export function applyAssistantThreadRepair(db: BetterSqlite3.Database): {
  plan: AssistantThreadRepairPlan;
  updated: number;
  remaining: number;
} {
  const plan = planAssistantThreadRepair(db);
  if (plan.count === 0) return { plan, updated: 0, remaining: 0 };
  const info = db
    .prepare(
      `UPDATE messages
       SET thread_root_id = NULL
       WHERE id IN (
         SELECT m.id FROM messages m WHERE ${CORRUPTED_ASSISTANT_THREAD_WHERE}
       )`,
    )
    .run();
  const remaining = planAssistantThreadRepair(db).count;
  return { plan, updated: info.changes, remaining };
}
