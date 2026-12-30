/** Packages: a folder with pkg.yaml + plugins/ + skills/ + prompts/ + tests/. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

export interface PackageManifest {
  name: string;
  version: string;
  plugins?: string[];
  skills?: string[];
  prompts?: string[];
  dir: string;
}

export class PackageRegistry {
  private packages: PackageManifest[] = [];

  scan(dir: string): PackageManifest[] {
    if (!existsSync(dir)) return this.packages;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name, "pkg.yaml");
      if (!existsSync(p)) continue;
      const raw = (parseYaml(readFileSync(p, "utf8")) as Record<string, unknown>) ?? {};
      if (!raw.name || !raw.version) continue;
      if (this.packages.some((x) => x.name === raw.name)) continue;
      this.packages.push({
        name: String(raw.name),
        version: String(raw.version),
        plugins: (raw.plugins as string[]) ?? [],
        skills: (raw.skills as string[]) ?? [],
        prompts: (raw.prompts as string[]) ?? [],
        dir: join(dir, name),
      });
    }
    return this.packages;
  }

  list(): PackageManifest[] {
    return [...this.packages];
  }
}
