import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  { name: "griha_knowledge_list", description: "List saved knowledge documents.", inputSchema: { type: "object", properties: {} } },
  {
    name: "griha_knowledge_search",
    description: "Search saved knowledge documents (tags/name/content).",
    inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "griha_knowledge_read",
    description: "Read a knowledge document by id.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "griha_host_operations",
    description: "List recent owner host operations (owner only).",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "griha_tasks_list",
    description: "List user tasks, optional status filter.",
    inputSchema: { type: "object", properties: { status: { type: "string" } } },
  },
  {
    name: "griha_memory_search",
    description: "Search user memory lexically.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, kind: { type: "string" } } },
  },
  {
    name: "griha_workflow_list",
    description: "List recent workflow runs.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
];

export function createAppMcpRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    return c.json({ ok: true, protocolVersion: "mcp-jsonrpc-2.0", endpoint: "/api/app/app-mcp", tools: TOOLS });
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const body = (await c.req.json().catch(() => null)) as JsonRpcRequest | null;
      if (!body || typeof body.method !== "string") throw new AppError(400, "invalid_jsonrpc");
      if (body.method === "initialize") {
        return c.json({ jsonrpc: "2.0", id: body.id ?? null, result: { protocolVersion: "mcp-jsonrpc-2.0", serverInfo: { name: "griha-app", version: "1.0.0" }, capabilities: { tools: {} } } });
      }
      if (body.method === "tools/list") {
        return c.json({ jsonrpc: "2.0", id: body.id ?? null, result: { tools: TOOLS } });
      }
      if (body.method !== "tools/call") throw new AppError(400, "method_not_found");
      const params = body.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Record<string, unknown>) : {};
      let result: unknown;
      if (name === "griha_knowledge_list") {
        result = { documents: store.listKnowledge(user.tenantId, user.id) };
      } else if (name === "griha_knowledge_search") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) throw new AppError(400, "query_required");
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(50, Math.max(1, Math.floor(args.limit))) : 10;
        result = { documents: store.searchKnowledge(user.tenantId, user.id, query, limit) };
      } else if (name === "griha_knowledge_read") {
        const id = typeof args.id === "string" ? args.id : "";
        const document = store.getKnowledge(id, user.tenantId, user.id);
        if (!document) throw new AppError(404, "knowledge_not_found");
        result = { document };
      } else if (name === "griha_host_operations") {
        if (user.role !== "owner") throw new AppError(403, "owner_only");
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(200, Math.max(1, Math.floor(args.limit))) : 50;
        result = { operations: store.listHostOperations(user.tenantId, user.id, limit) };
      } else if (name === "griha_tasks_list") {
        result = { tasks: store.listTasks(user.tenantId, user.id, typeof args.status === "string" ? args.status : undefined) };
      } else if (name === "griha_memory_search") {
        result = {
          items: store.listMemory(
            user.tenantId,
            user.id,
            typeof args.query === "string" ? args.query : undefined,
            args.kind === "preference" || args.kind === "fact" || args.kind === "decision" || args.kind === "task_context" || args.kind === "contact" || args.kind === "summary" || args.kind === "lesson" ? args.kind : undefined,
          ),
        };
      } else if (name === "griha_workflow_list") {
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(100, Math.max(1, Math.floor(args.limit))) : 20;
        result = { workflows: store.listWorkflowRuns(user.tenantId, user.id, limit) };
      } else {
        throw new AppError(400, "unknown_tool");
      }
      return c.json({ jsonrpc: "2.0", id: body.id ?? null, result: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
