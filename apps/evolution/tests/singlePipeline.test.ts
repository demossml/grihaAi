import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(__dirname, "..", "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("W0-4 — single patch pipeline", () => {
  const files = walk(SRC).map((f) => ({ rel: relative(SRC, f).replace(/\\/g, "/"), text: readFileSync(f, "utf8") }));

  it("worktree add sites are exactly the known set (legacy engineering is deprecated)", () => {
    const hits = files.filter((f) => f.text.includes('"worktree", "add"')).map((f) => f.rel).sort();
    expect(hits).toEqual([
      "codegen/worktreeSandbox.ts",
      "engineering/worktree.ts",
      "github/selfUpdate.ts",
      "github/stateArchive.ts",
    ]);
    const legacy = files.find((f) => f.rel === "engineering/worktree.ts")!;
    expect(legacy.text).toContain("@deprecated W0-4");
  });

  it("legacy engineering adapters are marked @deprecated", () => {
    for (const name of ["engineering/worktree.ts", "engineering/sandbox.ts", "engineering/patch-controller.ts"]) {
      const f = files.find((x) => x.rel === name);
      expect(f, name).toBeTruthy();
      expect(f!.text).toContain("@deprecated W0-4");
    }
  });
});
