import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GroupMemoryService } from "../../src/services/memory/GroupMemoryService.js";
import { GroupMemoryPort } from "../../src/services/memory/GroupMemoryPort.js";

describe("GroupMemoryPort", () => {
  let dir = "";
  let service: GroupMemoryService;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-group-memory-port-"));
    service = new GroupMemoryService(path.join(dir, "group-memory.sqlite"));
  });

  after(() => {
    service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("recalls and writes only group-scoped memory", async () => {
    service.observeMessage({ chatId: "-100555", messageId: "m1", text: "Мы решили релизить в пятницу" });
    const port = new GroupMemoryPort(service);
    const scope = { tenantId: "t1", userId: "u1", conversationId: "-100555", scope: "group" as const };
    const recalled = port.recallSync({ scope, query: "релизить", limit: 5 });
    assert.equal(recalled.records.length, 1);
    assert.equal(recalled.records[0]?.kind, "decision");
    assert.equal(recalled.records[0]?.sourceConversationId, "-100555");
    assert.equal(port.recallSync({ scope: { ...scope, scope: "personal" }, query: "релизить" }).records.length, 0);
    assert.equal(port.recallSync({ scope: { ...scope, conversationId: undefined }, query: "релизить" }).records.length, 0);

    const item = await port.remember({ scope, kind: "fact", text: "В группе пьют кофе в 11" });
    assert.match(item.text, /кофе/);
    const found = port.recallSync({ scope, query: "кофе" });
    assert.ok(found.records.some((record) => record.id === item.id));
    assert.equal(await port.forget(scope, item.id), true);
    assert.equal(port.recallSync({ scope, query: "кофе" }).records.some((record) => record.id === item.id), false);
    await assert.rejects(
      () => port.remember({ scope: { ...scope, scope: "personal" }, kind: "fact", text: "Личное" }),
      /group scope/,
    );
  });
});
