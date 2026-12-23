import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import tgcli from "../../.pi/extensions/tgcli/index.js";

describe("tgcli Telegram extension", () => {
  it("registers the full chat-configurable Telegram CLI toolset", () => {
    const names: string[] = [];
    const fakePi = {
      registerTool(tool: { name: string }) {
        names.push(tool.name);
      },
    } as unknown as ExtensionAPI;
    tgcli(fakePi);
    assert.deepEqual(names.sort(), [
      "tgcli_auth_code",
      "tgcli_auth_password",
      "tgcli_auth_start",
      "tgcli_chats",
      "tgcli_logout",
      "tgcli_messages",
      "tgcli_search",
      "tgcli_send",
      "tgcli_status",
    ]);
  });
});
