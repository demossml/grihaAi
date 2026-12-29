import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { after } from "node:test";

export const AGENT_TEST_HOME_PREFIX = "griha-agent-home-";
/**
 * D9: явный opt-out для конкретного теста, который сам управляет БД/БД-путём.
 * Выставляется в env ДО запуска процесса: `GRIHA_AGENT_TEST_HOME_OPT_OUT=1 npx tsx --test <файл>`.
 */
export const AGENT_TEST_HOME_OPT_OUT = "GRIHA_AGENT_TEST_HOME_OPT_OUT";
const ORIGINAL_HOME = process.env.HOME;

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
  // V4-41: возвращаем исходный HOME после прогона (после тестов, до выхода процесса),
  // чтобы тесты, которым нужен настоящий ~, и последующий код не видели удалённый tmp-home.
  after(() => {
    if (ORIGINAL_HOME === undefined) delete process.env.HOME;
    else process.env.HOME = ORIGINAL_HOME;
  });
}
