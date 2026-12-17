/**
 * Polls 2.0 (Bot API 9.6/10.x): native polls, option media, revoting,
 * quiz multiple answers and persistent poll_answer tracking.
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";
import {
  TelegramApiExt,
  type TelegramPollInput,
  type TelegramRawCall,
} from "./TelegramApiExt.js";

const POLL_MIGRATIONS = [
  {
    id: "001_polls",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS polls (
          poll_id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          question TEXT NOT NULL DEFAULT '',
          options_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS poll_votes (
          poll_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          option_ids_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (poll_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_poll_votes_poll ON poll_votes(poll_id);
      `);
    },
  },
];

export interface TelegramPollSendResult {
  pollId: string;
  messageId: number;
  chatId: number;
}

export interface TelegramPollAnswerInput {
  pollId: string;
  userId: string;
  optionIds: number[];
}

export interface TelegramPollResult {
  pollId: string;
  chatId?: string;
  messageId?: string;
  totalVotes: number;
  votes: Array<{ userId: string; optionIds: number[] }>;
  byOption: Record<string, number>;
}

export class TelegramPollService {
  private readonly db: Database.Database;
  private readonly now: () => Date;

  constructor(
    private readonly getRawCall: () => TelegramRawCall | undefined,
    options: { dbPath?: string; now?: () => Date } = {},
  ) {
    const dbPath = options.dbPath ?? path.join(getConfigDir(), "telegram-polls.sqlite");
    this.db = openSqlite(dbPath);
    this.now = options.now ?? (() => new Date());
    runMigrations(this.db, POLL_MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  async sendPoll(
    chatId: number,
    input: TelegramPollInput,
    extra: { businessConnectionId?: string } = {},
  ): Promise<TelegramPollSendResult> {
    const raw = this.getRawCall();
    if (!raw) throw new Error("raw Telegram API unavailable");
    const result = await new TelegramApiExt(raw).sendPoll(chatId, input, extra);
    const pollId = result.pollId ?? `msg:${chatId}:${result.messageId}`;
    const ts = this.now().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO polls
         (poll_id, chat_id, message_id, question, options_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        pollId,
        String(chatId),
        String(result.messageId),
        input.question,
        JSON.stringify(input.options),
        ts,
        ts,
      );
    return { pollId, messageId: result.messageId, chatId };
  }

  recordAnswer(input: TelegramPollAnswerInput): void {
    const ts = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO poll_votes (poll_id, user_id, option_ids_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(poll_id, user_id) DO UPDATE SET
           option_ids_json = excluded.option_ids_json,
           updated_at = excluded.updated_at`,
      )
      .run(input.pollId, input.userId, JSON.stringify(input.optionIds), ts);
    this.db
      .prepare(`UPDATE polls SET updated_at = ? WHERE poll_id = ?`)
      .run(ts, input.pollId);
  }

  getResults(pollId: string): TelegramPollResult {
    const poll = this.db
      .prepare(`SELECT chat_id, message_id FROM polls WHERE poll_id = ?`)
      .get(pollId) as { chat_id: string; message_id: string } | undefined;
    const rows = this.db
      .prepare(`SELECT user_id, option_ids_json FROM poll_votes WHERE poll_id = ? ORDER BY user_id`)
      .all(pollId) as Array<{ user_id: string; option_ids_json: string }>;
    const votes = rows.map((row) => ({
      userId: row.user_id,
      optionIds: JSON.parse(row.option_ids_json) as number[],
    }));
    const byOption: Record<string, number> = {};
    for (const vote of votes) {
      for (const optionId of vote.optionIds) {
        const key = String(optionId);
        byOption[key] = (byOption[key] ?? 0) + 1;
      }
    }
    return {
      pollId,
      ...(poll ? { chatId: poll.chat_id, messageId: poll.message_id } : {}),
      totalVotes: votes.length,
      votes,
      byOption,
    };
  }

  findByMessage(chatId: string, messageId: string): string | undefined {
    const row = this.db
      .prepare(`SELECT poll_id FROM polls WHERE chat_id = ? AND message_id = ?`)
      .get(chatId, messageId) as { poll_id: string } | undefined;
    return row?.poll_id;
  }
}
