import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cliSkillsPanelHtml, type CliSkillsPanelModel } from "./cli-skills.js";

function model(overrides: Partial<CliSkillsPanelModel> = {}): CliSkillsPanelModel {
  return {
    skills: [{ skill_name: "worker-api", version: "1.0.0", display_name: "Worker API", status: "draft", risk: "read_only", operation_count: 2 }],
    executions: [{ execution_id: "skex_1", skill_name: "worker-api", status: "paused", created_at: "2026-12-28T10:00:00.000Z", user_id: "u-member" }],
    canManage: true,
    viewerId: "u-owner",
    ...overrides,
  };
}

describe("W2-04 CLI-08: CLI skills panel", () => {
  it("renders approve/reject buttons for managers and for the execution owner", () => {
    const html = cliSkillsPanelHtml(model());
    assert.match(html, /worker-api/);
    assert.match(html, /data-action="cli-skill-activate"/);
    assert.match(html, /data-action="cli-exec-approve" data-id="skex_1"/);
    assert.match(html, /data-action="cli-exec-reject"/);

    // D7: member, который не владелец исполнения, кнопок одобрения не видит.
    const otherMember = cliSkillsPanelHtml(model({ canManage: false, viewerId: "u-other" }));
    assert.doesNotMatch(otherMember, /data-action="cli-exec-approve"/);
    assert.doesNotMatch(otherMember, /data-action="cli-skill-test"/);

    // владелец исполнения (member) видит кнопки у своего исполнения
    const ownExecution = cliSkillsPanelHtml(model({ canManage: false, viewerId: "u-member" }));
    assert.match(ownExecution, /data-action="cli-exec-approve" data-id="skex_1"/);
    assert.match(ownExecution, /worker-api/);
  });
});
