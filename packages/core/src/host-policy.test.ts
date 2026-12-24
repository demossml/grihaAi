import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { HostPolicyError, hostCliRoot, requiredHostScope, resolveHostPath, sanitizeHostEnv, scopeAllowsHostTool } from "./host-policy.js";

describe("host policy", () => {
  it("allows paths inside the workspace and rejects protected or outside paths", () => {
    const allowed = resolveHostPath(path.join(process.cwd(), "package.json"), {});
    assert.equal(allowed, path.resolve(process.cwd(), "package.json"));
    assert.throws(() => resolveHostPath("/etc/passwd", {}), (error: unknown) => error instanceof HostPolicyError && error.code === "path_outside_allowed_roots");
    assert.throws(() => resolveHostPath(path.join(process.cwd(), ".env"), {}), (error: unknown) => error instanceof HostPolicyError && error.code === "protected_path");
    assert.throws(() => resolveHostPath(path.join(os.homedir(), ".ssh", "id_rsa"), {}), (error: unknown) => error instanceof HostPolicyError && error.code === "protected_path");
  });

  it("strips secrets from host exec environments", () => {
    const env = sanitizeHostEnv({
      PATH: "/usr/bin",
      HOME: "/home/test",
      DEEPSEEK_API_KEY: "secret",
      GRIHA_MASTER_KEY: "secret",
      SAFE_VALUE: "x",
    });
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.HOME, "/home/test");
    assert.equal(env.DEEPSEEK_API_KEY, undefined);
    assert.equal(env.GRIHA_MASTER_KEY, undefined);
    assert.equal(env.SAFE_VALUE, undefined);
  });

  it("maps host tools to scopes", () => {
    assert.equal(scopeAllowsHostTool(["read"], "host_exec"), false);
    assert.equal(scopeAllowsHostTool(["host:exec"], "host_exec"), true);
    assert.equal(scopeAllowsHostTool(["host:read"], "host_read_file"), true);
    assert.equal(scopeAllowsHostTool(["*"], "host_self_apply"), true);
    assert.equal(scopeAllowsHostTool(undefined, "host_exec"), true);
  });

  it("maps CLI tools to host scopes and protects the CLI root", () => {
    assert.equal(requiredHostScope("cli_install_prepare"), "host:install");
    assert.equal(requiredHostScope("cli_install_apply"), "host:install");
    assert.equal(requiredHostScope("cli_tool_register"), "host:install");
    assert.equal(requiredHostScope("cli_tools_list"), "host:read");
    assert.equal(requiredHostScope("cli_tool_call"), "host:exec");
    assert.equal(requiredHostScope("cli_ytdlp_download"), "host:exec");
    assert.equal(scopeAllowsHostTool(["host:install"], "cli_install_apply"), true);
    assert.equal(scopeAllowsHostTool(["read"], "cli_install_apply"), false);
    assert.equal(scopeAllowsHostTool(["host:exec"], "cli_ytdlp_download"), true);
    const root = hostCliRoot({});
    assert.throws(
      () => resolveHostPath(path.join(root, "apps", "fixture", "bin", "fixture"), {}),
      (error: unknown) => error instanceof HostPolicyError && error.code === "protected_path",
    );
  });
});
