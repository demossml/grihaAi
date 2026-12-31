/**
 * Phase G — self-update: fetch a merged commit, verify it in a scratch
 * worktree (install + tests), promote it into main only if green, otherwise
 * leave main untouched. `main` is only ever moved by a fast-forward of an
 * already-merged remote commit — the agent never writes to it directly.
 */
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { defaultExec, type Exec, type ExecResult } from "../codegen/worktreeSandbox.js";

export interface SelfUpdaterDeps {
  repoRoot: string;
  exec?: Exec;
  baseBranch?: string;
  remote?: string;
  install?: [string, string[]];
  test?: [string, string[]];
  worktreesDir?: string;
  restart?: () => Promise<void> | void;
  audit?: { record(event: string, data?: { details?: Record<string, unknown> }): void };
}

export interface SelfUpdateResult {
  ok: boolean;
  reason?: "noop" | "tests_failed" | "install_failed" | "fetch_failed" | "merge_failed" | "restart_failed";
  fromSha: string;
  toSha: string;
  testLog: string;
}

export class SelfUpdater {
  private readonly exec: Exec;
  private readonly base: string;

  constructor(private readonly deps: SelfUpdaterDeps) {
    this.exec = deps.exec ?? defaultExec;
    this.base = deps.baseBranch ?? "main";
  }

  async check(): Promise<{ behind: boolean; headSha: string; remoteSha: string }> {
    const remote = this.deps.remote ?? "origin";
    const fetched = await this.exec("git", ["fetch", remote, this.base], this.deps.repoRoot);
    if (fetched.code !== 0) throw new Error(`fetch_failed: ${fetched.output.slice(0, 300)}`);
    const headSha = (await this.exec("git", ["rev-parse", this.base], this.deps.repoRoot)).output.trim();
    const remoteSha = (await this.exec("git", ["rev-parse", `${remote}/${this.base}`], this.deps.repoRoot)).output.trim();
    return { behind: headSha !== remoteSha, headSha, remoteSha };
  }

  async apply(): Promise<SelfUpdateResult> {
    const remote = this.deps.remote ?? "origin";
    const fetched = await this.exec("git", ["fetch", remote, this.base], this.deps.repoRoot);
    const fromSha = (await this.exec("git", ["rev-parse", this.base], this.deps.repoRoot)).output.trim();
    if (fetched.code !== 0) {
      return { ok: false, reason: "fetch_failed", fromSha, toSha: fromSha, testLog: fetched.output.slice(0, 500) };
    }
    const toSha = (await this.exec("git", ["rev-parse", `${remote}/${this.base}`], this.deps.repoRoot)).output.trim();
    if (toSha === fromSha) {
      return { ok: true, reason: "noop", fromSha, toSha, testLog: "" };
    }

    const scratch = resolve(this.deps.worktreesDir ?? resolve(this.deps.repoRoot, ".self-update"), toSha.slice(0, 10));
    mkdirSync(resolve(scratch, ".."), { recursive: true });
    const added = await this.exec("git", ["worktree", "add", "--detach", scratch, toSha], this.deps.repoRoot);
    if (added.code !== 0) {
      return { ok: false, reason: "tests_failed", fromSha, toSha, testLog: added.output.slice(0, 500) };
    }

    let log = "";
    try {
      if (this.deps.install) {
        const [cmd, args] = this.deps.install;
        const inst: ExecResult = await this.exec(cmd, args, scratch);
        log += inst.output;
        if (inst.code !== 0) {
          return { ok: false, reason: "install_failed", fromSha, toSha, testLog: log.slice(-4000) };
        }
      }
      const [tcmd, targs] = this.deps.test ?? ["npm", ["test"]];
      const test: ExecResult = await this.exec(tcmd, targs, scratch);
      log += test.output;
      if (test.code !== 0) {
        this.deps.audit?.record("self_update_rolled_back", { details: { fromSha, toSha, reason: "tests_failed" } });
        return { ok: false, reason: "tests_failed", fromSha, toSha, testLog: log.slice(-4000) };
      }
    } finally {
      await this.exec("git", ["worktree", "remove", "--force", scratch], this.deps.repoRoot);
      rmSync(scratch, { recursive: true, force: true });
    }

    const merged = await this.exec("git", ["merge", "--ff-only", toSha], this.deps.repoRoot);
    if (merged.code !== 0) {
      await this.exec("git", ["reset", "--hard", fromSha], this.deps.repoRoot);
      this.deps.audit?.record("self_update_rolled_back", { details: { fromSha, toSha, reason: "merge_failed" } });
      return { ok: false, reason: "merge_failed", fromSha, toSha, testLog: log.slice(-4000) };
    }
    try {
      await this.deps.restart?.();
    } catch (err) {
      const reason = String(err instanceof Error ? err.message : err).slice(0, 300);
      // the new code did not come up: put main back where the running process is
      await this.exec("git", ["reset", "--hard", fromSha], this.deps.repoRoot);
      this.deps.audit?.record("self_update_rolled_back", { details: { fromSha, toSha, reason: "restart_failed", error: reason } });
      return { ok: false, reason: "restart_failed", fromSha, toSha, testLog: `${log.slice(-3600)}\nrestart failed: ${reason}` };
    }
    this.deps.audit?.record("self_update_applied", { details: { fromSha, toSha } });
    return { ok: true, fromSha, toSha, testLog: log.slice(-4000) };
  }
}
