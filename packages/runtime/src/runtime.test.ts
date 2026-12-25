import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildBwrapInvocation,
  buildContainerInvocation,
  buildSeatbeltProfile,
  defaultSandboxPolicy,
  policyAllowsWrite,
  RuntimeManager,
  SandboxPolicyError,
  normalizeSandboxPolicy,
} from "./index.js";

describe("sandbox policy", () => {
  const workspace = path.resolve("/tmp/griha-workspace");
  const policy = defaultSandboxPolicy(workspace);

  it("defaults to workspace-write with denied network", () => {
    assert.equal(policy.mode, "workspace_write");
    assert.equal(policy.network.mode, "deny");
    assert.ok(policyAllowsWrite(policy, path.join(workspace, "file.txt")));
    assert.equal(policyAllowsWrite(policy, "/etc/passwd"), false);
    assert.equal(policyAllowsWrite(policy, "/tmp/outside.txt"), false);
  });

  it("read_only denies workspace writes and credentials deny paths always win", () => {
    const ro = normalizeSandboxPolicy({ ...policy, mode: "read_only" });
    assert.equal(policyAllowsWrite(ro, path.join(workspace, "file.txt")), false);
    const secret = path.join(workspace, ".env");
    const protectedPolicy = normalizeSandboxPolicy({ ...policy, credentialDenyPaths: [secret] });
    assert.equal(policyAllowsWrite(protectedPolicy, secret), false);
    assert.equal(policyAllowsWrite(protectedPolicy, path.join(workspace, "ok.txt")), true);
  });

  it("rejects empty workspace roots", () => {
    assert.throws(() => normalizeSandboxPolicy({ ...policy, workspaceRoots: [] }), SandboxPolicyError);
  });

  it("builders emit deny-network and resource limits", () => {
    const request = { policy, binaryPath: "/usr/bin/tool", argv: ["arg"], cwd: workspace, env: { PATH: "/usr/bin", SECRET_TOKEN: "x" } };
    const docker = buildContainerInvocation(request, "node:22-bookworm-slim");
    assert.ok(docker.args.includes("--network"));
    assert.ok(docker.args.includes("none"));
    assert.ok(docker.args.includes("--cap-drop"));
    assert.equal(docker.args.includes("SECRET_TOKEN=x"), false);
    const bwrap = buildBwrapInvocation(request);
    assert.ok(bwrap.args.includes("--unshare-net"));
    assert.ok(bwrap.args.includes("--die-with-parent"));
    const profile = buildSeatbeltProfile(policy);
    assert.match(profile, /deny default/);
    assert.match(profile, /deny network/);
  });

  it("refuses host backend in enforce mode unless explicitly allowed", async () => {
    const manager = new RuntimeManager({ env: { PATH: "" } });
    const result = await manager.execute({
      policy: { ...policy, mode: "read_only" },
      backend: "host",
      binaryPath: process.execPath,
      argv: ["-e", "console.log('ok')"],
      cwd: workspace,
      env: { PATH: "" },
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "sandbox_unavailable");
  });

  it("runs host command only with explicit host policy or fallback", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-runtime-"));
    try {
      const hostPolicy = defaultSandboxPolicy(tempDir, { mode: "host" });
      const manager = new RuntimeManager({ env: { ...process.env, PATH: process.env.PATH ?? "" } });
      const result = await manager.execute({
        policy: hostPolicy,
        backend: "host",
        binaryPath: process.execPath,
        argv: ["-e", "process.stdout.write('hello-runtime')"],
        cwd: tempDir,
        env: { ...process.env, PATH: process.env.PATH ?? "" },
      });
      assert.equal(result.ok, true);
      assert.equal(result.stdout, "hello-runtime");
      assert.equal(result.backend, "host");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
