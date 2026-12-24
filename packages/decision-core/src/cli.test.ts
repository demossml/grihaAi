import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan, type ToolManifestEntry } from "./index.js";

const dynamicTools: Array<ToolManifestEntry & { keywords?: string[] }> = [
  {
    channels: ["telegram", "pwa"],
    name: "cli_ytdlp_info",
    domain: "cli",
    toolset: "cli",
    risk: "low",
    scopes: ["host:exec"],
    requiresApproval: false,
    ownerScope: "personal",
    aliases: ["info", "ytdlp:info"],
    keywords: ["ytdlp", "yt-dlp", "видео", "youtube"],
  },
  {
    channels: ["telegram", "pwa"],
    name: "cli_ytdlp_download",
    domain: "cli",
    toolset: "cli",
    risk: "high",
    scopes: ["host:exec"],
    requiresApproval: true,
    ownerScope: "personal",
    aliases: ["download", "ytdlp:download"],
    keywords: ["ytdlp", "yt-dlp", "скачать видео", "video"],
  },
];

function plan(text: string, extra: { role?: "owner"; channel?: "pwa" | "telegram" } = {}) {
  return buildDecisionPlan({
    tenantId: "t1",
    userId: "u1",
    chatId: "c1",
    channel: extra.channel ?? "pwa",
    sessionId: "s1",
    mode: "auto",
    text,
    role: extra.role ?? "owner",
    availableTools: [
      "cli_install_prepare",
      "cli_install_apply",
      "cli_tools_list",
      "cli_tool_describe",
      "cli_tool_inspect",
      "cli_tool_register",
      "cli_tool_config",
      "cli_tool_call",
      "cli_ytdlp_info",
      "cli_ytdlp_download",
    ],
    dynamicTools,
    now: "2026-12-24T10:00:00.000Z",
  });
}

describe("DecisionCore CLI tools", () => {
  it("routes a GitHub install request to CLI prepare/apply tools", () => {
    const result = plan("Установи https://github.com/acme/fixture");
    assert.equal(result.intent.domain, "cli");
    assert.ok(result.allowedTools.includes("cli_install_prepare"));
    assert.ok(result.allowedTools.includes("cli_install_apply"));
    assert.equal(result.mode, "agent");
  });

  it("selects dynamic CLI actions when the user mentions the app", () => {
    const result = plan("Скачай видео через ytdlp");
    assert.equal(result.intent.domain, "cli");
    assert.ok(result.allowedTools.includes("cli_ytdlp_download"));
    assert.ok(result.allowedTools.includes("cli_ytdlp_info"));
  });

  it("keeps generic cli_tool_call for a CLI request without app-specific keywords", () => {
    const result = plan("Покажи установленные cli");
    assert.equal(result.intent.domain, "cli");
    assert.ok(result.allowedTools.includes("cli_tools_list"));
    assert.ok(result.allowedTools.includes("cli_tool_call"));
  });

  it("does not leak dynamic CLI tools for employees", () => {
    const result = buildDecisionPlan({
      tenantId: "t1",
      userId: "e1",
      chatId: "c1",
      channel: "pwa",
      sessionId: "s1",
      mode: "auto",
      text: "Скачай видео через ytdlp",
      role: "employee",
      availableTools: ["cli_ytdlp_download"],
      dynamicTools,
      now: "2026-12-24T10:00:00.000Z",
    });
    assert.equal(result.intent.domain, "chat");
    assert.deepEqual(result.allowedTools, []);
  });
});
