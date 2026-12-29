import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GrishAiConfig } from "@griha/shared-types";

export const CONFIG_DIR_NAME = ".grish-ai";
export const CONFIG_FILE_NAME = "config.json";

/**
 * Single source of truth for the Griha "home": GRISH_AI_HOME wins, the deprecated
 * GRIHA_HOME alias is still honoured, otherwise the OS home directory is used.
 */
export function getGrishAiHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GRISH_AI_HOME ?? env.GRIHA_HOME ?? os.homedir();
}

/**
 * Directory holding grish-ai config.
 *
 * Defaults to `~/.grish-ai`. `GRISH_AI_HOME` (or deprecated `GRIHA_HOME`) overrides
 * the base directory, which is useful for tests and for isolated installs.
 */
export function getConfigDir(): string {
  const base = getGrishAiHome() || process.env.HOME || process.cwd();
  return path.join(base, CONFIG_DIR_NAME);
}

/** Parse a base64-encoded 32-byte AES master key. */
export function parseMasterKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) {
    throw new Error("GRIHA_MASTER_KEY must be base64-encoded 32 bytes");
  }
  return key;
}

/**
 * Resolve the shared master key: GRIHA_MASTER_KEY env → `<configDir>/master.key`
 * → generate a new 0600 key file. Both griha-api and griha-ai use the same
 * GRISH_AI_HOME on one host, so encrypted user secrets are readable across channels.
 */
export function resolveMasterKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const envKey = env.GRIHA_MASTER_KEY?.trim();
  if (envKey) return parseMasterKey(envKey);
  const file = path.join(getConfigDir(), "master.key");
  if (fs.existsSync(file)) {
    return parseMasterKey(fs.readFileSync(file, "utf8"));
  }
  const key = randomBytes(32).toString("base64");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, key, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort on filesystems without chmod */
  }
  return parseMasterKey(key);
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), CONFIG_FILE_NAME);
}

export function configExists(): boolean {
  return fs.existsSync(getConfigPath());
}

export function loadConfig(): GrishAiConfig | null {
  const p = getConfigPath();
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as GrishAiConfig;
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.version === 1 &&
      typeof parsed.provider === "string" &&
      typeof parsed.model === "string"
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveConfig(cfg: GrishAiConfig): void {
  const dir = getConfigDir();
  if (!fs.existsSync(dir)) {
    // Каталог создаёт этот модуль — сразу owner-only (0o700), не шире, чем нужно.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), { encoding: "utf8", mode: 0o600 });
  // mode в writeFileSync не меняет права УЖЕ существующего файла — явный chmod.
  // В файле лежат API-ключ провайдера и Telegram bot token: только владелец.
  fs.chmodSync(getConfigPath(), 0o600);
}

/**
 * R-13: migrate a file from the legacy `~/.grish-ai/<relativePath>` location into
 * the configured directory (getConfigDir()). Only copies when the target is
 * missing and the legacy source exists; never overwrites. No-op in single-host
 * installs where getConfigDir() === ~/.grish-ai.
 */
export function migrateLegacyConfigFile(relativePath: string): void {
  try {
    const target = path.join(getConfigDir(), relativePath);
    if (fs.existsSync(target)) return;
    const legacy = path.join(os.homedir(), CONFIG_DIR_NAME, relativePath);
    if (legacy === target || !fs.existsSync(legacy)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.copyFileSync(legacy, target);
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      /* best effort on filesystems without chmod */
    }
  } catch {
    /* migration is best-effort; callers fall back to a fresh file */
  }
}

/** Resolve a path inside the config dir, migrating legacy single-host state first. */
export function resolveConfigPath(relativePath: string, options: { migrate?: boolean } = {}): string {
  if (options.migrate !== false) migrateLegacyConfigFile(relativePath);
  return path.join(getConfigDir(), relativePath);
}
