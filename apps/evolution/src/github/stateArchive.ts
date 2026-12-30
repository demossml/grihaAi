/**
 * Phase G — "send yourself": export what evolution changed (git diff of merged
 * work, sessions JSONL, reports) to a state branch, redacted by SecretFilter.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defaultExec, type Exec } from "../codegen/worktreeSandbox.js";
import { SecretFilter } from "../security/secretFilter.js";

export interface StateArchiveDeps {
  repoRoot: string;
  sessionsDir?: string;
  reportsDir?: string;
  baseBranch?: string;
  exec?: Exec;
  secretFilter?: SecretFilter;
  maxDiffChars?: number;
}

export interface StateArchiveResult {
  branch: string;
  files: string[];
  commitSha: string;
  redacted: number;
  /** Redacted file contents (state/...) for pushing to GitHub. */
  contents: Record<string, string>;
}

export class StateArchive {
  private readonly exec: Exec;
  private readonly filter: SecretFilter;

  constructor(private readonly deps: StateArchiveDeps) {
    this.exec = deps.exec ?? defaultExec;
    this.filter = deps.secretFilter ?? new SecretFilter();
  }

  async build(opts: { sinceSha?: string; label?: string } = {}): Promise<StateArchiveResult> {
    const base = this.deps.baseBranch ?? "main";
    const root = this.deps.repoRoot;
    const head = (await this.exec("git", ["rev-parse", base], root)).output.trim();
    let diff = "";
    if (opts.sinceSha) {
      const r = await this.exec("git", ["diff", `${opts.sinceSha}..${head}`], root);
      diff = r.output.slice(0, this.deps.maxDiffChars ?? 200_000);
    }

    const files: Record<string, string> = {};
    const clean = (text: string): string => {
      const out = this.filter.redactText(text);
      if (out !== text) this.redacted += 1;
      return out;
    };
    this.redacted = 0;

    files["state/CHANGES.diff"] = clean(diff);
    files["state/meta.json"] = JSON.stringify(
      { base, head, since: opts.sinceSha ?? null, label: opts.label ?? "self", created_at: new Date().toISOString() },
      null,
      2,
    );

    const sessDir = this.deps.sessionsDir ?? join(root, "sessions");
    if (existsSync(sessDir)) {
      for (const f of readdirSync(sessDir).filter((n) => n.endsWith(".jsonl"))) {
        files[`state/sessions/${f}`] = clean(readFileSync(join(sessDir, f), "utf8"));
      }
    }
    const repDir = this.deps.reportsDir ?? join(root, "data", "reports");
    if (existsSync(repDir)) {
      for (const f of readdirSync(repDir).filter((n) => n.endsWith(".md"))) {
        files[`state/reports/${f}`] = clean(readFileSync(join(repDir, f), "utf8"));
      }
    }

    const iso = new Date().toISOString();
    const stamp = `${iso.slice(0, 10).replace(/-/g, "")}T${iso.slice(11, 16).replace(":", "")}`;
    const branch = `evolution/state-${opts.label ?? "self"}-${stamp}`;
    const scratch = resolve(root, ".state-archive", stamp);
    mkdirSync(dirname(scratch), { recursive: true });
    const added = await this.exec("git", ["worktree", "add", "--detach", scratch, head], root);
    if (added.code !== 0) throw new Error(`state_worktree_failed: ${added.output.slice(0, 300)}`);
    try {
      for (const [rel, content] of Object.entries(files)) {
        const target = join(scratch, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, "utf8");
      }
      await this.exec("git", ["add", "-A"], scratch);
      const commit = await this.exec("git", ["-c", "user.email=evolution@local", "-c", "user.name=Grisha Evolution", "commit", "-m", `state archive ${stamp}`], scratch);
      if (commit.code !== 0) throw new Error(`state_commit_failed: ${commit.output.slice(0, 300)}`);
      const sha = (await this.exec("git", ["rev-parse", "HEAD"], scratch)).output.trim();
      await this.exec("git", ["branch", "-f", branch, sha], root);
      return { branch, files: Object.keys(files), commitSha: sha, redacted: this.redacted, contents: files };
    } finally {
      await this.exec("git", ["worktree", "remove", "--force", scratch], root);
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  private redacted = 0;
}
