/**
 * Offline model manifest. Capabilities and context limits come from a local
 * versioned file, so startup does not depend on a network catalog.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "./model-manifest.json" with { type: "json" };
import type { GrihaModelManifestEntry } from "@griha/shared-types";

export interface ModelManifest {
  version: number;
  updatedAt: string;
  models: GrihaModelManifestEntry[];
}

export function loadModelManifest(): ModelManifest {
  const raw = manifest as unknown as ModelManifest;
  return {
    version: Number(raw.version) || 1,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    models: Array.isArray(raw.models) ? raw.models : [],
  };
}

/** Load a manifest from an explicit path (used by operators/tests). */
export function loadModelManifestFile(filePath: string): ModelManifest {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ModelManifest>;
  return {
    version: Number(raw.version) || 1,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    models: Array.isArray(raw.models) ? raw.models : [],
  };
}

export function manifestContextWindows(
  modelManifest: ModelManifest = loadModelManifest(),
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of modelManifest.models) {
    if (entry.contextWindow > 0) out[entry.model] = entry.contextWindow;
  }
  return out;
}

/** Default path of the bundled manifest (for diagnostics). */
export function bundledManifestPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "model-manifest.json");
}
