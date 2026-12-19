/**
 * Default file-backed control-plane provider for standalone API.
 * Reads orchestration/approvals/proposals/backups from `~/.grish-ai`.
 * Read models never include secrets or raw tokens.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import { assertCrossDbFileAllowed } from "./app/cross-db-policy.js";
import type { GrihaStreamEventContract } from "@griha/shared-types";
import { loadEnvironment } from "./environment.js";
import type {
  ApprovalSummary,
  ControlPlaneProvider,
  LearningProposalSummary,
  TurnSummary,
} from "./types.js";

function proposalsDir(): string {
  return path.join(getConfigDir(), "skill-proposals");
}

function openReadOnly(file: string): Database.Database | null {
  // R-37 / ADR-001: only allowlisted cross-DB files may be opened (read-only diagnostics).
  assertCrossDbFileAllowed(file);
  if (!fs.existsSync(file)) return null;
  try {
    return new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

function readProposal(
  file: string,
): (LearningProposalSummary & { content?: string; name?: string; description?: string }) | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (typeof raw.id !== "string" || typeof raw.status !== "string") return null;
    return {
      id: raw.id,
      title: typeof raw.title === "string" ? raw.title : raw.id,
      status: raw.status,
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
      summary: typeof raw.summary === "string" ? raw.summary : undefined,
      reason: typeof raw.reason === "string" ? raw.reason : undefined,
      affectedSkillId: typeof raw.affectedSkillId === "string" ? raw.affectedSkillId : undefined,
      risk: typeof raw.risk === "string" ? raw.risk : undefined,
      content: typeof raw.content === "string" ? raw.content : undefined,
      name: typeof raw.name === "string" ? raw.name : undefined,
      description: typeof raw.description === "string" ? raw.description : undefined,
    };
  } catch {
    return null;
  }
}

export function createDefaultControlProvider(): ControlPlaneProvider {
  return {
    async getControlStatus() {
      const environment = loadEnvironment();
      const pendingUpdate = path.join(getConfigDir(), "pending-update.json");
      let update: unknown = null;
      try {
        update = JSON.parse(fs.readFileSync(pendingUpdate, "utf8"));
      } catch {
        update = null;
      }
      return {
        environment,
        configDir: getConfigDir(),
        pendingUpdate: update,
        backends: { turns: "sqlite", approvals: "sqlite", proposals: "files" },
      };
    },

    async listTurns(): Promise<TurnSummary[]> {
      const db = openReadOnly(path.join(getConfigDir(), "orchestration.sqlite"));
      if (!db) return [];
      try {
        const rows = db
          .prepare(
            `SELECT id, session_key, status, chat_id, created_at, updated_at
             FROM turns ORDER BY created_at DESC LIMIT 200`,
          )
          .all() as Array<Record<string, unknown>>;
        return rows.map((r) => ({
          id: String(r.id),
          sessionKey: String(r.session_key),
          status: String(r.status),
          chatId: r.chat_id ? String(r.chat_id) : undefined,
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
        }));
      } catch {
        return [];
      } finally {
        db.close();
      }
    },

    async listEvents(sinceSeq: number, limit = 500): Promise<GrihaStreamEventContract[]> {
      const db = openReadOnly(path.join(getConfigDir(), "orchestration.sqlite"));
      if (!db) return [];
      try {
        const rows = db
          .prepare(`SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?`)
          .all(sinceSeq, limit) as Array<Record<string, unknown>>;
        return rows.map((r) => ({
          seq: Number(r.seq),
          id: String(r.id),
          type: String(r.type),
          aggregateType: String(r.aggregate_type),
          aggregateId: String(r.aggregate_id),
          payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
          createdAt: String(r.created_at),
        }));
      } catch {
        return [];
      } finally {
        db.close();
      }
    },

    async listLearningProposals(): Promise<LearningProposalSummary[]> {
      const dir = proposalsDir();
      if (!fs.existsSync(dir)) return [];
      const out: LearningProposalSummary[] = [];
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith(".json")) continue;
        const proposal = readProposal(path.join(dir, file));
        if (proposal) out.push(proposal);
      }
      return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async decideLearningProposal(id, action) {
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
      if (!safeId || safeId !== id) return { ok: false, error: "invalid proposal id" };
      const file = path.join(proposalsDir(), `${id}.json`);
      const proposal = readProposal(file);
      if (!proposal) return { ok: false, error: "not found" };
      if (proposal.status !== "pending") return { ok: false, error: "already decided" };
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      // `approved` is a command for the agent's learning worker; it activates
      // only after evaluation. Rejected is terminal.
      raw.status = action === "approve" ? "approved" : "rejected";
      raw.decidedAt = new Date().toISOString();
      fs.writeFileSync(file, JSON.stringify(raw, null, 2), "utf8");
      return { ok: true };
    },

    async listApprovals(): Promise<ApprovalSummary[]> {
      const db = openReadOnly(path.join(getConfigDir(), "approvals.sqlite"));
      if (!db) return [];
      try {
        const rows = db
          .prepare(
            `SELECT id, action, status, target, user_id, action_hash, created_at
             FROM approval_requests ORDER BY created_at DESC LIMIT 200`,
          )
          .all() as Array<Record<string, unknown>>;
        return rows.map((r) => ({
          id: String(r.id),
          action: String(r.action),
          status: String(r.status),
          target: r.target ? String(r.target) : undefined,
          userId: String(r.user_id),
          actionHash: r.action_hash ? String(r.action_hash) : undefined,
          createdAt: String(r.created_at),
        }));
      } catch {
        return [];
      } finally {
        db.close();
      }
    },

    async listBackups() {
      const dir = path.join(getConfigDir(), "backups");
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((name) => fs.statSync(path.join(dir, name)).isDirectory())
        .map((name) => ({
          name,
          createdAt: fs.statSync(path.join(dir, name)).mtime.toISOString(),
        }));
    },

    async listUsage() {
      const db = openReadOnly(path.join(getConfigDir(), "providers.sqlite"));
      if (!db) return [];
      try {
        const rows = db
          .prepare(
            `SELECT provider_id, model, account, calls, input_tokens, output_tokens, cost_usd, updated_at
             FROM provider_usage ORDER BY provider_id, model, account`,
          )
          .all() as Array<Record<string, unknown>>;
        return rows.map((r) => ({
          providerId: String(r.provider_id),
          model: String(r.model),
          account: r.account ? String(r.account) : undefined,
          calls: Number(r.calls),
          inputTokens: Number(r.input_tokens),
          outputTokens: Number(r.output_tokens),
          costUsd: Number(r.cost_usd),
          updatedAt: String(r.updated_at),
        }));
      } catch {
        return [];
      } finally {
        db.close();
      }
    },
  };
}
