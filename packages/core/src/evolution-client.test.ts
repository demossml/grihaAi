import { describe, it, expect, vi, afterEach } from "vitest";
import { EvolutionClient, EvolutionClientError } from "./evolution-client.js";

type Call = { method: string; url: string; body: unknown };

function mockFetch(payload: unknown = { ok: true }) {
  const calls: Call[] = [];
  const impl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: String(init?.method ?? "GET"), url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(payload), { status: 200 });
  });
  vi.stubGlobal("fetch", impl);
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("W1-1 — EvolutionClient patch / github / autonomy methods", () => {
  const client = new EvolutionClient({ url: "http://evo.local", token: "agent-token" });

  it("proposePatch posts to /api/v1/patches", async () => {
    const calls = mockFetch({ patch_id: "patch_1" });
    const res = await client.proposePatch({
      findingId: "chat",
      title: "T",
      spec: "S",
      targetPaths: ["apps/evolution/tests/"],
      acceptanceTest: "apps/evolution/tests/",
      agent: true,
    });
    expect(res).toEqual({ patch_id: "patch_1" });
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("http://evo.local/api/v1/patches");
    expect(calls[0].body).toMatchObject({ title: "T", spec: "S", agent: true, targetPaths: ["apps/evolution/tests/"] });
  });

  it("maps each method to the right route", async () => {
    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [() => client.listPatches(), "GET", "/api/v1/patches"],
      [() => client.getPatch("patch_7"), "GET", "/api/v1/patches/patch_7"],
      [() => client.pollGithubIssues(), "POST", "/api/v1/github/poll"],
      [() => client.archiveState("lbl"), "POST", "/api/v1/github/state"],
      [() => client.selfUpdate(), "POST", "/api/v1/self-update"],
      [() => client.githubSync(), "POST", "/api/v1/github/sync"],
      [() => client.autonomyStatus(), "GET", "/api/v1/autonomy/status"],
      [() => client.pauseAutonomy(true), "POST", "/api/v1/autonomy/pause"],
    ];
    for (const [fn, method, path] of cases) {
      const calls = mockFetch();
      await fn();
      expect(calls[0]).toMatchObject({ method, url: `http://evo.local${path}` });
    }
  });

  it("throws evolution_not_configured when url/token missing", async () => {
    const c = new EvolutionClient({ url: "", token: "" });
    await expect(c.listPatches()).rejects.toBeInstanceOf(EvolutionClientError);
    await expect(c.listPatches()).rejects.toThrow(/evolution_not_configured/);
  });
});
