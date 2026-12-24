import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { actionHash } from "@griha/secretary-core";
import { manifestHashFor, validateManifest } from "@griha/cli-tools";
import { openSecretaryStore } from "@griha/secretary-data";
import { createCliToolRoutes } from "./routes/app/cli-tools.js";
import { createCliToolService } from "./app/tools/cli-tools.js";

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

describe("CLI HTTP route approvals", () => {
  it("binds route approvals to the exact payload and rejects chat approvals", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-routes-"));
    const previousRoot = process.env.GRIHA_CLI_ROOT;
    process.env.GRIHA_CLI_ROOT = path.join(root, "cli");
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000999", "Owner");
      const hostId = createCliToolService(store).getHostId();
      const installDir = path.join(root, "cli", "apps", "fixture", "1.0.0");
      fs.mkdirSync(path.join(installDir, "bin"), { recursive: true });
      const binary = path.join(installDir, "bin", "fixture");
      fs.writeFileSync(binary, "#!/usr/bin/env node\nconsole.log(JSON.stringify({ argv: process.argv.slice(2) }));\n", { mode: 0o700 });
      const manifest = validateManifest({
        schemaVersion: 1,
        app: "fixture",
        displayName: "Fixture",
        actions: [
          {
            name: "cli_fixture_echo",
            description: "Echo a message.",
            parameters: {
              type: "object",
              properties: { message: { type: "string", maxLength: 100 } },
              required: ["message"],
              additionalProperties: false,
            },
            argv: [{ param: "message", positional: true, after: "--" }],
            risk: "low",
            write: false,
            requiresApproval: false,
            timeoutMs: 5000,
          },
        ],
      });
      const app = store.createCliApp({
        tenantId: owner.tenantId,
        userId: owner.id,
        hostId,
        slug: "fixture",
        displayName: "Fixture",
        sourceKind: "github_release",
        sourceUrl: "https://github.com/acme/fixture",
        enabled: true,
        status: "active",
        config: {},
      });
      const version = store.createCliAppVersion({
        appId: app.id,
        version: "1.0.0",
        installDir,
        binaryRelpath: "bin/fixture",
        binarySha256: sha256(fs.readFileSync(binary)),
        manifestJson: JSON.stringify(manifest),
        manifestHash: manifestHashFor(manifest),
        status: "active",
      });
      store.updateCliApp(app.id, owner.tenantId, owner.id, { activeVersionId: version.id, enabled: true, status: "active" });

      const hono = new Hono();
      hono.use("*", async (c, next) => {
        c.set("appUser", owner);
        await next();
      });
      hono.route("/cli-tools", createCliToolRoutes(store));

      const approvalRes = await hono.request("/cli-tools/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toolName: "cli_tool_call",
          payload: { app: "fixture", action: "echo", args: { message: "A" } },
        }),
      });
      assert.equal(approvalRes.status, 201);
      const created = (await approvalRes.json()) as { approval: { id: string } };
      assert.equal(store.decideApproval(created.approval.id, owner.tenantId, owner.id, "approve")?.status, "approved");

      const wrongRes = await hono.request("/cli-tools/invoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app: "fixture", action: "echo", args: { message: "B" }, approvalId: created.approval.id }),
      });
      assert.equal(wrongRes.status, 403);
      assert.equal(((await wrongRes.json()) as { error?: string }).error, "approval_payload_mismatch");
      assert.equal(store.getApproval(created.approval.id)?.status, "approved");

      const okRes = await hono.request("/cli-tools/invoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app: "fixture", action: "echo", args: { message: "A" }, approvalId: created.approval.id }),
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { ok: boolean; stdout?: string };
      assert.equal(okBody.ok, true);
      assert.match(String(okBody.stdout), /"A"/);
      assert.equal(store.getApproval(created.approval.id)?.status, "consumed");

      const chatApproval = store.createApproval({
        tenantId: owner.tenantId,
        userId: owner.id,
        toolName: "cli_tool_call",
        actionHash: actionHash({ tool: "cli_tool_call", args: { app: "fixture", action: "echo", args: { message: "A" } }, turnId: "t1", toolCallId: "c1" }),
        risk: "high",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      store.decideApproval(chatApproval.id, owner.tenantId, owner.id, "approve");
      const chatRes = await hono.request("/cli-tools/invoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app: "fixture", action: "echo", args: { message: "A" }, approvalId: chatApproval.id }),
      });
      assert.equal(chatRes.status, 403);
      assert.equal(((await chatRes.json()) as { error?: string }).error, "approval_payload_mismatch");
      assert.equal(store.getApproval(chatApproval.id)?.status, "approved");
    } finally {
      store.close();
      if (previousRoot === undefined) delete process.env.GRIHA_CLI_ROOT;
      else process.env.GRIHA_CLI_ROOT = previousRoot;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
