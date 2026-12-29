import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encodeLiveAudioFrame,
  decodeLiveAudioFrame,
  parseLiveClientMessage,
  LiveProtocolError,
  LIVE_PROTOCOL_VERSION,
  resolveLiveProtocolVersion,
} from "./index.js";

describe("shared live protocol v3", () => {
  it("roundtrips binary audio frames and rejects invalid input", () => {
    const pcm = Buffer.alloc(640, 1);
    const frame = encodeLiveAudioFrame(42, pcm, 1);
    const decoded = decodeLiveAudioFrame(frame);
    assert.equal(decoded.seq, 42);
    assert.equal(decoded.flags, 1);
    assert.equal(decoded.pcm.length, 640);
    assert.throws(() => encodeLiveAudioFrame(1, Buffer.alloc(3)), LiveProtocolError);
  });

  it("resolves the protocol version from GRIHA_LIVE_PROTOCOL_VERSION", () => {
    assert.equal(resolveLiveProtocolVersion({ GRIHA_LIVE_PROTOCOL_VERSION: "2" }), 2);
    assert.equal(resolveLiveProtocolVersion({ GRIHA_LIVE_PROTOCOL_VERSION: "3" }), 3);
    assert.equal(resolveLiveProtocolVersion({}), 3);
    assert.equal(resolveLiveProtocolVersion({ GRIHA_LIVE_PROTOCOL_VERSION: "4" }), 3);
    assert.equal(resolveLiveProtocolVersion({ GRIHA_LIVE_PROTOCOL_VERSION: "abc" }), 3);
  });

  it("parses v3 session/resume/turn/approval/config messages", () => {
    assert.equal(LIVE_PROTOCOL_VERSION, 3);
    const start = parseLiveClientMessage(JSON.stringify({ type: "session.start", protocolVersion: 3, mode: "push_to_talk", conversationId: "c1" }));
    assert.equal(start.type, "session.start");
    if (start.type === "session.start") {
      assert.equal(start.protocolVersion, 3);
      assert.equal(start.mode, "push_to_talk");
    }
    const resume = parseLiveClientMessage(JSON.stringify({ type: "session.resume", sessionId: "lv_1", lastSeq: 7 }));
    assert.deepEqual(resume, { type: "session.resume", sessionId: "lv_1", lastSeq: 7 });
    const ptt = parseLiveClientMessage(JSON.stringify({ type: "push_to_talk.start" }));
    assert.equal(ptt.type, "push_to_talk.start");
    const approval = parseLiveClientMessage(JSON.stringify({ type: "approval.decision", approvalId: "a1", decision: "approve" }));
    assert.deepEqual(approval, { type: "approval.decision", approvalId: "a1", decision: "approve" });
    const config = parseLiveClientMessage(JSON.stringify({ type: "config.update", mode: "addressed", bargeIn: true, addressedSpeech: true }));
    assert.equal(config.type, "config.update");
    assert.throws(() => parseLiveClientMessage(JSON.stringify({ type: "session.resume", sessionId: "x", lastSeq: -1 })), LiveProtocolError);
    assert.throws(() => parseLiveClientMessage(JSON.stringify({ type: "approval.decision", approvalId: "a", decision: "maybe" })), LiveProtocolError);
  });
});
