import { BASE_AGENT_TOOLS, resolveToolPacks } from "@griha/decision-core";
import type { Domain } from "@griha/decision-core";
import type { ActorContext, Channel } from "../contracts/actor.js";

export interface ResolvedToolPacks {
  readonly packs: readonly string[];
  readonly tools: readonly string[];
  readonly deferredPacks: readonly string[];
}

export const DEFAULT_PACK_TOOL_CAP = 24;
export const FAST_MODEL_TOOL_CAP = 8;

export class ToolPackResolver {
  constructor(
    private readonly options: {
      readonly defaultCap?: number;
      readonly fastCap?: number;
      readonly maxPacks?: number;
    } = {},
  ) {}

  resolve(input: {
    readonly actor: ActorContext;
    readonly domain: Domain;
    readonly action: string;
    readonly lane: "fast" | "standard" | "deep" | "automation";
    readonly availableTools?: readonly string[];
    readonly requestedDeferred?: readonly string[];
    readonly enabledDeferred?: readonly string[];
  }): ResolvedToolPacks {
    const toolSet = input.availableTools ? new Set(input.availableTools) : null;
    const channel = input.actor.channel;
    const base = this.baseToolsForChannel(channel).filter((name) => !toolSet || toolSet.has(name));
    const matching = resolveToolPacks(input.domain, input.action);
    const maxPacks = Math.max(1, this.options.maxPacks ?? 3);
    const selected = matching.slice(0, maxPacks);
    const selectedTools: string[] = [];
    for (const pack of selected) {
      for (const tool of pack.tools) {
        if (toolSet && !toolSet.has(tool)) continue;
        if (!selectedTools.includes(tool)) selectedTools.push(tool);
      }
    }
    const enabled = new Set(input.enabledDeferred ?? []);
    const deferred = matching.slice(maxPacks).map((pack) => pack.id);
    for (const packId of [...(input.requestedDeferred ?? []), ...(input.enabledDeferred ?? [])]) {
      if (selected.some((pack) => pack.id === packId)) continue;
      const pack = matching.find((item) => item.id === packId);
      if (!pack || !enabled.has(packId)) continue;
      for (const tool of pack.tools) {
        if (toolSet && !toolSet.has(tool)) continue;
        if (!selectedTools.includes(tool)) selectedTools.push(tool);
      }
    }
    const merged = [...new Set([...base, ...selectedTools])];
    const cap = input.lane === "fast" ? (this.options.fastCap ?? FAST_MODEL_TOOL_CAP) : (this.options.defaultCap ?? DEFAULT_PACK_TOOL_CAP);
    const tools = merged.slice(0, cap);
    return { packs: selected.map((pack) => pack.id), tools, deferredPacks: deferred };
  }

  private baseToolsForChannel(channel: Channel): readonly string[] {
    switch (channel) {
      case "pwa":
      case "mini_app":
      case "api":
        return BASE_AGENT_TOOLS.pwa;
      case "telegram":
        return BASE_AGENT_TOOLS.telegram;
      case "cli":
        return BASE_AGENT_TOOLS.cli;
      case "cron":
      case "system":
        return BASE_AGENT_TOOLS.cron;
    }
  }
}

export function packHash(names: readonly string[]): string {
  return [...names].sort().join(",");
}
