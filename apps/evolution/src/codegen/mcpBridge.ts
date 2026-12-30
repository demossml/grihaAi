/** W8-2: minimal MCP-over-HTTP bridge for the codegen agent loop. */
export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export class McpToolBridge {
  private readonly url: string;

  constructor(
    serverUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.url = serverUrl.replace(/\/$/, "");
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`${this.url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`mcp_http_${res.status}`);
    return (await res.json()) as T;
  }

  async listTools(): Promise<McpToolDef[]> {
    try {
      const data = await this.post<{ tools?: McpToolDef[] }>("/tools/list", {});
      return Array.isArray(data.tools) ? data.tools : [];
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("mcp_http_")) throw err;
      throw new Error("mcp_unreachable");
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    try {
      const data = await this.post<{ result?: unknown }>("/tools/call", { name, arguments: args });
      return { ok: true, result: data.result };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message.startsWith("mcp_http_") ? message : "mcp_unreachable" };
    }
  }
}
