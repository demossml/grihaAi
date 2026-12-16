import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  canMutateThread,
  canTouchEnvironmentSettings,
  clampPeerScopes,
  type PeerCaller,
} from "../../src/runtime/security/peer-links.js";
import { shouldNotify } from "../../src/runtime/notifications/policy.js";
import { TelegramBridge } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";

describe("peer links and notification policy", () => {
  it("peer scopes only narrow and non-full links are fenced to linkOrigin", () => {
    const caller: PeerCaller = {
      linkId: "link-1",
      linkOrigin: "link-1",
      scopes: ["chat:read", "tools:exec"],
      mode: "standard",
      fullAccess: false,
    };
    const scoped = clampPeerScopes(["chat:read", "tools:exec"], ["chat:read"], "standard");
    assert.deepEqual(scoped, ["chat:read"]);
    assert.equal(canMutateThread(caller, "link-1"), true);
    assert.equal(canMutateThread(caller, "other-link"), false);
    assert.equal(canMutateThread({ ...caller, fullAccess: true }, "other-link"), true);
    assert.equal(canTouchEnvironmentSettings(caller), false);
    assert.equal(canTouchEnvironmentSettings({ ...caller, fullAccess: true }), true);
  });

  it("notifications default to needs-input only", () => {
    assert.equal(shouldNotify("approval_required"), true);
    assert.equal(shouldNotify("question"), true);
    assert.equal(shouldNotify("turn_completed"), false);
    assert.equal(shouldNotify("turn_completed", { onlyNeedsInput: false }), true);
    assert.equal(shouldNotify("approval_required", { enabled: false }), false);
    assert.equal(shouldNotify("turn_completed", { kinds: { turn_completed: true } }), true);
  });

  it("TelegramBridge handles /cancel and /usage through injected handlers", async () => {
    const sent: string[] = [];
    let cancelledKey = "";
    const bridge = new TelegramBridge(
      [123],
      async () => ({ text: "unused" }),
      async (_chatId, text) => {
        sent.push(text);
      },
      {
        cancelHandler: async (sessionKey) => {
          cancelledKey = sessionKey;
          return "cancelled";
        },
        usageHandler: async () => "usage-ok",
      },
    );
    await bridge.handleUpdate({
      updateId: 1,
      message: { from: { id: 123 }, chat: { id: 999 }, text: "/cancel" },
    });
    assert.equal(cancelledKey, "tg:123:999");
    await bridge.handleUpdate({
      updateId: 2,
      message: { from: { id: 123 }, chat: { id: 999 }, text: "/usage" },
    });
    assert.deepEqual(sent, ["cancelled", "usage-ok"]);
  });
});
