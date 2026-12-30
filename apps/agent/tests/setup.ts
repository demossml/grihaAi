import { after, before } from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// BL-03 (второй проход 2026-12-29): настоящая гонка — не в .tmp-db, а в общем
// $GRISH_AI_HOME/secretary.sqlite: параллельные тест-файлы одновременно открывают
// default-стор и гонят миграции (ensureColumn → SQLITE_ERROR: duplicate column).
// D9: каждый тестовый процесс получает СВОЙ home; унаследованный GRISH_AI_HOME
// (CI/локальный shell) перекрывается. Эти две строки должны совпадать с
// constants в tests/global-home.ts (импортировать его отсюда нельзя — он side-effect preload).
const AGENT_TEST_HOME_PREFIX = "griha-agent-home-";
const AGENT_TEST_HOME_OPT_OUT = "GRIHA_AGENT_TEST_HOME_OPT_OUT";

// Фолбэк: файл запущен мимо preload (tests/global-home.ts) — создаём home сами.
if (process.env[AGENT_TEST_HOME_OPT_OUT]?.trim() !== "1" && process.env.GRISH_AI_HOME_TEST_OWNED !== "1") {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `${AGENT_TEST_HOME_PREFIX}${process.pid}-`));
  process.env.GRISH_AI_HOME = home;
  process.env.HOME = home;
  process.env.GRISH_AI_HOME_TEST_OWNED = "1";
}

// `node --test` runs each test file in its own child process. Per-process DB
// directory: no cross-process races, and cleanup is our own.
const AGENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DB_ROOT = path.join(AGENT_ROOT, "tests", ".tmp-db");
const TEST_DB_DIR = path.join(TEST_DB_ROOT, `pid-${process.pid}`);

export function getTestDbPath(name = "test.sqlite"): string {
  fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  return path.join(TEST_DB_DIR, name);
}

export function cleanTestDb(name = "test.sqlite"): void {
  const p = getTestDbPath(name);
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(p + suffix, { force: true });
  }
}

/**
 * D9: удаляем ТОЛЬКО собственный каталог home этого процесса.
 * НИКОГДА не `path.dirname(process.env.GRISH_AI_HOME)`: родитель может быть общим
 * (/tmp, ~/.grish-ai) — так один процесс сносил home другого.
 */
export function cleanupOwnHome(): void {
  if (process.env.GRISH_AI_HOME_TEST_OWNED !== "1") return;
  const raw = process.env.GRISH_AI_HOME?.trim();
  if (!raw) return;
  const resolved = path.resolve(raw);
  // (1) каталог лежит непосредственно под tmp-корнем
  if (path.dirname(resolved) !== path.resolve(os.tmpdir())) return;
  // (2) каталог создан этим процессом (pid в имени) — чужой home не трогаем
  if (!path.basename(resolved).startsWith(`${AGENT_TEST_HOME_PREFIX}${process.pid}-`)) return;
  fs.rmSync(resolved, { recursive: true, force: true });
  delete process.env.GRISH_AI_HOME_TEST_OWNED;
}

before(() => {
  fs.mkdirSync(TEST_DB_DIR, { recursive: true });
});

after(() => {
  fs.rmSync(TEST_DB_DIR, { recursive: true, force: true });
  cleanupOwnHome();
});
