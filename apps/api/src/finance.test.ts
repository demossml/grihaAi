import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { financeInvoiceStatusActionHash } from "./routes/app/finance.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 5);
let home = "";
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-finance-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, ownerTelegramId: OWNER, masterKey: MASTER, devMode: true } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
});

after(() => {
  runtime.store.close();
  fs.rmSync(home, { recursive: true, force: true });
});

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { Cookie: cookie, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
}

const SummarySchema = z.object({
  mixedCurrencies: z.boolean(),
  byCurrency: z.array(z.object({ currency: z.string(), total: z.number(), count: z.number() })),
});
const InvoiceResponseSchema = z.object({ invoice: z.object({ id: z.string(), status: z.string() }) });

describe("PWA finance ledger", () => {
  it("stores expenses, keeps currencies separate and rejects invalid amounts", async () => {
    const bad = await authed("/api/app/finance/expenses", {
      method: "POST",
      body: JSON.stringify({ date: "2026-12-01", vendor: "Bad", amount: -10, currency: "RUB" }),
    });
    assert.equal(bad.status, 400);

    const rub = await authed("/api/app/finance/expenses", {
      method: "POST",
      body: JSON.stringify({ date: "2026-12-01", vendor: "Coffee", amount: 450, currency: "₽", category: "food" }),
    });
    assert.equal(rub.status, 201);
    const usd = await authed("/api/app/finance/expenses", {
      method: "POST",
      body: JSON.stringify({ date: "2026-12-02", vendor: "Shop", amount: 20, currency: "USD", category: "supplies" }),
    });
    assert.equal(usd.status, 201);

    const summary = await authed("/api/app/finance/summary");
    assert.equal(summary.status, 200);
    const body = SummarySchema.parse(await summary.json());
    assert.equal(body.mixedCurrencies, true);
    assert.equal(body.byCurrency.find((item) => item.currency === "RUB")?.total, 450);
    assert.equal(body.byCurrency.find((item) => item.currency === "USD")?.total, 20);
  });

  it("isolates personal and chat expenses and rejects invalid dates/sub-cent amounts", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER)!;
    const conv = runtime.store.createConversation({
      tenantId: owner.tenantId,
      userId: owner.id,
      channel: "pwa",
      title: "Finance chat",
    });
    const chatExpense = await authed("/api/app/finance/expenses", {
      method: "POST",
      body: JSON.stringify({
        date: "2026-12-21",
        vendor: "Group Coffee",
        amount: 100,
        currency: "RUB",
        scope: "chat",
        conversationId: conv.id,
      }),
    });
    assert.equal(chatExpense.status, 201);
    const personal = runtime.store.listFinanceExpenses(owner.tenantId, owner.id, { scope: "personal" });
    assert.equal(personal.some((item) => item.vendor === "Group Coffee"), false);
    const chat = runtime.store.listFinanceExpenses(owner.tenantId, owner.id, { scope: "chat", conversationId: conv.id });
    assert.equal(chat.some((item) => item.vendor === "Group Coffee"), true);

    const badDate = await authed("/api/app/finance/expenses", {
      method: "POST",
      body: JSON.stringify({ date: "2026-02-31", vendor: "Bad date", amount: 10, currency: "RUB" }),
    });
    assert.equal(badDate.status, 400);
    const subCent = await authed("/api/app/finance/expenses", {
      method: "POST",
      body: JSON.stringify({ date: "2026-12-21", vendor: "Tiny", amount: 0.001, currency: "RUB" }),
    });
    assert.equal(subCent.status, 400);
  });

  it("rejects approval bound to another invoice status", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER)!;
    const create = await authed("/api/app/finance/invoices", {
      method: "POST",
      body: JSON.stringify({ number: "INV-APPROVAL-BIND", amount: 500, currency: "RUB", dueDate: "2020-01-01" }),
    });
    assert.equal(create.status, 201);
    const invoiceId = InvoiceResponseSchema.parse(await create.json()).invoice.id;
    const approval = runtime.store.createApproval({
      tenantId: owner.tenantId,
      userId: owner.id,
      toolName: "finance.invoice.status",
      actionHash: financeInvoiceStatusActionHash({ userId: owner.id, invoiceId, status: "paid" }),
      risk: "high",
    });
    assert.ok(runtime.store.decideApproval(approval.id, owner.tenantId, owner.id, "approve", "ok", owner.id));
    const mismatched = await authed(`/api/app/finance/invoices/${invoiceId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "cancelled", approvalId: approval.id }),
    });
    assert.equal(mismatched.status, 409);
    const paid = await authed(`/api/app/finance/invoices/${invoiceId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "paid", approvalId: approval.id }),
    });
    assert.equal(paid.status, 200);
  });

  it("requires an actor-bound approval for paid invoices and consumes it once", async () => {
    const create = await authed("/api/app/finance/invoices", {
      method: "POST",
      body: JSON.stringify({ number: "INV-1", amount: 1000, currency: "RUB", dueDate: "2020-01-01" }),
    });
    assert.equal(create.status, 201);
    const created = InvoiceResponseSchema.parse(await create.json());
    const invoiceId = created.invoice.id;
    assert.equal(created.invoice.status, "overdue");

    const noApproval = await authed(`/api/app/finance/invoices/${invoiceId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "paid" }),
    });
    assert.equal(noApproval.status, 409);

    const owner = runtime.store.getUserByTelegramId(OWNER)!;
    const approval = runtime.store.createApproval({
      tenantId: owner.tenantId,
      userId: owner.id,
      toolName: "finance.invoice.status",
      actionHash: financeInvoiceStatusActionHash({ userId: owner.id, invoiceId, status: "paid" }),
      risk: "high",
    });
    assert.ok(runtime.store.decideApproval(approval.id, owner.tenantId, owner.id, "approve", "ok", owner.id));
    const paid = await authed(`/api/app/finance/invoices/${invoiceId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "paid", approvalId: approval.id }),
    });
    assert.equal(paid.status, 200);
    const paidBody = InvoiceResponseSchema.parse(await paid.json());
    assert.equal(paidBody.invoice.status, "paid");

    const replay = await authed(`/api/app/finance/invoices/${invoiceId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "cancelled", approvalId: approval.id }),
    });
    assert.equal(replay.status, 403);
  });
});
