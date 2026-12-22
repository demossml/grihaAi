export type ToolRisk = "low" | "medium" | "high";

export interface ToolMeta {
  risk: ToolRisk;
  write: boolean;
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
}

/**
 * Shared registry for tools exposed to model runtimes. Definitions and risk
 * metadata live together so PWA and Telegram share one catalogue.
 */
export class ToolRegistry {
  private readonly specs = new Map<string, ToolSpec>();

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

  get(name: string): ToolSpec | undefined {
    return this.specs.get(name);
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
    return { risk: spec.risk, write: spec.write };
  }
}
