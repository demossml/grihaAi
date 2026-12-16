/**
 * Stable environment identity. The ID survives restarts and route changes;
 * initialization is atomic so concurrent starts agree on one winner.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import type { GrihaEnvironmentDescriptor } from "@griha/shared-types";

const VERSION = "3.0.0";

export function environmentFilePath(configDir: string = getConfigDir()): string {
  return path.join(configDir, "environment.json");
}

export function loadEnvironment(configDir: string = getConfigDir()): GrihaEnvironmentDescriptor {
  const file = environmentFilePath(configDir);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<GrihaEnvironmentDescriptor>;
    if (typeof raw.environmentId === "string" && raw.environmentId.length > 0) {
      return {
        environmentId: raw.environmentId,
        name: typeof raw.name === "string" ? raw.name : undefined,
        version: typeof raw.version === "string" ? raw.version : VERSION,
        capabilities: Array.isArray(raw.capabilities) ? raw.capabilities.map(String) : [],
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      };
    }
  } catch {
    // missing or invalid → re-initialize atomically below
  }
  return initializeEnvironment(configDir);
}

export function initializeEnvironment(
  configDir: string = getConfigDir(),
  name?: string,
): GrihaEnvironmentDescriptor {
  fs.mkdirSync(configDir, { recursive: true });
  const file = environmentFilePath(configDir);
  const descriptor: GrihaEnvironmentDescriptor = {
    environmentId: `env_${randomUUID()}`,
    name,
    version: VERSION,
    capabilities: [
      "orchestration",
      "learning",
      "remote",
      "mcp",
      "pairing",
      "ws-resync",
      "safe-update",
    ],
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(descriptor, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    // Atomic publish: concurrent initializers either win or read the winner.
    fs.linkSync(tmp, file);
  } catch {
    // another process won the race — keep its identity
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // already removed
    }
  }
  return loadEnvironmentStrict(file) ?? descriptor;
}

function loadEnvironmentStrict(file: string): GrihaEnvironmentDescriptor | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as GrihaEnvironmentDescriptor;
    return typeof raw.environmentId === "string" ? raw : null;
  } catch {
    return null;
  }
}
