import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { SelfUpdater } from "../src/github/selfUpdate.js";

let origin: string;
let seed: string;
let local: string;
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();

function pushCandidate(testJs: string, note: string) {
  writeFileSync(join(seed, "test.js"), testJs);
  writeFileSync(join(seed, "note.txt"), note);
  git(seed, "add", "-A");
  git(seed, "commit", "-m", note);
  git(seed, "push", "origin", "main");
  return git(seed, "rev-parse", "HEAD");
}

beforeAll(() => {
  const base = mkdtempSync(join(tmpdir(), "evo-su-"));
  origin = join(base, "origin.git");
  seed = join(base, "seed");
  local = join(base, "local");
  execFileSync("git", ["init", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", origin, seed]);
  git(seed, "config", "user.email", "t@t.local");
  git(seed, "config", "user.name", "t");
  writeFileSync(join(seed, "package.json"), JSON.stringify({ name: "su", version: "1.0.0" }));
  writeFileSync(join(seed, "test.js"), "process.exit(0);\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "init");
  git(seed, "push", "origin", "main");
  execFileSync("git", ["clone", origin, local]);
  git(local, "config", "user.email", "t@t.local");
  git(local, "config", "user.name", "t");
});

describe("Phase G — self-update", () => {
  it("promotes a green candidate with fast-forward and calls restart", async () => {
    const goodSha = pushCandidate("process.exit(0); // v2\n", "good");
    let restarts = 0;
    const up = new SelfUpdater({ repoRoot: local, test: ["node", ["test.js"]], worktreesDir: mkdtempSync(join(tmpdir(), "su-wt-")), restart: () => { restarts += 1; } });
    const chk = await up.check();
    expect(chk.behind).toBe(true);
    const res = await up.apply();
    expect(res.ok).toBe(true);
    expect(res.toSha).toBe(goodSha);
    expect(git(local, "rev-parse", "main")).toBe(goodSha);
    expect(restarts).toBe(1);
    // second apply is a no-op
    const again = await up.apply();
    expect(again.reason).toBe("noop");
  });

  it("rejects a red candidate and leaves main untouched", async () => {
    const before = git(local, "rev-parse", "main");
    const badSha = pushCandidate("process.exit(1);\n", "bad");
    let restarts = 0;
    const up = new SelfUpdater({ repoRoot: local, test: ["node", ["test.js"]], worktreesDir: mkdtempSync(join(tmpdir(), "su-wt-")), restart: () => { restarts += 1; } });
    const res = await up.apply();
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("tests_failed");
    expect(res.toSha).toBe(badSha);
    expect(git(local, "rev-parse", "main")).toBe(before);
    expect(restarts).toBe(0);
  });

  it("rolls main back when restart fails", async () => {
    const before = git(local, "rev-parse", "main");
    pushCandidate("process.exit(0); // restart-fail\n", "restart-fail");
    const up = new SelfUpdater({
      repoRoot: local,
      test: ["node", ["test.js"]],
      worktreesDir: mkdtempSync(join(tmpdir(), "su-wt-")),
      restart: () => { throw new Error("systemctl_restart_failed"); },
    });
    const res = await up.apply();
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("restart_failed");
    expect(git(local, "rev-parse", "main")).toBe(before);
  });
});
