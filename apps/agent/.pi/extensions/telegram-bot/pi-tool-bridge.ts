import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { ToolRegistry, type ToolMeta } from "@griha/core";
import { toolManifestFor } from "@griha/decision-core";

interface RegisteredPiTool {
  name: string;
  description: string;
  parameters?: unknown;
  execute?: (...args: unknown[]) => unknown;
}

export interface PiToolBridge {
  registry: ToolRegistry;
  extensions: ExtensionFactory[];
}

const WRITE_SCOPES: Record<string, true> = {
  "web:http": true,
  "tools:write": true,
  "tools:exec": true,
};

function metaForPiTool(name: string): ToolMeta {
  const manifest = toolManifestFor(name);
  if (!manifest) return { risk: "low", write: false };
  const write =
    manifest.scopes.some((scope) => scope.endsWith(":write") || Boolean(WRITE_SCOPES[scope])) ||
    manifest.risk !== "low";
  return { risk: manifest.risk, write };
}

function wrapExtension(factory: ExtensionFactory, registry: ToolRegistry): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const originalRegisterTool = pi.registerTool.bind(pi);
    const wrapped = new Proxy(pi, {
      get(target, prop, receiver) {
        if (prop === "registerTool") {
          return (tool: RegisteredPiTool) => {
            const parameters =
              tool.parameters && typeof tool.parameters === "object"
                ? (tool.parameters as Record<string, unknown>)
                : {};
            registry.registerDefinition(
              {
                type: "function",
                function: {
                  name: tool.name,
                  description: tool.description ?? "",
                  parameters,
                },
              },
              metaForPiTool(tool.name),
            );
            if (typeof tool.execute === "function") {
              const originalExecute = tool.execute;
              registry.registerHandler(tool.name, (...args) => originalExecute.apply(tool, args));
              return originalRegisterTool({
                ...tool,
                execute: (...args: unknown[]) => registry.invoke(tool.name, args),
              } as Parameters<ExtensionAPI["registerTool"]>[0]);
            }
            return originalRegisterTool(tool as Parameters<ExtensionAPI["registerTool"]>[0]);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return factory(wrapped);
  };
}

/**
 * Collects every tool registered by pi extensions into the shared ToolRegistry
 * without changing extension behavior. Adapters can consult the registry for
 * parity diagnostics and for gradual migration to the unified core executor.
 */
export function createPiToolBridge(extensions: ExtensionFactory[]): PiToolBridge {
  const registry = new ToolRegistry();
  return {
    registry,
    extensions: extensions.map((extension) => wrapExtension(extension, registry)),
  };
}

const sessionRegistries = new Map<string, ToolRegistry>();

export function registerPiToolRegistry(sessionId: string, registry: ToolRegistry): void {
  sessionRegistries.set(sessionId, registry);
}

export function getPiToolRegistry(sessionId: string): ToolRegistry | undefined {
  return sessionRegistries.get(sessionId);
}

export function clearPiToolRegistry(sessionId: string): void {
  sessionRegistries.delete(sessionId);
}
