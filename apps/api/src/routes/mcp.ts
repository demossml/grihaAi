import { Hono } from "hono";
import { requireAnyAuth, requireScope } from "../auth.js";
import type { ControlPlaneProvider } from "../types.js";
import type { AuthStore } from "../auth-store.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export const MCP_TOOLS = [
  {
    name: "griha_status",
    description: "Read environment status, pending update and backends.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "griha_turns",
    description: "List recent durable turns.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "griha_proposals",
    description: "List learning skill proposals.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "griha_approve_proposal",
    description: "Approve or reject a learning proposal (requires learning:approve).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        action: { type: "string", enum: ["approve", "reject"] },
      },
      required: ["id", "action"],
    },
  },
];

function rpcError(id: string | number | null | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/**
 * Minimal MCP JSON-RPC endpoint for outside agents. OAuth/pairing tokens map
 * to session scopes; each tool checks its scope in the handler.
 */
export function mcpRoutes(
  provider: ControlPlaneProvider,
  apiKey: string | undefined,
  authStore?: AuthStore,
): Hono {
  const app = new Hono();
  app.use("*", requireAnyAuth(apiKey, authStore));

  app.get("/", requireScope("read", "mcp:call"), async (c) =>
    c.json({
      name: "griha",
      protocol: "mcp-jsonrpc-2.0",
      tools: MCP_TOOLS.map((t) => t.name),
    }),
  );

  app.post("/", requireScope("read", "mcp:call"), async (c) => {
    const req = (await c.req.json().catch(() => ({}))) as JsonRpcRequest;
    const id = req.id ?? null;
    if (req.method === "notifications/initialized") return c.json({ ok: true });
    if (req.method === "initialize") {
      return c.json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "griha", version: "3.0.0" },
        },
      });
    }
    if (req.method === "tools/list") {
      return c.json({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
    }
    if (req.method === "tools/call") {
      const params = req.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const principal = c.get("authPrincipal");
      const canApprove =
        principal?.kind === "admin" ||
        principal?.scopes.includes("full") ||
        principal?.scopes.includes("learning:approve") ||
        principal?.scopes.includes("supervised");
      try {
        let data: unknown;
        if (name === "griha_status") data = await provider.getControlStatus();
        else if (name === "griha_turns") data = await provider.listTurns();
        else if (name === "griha_proposals") data = await provider.listLearningProposals();
        else if (name === "griha_approve_proposal") {
          if (!canApprove) {
            return c.json(rpcError(id, -32003, "Forbidden: learning:approve required"));
          }
          if (args.action !== "approve" && args.action !== "reject") {
            return c.json(rpcError(id, -32602, "Invalid params: action must be approve or reject"));
          }
          const proposalId = typeof args.id === "string" ? args.id : "";
          const action = args.action;
          data = await provider.decideLearningProposal(proposalId, action);
        } else {
          return c.json(rpcError(id, -32601, `Unknown tool: ${name}`));
        }
        return c.json({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data) }],
            isError: false,
          },
        });
      } catch (err) {
        return c.json(rpcError(id, -32000, err instanceof Error ? err.message : String(err)));
      }
    }
    return c.json(rpcError(id, -32601, `Unknown method: ${req.method ?? ""}`));
  });

  return app;
}
