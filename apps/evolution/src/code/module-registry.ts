import { nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { RepositoryTools } from "./repository-tools.js";

export interface ModuleRegistration {
  moduleId: string;
  pathGlob: string;
  purpose: string;
  owner?: string;
  criticality?: "critical" | "high" | "medium" | "low";
  businessRules?: string[];
  testMap?: string[];
  securityBoundary?: boolean;
}

const DEFAULT_MODULES: ModuleRegistration[] = [
  { moduleId: "apps.api", pathGlob: "apps/api/**", purpose: "Core API, turns, tools, providers, kernel", criticality: "critical", securityBoundary: true },
  { moduleId: "apps.evolution", pathGlob: "apps/evolution/**", purpose: "Evolution observation and engineering subsystem", criticality: "high", securityBoundary: true },
  { moduleId: "apps.secretary", pathGlob: "apps/secretary/**", purpose: "PWA client", criticality: "high" },
  { moduleId: "apps.mini-app", pathGlob: "apps/mini-app/**", purpose: "Telegram Mini App", criticality: "medium" },
  { moduleId: "apps.agent", pathGlob: "apps/agent/**", purpose: "Telegram agent runtime", criticality: "critical", securityBoundary: true },
  { moduleId: "packages.core", pathGlob: "packages/core/**", purpose: "Core contracts and telemetry sink", criticality: "high", securityBoundary: true },
  { moduleId: "packages.secretary-data", pathGlob: "packages/secretary-data/**", purpose: "Core SQLite storage", criticality: "critical", securityBoundary: true },
  { moduleId: "packages.agent-kernel", pathGlob: "packages/agent-kernel/**", purpose: "Planning, tools, run graph, approvals, memory", criticality: "critical", securityBoundary: true },
  { moduleId: "packages.providers", pathGlob: "packages/providers/**", purpose: "Provider adapters", criticality: "high" },
];

export class ModuleRegistry {
  constructor(private readonly db: Database) {}

  seedDefaults(commit = "unknown"): number {
    this.db.transaction(() => {
      const now = nowIso();
      const stmt = this.db.raw().prepare(
        `INSERT INTO module_registry
         (module_id, path_glob, purpose, owner, criticality, business_rules_json, test_map_json, security_boundary, updated_at, indexed_commit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(module_id) DO UPDATE SET
           path_glob = excluded.path_glob, purpose = excluded.purpose, owner = excluded.owner,
           criticality = excluded.criticality, business_rules_json = excluded.business_rules_json,
           test_map_json = excluded.test_map_json, security_boundary = excluded.security_boundary,
           updated_at = excluded.updated_at, indexed_commit = excluded.indexed_commit`,
      );
      for (const item of DEFAULT_MODULES) {
        stmt.run(
          item.moduleId, item.pathGlob, item.purpose, item.owner ?? "core", item.criticality ?? "medium",
          JSON.stringify(item.businessRules ?? []), JSON.stringify(item.testMap ?? []), item.securityBoundary ? 1 : 0, now, commit,
        );
      }
    });
    return DEFAULT_MODULES.length;
  }

  upsert(input: ModuleRegistration, commit = "unknown"): void {
    const now = nowIso();
    this.db.execute(
      `INSERT INTO module_registry
       (module_id, path_glob, purpose, owner, criticality, business_rules_json, test_map_json, security_boundary, updated_at, indexed_commit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(module_id) DO UPDATE SET
         path_glob = excluded.path_glob, purpose = excluded.purpose, owner = excluded.owner,
         criticality = excluded.criticality, business_rules_json = excluded.business_rules_json,
         test_map_json = excluded.test_map_json, security_boundary = excluded.security_boundary,
         updated_at = excluded.updated_at, indexed_commit = excluded.indexed_commit`,
      [
        input.moduleId, input.pathGlob, input.purpose, input.owner ?? "core", input.criticality ?? "medium",
        JSON.stringify(input.businessRules ?? []), JSON.stringify(input.testMap ?? []), input.securityBoundary ? 1 : 0, now, commit,
      ],
    );
  }

  list(): Record<string, unknown>[] {
    return this.db.all("SELECT * FROM module_registry ORDER BY criticality, module_id");
  }

  get(moduleId: string): Record<string, unknown> | null {
    return this.db.get("SELECT * FROM module_registry WHERE module_id = ?", [moduleId]) ?? null;
  }

  findByPath(pathValue: string): Record<string, unknown> | null {
    const normalized = pathValue.replace(/^\.\//, "");
    const modules = this.list();
    for (const module of modules) {
      const glob = String(module.path_glob ?? "");
      const prefix = glob.includes("*") ? glob.slice(0, glob.indexOf("*")) : glob;
      if (prefix && normalized.startsWith(prefix)) return module;
    }
    return null;
  }

  architectureMap(tools?: RepositoryTools): Record<string, unknown> {
    const modules = this.list();
    const graph = tools ? tools.dependencyGraph() : { files: 0, edges: [], cycles: [] };
    return {
      modules,
      dependency_graph: graph,
      generated_at: nowIso(),
      indexed_commit: modules[0]?.indexed_commit ?? null,
    };
  }
}
