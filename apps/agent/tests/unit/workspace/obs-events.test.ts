/**
 * U11 — observability contract for workspace events.
 *
 * Events must carry ids/counters only: no message text, no names, no tokens.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initObs, resetObsForTests, type ObsEvent } from "@griha/observability";
import { WorkspaceService } from "../../../src/services/workspace/WorkspaceService.js";
import { runOwnerDigest } from "../../../src/services/workspace/ownerDigest.js";

const dirs: string[] = [];
const events: ObsEvent[] = [];
const prevObs = process.env.GRIHA_OBS;

beforeEach(() => {
  events.length = 0;
  process.env.GRIHA_OBS = "1";
  resetObsForTests();
  initObs({ sink: { write: (e: ObsEvent) => void events.push(e) } });
});

afterEach(() => {
  resetObsForTests();
  if (prevObs === undefined) delete process.env.GRIHA_OBS;
  else process.env.GRIHA_OBS = prevObs;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): WorkspaceService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-obs-ws-"));
  dirs.push(dir);
  const svc = new WorkspaceService(path.join(dir, "workspaces.sqlite"));
  svc.init();
  return svc;
}

const FORBIDDEN_KEYS = ["text", "rawText", "raw_text", "messageText", "token", "apiKey", "password", "firstName", "lastName"];

function assertNoSensitivePayload(e: ObsEvent): void {
  const json = JSON.stringify(e);
  for (const key of FORBIDDEN_KEYS) {
    assert.ok(!json.includes(`"${key}"`), `событие ${e.event} содержит запрещённое поле ${key}`);
  }
}

describe("workspace obs events (U11)", () => {
  it("created / bound / skill.toggled / unbound — только ids и флаги", () => {
    const svc = makeService();
    const ws = svc.create("Cafe 67");
    svc.bindChat({ chatId: "-1001234567890", workspaceId: ws.id, chatTitle: "6.7" });
    svc.setSkill(ws.id, "cleaning-check", true);
    svc.unbindChat("-1001234567890");

    const names = events.map((e) => e.event);
    assert.deepEqual(names, [
      "workspace.created",
      "workspace.bound",
      "workspace.skill.toggled",
      "workspace.unbound",
    ]);
    for (const e of events) {
      assert.equal(e.component, "workspace");
      assertNoSensitivePayload(e);
    }
    const toggled = events.find((e) => e.event === "workspace.skill.toggled");
    assert.deepEqual(toggled?.data, {
      workspaceId: "cafe-67",
      skillId: "cleaning-check",
      enabled: true,
    });
  });

  it("owner.digest.sent несёт только counts (workspaces, hours)", async () => {
    await runOwnerDigest(
      { userId: "owner", chatId: "1", sinceHours: 24 },
      {
        canManage: async () => true,
        listWorkspaces: () => [{ id: "cafe-67", name: "Cafe 67", status: "active" }],
        listBindings: () => [{ chatId: "-100" }],
        archiveCounts: () => [{ chatId: "-100", messages: 3, media: 1 }],
        expenses: () => [],
        cleaningChecks: () => [{ verdict: "ok" }],
      },
    );
    const sent = events.find((e) => e.event === "owner.digest.sent");
    assert.ok(sent);
    assert.deepEqual(sent?.data, { workspaces: 1, hours: 24 });
    assertNoSensitivePayload(sent!);
  });

  it("owner.digest.denied не содержит данных сводки", async () => {
    await runOwnerDigest(
      { userId: "barista", chatId: "-100" },
      {
        canManage: async () => false,
        listWorkspaces: () => [],
        listBindings: () => [],
        archiveCounts: () => [],
        expenses: () => [],
        cleaningChecks: () => [],
      },
    );
    const denied = events.find((e) => e.event === "owner.digest.denied");
    assert.ok(denied);
    assert.equal(denied?.ok, false);
    assert.equal(denied?.data, undefined);
  });
});
