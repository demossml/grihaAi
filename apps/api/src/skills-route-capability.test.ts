import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ROLE_CAPABILITIES } from "@griha/secretary-core";
import { requiredCapabilityForRequest, viewerWriteBlocked } from "./app/auth/permissions.js";

describe("W4-13 FU-SEC-01 skills routes capability", () => {
  it("requires capability for skill operation run and api-skill drafts", () => {
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/skills/coffeebilling/operations/me/run"), "chat");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/skills/api-skills/draft"), "remote.control");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/skills/unknown/sub/path"), "chat");
    // viewer (есть "chat") → viewerWriteBlocked блокирует любой не-GET /skills/*
    assert.equal(viewerWriteBlocked("POST", "/api/app/skills/coffeebilling/operations/me/run"), true);
    assert.equal(viewerWriteBlocked("GET", "/api/app/skills"), false);
    // remote.control у viewer/member нет → capability_denied
    assert.equal(ROLE_CAPABILITIES.viewer.includes("remote.control"), false);
    assert.equal(ROLE_CAPABILITIES.member.includes("remote.control"), false);
    // существующие правила не сломаны
    assert.equal(requiredCapabilityForRequest("GET", "/api/app/skills"), "chat");
    assert.equal(requiredCapabilityForRequest("POST", "/api/app/skills/import"), "remote.control");
  });
});
