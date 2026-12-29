import os from "node:os";
import path from "node:path";
import fs from "node:fs";

export const AGENT_TEST_HOME_PREFIX = "griha-agent-home-";
/**
 * D9: явный opt-out для конкретного теста, который сам управляет БД/БД-путём.
 * Выставляется в env ДО запуска процесса: `GRIHA_AGENT_TEST_HOME_OPT_OUT=1 npx tsx --test <файл>`.
 */
export const AGENT_TEST_HOME_OPT_OUT = "GRIHA_AGENT_TEST_HOME_OPT_OUT";

// BL-03: `node --test` запускает файлы отдельными процессами; без уникального
// GRISH_AI_HOME они одновременно мигрируют один и тот же secretary.sqlite
// (ensureColumn → SQLITE_ERROR: duplicate column).
// D9: унаследованный GRISH_AI_HOME (CI, локальный shell) НЕ используется —
// иначе параллельные прогоны делят один home. Всегда создаём собственный каталог.
if (process.env[AGENT_TEST_HOME_OPT_OUT]?.trim() !== "1") {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `${AGENT_TEST_HOME_PREFIX}${process.pid}-`));
  process.env.GRISH_AI_HOME = home;
  // BL-03/D9: some existing tests delete GRISH_AI_HOME in cleanup; pin HOME to the
  // same process-private directory so any ~/.grish-ai fallback stays isolated too.
  process.env.HOME = home;
  process.env.GRISH_AI_HOME_TEST_OWNED = "1";
}
