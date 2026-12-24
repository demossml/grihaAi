import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CliToolError } from "./types.js";
import { downloadBuffer, parseGitHubUrl, parseNpmSpec, resolveCliSource } from "./source.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain" } });
}

describe("CLI source resolution", () => {
  it("parses GitHub repo and release URLs", () => {
    assert.deepEqual(parseGitHubUrl("https://github.com/acme/fixture"), { owner: "acme", repo: "fixture" });
    assert.deepEqual(parseGitHubUrl("https://github.com/acme/fixture/releases/tag/v1.2.3"), { owner: "acme", repo: "fixture", ref: "v1.2.3" });
    assert.throws(() => parseGitHubUrl("https://example.com/acme/fixture"), (error: unknown) => error instanceof CliToolError && error.code === "cli_source_unsupported");
  });

  it("parses npm package specs including scoped packages", () => {
    assert.deepEqual(parseNpmSpec("npm:fixture-cli"), { name: "fixture-cli" });
    assert.deepEqual(parseNpmSpec("npm:fixture-cli@1.2.3"), { name: "fixture-cli", version: "1.2.3" });
    assert.deepEqual(parseNpmSpec("npm:@acme/fixture@2.0.0"), { name: "@acme/fixture", version: "2.0.0" });
  });

  it("selects the matching GitHub release asset and verifies checksum", async () => {
    const hash = "a".repeat(64);
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/fixture")) return jsonResponse({ full_name: "acme/fixture", default_branch: "main" });
      if (url.includes("/releases/latest")) {
        return jsonResponse({
          tag_name: "v1.2.3",
          assets: [
            { name: "fixture-darwin-arm64.tar.gz", browser_download_url: "https://github.com/acme/fixture/releases/download/v1.2.3/fixture-darwin-arm64.tar.gz" },
            { name: "fixture-linux-x64.tar.gz", browser_download_url: "https://github.com/acme/fixture/releases/download/v1.2.3/fixture-linux-x64.tar.gz", size: 123 },
            { name: "checksums.txt", browser_download_url: "https://github.com/acme/fixture/releases/download/v1.2.3/checksums.txt" },
          ],
        });
      }
      if (url.endsWith("checksums.txt")) return textResponse(`${hash}  fixture-linux-x64.tar.gz\n`);
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const resolved = await resolveCliSource({ url: "https://github.com/acme/fixture", platform: "linux", arch: "x64", libc: "glibc", fetchImpl });
    assert.equal(resolved.slug, "fixture");
    assert.equal(resolved.version, "1.2.3");
    assert.equal(resolved.assetName, "fixture-linux-x64.tar.gz");
    assert.equal(resolved.checksumType, "sha256");
    assert.equal(resolved.checksum, hash);
    assert.deepEqual(resolved.warnings, []);
  });

  it("refuses ambiguous assets and warns on missing checksum", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/fixture")) return jsonResponse({ full_name: "acme/fixture" });
      if (url.includes("/releases/latest")) {
        return jsonResponse({
          tag_name: "v1",
          assets: [
            { name: "fixture-linux-x64.tar.gz", browser_download_url: "https://github.com/acme/fixture/releases/download/v1/fixture-linux-x64.tar.gz" },
            { name: "fixture-linux-x64.zip", browser_download_url: "https://github.com/acme/fixture/releases/download/v1/fixture-linux-x64.zip" },
          ],
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const ambiguousFetch = fetchImpl;
    await assert.rejects(
      () => resolveCliSource({ url: "https://github.com/acme/fixture", platform: "linux", arch: "x64", libc: "glibc", fetchImpl: ambiguousFetch }),
      (error: unknown) => error instanceof CliToolError && error.code === "cli_asset_ambiguous",
    );
    const singleFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/fixture")) return jsonResponse({ full_name: "acme/fixture" });
      if (url.includes("/releases/latest")) {
        return jsonResponse({
          tag_name: "v1",
          assets: [{ name: "fixture-linux-x64.tar.gz", browser_download_url: "https://github.com/acme/fixture/releases/download/v1/fixture-linux-x64.tar.gz" }],
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const resolved = await resolveCliSource({ url: "https://github.com/acme/fixture", platform: "linux", arch: "x64", libc: "glibc", fetchImpl: singleFetch });
    assert.equal(resolved.checksumType, "none");
    assert.ok(resolved.warnings.includes("no_checksum"));
  });

  it("blocks downloads from untrusted hosts", async () => {
    await assert.rejects(
      () => downloadBuffer({ url: "https://evil.example/tool.tar.gz", maxBytes: 1024 }),
      (error: unknown) => error instanceof CliToolError && error.code === "cli_download_untrusted_host",
    );
  });

  it("does not silently fall back to latest when the requested npm version is missing", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://registry.npmjs.org/fixture-cli")) {
        return jsonResponse({
          "dist-tags": { latest: "1.0.0" },
          versions: {
            "1.0.0": {
              name: "fixture-cli",
              version: "1.0.0",
              bin: { fixture: "bin/cli.js" },
              dist: { tarball: "https://registry.npmjs.org/fixture-cli/-/fixture-cli-1.0.0.tgz", integrity: "sha512-AAAA" },
            },
          },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    await assert.rejects(
      () => resolveCliSource({ url: "npm:fixture-cli@9.9.9", platform: "linux", arch: "x64", libc: "glibc", fetchImpl }),
      (error: unknown) => error instanceof CliToolError && error.code === "cli_package_not_found",
    );
  });

  it("picks the highest semver when npm latest tag is absent", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://registry.npmjs.org/fixture-cli")) {
        return jsonResponse({
          versions: {
            "9.0.0": { name: "fixture-cli", version: "9.0.0", bin: { fixture: "bin/cli.js" }, dist: { tarball: "https://registry.npmjs.org/fixture-cli/-/fixture-cli-9.0.0.tgz", integrity: "sha512-AAAA" } },
            "10.0.0": { name: "fixture-cli", version: "10.0.0", bin: { fixture: "bin/cli.js" }, dist: { tarball: "https://registry.npmjs.org/fixture-cli/-/fixture-cli-10.0.0.tgz", integrity: "sha512-AAAA" } },
          },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const resolved = await resolveCliSource({ url: "npm:fixture-cli", platform: "linux", arch: "x64", libc: "glibc", fetchImpl });
    assert.equal(resolved.version, "10.0.0");
  });

  it("rejects plain http downloads", async () => {
    await assert.rejects(
      () => downloadBuffer({ url: "http://github.com/tool.tar.gz", maxBytes: 1024 }),
      (error: unknown) => error instanceof CliToolError && error.code === "cli_source_unsupported",
    );
  });

  it("enforces the download limit while streaming without content-length", async () => {
    const fetchImpl = (async () => new Response("1234567890", { status: 200 })) as typeof fetch;
    await assert.rejects(
      () => downloadBuffer({ url: "https://github.com/tool.tar.gz", fetchImpl, maxBytes: 4 }),
      (error: unknown) => error instanceof CliToolError && error.code === "cli_download_too_large",
    );
  });

  it("resolves npm packages through registry tarballs with SRI", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://registry.npmjs.org/fixture-cli")) {
        return jsonResponse({
          "dist-tags": { latest: "1.0.0" },
          versions: {
            "1.0.0": {
              name: "fixture-cli",
              version: "1.0.0",
              bin: { fixture: "bin/cli.js" },
              dist: { tarball: "https://registry.npmjs.org/fixture-cli/-/fixture-cli-1.0.0.tgz", integrity: "sha512-AAAA" },
            },
          },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const resolved = await resolveCliSource({ url: "npm:fixture-cli", platform: "linux", arch: "x64", libc: "glibc", fetchImpl });
    assert.equal(resolved.sourceKind, "npm");
    assert.equal(resolved.slug, "fixture-cli");
    assert.equal(resolved.version, "1.0.0");
    assert.equal(resolved.checksumType, "sri");
    assert.equal(resolved.assetName, "fixture-cli-1.0.0.tgz");
  });
});
