import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  capabilityDenied,
  normalizeAppPath,
  requiredCapabilitiesForRequest,
  requiredCapabilityForRequest,
  sessionScopeAllowsRequest,
  viewerWriteBlocked,
} from "./permissions.js";
import type { SecretaryStore } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";

describe("app route capabilities", () => {
  it("normalizes app prefixes", () => {
    assert.equal(normalizeAppPath("/api/app"), "/");
    assert.equal(normalizeAppPath("/api/app/chat/1"), "/chat/1");
    assert.equal(normalizeAppPath("/pult/api/app/me"), "/me");
    assert.equal(normalizeAppPath("/pult/api/app"), "/");
    assert.equal(normalizeAppPath("/other"), "/other");
  });

  it("allows personal_chat for chat routes only, and guards the chat-access toggle", () => {
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/chat"), ["chat", "personal_chat"]);
    assert.deepEqual(requiredCapabilitiesForRequest("POST", "/api/app/chat/c1/messages"), ["chat", "personal_chat"]);
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/sync/snapshot/c1"), ["chat", "personal_chat"]);
    // всё остальное, что раньше требовало "chat", personal_chat НЕ открывает
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/search"), ["chat"]);
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/inbox"), ["chat"]);
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/skills"), ["chat"]);
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/secrets"), ["chat"]);
    assert.deepEqual(requiredCapabilitiesForRequest("GET", "/api/app/workflows"), ["chat"]);
    // тумблер доступа к личному чату — только admin/owner (remote.control)
    assert.deepEqual(requiredCapabilitiesForRequest("PATCH", "/api/app/members/u1/chat-access"), ["remote.control"]);
    // viewer остаётся read-only на маршрутах чата (по любой из допустимых capability)
    assert.equal(viewerWriteBlocked("POST", "/api/app/chat"), true);
  });

  it("maps methods/routes to capabilities", () => {
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/me"), null);
    assert.equal(requiredCapabilityForRequest("PATCH", "/api/app/me"), null);
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/audit"), "audit.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/usage"), "usage.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/search"), "chat");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/digest"), "chat");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/assignments"), "assignments.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/assignments/a1/events"), "assignments.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/assignments"), "assignments.manage");
    assert.equal(requiredCapabilityForRequest("PATCH", "/api/app/assignments/a1"), "assignments.manage");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/grants"), "remote.control");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/grants"), "remote.control");
    assert.equal(requiredCapabilityForRequest("DELETE", "/api/app/grants/g1"), "remote.control");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/members"), "remote.control");
    assert.equal(requiredCapabilityForRequest("PATCH", "/api/app/members/u1"), "remote.control");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/invites"), "remote.control");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/invites"), "invites.manage");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/environments"), "remote.control");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/environments"), "remote.control");
    assert.equal(requiredCapabilityForRequest("DELETE", "/api/app/environments/e1"), "remote.control");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/mcp"), "integrations");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/connectors"), "integrations");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/connectors"), "integrations");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/approvals/a1/decide"), "approvals.decide");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/approvals"), "approvals.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/jobs"), "jobs.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/jobs"), "jobs.write");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/jobs/j1/cancel"), "jobs.write");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/providers"), "providers.read");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/providers/catalog"), "providers.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/providers"), "providers.manage");
    assert.equal(requiredCapabilityForRequest("PATCH", "/api/app/providers/p1"), "providers.manage");
    assert.equal(requiredCapabilityForRequest("DELETE", "/api/app/providers/p1"), "providers.manage");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/providers/p1/test"), "providers.manage");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/providers/p1/activate"), "providers.manage");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/chat/c1/messages"), "chat");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/sync/snapshot/c1"), "chat");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/sync/commands"), "chat");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/spaces"), "rooms");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/rooms/r1/messages"), "rooms");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/room-invites/t1/accept"), "rooms");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/knowledge"), "memory.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/knowledge"), "memory.write");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/devices"), "remote.control");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/host/proposals"), "remote.control");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/cli-tools"), "remote.control");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/cli-tools/plans"), "remote.control");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/workflows"), "chat");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/app-mcp"), "integrations");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/voice"), "voice.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/voice/transcribe"), "voice");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/skills"), "chat");
    assert.equal(requiredCapabilityForRequest("PATCH", "/api/app/skills/s1"), "chat");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/secrets"), "chat");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/attachments"), "files");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/attachments/a1"), "files");
    assert.equal(requiredCapabilityForRequest("DELETE", "/api/app/attachments/a1"), "files");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/memory"), "memory.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/memory"), "memory.write");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/tasks"), "tasks");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/reminders"), "tasks");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/finance"), "finance.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/finance/expenses"), "finance.write");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/widgets"), "widgets.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/widgets"), "widgets.write");
    assert.equal(requiredCapabilityForRequest("DELETE", "/api/app/widgets/w1"), "widgets.write");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/push"), "notifications.read");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/push/subscriptions"), "notifications.manage");
    assert.equal(requiredCapabilityForRequest("DELETE", "/api/app/push/subscriptions/s1"), "notifications.manage");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/dev"), "system.dev");
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/unknown"), null);
  });

  it("enforces device session scopes by route family", () => {
    assert.equal(sessionScopeAllowsRequest("GET", "/api/app/knowledge", ["read"]), true);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/knowledge", ["read"]), false);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/knowledge", ["memory:write"]), true);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/chat/1/messages", ["read"]), false);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/chat/1/messages", ["chat:write"]), true);
    assert.equal(sessionScopeAllowsRequest("GET", "/api/app/host/operations", ["read"]), false);
    assert.equal(sessionScopeAllowsRequest("GET", "/api/app/host/operations", ["host:read"]), true);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/host/proposals", ["host:read"]), false);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/host/proposals", ["host:write"]), true);
    assert.equal(sessionScopeAllowsRequest("GET", "/api/app/cli-tools", ["host:read"]), true);
    assert.equal(sessionScopeAllowsRequest("GET", "/api/app/cli-tools", ["read"]), false);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/cli-tools/plans", ["host:read"]), false);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/cli-tools/plans", ["host:install"]), true);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/cli-tools/invoke", ["host:install"]), false);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/cli-tools/invoke", ["host:exec"]), true);
    assert.equal(sessionScopeAllowsRequest("GET", "/api/app/me", ["read"]), true);
    assert.equal(sessionScopeAllowsRequest("POST", "/api/app/devices", ["remote.control"]), true);
  });

  it("blocks viewer writes to chat routes only and audits denials", () => {
    assert.equal(viewerWriteBlocked("GET", "/api/app/chat/1"), false);
    assert.equal(viewerWriteBlocked("HEAD", "/api/app/chat/1"), false);
    assert.equal(viewerWriteBlocked("POST", "/api/app/chat/1/messages"), true);
    assert.equal(viewerWriteBlocked("POST", "/api/app/rooms/1/messages"), true);
    assert.equal(viewerWriteBlocked("POST", "/api/app/attachments"), true);
    assert.equal(viewerWriteBlocked("POST", "/api/app/tasks"), false);
    const audits: Array<Record<string, unknown>> = [];
    const store = {
      appendAudit: (event: Record<string, unknown>) => audits.push(event),
    } as unknown as SecretaryStore;
    const user = { id: "u1", tenantId: "t1", role: "viewer" } as User;
    capabilityDenied(store, user, "chat", "/chat/1");
    assert.deepEqual(audits[0], {
      tenantId: "t1",
      userId: "u1",
      action: "capability.denied",
      targetType: "route",
      targetId: "/chat/1",
      meta: { capability: "chat" },
    });
  });
});
