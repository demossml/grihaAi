import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { HybridFinanceService } from "../../src/services/finance/SharedFinanceService.js";

const OWNER_TG = "777123456";

describe("Telegram finance expense scope parity", () => {
  let home = "";
  let oldHome: string | undefined;
  let oldFinance: string | undefined;
  let tenantId = "";
  let ownerId = "";

  before(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-finance-scope-"));
    oldHome = process.env.GRISH_AI_HOME;
    oldFinance = process.env.GRIHA_CANONICAL_FINANCE;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CANONICAL_FINANCE = "enforce";
    const store = openSecretaryStore();
    const owner = store.ensureOwner(OWNER_TG, "Owner");
    tenantId = owner.tenantId;
    ownerId = owner.id;
    store.close();
  });

  after(() => {
    if (oldHome === undefined) delete process.env.GRISH_AI_HOME;
    else process.env.GRISH_AI_HOME = oldHome;
    if (oldFinance === undefined) delete process.env.GRIHA_CANONICAL_FINANCE;
    else process.env.GRIHA_CANONICAL_FINANCE = oldFinance;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("writes personal and group expenses through one canonical service with the right scope", () => {
    const svc = new HybridFinanceService(path.join(home, "finance.sqlite"));
    svc.init();
    try {
      const personal = svc.addExpenseForSession({
        userId: OWNER_TG,
        chatId: "123456",
        date: "2026-12-21",
        vendor: "Personal Coffee",
        amount: 100,
        currency: "RUB",
      });
      const group = svc.addExpenseForSession({
        userId: OWNER_TG,
        chatId: "-100123",
        date: "2026-12-21",
        vendor: "Group Coffee",
        amount: 200,
        currency: "RUB",
      });
      assert.equal(personal.vendor, "Personal Coffee");
      assert.equal(group.vendor, "Group Coffee");
    } finally {
      svc.close();
    }
    const store = openSecretaryStore();
    try {
      const personal = store.listFinanceExpenses(tenantId, ownerId, { scope: "personal" });
      const group = store.listFinanceExpenses(tenantId, ownerId, { scope: "chat", conversationId: "-100123" });
      assert.equal(personal.some((item) => item.vendor === "Personal Coffee"), true);
      assert.equal(personal.some((item) => item.vendor === "Group Coffee"), false);
      assert.equal(group.some((item) => item.vendor === "Group Coffee"), true);
      assert.equal(group.some((item) => item.vendor === "Personal Coffee"), false);
    } finally {
      store.close();
    }
  });
});
