import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ArtifactStore } from "@griha/agent-kernel";
import {
  BrowserPolicyError,
  BrowserWorker,
  DEFAULT_BROWSER_POLICY,
  redactBrowserText,
  validateBrowserUrl,
  type BrowserDriver,
  type BrowserActor,
} from "./index.js";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const actor: BrowserActor = { tenantId: "t1", userId: "u1", scopes: ["browser:read", "browser:write"] };

function driver(log: string[]): BrowserDriver {
  return {
    async goto(url) {
      log.push(`goto:${url}`);
    },
    async readText() {
      return "Hello user@example.com token=abc123 card 4111111111111111";
    },
    async screenshot() {
      return Buffer.from("png-bytes");
    },
    async click(selector) {
      log.push(`click:${selector}`);
    },
    async fill(selector, value) {
      log.push(`fill:${selector}:${value}`);
    },
    async download(name) {
      log.push(`download:${name}`);
      return { name, size: 4, content: Buffer.from("data") };
    },
    async close() {
      log.push("close");
    },
  };
}

describe("browser worker", () => {
  it("enforces domain allowlist, private hosts and tenant session isolation", async () => {
    const log: string[] = [];
    const worker = new BrowserWorker({
      driverFactory: async () => driver(log),
      artifacts: new ArtifactStore({ now: () => NOW }),
      policy: { allowedDomains: ["example.com", "*.docs.example.com"], blockedDomains: ["blocked.example.com"], allowPrivateHosts: false },
      now: () => NOW,
    });
    const sessionId = await worker.open(actor);
    await worker.navigate(actor, sessionId, "https://example.com/page");
    assert.deepEqual(log, ["goto:https://example.com/page"]);
    await assert.rejects(() => worker.navigate(actor, sessionId, "https://evil.test"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_domain_denied");
    await assert.rejects(() => worker.navigate(actor, sessionId, "https://blocked.example.com"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_blocked_domain");
    await assert.rejects(() => worker.navigate(actor, sessionId, "http://127.0.0.1:8080"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_private_host_denied");
    await assert.rejects(() => worker.navigate(actor, sessionId, "file:///etc/passwd"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_protocol_denied");
    await assert.rejects(async () => worker.getSession(sessionId, { ...actor, tenantId: "t2" }), /not found/);
    await assert.rejects(() => worker.read({ ...actor, scopes: [] }, sessionId), /missing capability/);
  });

  it("redacts page text and saves artifacts; mutations require approval", async () => {
    const log: string[] = [];
    const artifacts = new ArtifactStore({ now: () => NOW });
    const worker = new BrowserWorker({
      driverFactory: async () => driver(log),
      artifacts,
      policy: { allowedDomains: ["example.com"], requireApprovalForMutations: true, redactScreenshots: true },
      redactScreenshotHook: async (png) => Buffer.concat([Buffer.from("masked:"), png]),
      now: () => NOW,
    });
    const sessionId = await worker.open(actor);
    const read = await worker.read(actor, sessionId, "https://example.com");
    assert.match(read.text, /REDACTED/);
    assert.equal(read.text.includes("user@example.com"), false);
    assert.equal(read.text.includes("4111111111111111"), false);
    const stored = await artifacts.get(read.artifactRef.id, "t1");
    assert.ok(stored);
    assert.equal(stored?.kind, "text");

    await assert.rejects(() => worker.mutate(actor, sessionId, { kind: "click", selector: "#submit" }), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_mutation_approval_required");
    const mutated = await worker.mutate(actor, sessionId, { kind: "click", selector: "#submit" }, { approved: true, approvalId: "apr_1" });
    assert.equal(mutated.ok, true);
    await assert.rejects(() => worker.mutate({ ...actor, scopes: ["browser:read"] }, sessionId, { kind: "fill", selector: "input", value: "x" }, { approved: true, approvalId: "apr_1" }), /missing capability/);
    assert.ok(log.includes("click:#submit"));

    await assert.rejects(() => worker.download(actor, sessionId, "../secret"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_path_traversal");
    const download = await worker.download(actor, sessionId, "report.pdf");
    assert.equal(download.name, "report.pdf");
    const shot = await worker.screenshot(actor, sessionId);
    assert.equal(shot.artifactRef.kind, "screenshot");
    assert.equal(shot.redacted, true);
    assert.equal(await worker.close(actor, sessionId), true);
    assert.equal(worker.activeSessionCount(), 0);
    const noRedaction = new BrowserWorker({
      driverFactory: async () => driver(log),
      artifacts: new ArtifactStore({ now: () => NOW }),
      policy: { allowedDomains: ["example.com"], redactScreenshots: true },
      now: () => NOW,
    });
    const strictSession = await noRedaction.open(actor);
    await assert.rejects(() => noRedaction.screenshot(actor, strictSession), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_screenshot_redaction_unavailable");
    const noAllowlist = new BrowserWorker({
      driverFactory: async () => driver(log),
      artifacts: new ArtifactStore({ now: () => NOW }),
      policy: {},
      now: () => NOW,
    });
    const closedSession = await noAllowlist.open(actor);
    await assert.rejects(() => noAllowlist.navigate(actor, closedSession, "https://example.com"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_domain_denied");
  });

  it("caps downloads and truncates/redacts text", async () => {
    const worker = new BrowserWorker({
      driverFactory: async () => driver([]),
      artifacts: new ArtifactStore({ now: () => NOW }),
      policy: { allowedDomains: ["example.com"], maxDownloadsBytes: 2 },
      now: () => NOW,
    });
    const sessionId = await worker.open(actor);
    await assert.rejects(() => worker.download(actor, sessionId, "big.bin"), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_download_too_large");
    const redacted = redactBrowserText("x".repeat(100), 20);
    assert.ok(redacted.length <= 21);
  });
});

describe("browser policy private IPv6 literals (SEC-08)", () => {
  it("denies private IPv6 literals in bracket notation", () => {
    const policy = { ...DEFAULT_BROWSER_POLICY, allowedDomains: ["*"] };
    assert.throws(
      () => validateBrowserUrl("http://[::ffff:7f00:1]/", policy),
      (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_private_host_denied",
    );
    assert.throws(
      () => validateBrowserUrl("http://[fd00::1]/", policy),
      (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_private_host_denied",
    );
    let code: string | null = null;
    try {
      validateBrowserUrl("http://[2001:4860:4860::8888]/", policy);
    } catch (error) {
      if (error instanceof BrowserPolicyError) code = error.code;
    }
    assert.notEqual(code, "browser_private_host_denied");
  });
});
