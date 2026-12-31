import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(__dirname, "../..");
export const CONFIG_DIR = join(ROOT, "config");
export const DATA_DIR = process.env.EVOLUTION_DATA_DIR ? resolve(process.env.EVOLUTION_DATA_DIR) : join(ROOT, "data");
export const LOGS_DIR = process.env.EVOLUTION_LOGS_DIR ? resolve(process.env.EVOLUTION_LOGS_DIR) : join(ROOT, "logs");

const EvolutionSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.string().default("observer"),
  llm: z
    .object({
      enabled: z.boolean().default(true),
      automatic_analysis: z.boolean().default(true),
      manual_analysis: z.boolean().default(true),
      investigation_enabled: z.boolean().default(true),
      provider: z.string().default("deepseek"),
      base_url: z.string().default("https://api.deepseek.com"),
      model: z.string().default("deepseek-v4-pro"),
      timeout_seconds: z.number().default(120),
      max_iterations: z.number().default(6),
      max_concurrent_analyses: z.number().default(2),
      token_budget: z
        .object({
          per_analysis: z.number().default(32000),
          daily: z.number().default(150000),
          monthly: z.number().default(2000000),
        })
        .prefault({}),
    })
    .prefault({}),
  triggers: z
    .object({
      auto_investigate: z.boolean().default(true),
      cooldown_minutes: z.number().default(60),
      max_concurrent: z.number().default(1),
    })
    .prefault({}),
  observer: z
    .object({
      enabled: z.boolean().default(true),
      fingerprinting: z.boolean().default(true),
      deduplication: z.boolean().default(true),
      cooldown_minutes: z.number().default(60),
    })
    .prefault({}),
  capability_monitor: z
    .object({
      enabled: z.boolean().default(true),
      analyze_failed_tasks: z.boolean().default(true),
      analyze_partial_tasks: z.boolean().default(true),
      analyze_blocked_tasks: z.boolean().default(true),
    })
    .prefault({}),
  performance_monitor: z
    .object({
      enabled: z.boolean().default(true),
      anomaly_threshold_factor: z.number().default(2.5),
    })
    .prefault({}),
  storage: z
    .object({
      backend: z.string().default("sqlite"),
      path: z.string().default("data/evolution.db"),
      wal: z.boolean().default(true),
      max_db_bytes: z.number().default(5 * 1024 * 1024 * 1024),
      soft_db_bytes: z.number().optional(),
      hard_db_bytes: z.number().optional(),
      reserve_bytes: z.number().default(200 * 1024 * 1024),
      check_interval_seconds: z.number().default(300),
      maintenance_interval_seconds: z.number().default(3600),
      ordinary_events_retention_days: z.number().default(30),
      errors_retention_days: z.number().default(180),
      reports_retention: z.string().default("permanent"),
      fts_enabled: z.boolean().default(true),
    })
    .prefault({}),
  github: z
    .object({
      enabled: z.boolean().default(false),
      branch_prefix: z.string().default("evolution/"),
      allow_main_write: z.boolean().default(false),
      allow_main_merge: z.boolean().default(false),
      allow_production_access: z.boolean().default(false),
      create_pull_requests: z.boolean().default(true),
      repository: z.string().default(""),
      api_base: z.string().default("https://api.github.com"),
      token_env: z.string().default("GITHUB_TOKEN"),
      base_branch: z.string().default("main"),
      state_branch: z.string().default("evolution/state"),
      issues_label: z.string().default("evolution"),
      poll_interval_minutes: z.number().default(30),
      outbox_path: z.string().default("data/github_outbox.jsonl"),
      self_update: z
        .object({
          enabled: z.boolean().default(false),
          check_interval_minutes: z.number().default(30),
          rollback_on_fail: z.boolean().default(true),
          install: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  development: z
    .object({
      code_generation: z.boolean().default(false),
      code_modification: z.boolean().default(false),
      automatic_merge: z.boolean().default(false),
      automatic_deployment: z.boolean().default(false),
    })
    .prefault({}),
  security: z
    .object({
      redact_secrets: z.boolean().default(true),
      sanitize_external_data: z.boolean().default(true),
      audit_actions: z.boolean().default(true),
    })
    .prefault({}),
  queue: z
    .object({
      max_size: z.number().default(10000),
      batch_size: z.number().default(50),
    })
    .prefault({}),
  logging: z
    .object({
      level: z.string().default("info"),
      format: z.string().default("json"),
    })
    .prefault({}),
  pipeline: z
    .object({
      ingest_v2: z.boolean().default(true),
      task_lifecycle: z.boolean().default(true),
      unified_findings: z.boolean().default(true),
      legacy_analysis_enabled: z.boolean().default(true),
    })
    .prefault({}),
  inspection: z
    .object({
      enabled: z.boolean().default(true),
      llm_deep_review: z.boolean().default(false),
    })
    .prefault({}),
  engineering: z
    .object({
      code_generation: z.boolean().default(false),
      sandbox_execution: z.boolean().default(false),
      github_pr: z.boolean().default(false),
    })
    .prefault({}),
  autonomy: z
    .object({
      max_level: z.enum(["A0", "A1", "A2", "A3", "A4", "A5", "A6"]).default("A1"),
      default_decision: z.string().default("deny"),
      allow_main_merge: z.boolean().default(false),
      allow_main_write: z.boolean().default(false),
      allow_deploy: z.boolean().default(false),
      max_files_per_patch: z.number().default(5),
      max_lines_per_patch: z.number().default(300),
      max_merges_per_day: z.number().default(5),
      max_tokens_per_day: z.number().default(300_000),
      require_green_tests: z.boolean().default(true),
      /** Self-patch (the agent editing its own code) is opt-in; `false` → human approval. */
      allow_self_patch: z.boolean().default(false),
      self_patch_interval_minutes: z.number().default(60),
      paused: z.boolean().default(false),
      auto_merge_paths: z
        .array(z.string())
        .default([
          "apps/evolution/src/codegen/",
          "apps/evolution/tests/",
          "apps/agent/.pi/extensions/evolution/",
          "packages/tool-catalog/",
          "docs/",
        ]),
    })
    .prefault({}),
});

export type EvolutionSettings = z.infer<typeof EvolutionSchema>;

export interface Settings {
  evolution: EvolutionSettings;
}

export function loadYamlConfig(path?: string): Record<string, unknown> {
  const p = path ?? join(CONFIG_DIR, "evolution.yaml");
  if (!existsSync(p)) return {};
  return (parseYaml(readFileSync(p, "utf8")) as Record<string, unknown>) ?? {};
}

export function getSettings(configPath?: string): Settings {
  const raw = loadYamlConfig(configPath);
  const evolution = EvolutionSchema.parse(raw.evolution ?? raw);
  return { evolution };
}

export function ensureDirs(): void {
  mkdirSync(DATA_DIR, { recursive: true });
  mkdirSync(LOGS_DIR, { recursive: true });
}
