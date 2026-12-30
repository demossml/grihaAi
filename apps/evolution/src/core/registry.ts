/**
 * Plugin registry — loads plugins from config/plugins.yaml, isolates failures,
 * enforces API version + permissions. Core never imports a plugin directly.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";
import { logger } from "../app/logger.js";
import type { Event } from "../collector/eventModels.js";
import { CORE_API_VERSION, type CoreContext, type CorePorts, type Permission, type Plugin } from "./api.js";

export interface PluginConfigEntry {
  name: string;
  enabled?: boolean;
  module?: string;
  permissions?: Permission[];
  options?: Record<string, unknown>;
}

export interface PluginRuntimeInfo {
  name: string;
  version: string;
  enabled: boolean;
  permissions: Permission[];
  events: number;
  errors: number;
}

type AuditFn = (action: string, details?: Record<string, unknown>) => void;
type EmitFn = (event: Record<string, unknown>) => void;

interface Loaded {
  plugin: Plugin;
  permissions: Set<Permission>;
  events: number;
  errors: number;
}

export class PluginRegistry {
  private entries: PluginConfigEntry[] = [];
  private loaded: Loaded[] = [];
  private ctx: CoreContext | null = null;

  constructor(
    private readonly opts: {
      root?: string;
      emit?: EmitFn;
      audit?: AuditFn;
      /** W5: optional core ports surfaced to plugins through CoreContext. */
      ports?: CorePorts;
    } = {},
  ) {}

  /** Parse config/plugins.yaml (returns entries; unknown keys are ignored). */
  loadConfig(path: string): PluginConfigEntry[] {
    if (!existsSync(path)) {
      this.entries = [];
      return this.entries;
    }
    const raw = (parseYaml(readFileSync(path, "utf8")) as { plugins?: unknown }) ?? {};
    const list = Array.isArray(raw.plugins) ? raw.plugins : [];
    this.entries = list
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
      .filter((p) => typeof p.name === "string" && p.name.length > 0)
      .map((p) => ({
        name: String(p.name),
        enabled: p.enabled !== false,
        module: typeof p.module === "string" ? p.module : undefined,
        permissions: Array.isArray(p.permissions)
          ? (p.permissions.map(String) as Permission[])
          : [],
        options: (p.options as Record<string, unknown>) ?? {},
      }));
    this.entries = this.entries.filter((e) => e.enabled);
    return this.entries;
  }

  /** Load plugin modules declared in the config. Bad plugins are skipped, not fatal. */
  async loadFromConfig(path: string): Promise<void> {
    const entries = this.loadConfig(path);
    const root = this.opts.root ?? process.cwd();
    for (const entry of entries) {
      if (!entry.module) continue;
      const abs = isAbsolute(entry.module) ? entry.module : resolve(root, entry.module);
      try {
        const mod = (await import(pathToFileURL(abs).href)) as {
          default?: Plugin | (() => Plugin);
          plugin?: Plugin | (() => Plugin);
        };
        const candidate = mod.default ?? mod.plugin;
        const plugin = typeof candidate === "function" ? candidate() : candidate;
        if (!plugin || typeof plugin.name !== "string") {
          throw new Error("module does not export a Plugin");
        }
        this.register(plugin, entry.permissions ?? []);
      } catch (err) {
        logger.error({ msg: "plugin.load_failed", plugin: entry.name, error: String(err) });
      }
    }
  }

  register(plugin: Plugin, permissions: Permission[] = plugin.permissions ?? []): void {
    const need = plugin.requiresApi ?? 1;
    if (need > CORE_API_VERSION) {
      logger.warn({
        msg: "plugin.incompatible_api",
        plugin: plugin.name,
        requires: need,
        core: CORE_API_VERSION,
      });
      return;
    }
    this.loaded.push({
      plugin,
      permissions: new Set(permissions),
      events: 0,
      errors: 0,
    });
    logger.info({ msg: "plugin.registered", plugin: plugin.name, version: plugin.version });
  }

  /** Build the CoreContext once; per-plugin permission view is created on demand. */
  buildContext(): CoreContext {
    if (!this.ctx) {
      const registry = this;
      this.ctx = {
        apiVersion: CORE_API_VERSION,
        emit: (event) => registry.opts.emit?.(event),
        audit: (action, details) => registry.opts.audit?.(action, details),
        hasPermission: () => false, // replaced by per-plugin view
        ...(registry.opts.ports ?? {}),
      };
    }
    return this.ctx;
  }

  private contextFor(entry: Loaded): CoreContext {
    const base = this.buildContext();
    return {
      ...base,
      hasPermission: (p) => entry.permissions.has(p),
      // W5: PR port requires an explicit pr:write permission
      ...(entry.permissions.has("pr:write") ? {} : { pr: undefined }),
    };
  }

  /** Fan out an event to all plugins; a failing plugin never breaks the core. */
  async dispatch(event: Event): Promise<void> {
    for (const entry of this.loaded) {
      if (!entry.plugin.onEvent) continue;
      entry.events += 1;
      try {
        await entry.plugin.onEvent(this.contextFor(entry), event);
      } catch (err) {
        entry.errors += 1;
        logger.error({
          msg: "plugin.on_event_failed",
          plugin: entry.plugin.name,
          error: String(err),
          event_id: event.event_id,
        });
      }
    }
  }

  /** Periodic tick for plugins that poll (digest, sweeps, etc.). */
  async tick(): Promise<void> {
    for (const entry of this.loaded) {
      if (!entry.plugin.onTick) continue;
      try {
        await entry.plugin.onTick(this.contextFor(entry));
      } catch (err) {
        entry.errors += 1;
        logger.error({ msg: "plugin.on_tick_failed", plugin: entry.plugin.name, error: String(err) });
      }
    }
  }

  stats(): PluginRuntimeInfo[] {
    return this.loaded.map((l) => ({
      name: l.plugin.name,
      version: l.plugin.version,
      enabled: true,
      permissions: [...l.permissions],
      events: l.events,
      errors: l.errors,
    }));
  }

  names(): string[] {
    return this.loaded.map((l) => l.plugin.name);
  }
}
