import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { roomEventsUrl } from "./room-stream.js";

describe("room events URL (RM-01)", () => {
  it("passes the last seen event seq as afterSeq", () => {
    assert.equal(roomEventsUrl("/api/app", "room-1", 42), "/api/app/rooms/room-1/events?afterSeq=42");
  });

  it("omits afterSeq when the cursor is unknown", () => {
    assert.equal(roomEventsUrl("/api/app", "room-1", null), "/api/app/rooms/room-1/events");
    assert.equal(roomEventsUrl("/api/app", "room-1", 0), "/api/app/rooms/room-1/events");
    assert.equal(roomEventsUrl("/pult/api/app", "room 1/x", 7), "/pult/api/app/rooms/room%201%2Fx/events?afterSeq=7");
  });
});
