import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseDeepLink } from "./deep-link.js";

describe("PWA deep link parsing (PWA-03)", () => {
  it("parses room push deep links with a target message", () => {
    assert.deepEqual(parseDeepLink("?space=s1&room=r1&message=m1&thread=t1"), {
      space: "s1",
      room: "r1",
      thread: "t1",
      tab: null,
      message: "m1",
      conversation: null,
    });
    assert.deepEqual(parseDeepLink(""), {
      space: null,
      room: null,
      thread: null,
      tab: null,
      message: null,
      conversation: null,
    });
    assert.equal(parseDeepLink("?conversation=c1&notificationId=n1").conversation, "c1");
  });
});
