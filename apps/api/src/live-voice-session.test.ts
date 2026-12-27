import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { MockTtsProvider } from "@griha/tts";
import { LiveVoiceSession } from "./app/voice/live/live-session.js";
import { MockStreamingSttProvider } from "./app/voice/live/streaming-stt.js";
import { LIVE_FRAME_BYTES, LIVE_FRAME_SAMPLES, LIVE_SAMPLE_RATE, type LiveServerMessage } from "./app/voice/live/protocol.js";

function makeFrame(amplitude: number): Buffer {
  const frame = Buffer.alloc(LIVE_FRAME_BYTES);
  for (let i = 0; i < LIVE_FRAME_SAMPLES; i++) frame.writeInt16LE(amplitude, i * 2);
  return frame;
}

describe("live voice session tool/approval/artifact bridge", () => {
  let home = "";
  let store: SecretaryStore;

  before(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-live-session-"));
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("emits structured tool and approval events and consumes a live approval decision", async () => {
    const user = store.ensureOwner("777000915", "Owner");
    const messages: LiveServerMessage[] = [];
    const waiters: Array<{ predicate: (message: LiveServerMessage) => boolean; resolve: (message: LiveServerMessage) => void }> = [];
    const waitFor = (predicate: (message: LiveServerMessage) => boolean, timeoutMs = 5000): Promise<LiveServerMessage> => {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      const { promise, resolve, reject } = Promise.withResolvers<LiveServerMessage>();
      const waiter = { predicate, resolve: (message: LiveServerMessage): void => { clearTimeout(timer); resolve(message); } };
      const timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error("live_session_message_timeout"));
      }, timeoutMs);
      waiters.push(waiter);
      return promise;
    };
    const session = new LiveVoiceSession({
      sessionId: "lv_bridge_test",
      store,
      user,
      stt: new MockStreamingSttProvider("Привет Гриша"),
      tts: new MockTtsProvider(),
      transport: "ws",
      send: (message) => {
        messages.push(message);
        for (const waiter of [...waiters]) {
          if (!waiter.predicate(message)) continue;
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      },
    });
    const ready = waitFor((message) => message.type === "session.ready");
    await session.startSession({
      type: "session.start",
      protocolVersion: 3,
      dialogueMode: "chat",
      audio: { format: "pcm_s16le", sampleRate: LIVE_SAMPLE_RATE, channels: 1, frameMs: 20 },
    });
    const readyMessage = await ready;
    assert.equal(readyMessage.type, "session.ready");

    const createdPromise = waitFor((message) => message.type === "turn.created");
    let seq = 0;
    for (let i = 0; i < 5; i++) {
      seq++;
      await session.handleMessage({ type: "audio.chunk", seq, pcm: makeFrame(0).toString("base64"), sampleRate: LIVE_SAMPLE_RATE });
    }
    for (let i = 0; i < 12; i++) {
      seq++;
      await session.handleMessage({ type: "audio.chunk", seq, pcm: makeFrame(9000).toString("base64"), sampleRate: LIVE_SAMPLE_RATE });
    }
    for (let i = 0; i < 45; i++) {
      seq++;
      await session.handleMessage({ type: "audio.chunk", seq, pcm: makeFrame(0).toString("base64"), sampleRate: LIVE_SAMPLE_RATE });
    }
    const created = await createdPromise;
    assert.equal(created.type, "turn.created");
    const turnId = created.turnId;
    assert.equal(typeof turnId, "string");

    const approval = store.createApproval({
      tenantId: user.tenantId,
      userId: user.id,
      conversationId: created.conversationId,
      turnId,
      toolCallId: "tc1",
      toolName: "finance_pay",
      actionHash: "hash-1",
      argsRedacted: { amount: 100 },
      risk: "high",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const startedPromise = waitFor((message) => message.type === "tool.started");
    const approvalPromise = waitFor((message) => message.type === "approval.required");
    store.appendEvent(turnId, "tool.started", { id: "tc1", name: "finance_pay", argsSummary: { amount: 100 } });
    store.appendEvent(turnId, "approval.required", { approvalId: approval.id, toolCallId: "tc1", toolName: "finance_pay", risk: "high" });
    const started = await startedPromise;
    assert.equal(started.type, "tool.started");
    if (started.type === "tool.started") assert.equal(started.toolCallId, "tc1");
    const approvalMessage = await approvalPromise;
    assert.equal(approvalMessage.type, "approval.required");
    if (approvalMessage.type === "approval.required") {
      assert.equal(approvalMessage.approvalId, approval.id);
      assert.equal(approvalMessage.action, "finance_pay");
    }

    const updatedPromise = waitFor((message) => message.type === "approval.updated");
    await session.handleMessage({ type: "approval.decision", approvalId: approval.id, decision: "approve" });
    const updated = await updatedPromise;
    assert.equal(updated.type, "approval.updated");
    if (updated.type === "approval.updated") assert.equal(updated.status, "approved");
    assert.equal(store.getApproval(approval.id)?.status, "approved");

    const errorPromise = waitFor((message) => message.type === "error" && message.code === "approval_not_pending");
    await session.handleMessage({ type: "approval.decision", approvalId: approval.id, decision: "approve" });
    await errorPromise;

    const completedPromise = waitFor((message) => message.type === "tool.completed");
    const artifactPromise = waitFor((message) => message.type === "artifact.created");
    store.appendEvent(turnId, "approval.resolved", { approvalId: approval.id, status: "approved", decision: "approve" });
    store.appendEvent(turnId, "tool.finished", { id: "tc1", name: "finance_pay", ok: true, artifactId: "art_1", summary: "paid" });
    const completed = await completedPromise;
    assert.equal(completed.type, "tool.completed");
    if (completed.type === "tool.completed") assert.equal(completed.artifactId, "art_1");
    const artifact = await artifactPromise;
    assert.equal(artifact.type, "artifact.created");
    if (artifact.type === "artifact.created") assert.equal(artifact.artifactId, "art_1");

    store.appendEvent(turnId, "done", { status: "completed" });
    const donePromise = waitFor((message) => message.type === "turn.completed");
    await donePromise;
    await session.close("test_done");
  });
});
