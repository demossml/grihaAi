import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveAccess, resolveToolSwitches, roleAtLeast, tickAllowed, type AccessInput } from "./access.js";

const workspaces = [
  { id: "org" },
  { id: "project", parentId: "org" },
  { id: "private-room", parentId: "project", private: true },
  { id: "child", parentId: "private-room" },
];
const things = [{ id: "doc:1", kind: "document", workspaceId: "child" }];
const ticks = [
  { id: "read", atLeast: "viewer" as const, to: "all" as const },
  { id: "write", atLeast: "editor" as const, to: "all" as const },
  { id: "agent.use", atLeast: "participant" as const, to: "agents" as const },
];

function input(overrides: Partial<AccessInput>): AccessInput {
  return {
    workspaces,
    things,
    ticks,
    grants: [],
    rules: [],
    caller: { kind: "person", id: "alice" },
    thingId: "doc:1",
    ...overrides,
  };
}

describe("Pi Roam style AccessResolver", () => {
  it("inherits roles down workspace chain and computes ticks", () => {
    const answer = resolveAccess(input({ workspaceId: "project", grants: [{ workspaceId: "org", party: { kind: "person", id: "alice" }, role: "editor" }] }));
    assert.equal(answer.role, "editor");
    assert.equal(answer.ticks.read, true);
    assert.equal(answer.ticks.write, true);
    assert.equal(answer.ticks["agent.use"], false);
    assert.ok(answer.reasons.some((reason) => reason.includes("editor")));
  });

  it("stops inheritance at a private boundary except for admin", () => {
    const viewer = resolveAccess(input({ grants: [{ workspaceId: "project", party: { kind: "person", id: "alice" }, role: "editor" }] }));
    assert.equal(viewer.role, "none");
    assert.equal(viewer.privateBoundary, "private-room");
    const admin = resolveAccess(input({ grants: [{ workspaceId: "project", party: { kind: "person", id: "alice" }, role: "admin" }] }));
    assert.equal(admin.role, "admin");
    assert.equal(admin.ticks.write, true);
  });

  it("supports grants inside private boundary and group/agent parties", () => {
    const group = resolveAccess(input({
      grants: [
        { workspaceId: "project", party: { kind: "group", id: "g1" }, role: "editor" },
        { workspaceId: "private-room", party: { kind: "group", id: "g1" }, role: "viewer" },
      ],
      caller: { kind: "group", id: "g1" },
    }));
    assert.equal(group.role, "viewer");
    const agent = resolveAccess(input({
      caller: { kind: "agent", id: "agent:s1" },
      grants: [{ workspaceId: "private-room", party: { kind: "agent", id: "agent:s1" }, role: "participant" }],
      rules: [{ workspaceId: "project", tick: "agent.use", effect: "override", value: true, reason: "session agent" }],
    }));
    assert.equal(agent.role, "participant");
    assert.equal(agent.ticks["agent.use"], true);
    assert.equal(agent.ticks.write, false);
  });

  it("applies override and disable rules at the most specific scope", () => {
    const answer = resolveAccess(input({
      workspaceId: "child",
      grants: [{ workspaceId: "child", party: { kind: "person", id: "alice" }, role: "admin" }],
      rules: [
        { workspaceId: "private-room", tick: "write", effect: "disable", reason: "readonly project" },
        { thingId: "doc:1", tick: "read", effect: "override", value: false, reason: "hidden doc" },
      ],
    }));
    assert.equal(answer.ticks.write, false);
    assert.equal(answer.ticks.read, false);
    assert.ok(answer.reasons.includes("readonly project"));
    assert.ok(answer.reasons.includes("hidden doc"));
  });

  it("applies ancestor rules in specificity order regardless of input order", () => {
    const answer = resolveAccess(input({
      workspaceId: "child",
      grants: [{ workspaceId: "child", party: { kind: "person", id: "alice" }, role: "admin" }],
      rules: [
        { workspaceId: "child", tick: "write", effect: "override", value: true, reason: "child write" },
        { workspaceId: "private-room", tick: "write", effect: "disable", reason: "private readonly" },
        { workspaceId: "project", tick: "write", effect: "override", value: true, reason: "project write" },
      ],
    }));
    assert.equal(answer.ticks.write, true);
    assert.ok(answer.reasons.includes("child write"));
  });

  it("does not inherit parent workspace rules across a private boundary", () => {
    const answer = resolveAccess(input({
      grants: [{ workspaceId: "child", party: { kind: "person", id: "alice" }, role: "viewer" }],
      rules: [{ workspaceId: "project", tick: "read", effect: "disable", reason: "parent restriction" }],
    }));
    assert.equal(answer.ticks.read, true);
    assert.equal(answer.reasons.includes("parent restriction"), false);
  });

  it("resolves layered tool switches with user overrides", () => {
    const resolved = resolveToolSwitches({
      baseTools: ["task_list", "task_create", "memory_save"],
      toolSets: [{ id: "base", workspaceId: null, tools: ["task_list", "task_create"] }],
      switches: [
        { workspaceId: "room-1", tool: "task_create", enabled: false, reason: "readonly room" },
        { workspaceId: "room-1", userId: "u1", tool: "task_create", enabled: true, reason: "owner override" },
        { userId: "u2", tool: "task_list", enabled: false },
      ],
      workspaceChain: ["room-1"],
      userId: "u1",
    });
    assert.deepEqual(resolved.tools, ["memory_save", "task_create", "task_list"]);
    assert.ok(resolved.reasons.some((reason) => reason.includes("owner override")));
    const disabledForU2 = resolveToolSwitches({
      baseTools: ["task_list", "task_create"],
      toolSets: [],
      switches: [{ userId: "u2", tool: "task_list", enabled: false }],
      workspaceChain: ["room-1"],
      userId: "u2",
    });
    assert.deepEqual(disabledForU2.tools, ["task_create"]);
  });

  it("exposes role and tick helpers", () => {
    assert.equal(roleAtLeast("editor", "participant"), true);
    assert.equal(roleAtLeast("viewer", "editor"), false);
    const answer = resolveAccess(input({ grants: [{ workspaceId: "child", party: { kind: "person", id: "alice" }, role: "viewer" }] }));
    assert.equal(tickAllowed(answer, "read"), true);
    assert.equal(tickAllowed(answer, "write"), false);
  });
});
