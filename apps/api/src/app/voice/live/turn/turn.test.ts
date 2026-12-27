import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AddressedSpeechGate,
  DynamicEndpointing,
  HeuristicCompletionStrategy,
  InterruptionController,
  SpeculationGate,
  TurnController,
  UserIdleController,
  resolveLiveTurnOptions,
} from "./index.js";

describe("live turn engine", () => {
  it("dynamic endpointing stays bounded and tracks overlap", () => {
    const ep = new DynamicEndpointing({ minDelay: 500, maxDelay: 3000, alpha: 0.9 });
    assert.equal(ep.minDelay, 500);
    ep.onStartOfSpeech(1000);
    assert.equal(ep.overlapping, false);
    ep.onEndOfSpeech(1100);
    ep.onStartOfSpeech(1300, true);
    assert.equal(ep.overlapping, true);
    ep.onEndOfSpeech(1400);
    assert.ok(ep.minDelay >= 500 && ep.minDelay <= 3000);
    ep.onStartOfAgentSpeech(1500);
    ep.onEndOfAgentSpeech(2000);
    assert.equal(ep.overlapping, false);
  });

  it("semantic completion distinguishes complete, short and long pauses", () => {
    const completion = new HeuristicCompletionStrategy();
    assert.equal(completion.classify("Привет, Гриша!").kind, "complete");
    assert.equal(completion.classify("Я хочу потому что").kind, "incomplete_short");
    assert.equal(completion.classify("Открой пожалуйста").kind, "complete");
    assert.equal(completion.classify("Я думаю что...").kind, "incomplete_long");
    assert.equal(completion.classify("Я хочу").kind, "complete");
    assert.equal(completion.classify("Я хочу как бы").kind, "incomplete_short");
    assert.equal(completion.classify("Ну").kind, "incomplete_short");
  });

  it("uses competitor-like live defaults: dynamic 300–3000ms endpointing and adaptive interruptions", () => {
    const opts = resolveLiveTurnOptions({});
    assert.equal(opts.endpointing.mode, "dynamic");
    assert.equal(opts.endpointing.minDelay, 300);
    assert.equal(opts.endpointing.maxDelay, 3000);
    assert.equal(opts.interruption.mode, "adaptive");
    assert.equal(opts.interruption.minWords, 0);
    assert.equal(opts.interruption.falseInterruptionTimeout, 2000);
    const fixed = resolveLiveTurnOptions({
      GRIHA_LIVE_ENDPOINT_MODE: "fixed",
      GRIHA_LIVE_INTERRUPT_MODE: "vad",
      GRIHA_LIVE_ENDPOINT_MIN_MS: "450",
      GRIHA_LIVE_FALSE_INTERRUPTION_MS: "1500",
    });
    assert.equal(fixed.endpointing.mode, "fixed");
    assert.equal(fixed.endpointing.minDelay, 450);
    assert.equal(fixed.interruption.mode, "vad");
    assert.equal(fixed.interruption.falseInterruptionTimeout, 1500);
  });

  it("SpeculationGate holds speculative output and drops it on cancel", () => {
    const gate = new SpeculationGate<string>();
    gate.beginSpeculation(true);
    assert.equal(gate.isSpeculating, true);
    assert.equal(gate.process({ kind: "response_start", payload: "start" }).length, 0);
    assert.equal(gate.state, "holding");
    assert.equal(gate.process({ kind: "content", payload: "hello" }).length, 0);
    assert.equal(gate.bufferedCount, 2);
    const released = gate.confirmTurn();
    assert.deepEqual(released.map((frame) => frame.payload), ["start", "hello"]);
    assert.equal(gate.state, "open");

    gate.beginSpeculation(true);
    gate.process({ kind: "response_start" });
    gate.process({ kind: "content", payload: "discard me" });
    const dropped = gate.cancelSpeculation();
    assert.equal(dropped.length, 0);
    assert.equal(gate.state, "dropping");
    assert.equal(gate.process({ kind: "content", payload: "tail" }).length, 0);
  });

  it("addressed speech accepts direct chat, wake phrase, reply-to and push-to-talk, rejects room chatter", () => {
    const gate = new AddressedSpeechGate();
    assert.equal(gate.evaluate({ text: "привет", isRoom: false, pushToTalk: false, now: 1000 }).addressed, true);
    assert.equal(gate.evaluate({ text: "обсудим это позже", isRoom: true, pushToTalk: false, now: 1000 }).addressed, false);
    assert.equal(gate.evaluate({ text: "Гриша, открой задачи", isRoom: true, pushToTalk: false, now: 1000 }).addressed, true);
    assert.equal(gate.evaluate({ text: "@griha напомни", isRoom: true, pushToTalk: false, now: 1000 }).reason, "wake_phrase");
    assert.equal(gate.evaluate({ text: "давай", isRoom: true, pushToTalk: true, now: 1000 }).reason, "push_to_talk");
    assert.equal(gate.evaluate({ text: "давай", isRoom: true, pushToTalk: false, replyToAssistant: true, now: 1000 }).reason, "reply_to_assistant");
    assert.equal(
      gate.evaluate({ text: "да, давай", isRoom: true, pushToTalk: false, assistantAskedQuestion: true, lastAssistantAt: 1000, now: 2000 }).reason,
      "follow_up_question",
    );
  });

  it("interruption controller separates backchannel, stop phrase and real interruption", () => {
    const c = new InterruptionController({ minDuration: 200, falseInterruptionTimeout: 2000, backchannelBoundary: [1000, 1000], minWords: 2 }, undefined, () => 1500);
    c.onAgentSpeechStart(1000);
    assert.equal(c.onUserSpeechStart(1200, "turn-1").reason, "backchannel_window");
    c.markInterrupted("turn-1", 1200);
    const backchannel = c.classifyFinalTranscript("угу", true);
    assert.equal(backchannel.kind, "backchannel");
    assert.equal(backchannel.shouldSteerTurn, false);
    assert.equal(backchannel.shouldResumeFalseInterruption, true);
    assert.equal(c.classifyFinalTranscript("стоп", true).kind, "stop");
    const interrupt = c.classifyFinalTranscript("открой новую задачу", true);
    assert.equal(interrupt.kind, "interrupt");
    assert.equal(interrupt.shouldSteerTurn, true);
  });

  it("turn controller defers incomplete phrases and commits merged text", () => {
    const controller = new TurnController(resolveLiveTurnOptions({}));
    const first = controller.evaluateFinalTranscript({
      utteranceId: "u1",
      text: "Я хочу потому что",
      activeTurn: false,
      isRoom: false,
    });
    assert.equal(first.action, "defer");
    if (first.action === "defer") assert.equal(first.deadlineMs, 1200);
    const second = controller.evaluateFinalTranscript({
      utteranceId: "u2",
      text: "задачи",
      activeTurn: false,
      isRoom: false,
    });
    assert.equal(second.action, "commit");
    const deferred = controller.evaluateFinalTranscript({ utteranceId: "u_defer", text: "Я хочу как бы", activeTurn: false, isRoom: false });
    assert.equal(deferred.action, "defer");
    if (deferred.action === "defer") assert.equal(deferred.deadlineMs, 1200);
    if (second.action === "commit") {
      assert.equal(second.text, "Я хочу потому что задачи");
      assert.equal(second.utteranceId, "u2");
    }
  });

  it("turn controller ignores room chatter and accepts PTT/wake", () => {
    const controller = new TurnController();
    const ignored = controller.evaluateFinalTranscript({
      utteranceId: "u1",
      text: "обсудим это без Гриши",
      activeTurn: false,
      isRoom: true,
    });
    assert.equal(ignored.action, "ignored");
    const wake = controller.evaluateFinalTranscript({
      utteranceId: "u2",
      text: "Гриша, открой задачи",
      activeTurn: false,
      isRoom: true,
    });
    assert.equal(wake.action, "commit");
    const ptt = controller.evaluateFinalTranscript({
      utteranceId: "u3",
      text: "открой задачи",
      activeTurn: false,
      isRoom: true,
      pushToTalk: true,
    });
    assert.equal(ptt.action, "commit");
    const ignoredWhileActive = controller.evaluateFinalTranscript({
      utteranceId: "u4",
      text: "стоп, обсудим позже",
      activeTurn: true,
      isRoom: true,
    });
    assert.equal(ignoredWhileActive.action, "ignored");
  });

  it("idle controller distinguishes idle from waiting on background work", () => {
    const events: string[] = [];
    const tasks: Array<{ fn: () => void; ms: number }> = [];
    const scheduler = {
      setTimer: (fn: () => void, ms: number) => {
        tasks.push({ fn, ms });
        return tasks.length - 1;
      },
      clearTimer: (handle: unknown) => {
        tasks[Number(handle)] = { fn: () => undefined, ms: 0 };
      },
    };
    const idle = new UserIdleController({ userIdleTimeoutMs: 25, userWaitingTimeoutMs: 25 }, {
      onUserIdle: () => events.push("idle"),
      onUserWaiting: () => events.push("waiting"),
    }, () => 1000, scheduler);
    idle.onBotStoppedSpeaking();
    assert.equal(tasks.length, 1);
    tasks[0]!.fn();
    assert.deepEqual(events, ["idle"]);

    events.length = 0;
    tasks.length = 0;
    idle.onBotStartedSpeaking();
    idle.onBotStoppedSpeaking();
    idle.onBackgroundWorkStarted("tool-1");
    assert.equal(tasks.length, 2);
    assert.equal(tasks[tasks.length - 1]!.ms, 25);
    tasks[tasks.length - 1]!.fn();
    assert.deepEqual(events, ["waiting"]);
    idle.stop();
  });
});
