import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";

/** W8-3: reads config/trust.yaml → absolute list of trusted skill dirs. */
export function loadTrustedDirs(configPath: string, repoRoot: string): string[] {
  if (!existsSync(configPath)) return [];
  try {
    const raw = (parseYaml(readFileSync(configPath, "utf8")) as { trusted_dirs?: unknown }) ?? {};
    const list = Array.isArray(raw.trusted_dirs) ? raw.trusted_dirs.map(String) : [];
    return list.map((d) => resolve(repoRoot, d));
  } catch {
    return [];
  }
}
