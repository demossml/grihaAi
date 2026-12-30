/**
 * Core API v1 — the only surface plugins are allowed to use.
 *
 * Mirrors the Pi "small core + plugins" principle: the core does not import
 * plugins, and plugins never touch storage/LLM/PR directly — only through ctx.
 */
import type { Event } from "../collector/eventModels.js";

export const CORE_API_VERSION = 1;

export type Permission =
  | "events:read"
  | "reports:write"
  | "llm:use"
  | "pr:write"
  | "fs:sandbox"
  | "state:rw";

export interface CoreContext {
  apiVersion: number;
  /** Publish a follow-up event into the core bus (still validated + redacted by core). */
  emit(event: Record<string, unknown>): void;
  /** Write an audit record (who/what/when). */
  audit(action: string, details?: Record<string, unknown>): void;
  /** Permission check: plugins must ask before using privileged capability. */
  hasPermission(permission: Permission): boolean;
}

export interface Plugin {
  name: string;
  version: string;
  /** Minimum core API version this plugin needs. */
  requiresApi?: number;
  permissions?: Permission[];
  onEvent?(ctx: CoreContext, event: Event): Promise<void> | void;
  onTick?(ctx: CoreContext): Promise<void> | void;
}

/** Optional factory shape for dynamic loading (config/plugins.yaml → module). */
export interface PluginModule {
  default?: Plugin | (() => Plugin);
  plugin?: Plugin | (() => Plugin);
}
