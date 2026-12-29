import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleMcpRequest, type McpClientLike } from "./server.js";
import type { HttpRequestInput, HttpRequestResult } from "@griha/http-client";

const fakeClient: McpClientLike = {
  async request(input: HttpRequestInput): Promise<HttpRequestResult> {
    return {
      ok: true,
      url: input.url,
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
      bodyEncoding: "text",
      truncated: false,
      bytes: 11,
      durationMs: 5,
      redirects: [],
    };
  },
};

describe("griha-mcp-http handler", () => {
  it("answers initialize and lists http_request", async () => {
    const init = (await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, fakeClient)) as {
      result: { serverInfo: { name: string } };
    };
    assert.equal(init.result.serverInfo.name, "griha-http");

    const list = (await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, fakeClient)) as {
      result: { tools: Array<{ name: string }> };
    };
    assert.equal(list.result.tools[0]?.name, "http_request");
  });

  it("calls http_request and maps validation errors", async () => {
    const ok = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "http_request", arguments: { url: "https://example.com" } } },
      fakeClient,
    )) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(ok.result.isError, false);
    assert.match(ok.result.content[0]!.text, /HTTP 200 OK/);

    const bad = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "http_request", arguments: {} } },
      fakeClient,
    )) as { result: { isError: boolean } };
    assert.equal(bad.result.isError, true);
  });

  it("rejects env: secret references on the MCP boundary", async () => {
    const rejected = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "http_request", arguments: { url: "https://example.com", auth: { type: "bearer", secretRef: "env:GRIHA_MASTER_KEY" } } },
      },
      fakeClient,
    )) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(rejected.result.isError, true);
    assert.match(rejected.result.content[0]!.text, /secret_not_allowed/);
  });

  it("ignores notifications and rejects unknown methods", async () => {
    assert.equal(await handleMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, fakeClient), undefined);
    const unknown = (await handleMcpRequest({ jsonrpc: "2.0", id: 5, method: "nope" }, fakeClient)) as { error: { code: number } };
    assert.equal(unknown.error.code, -32601);
  });
});
