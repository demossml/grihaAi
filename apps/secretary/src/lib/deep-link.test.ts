import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { followDeepRoomLink, type DeepRoomLinkDeps } from "./deep-link.js";

function deps(overrides: Partial<DeepRoomLinkDeps>): { deps: DeepRoomLinkDeps; calls: string[] } {
  const calls: string[] = [];
  const base: DeepRoomLinkDeps = {
    spaceId: "space-1",
    roomId: "room-1",
    threadId: null,
    selectSpace: async (id) => {
      calls.push(`space:${id}`);
    },
    openRoom: async (id) => {
      calls.push(`room:${id}`);
    },
    loadRoomThread: async (id) => {
      calls.push(`thread:${id}`);
    },
    describeError: (error) => (error instanceof Error ? error.message : "unknown"),
    ...overrides,
  };
  return { deps: base, calls };
}

describe("deep link ?space=&room= (PWA-01)", () => {
  it("keeps the session and reports an error when the deep-linked room is unavailable", async () => {
    const { deps: input, calls } = deps({
      threadId: "t-1",
      openRoom: async (id) => {
        calls.push(`room:${id}`);
        throw new Error("Комната недоступна");
      },
    });
    const result = await followDeepRoomLink(input);
    assert.deepEqual(result, { ok: false, message: "Комната недоступна" });
    assert.deepEqual(calls, ["space:space-1", "room:room-1"]);
    assert.equal(calls.some((call) => call.startsWith("thread:")), false);
  });

  it("reports the error when the space is not available", async () => {
    const { deps: input, calls } = deps({
      selectSpace: async (id) => {
        calls.push(`space:${id}`);
        throw new Error("Пространство недоступно");
      },
    });
    const result = await followDeepRoomLink(input);
    assert.deepEqual(result, { ok: false, message: "Пространство недоступно" });
    assert.deepEqual(calls, ["space:space-1"]);
  });

  it("opens room and thread when the link is valid", async () => {
    const { deps: input, calls } = deps({ threadId: "t-1" });
    const result = await followDeepRoomLink(input);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(calls, ["space:space-1", "room:room-1", "thread:t-1"]);
  });
});
