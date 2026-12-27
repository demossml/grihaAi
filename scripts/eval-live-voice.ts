/**
 * Deterministic live-voice eval: semantic endpointing, barge-in, backchannel,
 * addressed speech, speculation gate and idle/waiting behavior.
 */
import assert from "node:assert/strict";
import {
  AddressedSpeechGate,
  HeuristicCompletionStrategy,
  InterruptionController,
  SpeculationGate,
  TurnController,
  UserIdleController,
} from "../apps/api/src/app/voice/live/turn/index.js";

async function main(): Promise<void> {
  const results: Array<{ id: string; ok: boolean }> = [];
  const run = (id: string, fn: () => void): void => {
    try {
      fn();
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false });
      throw error;
    }
  };

  run("semantic_defer_and_commit", () => {
    const controller = new TurnController();
    const deferred = controller.evaluateFinalTranscript({ utteranceId: "u1", text: "Я хочу потому что", activeTurn: false, isRoom: false });
    assert.equal(deferred.action, "defer");
    const committed = controller.evaluateFinalTranscript({ utteranceId: "u2", text: "задачи", activeTurn: false, isRoom: false });
    assert.equal(committed.action, "commit");
    if (committed.action === "commit") assert.equal(committed.text, "Я хочу потому что задачи");
  });

  run("completion_heuristics", () => {
    const completion = new HeuristicCompletionStrategy();
    assert.equal(completion.classify("Привет, Гриша!").kind, "complete");
    assert.equal(completion.classify("Я хочу потому что").kind, "incomplete_short");
    assert.equal(completion.classify("Открой пожалуйста").kind, "complete");
  });

  run("backchannel_stop_interrupt", () => {
    const controller = new TurnController();
    const now = Date.now();
    controller.onAgentSpeechStart(now - 500);
    controller.onSpeechStart(now - 100, "turn-1");
    controller.markInterrupted("turn-1", now - 100);
    const backchannel = controller.evaluateFinalTranscript({ utteranceId: "u1", text: "угу", activeTurn: true, isRoom: false });
    assert.equal(backchannel.action, "backchannel");
    if (backchannel.action === "backchannel") assert.equal(backchannel.resumeFalseInterruption, true);
    const stop = controller.evaluateFinalTranscript({ utteranceId: "u2", text: "стоп", activeTurn: true, isRoom: false });
    assert.equal(stop.action, "stop");
    const interrupt = controller.evaluateFinalTranscript({ utteranceId: "u3", text: "открой задачи", activeTurn: true, isRoom: false });
    assert.equal(interrupt.action, "interrupt");
  });

  run("addressed_speech_room", () => {
    const gate = new AddressedSpeechGate();
    assert.equal(gate.evaluate({ text: "обсудим это позже", isRoom: true, pushToTalk: false, now: 1000 }).addressed, false);
    assert.equal(gate.evaluate({ text: "Гриша, напомни про встречу", isRoom: true, pushToTalk: false, now: 1000 }).addressed, true);
    assert.equal(gate.evaluate({ text: "открой", isRoom: true, pushToTalk: true, now: 1000 }).addressed, true);
  });

  run("speculation_release_and_cancel", () => {
    const gate = new SpeculationGate<string>();
    gate.beginSpeculation(true);
    gate.process({ kind: "response_start", payload: "start" });
    gate.process({ kind: "content", payload: "answer" });
    assert.equal(gate.confirmTurn().length, 2);
    gate.beginSpeculation(true);
    gate.process({ kind: "response_start" });
    gate.process({ kind: "content", payload: "discard" });
    assert.equal(gate.cancelSpeculation().length, 0);
  });

  run("idle_vs_waiting", () => {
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
    const idle = new UserIdleController({ userIdleTimeoutMs: 20, userWaitingTimeoutMs: 20 }, {
      onUserIdle: () => events.push("idle"),
      onUserWaiting: () => events.push("waiting"),
    }, () => 1000, scheduler);
    idle.onBotStoppedSpeaking();
    tasks.at(-1)!.fn();
    idle.onBotStartedSpeaking();
    idle.onBotStoppedSpeaking();
    idle.onBackgroundWorkStarted("tool");
    tasks.at(-1)!.fn();
    assert.deepEqual(events, ["idle", "waiting"]);
    idle.stop();
  });

  run("interruption_controller_window", () => {
    const controller = new InterruptionController({ backchannelBoundary: [1000, 1000] });
    controller.onAgentSpeechStart(100);
    assert.equal(controller.onUserSpeechStart(200, "t1").reason, "backchannel_window");
  });

  console.log(JSON.stringify({ ok: true, eval: "live-voice", scenarios: results }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
