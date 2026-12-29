import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function lintProbe(source: string, filename: string): { status: number; output: string } {
  const result = spawnSync(
    process.execPath,
    ["node_modules/eslint/bin/eslint.js", "--stdin", "--stdin-filename", filename],
    { cwd: REPO_ROOT, input: source, encoding: "utf8" },
  );
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

describe("eslint quality gate (BL-05)", () => {
  it("rejects explicit any in application code", () => {
    const result = lintProbe("export const probe: any = 1;\n", "apps/api/src/lint-probe.ts");
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /no-restricted-syntax|TSAnyKeyword/);
  });

  it("keeps valid TypeScript clean", () => {
    const result = lintProbe("export const probe: unknown = 1;\n", "apps/api/src/lint-probe.ts");
    assert.equal(result.status, 0, result.output);
  });

  it("rejects explicit any in a .tsx file and accepts clean JSX", () => {
    const bad = lintProbe(
      [
        "export function Bad(props: { name: string }) {",
        "  const x: any = 1;",
        '  return <div className="p">{props.name}</div>;',
        "}",
        "",
      ].join("\n"),
      "apps/secretary/src/lint-probe.tsx",
    );
    assert.notEqual(bad.status, 0, bad.output);
    assert.match(bad.output, /no-restricted-syntax|TSAnyKeyword/);

    const good = lintProbe(
      [
        "export function Good(props: { name: string }) {",
        '  return <div className="p">{props.name}</div>;',
        "}",
        "",
      ].join("\n"),
      "apps/secretary/src/lint-probe.tsx",
    );
    assert.equal(good.status, 0, good.output);
  });
});
