import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { createCliToolService } from "./cli-tools.js";

function tarEntry(name: string, content: Buffer, mode = 0o755): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const padding = Buffer.alloc(Math.ceil(content.length / 512) * 512 - content.length);
  return Buffer.concat([header, content, padding]);
}

function fixtureBinary(version: string): Buffer {
  const script = `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("fixture ${version}"); process.exit(0); }
if (process.argv.includes("--help")) { console.log("fixture help"); process.exit(0); }
console.log(JSON.stringify({ argv: process.argv.slice(2), secret: process.env.FIXTURE_TOKEN || null }));
`;
  return Buffer.from(script, "utf8");
}

function fixtureArchive(version: string): Buffer {
  const tar = Buffer.concat([tarEntry("bin/fixture", fixtureBinary(version)), Buffer.alloc(1024)]);
  return gzipSync(tar);
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function makeReleaseFetch(state: { version: string; archive: Buffer; digest?: string; repo?: string }): typeof fetch {
  const repo = state.repo ?? "acme/fixture";
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith(`/repos/${repo}`)) {
      return new Response(JSON.stringify({ full_name: repo }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/releases/latest") || url.includes("/releases/tags/")) {
      const assetUrl = `https://github.com/${repo}/releases/download/v${state.version}/fixture-linux-x64.tar.gz`;
      return new Response(
        JSON.stringify({
          tag_name: `v${state.version}`,
          assets: [{ name: "fixture-linux-x64.tar.gz", browser_download_url: assetUrl, digest: `sha256:${state.digest ?? sha256(state.archive)}` }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("fixture-linux-x64.tar.gz")) {
      return new Response(state.archive, { status: 200, headers: { "content-type": "application/octet-stream" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
}

function setup(now?: () => Date) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-test-"));
  const store = openSecretaryStore(":memory:");
  const owner = store.ensureOwner("777000111", "Owner");
  const state = { version: "1.0.0", archive: fixtureArchive("1.0.0"), digest: undefined as string | undefined };
  const cliRoot = path.join(root, "cli");
  const service = createCliToolService(store, undefined, {
    fetchImpl: makeReleaseFetch(state),
    env: {},
    cliRoot,
    platform: "linux",
    arch: "x64",
    libc: "glibc",
    ...(now ? { now } : {}),
  });
  const ownerRef = { tenantId: owner.tenantId, userId: owner.id };
  return {
    root,
    cliRoot,
    store,
    owner,
    ownerRef,
    state,
    service,
    cleanup() {
      store.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

const FIXTURE_MANIFEST = {
  schemaVersion: 1,
  app: "fixture",
  displayName: "Fixture",
  config: [{ key: "token", env: "FIXTURE_TOKEN", secretRef: "secret:FIXTURE_TOKEN", required: false }],
  actions: [
    {
      name: "cli_fixture_echo",
      description: "Echo a message as JSON.",
      parameters: {
        type: "object",
        properties: { message: { type: "string", maxLength: 100 } },
        required: ["message"],
        additionalProperties: false,
      },
      argv: [{ param: "message", positional: true, after: "--" }],
      cwd: "run",
      risk: "low",
      write: false,
      requiresApproval: false,
      timeoutMs: 10000,
      output: { format: "text", maxBytes: 8192 },
    },
  ],
};

describe("CLI tool service", () => {
  it("installs from GitHub release, registers manifest and invokes with isolated secrets", async () => {
    const ctx = setup();
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      assert.equal(prepared.plan.app, "fixture");
      assert.equal(prepared.plan.version, "1.0.0");
      assert.equal(prepared.plan.checksumType, "sha256");

      const applied = await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash });
      assert.equal(applied.ok, true);
      assert.equal(applied.manifestRegistered, false);
      assert.equal(applied.status, "awaiting_manifest");

      const inspected = await ctx.service.inspect(ctx.ownerRef, { app: "fixture" });
      assert.equal(inspected.ok, true);
      assert.match(String(inspected.versionOutput), /fixture 1\.0\.0/);
      assert.match(String(inspected.help), /fixture help/);

      const registered = await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST });
      assert.equal(registered.ok, true);
      assert.equal(registered.manifestHash?.toString().length, 64);

      const listed = ctx.service.list(ctx.ownerRef) as { ok: boolean; apps: Array<{ app: string; enabled: boolean; actions: Array<{ name: string }> }> };
      assert.equal(listed.apps[0]?.app, "fixture");
      assert.equal(listed.apps[0]?.enabled, true);
      assert.equal(listed.apps[0]?.actions[0]?.name, "cli_fixture_echo");

      const descriptors = ctx.service.toolDescriptors(ctx.ownerRef);
      assert.equal(descriptors[0]?.toolName, "cli_fixture_echo");
      assert.equal(descriptors[0]?.risk, "low");

      const invoked = await ctx.service.invoke(ctx.ownerRef, { toolName: "cli_fixture_echo", args: { message: "hello" } });
      assert.equal(invoked.ok, true, JSON.stringify(invoked));
      assert.match(String(invoked.stdout), /"argv":\["--","hello"\]/);
      assert.match(String(invoked.stdout), /"secret":null/);

      const vault = new AppSecretVault(ctx.store, Buffer.alloc(32, 7));
      vault.save({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, name: "FIXTURE_TOKEN", value: "super-secret-token-value" });
      const secretService = createCliToolService(ctx.store, vault, {
        fetchImpl: makeReleaseFetch(ctx.state),
        env: {},
        cliRoot: ctx.cliRoot,
        platform: "linux",
        arch: "x64",
        libc: "glibc",
      });
      const withSecret = await secretService.invoke(ctx.ownerRef, { toolName: "cli_fixture_echo", args: { message: "secret" } });
      assert.equal(withSecret.ok, true);
      assert.doesNotMatch(String(withSecret.stdout), /super-secret-token-value/);
      assert.match(String(withSecret.stdout), /\[redacted\]/);

      // Tampering with the installed binary is detected before execution.
      const app = ctx.store.getCliAppBySlug(ctx.owner.tenantId, ctx.owner.id, "fixture");
      const version = app?.activeVersionId ? ctx.store.getCliAppVersion(app.activeVersionId) : null;
      assert.ok(version?.binaryRelpath);
      const binaryFile = path.join(version!.installDir, version!.binaryRelpath!);
      fs.chmodSync(binaryFile, 0o700);
      fs.writeFileSync(binaryFile, "#!/bin/sh\necho tampered\n", "utf8");
      const tampered = await ctx.service.invoke(ctx.ownerRef, { toolName: "cli_fixture_echo", args: { message: "x" } });
      assert.equal(tampered.ok, false);
      assert.equal(tampered.error, "cli_binary_tampered");
      const tamperedInspect = await ctx.service.inspect(ctx.ownerRef, { app: "fixture" });
      assert.equal(tamperedInspect.ok, false);
      assert.equal(tamperedInspect.error, "cli_binary_tampered");
    } finally {
      ctx.cleanup();
    }
  });

  it("rejects checksum mismatch and plan hash mismatch", async () => {
    const ctx = setup();
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      const wrongHash = await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: "0".repeat(64) });
      assert.equal(wrongHash.ok, false);
      assert.equal(wrongHash.error, "cli_plan_hash_mismatch");

      ctx.state.digest = "b".repeat(64);
      const bad = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(bad.ok, true);
      if (!bad.ok) return;
      const failed = await ctx.service.applyInstall(ctx.ownerRef, { planId: bad.plan.planId, planHash: bad.plan.planHash });
      assert.equal(failed.ok, false);
      assert.equal(failed.error, "cli_checksum_mismatch");
    } finally {
      ctx.cleanup();
    }
  });

  it("returns a clear error when the checksum is missing unless explicitly allowed", async () => {
    const ctx = setup();
    try {
      const fetchImpl = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/repos/acme/fixture")) return new Response(JSON.stringify({ full_name: "acme/fixture" }), { status: 200 });
        if (url.includes("/releases/latest")) {
          return new Response(JSON.stringify({
            tag_name: "v1.0.0",
            assets: [{ name: "fixture-linux-x64.tar.gz", browser_download_url: "https://github.com/acme/fixture/releases/download/v1.0.0/fixture-linux-x64.tar.gz" }],
          }), { status: 200 });
        }
        if (url.endsWith("fixture-linux-x64.tar.gz")) return new Response(ctx.state.archive, { status: 200 });
        throw new Error(`unexpected fetch ${url}`);
      }) as typeof fetch;
      const service = createCliToolService(ctx.store, undefined, { fetchImpl, env: {}, cliRoot: ctx.cliRoot, platform: "linux", arch: "x64", libc: "glibc" });
      const prepared = await service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      assert.equal(prepared.plan.checksumType, "none");
      assert.ok(prepared.plan.warnings.includes("no_checksum"));
      const result = await service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash });
      assert.equal(result.ok, false);
      assert.equal(result.error, "cli_checksum_missing");
      const allowed = await service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash, allowUnverified: true });
      assert.equal(allowed.ok, true);
      assert.equal(allowed.manifestRegistered, false);
    } finally {
      ctx.cleanup();
    }
  });

  it("rejects an expired install plan", async () => {
    let current = new Date("2026-12-24T10:00:00.000Z");
    const ctx = setup(() => current);
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      current = new Date("2026-12-24T11:00:00.000Z");
      const expired = await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash });
      assert.equal(expired.ok, false);
      assert.equal(expired.error, "cli_plan_expired");
    } finally {
      ctx.cleanup();
    }
  });

  it("updates to a new version and rolls back to the previous one", async () => {
    const ctx = setup();
    try {
      const first = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(first.ok, true);
      if (!first.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: first.plan.planId, planHash: first.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);

      ctx.state.version = "2.0.0";
      ctx.state.archive = fixtureArchive("2.0.0");
      ctx.state.digest = undefined;
      const update = await ctx.service.update(ctx.ownerRef, { app: "fixture" });
      assert.equal(update.ok, true);
      const plan = (update as { plan?: { planId: string; planHash: string; kind: string; version: string } }).plan;
      assert.equal(plan?.kind, "update");
      assert.equal(plan?.version, "2.0.0");
      const applied = await ctx.service.applyInstall(ctx.ownerRef, { planId: plan!.planId, planHash: plan!.planHash });
      assert.equal(applied.ok, true);
      assert.equal(applied.manifestRegistered, true);
      const listed = ctx.service.list(ctx.ownerRef) as { apps: Array<{ version: string }> };
      assert.equal(listed.apps[0]?.version, "2.0.0");

      const rollback = ctx.service.rollback(ctx.ownerRef, { app: "fixture" });
      assert.equal(rollback.ok, true);
      assert.equal(rollback.version, "1.0.0");
      const after = ctx.service.list(ctx.ownerRef) as { apps: Array<{ version: string; enabled: boolean }> };
      assert.equal(after.apps[0]?.version, "1.0.0");
      assert.equal(after.apps[0]?.enabled, true);
    } finally {
      ctx.cleanup();
    }
  });

  it("refuses invocation from a different runtime host", async () => {
    const ctx = setup();
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);
      const otherHost = createCliToolService(ctx.store, undefined, { env: {}, cliRoot: ctx.cliRoot, platform: "linux", arch: "x64", libc: "glibc", hostId: "other-host" });
      const result = await otherHost.invoke(ctx.ownerRef, { toolName: "cli_fixture_echo", args: { message: "x" } });
      assert.equal(result.ok, false);
      assert.equal(result.error, "cli_host_mismatch");
    } finally {
      ctx.cleanup();
    }
  });

  it("rejects secret rebinding and arbitrary secretRef values in config", async () => {
    const ctx = setup();
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);

      const rebound = ctx.service.configure(ctx.ownerRef, { app: "fixture", config: { token: "secret:OTHER_TOKEN" } });
      assert.equal(rebound.ok, false);
      assert.equal(rebound.error, "cli_config_invalid");
      const declared = ctx.service.configure(ctx.ownerRef, { app: "fixture", config: { token: "secret:FIXTURE_TOKEN" } });
      assert.equal(declared.ok, true);

      const plainFieldManifest = {
        ...FIXTURE_MANIFEST,
        config: [{ key: "mode", env: "MODE", value: "plain" }],
      };
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: plainFieldManifest })).ok, true);
      const smuggled = ctx.service.configure(ctx.ownerRef, { app: "fixture", config: { mode: "secret:OTHER_TOKEN" } });
      assert.equal(smuggled.ok, false);
      assert.equal(smuggled.error, "cli_config_invalid");
    } finally {
      ctx.cleanup();
    }
  });

  it("rejects mutations on a different runtime host", async () => {
    const ctx = setup();
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);
      const otherHost = createCliToolService(ctx.store, undefined, { env: {}, cliRoot: ctx.cliRoot, platform: "linux", arch: "x64", libc: "glibc", hostId: "other-host", fetchImpl: makeReleaseFetch(ctx.state) });
      assert.equal(otherHost.rollback(ctx.ownerRef, { app: "fixture" }).error, "cli_host_mismatch");
      assert.equal(otherHost.remove(ctx.ownerRef, { app: "fixture" }).error, "cli_host_mismatch");
      assert.equal(otherHost.setEnabled(ctx.ownerRef, { app: "fixture" }, true).error, "cli_host_mismatch");
      assert.equal(otherHost.configure(ctx.ownerRef, { app: "fixture", config: {} }).error, "cli_host_mismatch");
      assert.equal((await otherHost.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).error, "cli_host_mismatch");
      assert.equal((await otherHost.update(ctx.ownerRef, { app: "fixture" })).error, "cli_host_mismatch");
      const prep = await otherHost.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prep.ok, false);
      if (!prep.ok) assert.equal(prep.error, "cli_host_mismatch");
    } finally {
      ctx.cleanup();
    }
  });

  it("preserves disabled state across update/rollback and rejects actions on removed apps", async () => {
    const ctx = setup();
    try {
      const first = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(first.ok, true);
      if (!first.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: first.plan.planId, planHash: first.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);
      assert.equal(ctx.service.setEnabled(ctx.ownerRef, { app: "fixture" }, false).ok, true);

      ctx.state.version = "2.0.0";
      ctx.state.archive = fixtureArchive("2.0.0");
      ctx.state.digest = undefined;
      const update = await ctx.service.update(ctx.ownerRef, { app: "fixture" });
      assert.equal(update.ok, true);
      const plan = (update as { plan?: { planId: string; planHash: string } }).plan;
      const applied = await ctx.service.applyInstall(ctx.ownerRef, { planId: plan!.planId, planHash: plan!.planHash });
      assert.equal(applied.ok, true);
      assert.equal(applied.status, "disabled");
      const rolled = ctx.service.rollback(ctx.ownerRef, { app: "fixture" });
      assert.equal(rolled.ok, true);
      assert.equal(rolled.enabled, false);

      assert.equal(ctx.service.remove(ctx.ownerRef, { app: "fixture" }).ok, true);
      const reenable = ctx.service.setEnabled(ctx.ownerRef, { app: "fixture" }, true);
      assert.equal(reenable.ok, false);
      assert.equal(reenable.error, "cli_app_removed");
      const register = await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST });
      assert.equal(register.ok, false);
      assert.equal(register.error, "cli_app_removed");
    } finally {
      ctx.cleanup();
    }
  });

  it("reinstalls a previous version directory without failing or duplicating version rows", async () => {
    const ctx = setup();
    try {
      const first = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(first.ok, true);
      if (!first.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: first.plan.planId, planHash: first.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);
      ctx.state.version = "2.0.0";
      ctx.state.archive = fixtureArchive("2.0.0");
      ctx.state.digest = undefined;
      const update = (await ctx.service.update(ctx.ownerRef, { app: "fixture" })) as { plan?: { planId: string; planHash: string } };
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: update.plan!.planId, planHash: update.plan!.planHash })).ok, true);
      assert.equal((ctx.service.rollback(ctx.ownerRef, { app: "fixture" }) as { version?: string }).version, "1.0.0");

      const again = (await ctx.service.update(ctx.ownerRef, { app: "fixture" })) as { ok: boolean; plan?: { planId: string; planHash: string; version?: string } };
      assert.equal(again.ok, true);
      assert.equal(again.plan?.version, "2.0.0");
      const reinstall = await ctx.service.applyInstall(ctx.ownerRef, { planId: again.plan!.planId, planHash: again.plan!.planHash });
      assert.equal(reinstall.ok, true);
      const app = ctx.store.getCliAppBySlug(ctx.owner.tenantId, ctx.owner.id, "fixture");
      assert.equal(ctx.store.listCliAppVersions(app!.id).length, 2);
    } finally {
      ctx.cleanup();
    }
  });

  it("requires manifest re-approval when rollback changes the action contract", async () => {
    const ctx = setup();
    try {
      const first = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(first.ok, true);
      if (!first.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: first.plan.planId, planHash: first.plan.planHash })).ok, true);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);
      ctx.state.version = "2.0.0";
      ctx.state.archive = fixtureArchive("2.0.0");
      ctx.state.digest = undefined;
      const update = (await ctx.service.update(ctx.ownerRef, { app: "fixture" })) as { plan?: { planId: string; planHash: string } };
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: update.plan!.planId, planHash: update.plan!.planHash })).ok, true);

      const changed = {
        ...FIXTURE_MANIFEST,
        actions: [
          FIXTURE_MANIFEST.actions[0]!,
          { ...FIXTURE_MANIFEST.actions[0]!, name: "cli_fixture_echo2", description: "Second echo action." },
        ],
      };
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: changed })).ok, true);
      const rolled = ctx.service.rollback(ctx.ownerRef, { app: "fixture" });
      assert.equal(rolled.ok, true);
      assert.equal(rolled.manifestApprovalRequired, true);
      assert.equal(rolled.enabled, false);
      const listed = ctx.service.list(ctx.ownerRef) as { apps: Array<{ status: string; enabled: boolean; version: string }> };
      assert.equal(listed.apps[0]?.status, "awaiting_manifest");
      assert.equal(listed.apps[0]?.enabled, false);
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: FIXTURE_MANIFEST })).ok, true);
    } finally {
      ctx.cleanup();
    }
  });

  it("rejects tool-name collisions across different CLI apps", async () => {
    const ctx = setup();
    try {
      const prepared = await ctx.service.prepareInstall(ctx.ownerRef, { url: "https://github.com/acme/fixture" });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;
      assert.equal((await ctx.service.applyInstall(ctx.ownerRef, { planId: prepared.plan.planId, planHash: prepared.plan.planHash })).ok, true);
      const firstManifest = {
        ...FIXTURE_MANIFEST,
        actions: [{ ...FIXTURE_MANIFEST.actions[0]!, name: "cli_fixture_echo_x", description: "Echo x through fixture." }],
      };
      assert.equal((await ctx.service.registerManifest(ctx.ownerRef, { app: "fixture", manifest: firstManifest })).ok, true);

      const secondSlug = "fixture_echo";
      const installDir = path.join(ctx.cliRoot, "apps", secondSlug, "1.0.0");
      fs.mkdirSync(path.join(installDir, "bin"), { recursive: true });
      const binary = path.join(installDir, "bin", "fixture-echo");
      fs.writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      const secondApp = ctx.store.createCliApp({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        hostId: ctx.service.getHostId(),
        slug: secondSlug,
        displayName: "Fixture Echo",
        sourceKind: "github_release",
        sourceUrl: "https://github.com/acme/fixture-echo",
        enabled: false,
        status: "awaiting_manifest",
        config: {},
      });
      const secondVersion = ctx.store.createCliAppVersion({
        appId: secondApp.id,
        version: "1.0.0",
        installDir,
        binaryRelpath: "bin/fixture-echo",
        binarySha256: sha256(fs.readFileSync(binary)),
        status: "active",
      });
      ctx.store.updateCliApp(secondApp.id, ctx.owner.tenantId, ctx.owner.id, { activeVersionId: secondVersion.id, status: "awaiting_manifest" });
      const collidingManifest = {
        schemaVersion: 1,
        app: secondSlug,
        displayName: "Fixture Echo",
        actions: [{ ...FIXTURE_MANIFEST.actions[0]!, name: "cli_fixture_echo_x", description: "Echo x through second app." }],
      };
      const registered = await ctx.service.registerManifest(ctx.ownerRef, { app: secondSlug, manifest: collidingManifest });
      assert.equal(registered.ok, false);
      assert.equal(registered.error, "cli_tool_name_collision");
    } finally {
      ctx.cleanup();
    }
  });
});
