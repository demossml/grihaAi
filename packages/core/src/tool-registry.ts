export type ToolRisk = "low" | "medium" | "high";

export interface ToolMeta {
  risk: ToolRisk;
  write: boolean;
  /** Explicit approval flag from the tool catalog; independent of risk severity. */
  requiresApproval?: boolean;
}

export interface ToolDefinitionLike {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolSpec extends ToolMeta {
  name: string;
  definition: ToolDefinitionLike;
  /** Optional dynamic metadata (e.g. GET vs POST http_request). */
  resolveMeta?: (args: Record<string, unknown>) => ToolMeta;
  /** Channel exposure and availability hints from the catalog. */
  channels?: string[];
  availability?: string[];
  ownerOnly?: boolean;
  domain?: string;
  toolset?: string;
  requiresApproval?: boolean;
}

export type ToolHandler = (...args: unknown[]) => unknown;

/**
 * Shared registry for tools exposed to model runtimes. Definitions and risk
 * metadata live together so PWA and Telegram share one catalogue.
 */
export class ToolRegistry {
  private readonly specs = new Map<string, ToolSpec>();
  private readonly handlers = new Map<string, ToolHandler>();

  register(spec: ToolSpec): void {
    this.specs.set(spec.name, spec);
  }

  registerDefinition(
    definition: ToolDefinitionLike,
    meta: ToolMeta,
    resolveMeta?: (args: Record<string, unknown>) => ToolMeta,
  ): void {
    this.register({
      name: definition.function.name,
      definition,
      risk: meta.risk,
      write: meta.write,
      ...(resolveMeta ? { resolveMeta } : {}),
    });
  }

  registerCatalogEntry(entry: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    risk: ToolRisk;
    write: boolean;
    channels?: string[];
    availability?: string[];
    ownerOnly?: boolean;
    domain?: string;
    toolset?: string;
    requiresApproval?: boolean;
  }, resolveMeta?: (args: Record<string, unknown>) => ToolMeta): void {
    this.register({
      name: entry.name,
      definition: {
        type: "function",
        function: { name: entry.name, description: entry.description, parameters: entry.parameters },
      },
      risk: entry.risk,
      write: entry.write,
      ...(resolveMeta ? { resolveMeta } : {}),
      ...(entry.channels ? { channels: entry.channels } : {}),
      ...(entry.availability ? { availability: entry.availability } : {}),
      ...(entry.ownerOnly ? { ownerOnly: true } : {}),
      ...(entry.domain ? { domain: entry.domain } : {}),
      ...(entry.toolset ? { toolset: entry.toolset } : {}),
      ...(entry.requiresApproval ? { requiresApproval: true } : {}),
    });
  }

  registerHandler(name: string, handler: ToolHandler): void {
    this.handlers.set(name, handler);
  }

  hasHandler(name: string): boolean {
    return this.handlers.has(name);
  }

  async invoke(name: string, args: unknown[]): Promise<unknown> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`tool handler not registered: ${name}`);
    return await handler(...args);
  }

  get(name: string): ToolSpec | undefined {
    return this.specs.get(name);
  }

  allSpecs(): ToolSpec[] {
    return [...this.specs.values()];
  }

  definitionsWhere(predicate: (spec: ToolSpec) => boolean): ToolDefinitionLike[] {
    return [...this.specs.values()].filter(predicate).map((spec) => spec.definition);
  }

  has(name: string): boolean {
    return this.specs.has(name);
  }

  names(): string[] {
    return [...this.specs.keys()];
  }

  definitionsFor(names?: readonly string[]): ToolDefinitionLike[] {
    if (!names) return [...this.specs.values()].map((spec) => spec.definition);
    const selected = new Set(names);
    return [...this.specs.values()]
      .filter((spec) => selected.has(spec.name))
      .map((spec) => spec.definition);
  }

  metaFor(name: string, args: Record<string, unknown> = {}): ToolMeta | undefined {
    const spec = this.specs.get(name);
    if (!spec) return undefined;
    if (spec.resolveMeta) return spec.resolveMeta(args);
    return {
      risk: spec.risk,
      write: spec.write,
      ...(spec.requiresApproval ? { requiresApproval: true } : {}),
    };
  }
}
