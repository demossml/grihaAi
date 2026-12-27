import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionSink, type EvolutionEvent } from "./evolution-sink.js";
import { EvolutionTelemetry } from "./evolution-telemetry.js";

test("EvolutionTelemetry emits v2 envelopes with correlations, lifecycle and redaction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evo-telemetry-"));
  const sink = new EvolutionSink({
    enabled: true,
    url: "http://127.0.0.1:1",
    token: "x",
    outboxPath: join(dir, "outbox.db"),
  });
  const captured: Array<Partial<EvolutionEvent>> = [];
  sink.emit = (event) => {
    captured.push(event as Partial<EvolutionEvent>);
  };
  try {
    const telemetry = new EvolutionTelemetry({ sink, service: "api", environment: "production" });
    const turn = telemetry.startTurn({
      conversationId: "conv_1",
      turnId: "turn_1",
      channel: "pwa",
      mode: "agent",
      provider: "deepseek",
      model: "deepseek-v4",
    });
    assert.equal(turn.trace_id?.length, 32);
    assert.ok(turn.span_id);
    const task = telemetry.startTask({
      correlation: turn,
      taskKind: "turn",
      expectedContractId: "turn.complete.v1",
    });
    telemetry.startToolCall({
      correlation: task,
      toolCallId: "tc_1",
      toolName: "task_create",
      argsSummary: { token: "secret-token", title: "Call mom" },
    });
    telemetry.finishToolCall({
      correlation: task,
      toolCallId: "tc_1",
      toolName: "task_create",
      ok: true,
      durationMs: 12,
    });
    telemetry.startProviderCall({ correlation: task, provider: "deepseek", model: "deepseek-v4", attempt: 1 });
    telemetry.finishProviderCall({
      correlation: task,
      provider: "deepseek",
      model: "deepseek-v4",
      ok: true,
      durationMs: 120,
      tokensIn: 10,
      tokensOut: 5,
    });
    telemetry.finishTask({
      correlation: task,
      taskId: "turn_1",
      outcome: "success",
      durationMs: 200,
      taskKind: "turn",
      expectedContractId: "turn.complete.v1",
      safeSummary: "Authorization: Bearer abc123",
      checks: [
        { name: "assistant_message_saved", ok: true, required: true },
        { name: "non_empty_response", ok: true, required: true },
      ],
    });
    telemetry.verifyTask({
      correlation: task,
      taskId: "turn_1",
      contractId: "turn.complete.v1",
      outcome: "success",
      verified: true,
      checks: [{ name: "assistant_message_saved", ok: true, required: true }],
    });
    telemetry.recordUserCorrection({
      correlation: turn,
      correction: "User corrected the date",
      rubricId: "date_accuracy",
    });
    const delegation = telemetry.startDelegation({
      correlation: turn,
      agentRunId: "run_1",
      role: "researcher",
    });
    telemetry.finishDelegation({
      correlation: delegation,
      agentRunId: "run_1",
      ok: true,
      durationMs: 40,
      summary: "Delegated task completed",
    });
    const names = captured.map((event) => event.event_name);
    assert.ok(names.includes("turn.started"));
    assert.ok(names.includes("task.started"));
    assert.ok(names.includes("tool.call.started"));
    assert.ok(names.includes("tool.call.completed"));
    assert.ok(names.includes("provider.request.started"));
    assert.ok(names.includes("provider.request.completed"));
    assert.ok(names.includes("task.completed"));
    assert.ok(names.includes("task.verified"));
    assert.ok(names.includes("user.feedback.corrected"));
    assert.ok(names.includes("agent.delegation.started"));
    assert.ok(names.includes("agent.delegation.completed"));
    const taskCompleted = captured.find((event) => event.event_name === "task.completed");
    assert.equal(taskCompleted?.schema_version, "2.0");
    assert.equal((taskCompleted?.attributes as Record<string, unknown>)?.outcome, "success");
    assert.equal((taskCompleted?.correlation as Record<string, unknown>)?.task_id, "turn_1");
    const toolStart = captured.find((event) => event.event_name === "tool.call.started");
    assert.equal((toolStart?.attributes as Record<string, unknown>)?.args_summary && ((toolStart?.attributes as Record<string, unknown>).args_summary as Record<string, unknown>).token, "<REDACTED>");
    assert.ok(!JSON.stringify(captured).includes("secret-token"));
    assert.ok(!JSON.stringify(captured).includes("abc123"));
  } finally {
    sink.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
