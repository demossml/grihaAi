import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { StateArchive } from "../src/github/stateArchive.js";

let repo: string;
let sinceSha: string;
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "evo-state-"));
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "t@t.local");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "init");
  sinceSha = git(repo, "rev-parse", "HEAD");

  mkdirSync(join(repo, "sessions"), { recursive: true });
  writeFileSync(join(repo, "sessions", "s1.jsonl"), JSON.stringify({ note: "used key sk-abcdefghijklmnopqrstuvwxyz123456" }) + "\n");
  mkdirSync(join(repo, "data", "reports"), { recursive: true });
  writeFileSync(join(repo, "data", "reports", "r1.md"), "# Report\nsecret=topsecretvalue\n");
  writeFileSync(join(repo, "README.md"), "base\nchanged by evolution\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "evolution change");
});

describe("Phase G — state archive (send yourself)", () => {
  it("builds an evolution/state-* branch with diff, sessions, reports — secrets redacted", async () => {
    const arch = new StateArchive({ repoRoot: repo, sessionsDir: join(repo, "sessions"), reportsDir: join(repo, "data", "reports") });
    const res = await arch.build({ sinceSha, label: "test" });
    expect(res.branch).toMatch(/^evolution\/state-test-\d{8}T\d{4}$/);
    expect(res.files).toEqual(
      expect.arrayContaining(["state/CHANGES.diff", "state/meta.json", "state/sessions/s1.jsonl", "state/reports/r1.md"]),
    );
    expect(res.redacted).toBeGreaterThanOrEqual(2);

    const diff = git(repo, "show", `${res.branch}:state/CHANGES.diff`);
    expect(diff).toContain("changed by evolution");
    const sess = git(repo, "show", `${res.branch}:state/sessions/s1.jsonl`);
    expect(sess).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    const rep = git(repo, "show", `${res.branch}:state/reports/r1.md`);
    expect(rep).not.toContain("topsecretvalue");
    expect(rep).toContain("<REDACTED>");
  });
});
