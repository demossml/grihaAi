import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { allowedToolsForUser, assignmentAppliesToConversation, canGrantRole, hasCapability, isToolAllowedForUser, ROLE_CAPABILITIES } from "./index.js";

describe("secretary-core", () => {
  it("maps role capabilities", () => {
    assert.equal(hasCapability("owner", "providers.manage"), true);
    assert.equal(hasCapability("owner", "invites.manage"), true);
    assert.equal(hasCapability("member", "providers.manage"), false);
    assert.equal(hasCapability("member", "chat"), false);
    assert.equal(hasCapability("member", "rooms"), true);
    assert.equal(hasCapability("admin", "rooms"), true);
    assert.equal(hasCapability("admin", "invites.manage"), false);
    assert.ok(ROLE_CAPABILITIES.viewer.includes("memory.read"));
  });
});

describe("canonical-json and action hash", () => {
  it("canonicalizes key order and hashes deterministically with SHA-256", async () => {
    const { canonicalizeJson, actionHash } = await import("./canonical-json.js");
    assert.equal(canonicalizeJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
    assert.equal(canonicalizeJson({ a: [1, { z: 2, y: 3 }] }), '{"a":[1,{"y":3,"z":2}]}');
    const h1 = actionHash({ tool: "task_create", args: { title: "A", due: null } });
    const h2 = actionHash({ args: { due: null, title: "A" }, tool: "task_create" });
    assert.equal(h1, h2);
    assert.match(h1, /^[0-9a-f]{64}$/);
    assert.notEqual(h1, actionHash({ tool: "task_create", args: { title: "B", due: null } }));
  });
});

describe("permission mode limits", () => {
  it("narrows and refuses modes above the ceiling", async () => {
    const { exceededPermissionModeLimit, narrowPermissionMode, permissionModeCeilingRefusal } = await import("./mode-limit.js");
    assert.equal(exceededPermissionModeLimit("default", "strict"), false);
    assert.equal(exceededPermissionModeLimit("strict", "default"), true);
    assert.equal(narrowPermissionMode("default", "auto_safe"), "default");
    assert.equal(narrowPermissionMode("default", "readonly"), "readonly");
    assert.equal(narrowPermissionMode(undefined, "strict"), "strict");
    assert.ok(permissionModeCeilingRefusal("strict", "auto_safe"));
    assert.equal(permissionModeCeilingRefusal("strict", "readonly"), undefined);
  });
});

describe("tool approval policy", () => {
  it("requires approval for risky tools and denies writes in readonly", async () => {
    const { toolApprovalDecision } = await import("./mode-limit.js");
    assert.equal(toolApprovalDecision("default", "low"), "allow");
    assert.equal(toolApprovalDecision("default", "high"), "require_approval");
    assert.equal(toolApprovalDecision("strict", "medium"), "require_approval");
    assert.equal(toolApprovalDecision("auto_safe", "medium"), "allow");
    assert.equal(toolApprovalDecision("auto_safe", "high"), "require_approval");
    assert.equal(toolApprovalDecision("readonly", "medium"), "deny");
    assert.equal(toolApprovalDecision("readonly", "low"), "allow");
    assert.equal(toolApprovalDecision("default", "low", true), "require_approval");
    assert.equal(toolApprovalDecision("strict", "low", true), "require_approval");
    assert.equal(toolApprovalDecision("auto_safe", "low", true), "require_approval");
    assert.equal(toolApprovalDecision("readonly", "low", true), "deny");
    assert.equal(toolApprovalDecision("readonly", "low", false, true), "deny");
    assert.equal(toolApprovalDecision("strict", "low", false, true), "allow");
  });
});

describe("role grant and tool allowlist policy (R-01, R-04)", () => {
  it("only owner grants admin; admins grant roles below admin", () => {
    assert.equal(canGrantRole("owner", "admin"), true);
    assert.equal(canGrantRole("owner", "owner"), false);
    assert.equal(canGrantRole("admin", "admin"), false);
    assert.equal(canGrantRole("admin", "employee"), true);
    assert.equal(canGrantRole("admin", "viewer"), true);
    assert.equal(canGrantRole("employee", "viewer"), false);
    assert.equal(canGrantRole("viewer", "viewer"), false);
  });

  it("narrows employee tools to active assignments and leaves other roles untouched", () => {
    assert.equal(allowedToolsForUser({ role: "employee", assignments: [] })?.size, 0);
    assert.equal(allowedToolsForUser({ role: "owner", assignments: [] }), null);
    assert.equal(isToolAllowedForUser({ role: "employee", toolName: "task_create", assignments: [] }), false);
    assert.equal(isToolAllowedForUser({ role: "employee", toolName: "task_create", assignments: [{ allowedTools: ["task_list"] }] }), false);
    assert.equal(isToolAllowedForUser({ role: "employee", toolName: "task_list", assignments: [{ allowedTools: ["task_list"] }] }), true);
    assert.equal(isToolAllowedForUser({ role: "employee", toolName: "task_create", assignments: [] , enforce: false }), true);
    assert.equal(isToolAllowedForUser({ role: "owner", toolName: "task_create", assignments: [] }), true);
    assert.equal(isToolAllowedForUser({ role: "member", toolName: "task_create", assignments: [] }), true);
  });
});

describe("assignment scope (R-36 / AUD-BIZ-019)", () => {
  it("applies an assignment only to the conversations listed in scope", () => {
    assert.equal(assignmentAppliesToConversation({}, "c1"), true, "no scope → applies everywhere");
    assert.equal(assignmentAppliesToConversation({ scope: {} }, "c1"), true);
    assert.equal(assignmentAppliesToConversation({ scope: { conversationIds: ["c1", "c2"] } }, "c1"), true);
    assert.equal(assignmentAppliesToConversation({ scope: { conversationIds: ["c1", "c2"] } }, "c3"), false);
    assert.equal(assignmentAppliesToConversation({ scope: { conversationId: "c1" } }, "c1"), true);
    assert.equal(assignmentAppliesToConversation({ scope: { conversationId: "c1" } }, "c2"), false);
    assert.equal(assignmentAppliesToConversation({ scope: { conversationIds: [] } }, "c9"), true, "empty list is treated as unscoped");
  });
});
