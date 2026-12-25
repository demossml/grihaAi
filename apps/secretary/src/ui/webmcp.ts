export interface WebMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (input: Record<string, unknown>) => Promise<unknown>;
}

export interface WebMcpRegistry {
  registerTool?: (tool: Record<string, unknown>) => void;
  unregisterTool?: (name: string) => void;
}

export function webMcpRegistry(): WebMcpRegistry | null {
  const nav = navigator as Navigator & { modelContext?: WebMcpRegistry };
  return nav.modelContext ?? null;
}

/** Registers only explicitly allowed read/draft tools, never write actions without UI consent. */
export function registerWebMcpTools(tools: WebMcpTool[], consent: boolean): () => void {
  const registry = webMcpRegistry();
  if (!consent || !registry?.registerTool) return () => undefined;
  const registered: string[] = [];
  for (const tool of tools) {
    try {
      registry.registerTool({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        execute: tool.execute,
      });
      registered.push(tool.name);
    } catch {
      // WebMCP is experimental; ignore unsupported tool registration.
    }
  }
  return () => {
    for (const name of registered) {
      try {
        registry.unregisterTool?.(name);
      } catch {
        // ignore
      }
    }
  };
}
