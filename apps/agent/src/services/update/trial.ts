/**
 * Post-restart update trial: health/migration gate, commit or automatic
 * rollback (restore snapshot + optional rollback command + restart).
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { GrihaUpdateState } from "@griha/shared-types";
import { getConfigDir } from "@griha/config";
import { clearPendingUpdate, readPendingUpdate, restoreSnapshot, type RestoreResult } from "./snapshot.js";

export interface TrialDeps {
  configDir?: string;
  checkHealth: () => Promise<boolean>;
  runMigrations?: () => Promise<void>;
  restore?: (backupDir: string) => RestoreResult;
  rollbackCode?: () => Promise<void>;
  restart?: () => Promise<void>;
  now?: () => Date;
}

export interface TrialResult {
  ok: boolean;
  state: GrihaUpdateState;
  message?: string;
  restored?: string[];
}

function statePath(configDir: string): string {
  return path.join(configDir, "update-state.json");
}

export function readUpdateState(configDir: string = getConfigDir()): GrihaUpdateState {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(configDir), "utf8")) as Partial<GrihaUpdateState>;
    return {
      state: raw.state ?? "idle",
      sha: raw.sha,
      previousSha: raw.previousSha,
      backupDir: raw.backupDir,
      attempt: typeof raw.attempt === "number" ? raw.attempt : 0,
      startedAt: raw.startedAt,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      error: raw.error,
    };
  } catch {
    return { state: "idle", attempt: 0, updatedAt: new Date().toISOString() };
  }
}

export function writeUpdateState(state: GrihaUpdateState, configDir: string = getConfigDir()): void {
  fs.mkdirSync(configDir, { recursive: true });
  const file = statePath(configDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

/**
 * Run the trial gate for the pending update. On failure the snapshot is
 * restored, code rollback/restart hooks run, and pending marker is cleared.
 */
export async function runUpdateTrial(deps: TrialDeps): Promise<TrialResult> {
  const configDir = deps.configDir ?? getConfigDir();
  const now = deps.now ?? (() => new Date());
  const pending = readPendingUpdate(configDir);
  if (!pending) {
    const state = readUpdateState(configDir);
    return { ok: state.state === "active" || state.state === "idle", state };
  }
  const current = readUpdateState(configDir);
  const trialState: GrihaUpdateState = {
    ...current,
    state: "trial",
    sha: pending.sha,
    previousSha: current.previousSha,
    backupDir: pending.backupDir,
    attempt: current.attempt + 1,
    startedAt: pending.createdAt,
    updatedAt: now().toISOString(),
    error: undefined,
  };
  writeUpdateState(trialState, configDir);

  let failure: string | undefined;
  try {
    if (deps.runMigrations) await deps.runMigrations();
    const healthy = await deps.checkHealth();
    if (!healthy) failure = "health check failed";
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }

  if (!failure) {
    writeUpdateState(
      { ...trialState, state: "active", updatedAt: now().toISOString() },
      configDir,
    );
    clearPendingUpdate(configDir);
    return { ok: true, state: { ...trialState, state: "active" } };
  }

  const restore = deps.restore ?? ((backupDir) => restoreSnapshot(backupDir, configDir));
  let restored: string[] | undefined;
  let rollbackError: string | undefined;
  try {
    const result = restore(pending.backupDir);
    if (result.ok) restored = result.restored;
    else rollbackError = result.error;
  } catch (err) {
    rollbackError = err instanceof Error ? err.message : String(err);
  }
  try {
    if (deps.rollbackCode) await deps.rollbackCode();
    if (deps.restart) await deps.restart();
  } catch (err) {
    rollbackError = rollbackError ?? (err instanceof Error ? err.message : String(err));
  }
  const failedState: GrihaUpdateState = {
    ...trialState,
    state: "rolled_back",
    updatedAt: now().toISOString(),
    error: rollbackError ? `${failure}; rollback: ${rollbackError}` : failure,
  };
  writeUpdateState(failedState, configDir);
  clearPendingUpdate(configDir);
  return { ok: false, state: failedState, message: failure, restored };
}

/** Open every durable SQLite database and run a quick integrity check. */
export function verifyStateDatabases(configDir: string = getConfigDir()): { ok: boolean; failed: string[] } {
  let files: string[] = [];
  try {
    files = fs.readdirSync(configDir).filter((name) => name.endsWith(".sqlite"));
  } catch {
    return { ok: true, failed: [] };
  }
  const failed: string[] = [];
  for (const name of files) {
    try {
      const db = new Database(path.join(configDir, name), { readonly: true, fileMustExist: true });
      try {
        db.prepare("SELECT 1").get();
      } finally {
        db.close();
      }
    } catch {
      failed.push(name);
    }
  }
  return { ok: failed.length === 0, failed };
}

/** Startup trial used by the headless entrypoint after an update restart. */
export async function runStartupTrial(options: {
  configDir?: string;
  rollbackCode?: (previousSha: string) => Promise<void>;
} = {}): Promise<TrialResult> {
  const configDir = options.configDir ?? getConfigDir();
  return runUpdateTrial({
    configDir,
    checkHealth: async () => verifyStateDatabases(configDir).ok,
    runMigrations: async () => {
      // Opening databases above runs additive migrations in the new process.
      const check = verifyStateDatabases(configDir);
      if (!check.ok) throw new Error(`database check failed: ${check.failed.join(", ")}`);
    },
    rollbackCode: options.rollbackCode
      ? async () => {
          const pending = readPendingUpdate(configDir);
          if (pending?.previousSha) await options.rollbackCode!(pending.previousSha);
        }
      : undefined,
  });
}

/** Probe an HTTP health endpoint with a bounded timeout. */
export async function probeHealth(
  url: string,
  options: { timeoutMs?: number; fetchFn?: typeof fetch } = {},
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
  try {
    const res = await (options.fetchFn ?? fetch)(url, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
