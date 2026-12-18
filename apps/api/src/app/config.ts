import fs from "node:fs";
import path from "node:path";
import { getConfigDir, loadConfig } from "@griha/config";
import { generateMasterKey, parseMasterKey } from "@griha/providers";

export interface SecretaryAppConfig {
  enabled: boolean;
  devMode: boolean;
  autoStartWorker: boolean;
  ownerTelegramId?: string;
  masterKey: Buffer;
  appBaseUrl: string;
  voiceDir: string;
  maxAudioBytes: number;
}

export interface SecretaryConfigOverrides {
  enabled?: boolean;
  devMode?: boolean;
  autoStartWorker?: boolean;
  ownerTelegramId?: string;
  masterKey?: Buffer | string;
  appBaseUrl?: string;
  voiceDir?: string;
  maxAudioBytes?: number;
}

function resolveOwner(): string | undefined {
  const cfg = loadConfig();
  if (cfg?.ownerUserId) return String(cfg.ownerUserId);
  const env = process.env.GRIHA_MINI_OWNER_IDS ?? process.env.GRIHA_OWNER_ID ?? "";
  const first = env.split(",").map((s) => s.trim()).find(Boolean);
  return first;
}

function resolveMasterKey(override?: Buffer | string): Buffer {
  if (Buffer.isBuffer(override)) return override;
  if (typeof override === "string" && override.trim()) return parseMasterKey(override);
  const envKey = process.env.GRIHA_MASTER_KEY?.trim();
  if (envKey) return parseMasterKey(envKey);
  const file = path.join(getConfigDir(), "master.key");
  if (fs.existsSync(file)) {
    return parseMasterKey(fs.readFileSync(file, "utf8"));
  }
  const key = generateMasterKey();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, key, { encoding: "utf8", mode: 0o600 });
  return parseMasterKey(key);
}

export function resolveSecretaryConfig(overrides: SecretaryConfigOverrides = {}): SecretaryAppConfig {
  const dir = getConfigDir();
  const enabled = overrides.enabled ?? process.env.GRIHA_SECRETARY_PWA === "1";
  const devMode = overrides.devMode ?? process.env.GRIHA_SECRETARY_DEV === "1";
  const autoStartWorker = overrides.autoStartWorker ?? process.env.GRIHA_SECRETARY_WORKER === "1";
  return {
    enabled,
    devMode,
    autoStartWorker,
    ...(overrides.ownerTelegramId ?? resolveOwner() ? { ownerTelegramId: overrides.ownerTelegramId ?? resolveOwner() } : {}),
    masterKey: resolveMasterKey(overrides.masterKey),
    appBaseUrl: (overrides.appBaseUrl ?? process.env.GRIHA_APP_URL ?? "").replace(/\/+$/, ""),
    voiceDir: overrides.voiceDir ?? process.env.GRIHA_VOICE_DIR ?? path.join(dir, "voice"),
    maxAudioBytes: overrides.maxAudioBytes ?? 25 * 1024 * 1024,
  };
}
