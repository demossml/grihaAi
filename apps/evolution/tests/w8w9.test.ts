import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLlmConfig } from "../src/codegen/llmConfig.js";
import { fitPromptBudget } from "../src/codegen/promptBudget.js";
import { McpToolBridge } from "../src/codegen/mcpBridge.js";
import { ScheduleStore } from "../src/core/schedules.js";
import { backupDatabase, pruneBackups } from "../src/storage/backup.js";
import { Database } from "../src/storage/database.js";

describe("W8-1 — LLM provider registry", () => {
  it("resolves defaults per provider and honours overrides", () => {
    expect(resolveLlmConfig({ provider: "openai" })).toMatchObject({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" });
    expect(resolveLlmConfig({ provider: "deepseek", model: "deepseek-reasoner" }).model).toBe("deepseek-reasoner");
    expect(resolveLlmConfig({ provider: "custom", base_url: "http://local:8000/v1" }).baseUrl).toBe("http://local:8000/v1");
    expect(() => resolveLlmConfig({ provider: "nope" })).toThrow(/unknown_llm_provider/);
  });
});

describe("W8-4 — prompt budget", () => {
  it("clips oversized parts and reports what was dropped", () => {
    const res = fitPromptBudget(
      { agentsMd: "A".repeat(500), skillsCatalog: "S".repeat(500), context: "C".repeat(5000), task: "do it" },
      { maxChars: 1000, agentsMd: 100, skills: 100 },
    );
    expect(res.text.length).toBeLessThanOrEqual(1000);
    expect(res.dropped).toEqual(expect.arrayContaining(["agentsMd", "skillsCatalog", "context"]));
  });
});

describe("W8-2 — MCP bridge", () => {
  it("lists tools and calls one", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/tools/list")) {
        return new Response(JSON.stringify({ tools: [{ name: "a", description: "d", inputSchema: {} }, { name: "b", description: "d2", inputSchema: {} }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: { ok: 1 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const bridge = new McpToolBridge("http://mcp.local", fetchImpl);
    expect((await bridge.listTools()).map((t) => t.name)).toEqual(["a", "b"]);
    expect(await bridge.callTool("a", { x: 1 })).toEqual({ ok: true, result: { ok: 1 } });
  });

  it("reports unreachable servers", async () => {
    const bridge = new McpToolBridge("http://mcp.local", (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
    expect(await bridge.callTool("a", {})).toEqual({ ok: false, error: "mcp_unreachable" });
  });
});

describe("W9-2/W9-3 — schedules and backups", () => {
  let dir: string;
  let db: Database;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-w9-"));
    db = new Database(join(dir, "t.db"));
    db.connect();
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("schedule is due after the interval and reschedules on markRun", () => {
    const s = new ScheduleStore(db);
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    s.upsert("poll", 30, t0);
    expect(s.due(new Date("2026-01-01T00:10:00.000Z"))).toHaveLength(0);
    const due = s.due(new Date("2026-01-01T00:31:00.000Z"));
    expect(due.map((d) => d.name)).toEqual(["poll"]);
    const after = s.markRun("poll", new Date("2026-01-01T00:31:00.000Z"));
    expect(after?.next_run_at).toBe("2026-01-01T01:01:00.000Z");
  });

  it("backup creates a sqlite copy and prune keeps the newest N", () => {
    const out = join(dir, "backups");
    db.execute("CREATE TABLE IF NOT EXISTS t (x INTEGER)");
    db.execute("INSERT INTO t (x) VALUES (1)");
    const a = backupDatabase(db, out);
    expect(a.bytes).toBeGreaterThan(0);
    const b = backupDatabase(db, out);
    expect(readdirSync(out).filter((f) => f.endsWith(".sqlite")).length).toBe(2);
    const removed = pruneBackups(out, 1);
    expect(removed.length).toBe(1);
    expect(removed[0]).not.toBe(b.path.replace(/^.*\//, ""));
    expect(readdirSync(out).length).toBe(1);
  });
});
