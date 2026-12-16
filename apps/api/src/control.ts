/**
 * Default file-backed control-plane provider for standalone API.
 * Reads skill proposals and update backups from `~/.grish-ai`. Turns and
 * approvals are supplied by the in-process agent provider when wired; the
 * standalone server reports empty lists instead of inventing data.
 */
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import type {
  ControlPlaneProvider,
  LearningProposalSummary,
  TurnSummary,
} from "./types.js";

function proposalsDir(): string {
  return path.join(getConfigDir(), "skill-proposals");
}

function readProposal(file: string): (LearningProposalSummary & { content?: string; name?: string; description?: string }) | null {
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
      const pendingUpdate = path.join(getConfigDir(), "pending-update.json");
      let update: unknown = null;
      try {
        update = JSON.parse(fs.readFileSync(pendingUpdate, "utf8"));
      } catch {
        update = null;
      }
      return {
        environment: "local",
        configDir: getConfigDir(),
        pendingUpdate: update,
        backends: { turns: "agent-process", approvals: "agent-process" },
      };
    },

    async listTurns(): Promise<TurnSummary[]> {
      return [];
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
      raw.status = action === "approve" ? "applied" : "rejected";
      if (action === "approve") raw.appliedAt = new Date().toISOString();
      fs.writeFileSync(file, JSON.stringify(raw, null, 2), "utf8");
      return { ok: true };
    },

    async listApprovals() {
      return [];
    },

    async listBackups() {
      const dir = path.join(getConfigDir(), "backups");
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((name) => fs.statSync(path.join(dir, name)).isDirectory())
        .map((name) => ({ name }));
    },
  };
}
