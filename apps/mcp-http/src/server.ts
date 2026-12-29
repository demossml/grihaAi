#!/usr/bin/env node
import readline from "node:readline";
import {
  HttpToolError,
  createHttpToolClientFromEnv,
  type HttpRequestInput,
  type HttpRequestResult,
} from "@griha/http-client";

export interface McpClientLike {
  request(input: HttpRequestInput): Promise<HttpRequestResult>;
}

const HTTP_INPUT_SCHEMA = {
  type: "object",
  properties: {
    url: { type: "string", description: "Absolute http/https URL" },
    method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
    headers: { type: "object", additionalProperties: { type: "string" } },
    query: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } },
    json: {},
    body: { type: "string" },
    bodyEncoding: { type: "string", enum: ["text", "base64"] },
    auth: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["bearer", "header"] },
        secretRef: { type: "string", description: "secret:NAME or file:/absolute/path (`env:` refs are rejected over MCP)" },
        header: { type: "string" },
      },
      required: ["type", "secretRef"],
    },
    timeoutMs: { type: "number" },
    maxBytes: { type: "number" },
    followRedirects: { type: "boolean" },
    responseFormat: { type: "string", enum: ["auto", "text", "json", "base64"] },
  },
  required: ["url"],
};

const MCP_TOOL_DESCRIPTION =
  "External HTTP request (GET/POST/PUT/PATCH/DELETE/HEAD) with SSRF policy, timeout, byte limit, redirect policy and secretRef auth. Use https for public APIs; private hosts require allowlist.";

function formatHttpResult(result: HttpRequestResult): string {
  const body = result.body.length > 20_000 ? `${result.body.slice(0, 20_000)}\n...[truncated]` : result.body;
  return [
    `HTTP ${result.status} ${result.statusText}`,
    `URL: ${result.url}`,
    `Duration: ${result.durationMs}ms · ${result.bytes} bytes${result.bodyEncoding === "base64" ? " · base64" : ""}`,
    ...(result.redirects.length ? [`Redirects: ${result.redirects.join(" -> ")}`] : []),
    "",
    body,
  ].join("\n");
}

function jsonRpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** Pure JSON-RPC handler for tests and the stdio server. */
export async function handleMcpRequest(request: unknown, client: McpClientLike): Promise<unknown | undefined> {
  if (!request || typeof request !== "object") return jsonRpcError(null, -32600, "Invalid Request");
  const obj = request as Record<string, unknown>;
  const id = obj.id;
  const method = typeof obj.method === "string" ? obj.method : "";
  if (method === "notifications/initialized" || method === "notifications/cancelled") return undefined;

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: id ?? null,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "griha-http", version: "0.1.0" },
      },
    };
  }
  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: id ?? null,
      result: {
        tools: [
          {
            name: "http_request",
            description: MCP_TOOL_DESCRIPTION,
            inputSchema: HTTP_INPUT_SCHEMA,
          },
        ],
      },
    };
  }
  if (method === "tools/call") {
    const params = obj.params && typeof obj.params === "object" ? (obj.params as Record<string, unknown>) : {};
    if (params.name !== "http_request") {
      return jsonRpcError(id, -32602, `Unknown tool: ${String(params.name)}`);
    }
    const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
    if (typeof args.url !== "string" || !args.url.trim()) {
      return { jsonrpc: "2.0", id: id ?? null, result: { content: [{ type: "text", text: "url is required" }], isError: true } };
    }
    // CON-03: the MCP boundary never resolves process env credentials.
    const mcpAuth = args.auth && typeof args.auth === "object" ? (args.auth as Record<string, unknown>) : undefined;
    if (typeof mcpAuth?.secretRef === "string" && /^env:/i.test(mcpAuth.secretRef.trim())) {
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          content: [{ type: "text", text: "HTTP error [secret_not_allowed]: env: secret references are not allowed over MCP; use secret:NAME or file:/absolute/path" }],
          isError: true,
        },
      };
    }
    try {
      const result = await client.request(args as unknown as HttpRequestInput);
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: { content: [{ type: "text", text: formatHttpResult(result) }], isError: false },
      };
    } catch (error) {
      const text = error instanceof HttpToolError ? `HTTP error [${error.code}]: ${error.message}` : error instanceof Error ? error.message : String(error);
      return { jsonrpc: "2.0", id: id ?? null, result: { content: [{ type: "text", text }], isError: true } };
    }
  }
  if (method === "ping" || method === "shutdown") {
    return { jsonrpc: "2.0", id: id ?? null, result: {} };
  }
  if (method === "prompts/list") return { jsonrpc: "2.0", id: id ?? null, result: { prompts: [] } };
  if (method === "resources/list") return { jsonrpc: "2.0", id: id ?? null, result: { resources: [] } };
  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}

async function main(): Promise<void> {
  const client = createHttpToolClientFromEnv();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    void (async () => {
      try {
        const parsed: unknown = JSON.parse(line);
        const response = await handleMcpRequest(parsed, client);
        if (response !== undefined) process.stdout.write(`${JSON.stringify(response)}\n`);
      } catch (error) {
        process.stdout.write(`${JSON.stringify(jsonRpcError(null, -32700, error instanceof Error ? error.message : "Parse error"))}\n`);
      }
    })();
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  void main();
}
