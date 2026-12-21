import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  CoffeeTimesheetApiError,
  CoffeeTimesheetClient,
  normalizeCoffeeStores,
} from "../../src/services/coffee-timesheet/CoffeeTimesheetClient.js";
import {
  DEFAULT_COFFEE_BASE_URL,
  getCoffeeTimesheetConfig,
  isCoffeeTimesheetConfigured,
} from "../../src/services/coffee-timesheet/config.js";
import { getCapabilityStatus } from "../../src/utils/capabilities.js";
import coffeeTimesheet from "../../.pi/extensions/coffee-timesheet/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("6.7 Coffee timesheet config", () => {
  const originalToken = process.env.GRIHA_COFFEE_TOKEN;

  afterEach(() => {
    if (originalToken === undefined) delete process.env.GRIHA_COFFEE_TOKEN;
    else process.env.GRIHA_COFFEE_TOKEN = originalToken;
  });

  it("uses defaults and parses store UUID lists", () => {
    const cfg = getCoffeeTimesheetConfig({
      GRIHA_COFFEE_TOKEN: "agt_test",
      GRIHA_COFFEE_STORE_UUIDS: "store-a, store-b, store-a",
    });
    assert.equal(cfg.baseUrl, DEFAULT_COFFEE_BASE_URL);
    assert.deepEqual(cfg.storeUuids, ["store-a", "store-b"]);
    assert.equal(cfg.timeoutMs, 20000);
    assert.equal(isCoffeeTimesheetConfigured({ GRIHA_COFFEE_TOKEN: "agt_test" }), true);
    assert.equal(isCoffeeTimesheetConfigured({}), false);
  });

  it("reports timesheet capability status from the configured token", () => {
    delete process.env.GRIHA_COFFEE_TOKEN;
    assert.equal(getCapabilityStatus("timesheet.read"), "REQUIRES_CONNECTION");
    assert.equal(getCapabilityStatus("timesheet.propose"), "REQUIRES_CONNECTION");

    process.env.GRIHA_COFFEE_TOKEN = "agt_test";
    assert.equal(getCapabilityStatus("timesheet.read"), "AVAILABLE");
    assert.equal(getCapabilityStatus("timesheet.propose"), "REQUIRES_APPROVAL");
  });
});

describe("6.7 Coffee stores normalization", () => {
  it("accepts direct arrays and wrapped collections", () => {
    assert.deepEqual(
      normalizeCoffeeStores([{ uuid: "u1", name: "Точка 1" }]).map((s) => [s.uuid, s.name]),
      [["u1", "Точка 1"]],
    );
    assert.deepEqual(
      normalizeCoffeeStores({ data: { stores: [{ storeUuid: "u2", title: "Точка 2" }] } }).map(
        (s) => [s.uuid, s.name],
      ),
      [["u2", "Точка 2"]],
    );
  });

  it("deduplicates by uuid and falls back to uuid as name", () => {
    const stores = normalizeCoffeeStores({
      stores: [
        { uuid: "u1", name: "A" },
        { uuid: "u1", name: "A duplicate" },
        { uuid: "u2" },
      ],
    });
    assert.deepEqual(stores.map((s) => [s.uuid, s.name]), [
      ["u1", "A"],
      ["u2", "u2"],
    ]);
  });
});

describe("CoffeeTimesheetClient", () => {
  const base = { baseUrl: "https://coffee.test/api/agent/v1", token: "agt_secret" };

  it("sends bearer auth and resolves the only available store", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async (url, init) => {
        calls.push({ url: String(url), init });
        return jsonResponse({ stores: [{ uuid: "store-1", name: "Кофейня 67" }] });
      },
      now: () => new Date("2026-12-17T10:00:00Z"),
    });

    const store = await client.resolveStore();
    assert.equal(store.uuid, "store-1");
    assert.equal(calls[0].url, "https://coffee.test/api/agent/v1/stores");
    assert.equal(
      (calls[0].init?.headers as Record<string, string>).Authorization,
      "Bearer agt_secret",
    );
  });

  it("requires a store when the token sees several", async () => {
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async () =>
        jsonResponse({
          stores: [
            { uuid: "u1", name: "A" },
            { uuid: "u2", name: "B" },
          ],
        }),
    });
    await assert.rejects(
      () => client.resolveStore(),
      (err: unknown) => err instanceof CoffeeTimesheetApiError && err.code === "STORE_REQUIRED",
    );
  });

  it("resolves by name and rejects a foreign store uuid", async () => {
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async () =>
        jsonResponse({
          stores: [
            { uuid: "u1", name: "Кофейня 67" },
            { uuid: "u2", name: "Склад" },
          ],
        }),
    });
    assert.equal((await client.resolveStore({ storeName: "кофейня 67" })).uuid, "u1");
    assert.equal((await client.resolveStore({ storeUuid: "u2" })).uuid, "u2");
    await assert.rejects(
      () => client.resolveStore({ storeUuid: "foreign" }),
      (err: unknown) => err instanceof CoffeeTimesheetApiError && err.code === "STORE_NOT_ALLOWED",
    );
  });

  it("builds timesheet query with month/day/staffId", async () => {
    let seenUrl = "";
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async (url) => {
        seenUrl = String(url);
        return jsonResponse({ employees: [], summary: {} });
      },
    });
    await client.timesheet({ storeUuid: "u1", month: "2026-12", day: "2026-12-17", staffId: 12 });
    assert.equal(
      seenUrl,
      "https://coffee.test/api/agent/v1/timesheet?storeUuid=u1&month=2026-12&day=2026-12-17&staffId=12",
    );
  });

  it("requests seller sales rating with store and month", async () => {
    let seenUrl = "";
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async (url) => {
        seenUrl = String(url);
        return jsonResponse({ ok: true, sellers: [], totals: {} });
      },
    });
    await client.sellerSales({ storeUuid: "u1", month: "2026-12" });
    assert.equal(
      seenUrl,
      "https://coffee.test/api/agent/v1/sales/sellers?storeUuid=u1&month=2026-12",
    );
  });

  it("returns CSV export as raw text", async () => {
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async () => new Response("staffId;day;minutes\n12;2026-12-17;480\n", { status: 200 }),
    });
    const csv = await client.exportTimesheet({ storeUuid: "u1", month: "2026-12", format: "csv" });
    assert.match(String(csv), /staffId;day;minutes/);
  });

  it("maps API errors with code/message/details", async () => {
    const client = new CoffeeTimesheetClient({
      config: base,
      fetchFn: async () =>
        jsonResponse(
          { ok: false, error: "stale_state", message: "stale", currentStateHash: "abc" },
          409,
        ),
    });
    await assert.rejects(
      () => client.createProposal({ storeUuid: "u1", month: "2026-12", title: "x", summary: "y", reason: "z", changes: [] }),
      (err: unknown) =>
        err instanceof CoffeeTimesheetApiError &&
        err.status === 409 &&
        err.code === "stale_state" &&
        err.details?.currentStateHash === "abc",
    );
  });

  it("fails clearly when the token is missing", async () => {
    const client = new CoffeeTimesheetClient({
      config: { baseUrl: base.baseUrl, token: "" },
      env: {},
    });
    await assert.rejects(
      () => client.me(),
      (err: unknown) => err instanceof CoffeeTimesheetApiError && err.code === "NOT_CONFIGURED",
    );
  });

  it("registers the extension tools and reports missing token clearly", async () => {
    const originalToken = process.env.GRIHA_COFFEE_TOKEN;
    delete process.env.GRIHA_COFFEE_TOKEN;
    const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> }>();
    const pi = {
      registerTool(tool: { name: string; execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }> }> }) {
        tools.set(tool.name, tool);
      },
    };
    try {
      coffeeTimesheet(pi as Parameters<typeof coffeeTimesheet>[0]);
      assert.deepEqual([...tools.keys()], [
        "coffee_timesheet_status",
        "coffee_timesheet_get",
        "coffee_timesheet_periods",
        "coffee_timesheet_rates",
        "coffee_sales_sellers",
        "coffee_timesheet_pdf",
        "coffee_timesheet_export",
        "coffee_timesheet_proposals_list",
        "coffee_timesheet_proposal_get",
        "coffee_timesheet_propose_change",
        "coffee_timesheet_withdraw_proposal",
      ]);
      const result = await tools.get("coffee_timesheet_status")!.execute();
      const payload = JSON.parse(result.content[0].text) as { ok: boolean; code: string };
      assert.equal(payload.ok, false);
      assert.equal(payload.code, "NOT_CONFIGURED");
    } finally {
      if (originalToken === undefined) delete process.env.GRIHA_COFFEE_TOKEN;
      else process.env.GRIHA_COFFEE_TOKEN = originalToken;
    }
  });
});
