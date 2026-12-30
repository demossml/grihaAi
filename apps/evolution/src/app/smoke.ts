#!/usr/bin/env node
/**
 * Smoke-check: can this deployment actually run the self-improvement loop?
 * Prints a readiness table and exits non-zero if a required piece is missing.
 * Usage: npm run smoke
 */
import { getSettings } from "./config.js";
import { logger } from "./logger.js";

async function main(): Promise<void> {
  const evo = getSettings().evolution;
  const token = process.env[evo.github.token_env] ?? "";
  const llmKey = process.env.EVOLUTION_LLM_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? "";
  const rows: Array<[string, boolean, string]> = [
    ["github.enabled", evo.github.enabled, "config github.enabled"],
    ["github.repository", Boolean(evo.github.repository), evo.github.repository || "не задан"],
    [`env ${evo.github.token_env}`, token.length > 0, token ? "присутствует" : "не задан в окружении"],
    ["llm key", Boolean(llmKey), llmKey ? "присутствует" : "не задан (EVOLUTION_LLM_API_KEY / DEEPSEEK_API_KEY)"],
    ["development.code_generation", evo.development.code_generation, "config"],
    ["github.self_update.enabled", evo.github.self_update.enabled, "config"],
  ];
  for (const [name, ok, note] of rows) {
    console.log(`${ok ? "OK  " : "FAIL"} ${name.padEnd(28)} ${note}`);
  }
  const failed = rows.filter(([, ok]) => !ok);
  if (failed.length) {
    logger.warn({ msg: "smoke.failed", missing: failed.map(([n]) => n) });
    process.exitCode = 1;
  } else {
    console.log("Smoke: конфигурация готова к живому циклу (issue → патч → PR → self-update → state).");
  }
}

void main();
