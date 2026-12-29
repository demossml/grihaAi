import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ArtifactStore,
  ArtifactSummarizer,
  ToolRegistry,
  type ActorContext,
  type ToolSpec,
} from "../index.js";

const NOW = new Date("2026-12-30T10:00:00.000Z");
const actor: ActorContext = {
  tenantId: "t-owner",
  userId: "u-owner",
  channel: "pwa",
  role: "owner",
  scopes: ["*"],
  timezone: "UTC",
  traceId: "trace-owner",
};

function bigSpec(): ToolSpec {
  return {
    name: "big_tool",
    version: "1.0.0",
    description: "returns a large payload",
    inputSchema: { type: "object", properties: {} },
    channels: ["pwa"],
    scopes: ["tools:write"],
    risk: "low",
    sideEffect: "local",
    requiresApproval: false,
    idempotency: "optional",
    timeoutMs: 2_000,
    maxOutputBytes: 256,
    costClass: "free",
    async execute() {
      return { ok: true, value: { data: "x".repeat(4000) } };
    },
  };
}

describe("V4-08 truncated tool artifacts carry ownerUserId", () => {
  it("passes actor.userId into the truncated tool artifact", async () => {
    const artifacts = new ArtifactStore({ now: () => NOW });
    const registry = new ToolRegistry([bigSpec()]);
    const result = await registry.invoke(actor, undefined, "big_tool", {}, { artifacts });
    assert.equal(result.ok, true, JSON.stringify(result));
    const ref = result.artifactRefs?.[0];
    assert.ok(ref, "large tool output must be saved as an artifact");
    assert.equal(ref.ownerUserId, "u-owner");
    const stored = await artifacts.ref(ref.id, actor.tenantId);
    assert.equal(stored?.ownerUserId, "u-owner");
  });

  it("keeps the artifact summarizer API compatible when ownerUserId is omitted", async () => {
    const artifacts = new ArtifactStore({ now: () => NOW });
    const summarizer = new ArtifactSummarizer(artifacts, { maxPreviewBytes: 64 });
    const bounded = await summarizer.bound({ tenantId: "t-owner", kind: "tool", value: { data: "y".repeat(2000) }, maxBytes: 128 });
    assert.equal(bounded.truncated, true);
    assert.ok(bounded.artifactRef);
    assert.equal(bounded.artifactRef.ownerUserId, undefined);
  });
});
