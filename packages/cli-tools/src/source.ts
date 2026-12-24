import { CliToolError } from "./types.js";
import { hashJson, normalizeSlug } from "./hash.js";
import { validateManifest } from "./manifest.js";
import { getRecipeForRepo, getRecipeForSlug, type CliRecipe } from "./recipes.js";

export interface SourceResolutionInput {
  url: string;
  ref?: string;
  platform?: NodeJS.Platform | string;
  arch?: string;
  libc?: string;
  fetchImpl?: typeof fetch;
  githubToken?: string;
  hostId?: string;
}

export interface SourceResolution {
  sourceKind: "github_release" | "npm" | "direct";
  sourceUrl: string;
  requestedRef?: string;
  resolvedRef?: string;
  resolvedCommit?: string;
  version: string;
  strategy: string;
  platform: string;
  arch: string;
  libc: string;
  assetName: string;
  assetUrl: string;
  binaryHints?: string[];
  checksumType: "sha256" | "sri" | "none";
  checksum?: string;
  risk: "low" | "medium" | "high";
  warnings: string[];
  slug: string;
  displayName: string;
  description?: string;
  repoOwner?: string;
  repoName?: string;
  manifestJson?: string;
  manifestHash?: string;
}

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "registry.npmjs.org",
]);

export function allowedDownloadHost(hostname: string): boolean {
  return ALLOWED_DOWNLOAD_HOSTS.has(hostname.toLowerCase());
}

export async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: "follow" });
  } catch (error) {
    if (controller.signal.aborted) throw new CliToolError("cli_download_timeout", `request timed out: ${url}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function assertHttpsAllowedHost(rawUrl: string, allowed: ReadonlySet<string>): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CliToolError("cli_source_unsupported", "invalid download URL");
  }
  if (parsed.protocol !== "https:") {
    throw new CliToolError("cli_source_unsupported", `unsupported download protocol: ${parsed.protocol}`);
  }
  if (!allowed.has(parsed.hostname.toLowerCase())) {
    throw new CliToolError("cli_download_untrusted_host", `download host is not allowed: ${parsed.hostname}`);
  }
  return parsed;
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new CliToolError("cli_download_too_large", `download is larger than ${maxBytes} bytes`, { bytes: buffer.length });
    return buffer;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore cancel errors */
        }
        throw new CliToolError("cli_download_too_large", `download is larger than ${maxBytes} bytes`, { bytes: total });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function downloadBuffer(input: {
  url: string;
  fetchImpl?: typeof fetch;
  maxBytes: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  allowedHosts?: Set<string>;
}): Promise<{ buffer: Buffer; finalUrl: string; contentType?: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const allowed = input.allowedHosts ?? ALLOWED_DOWNLOAD_HOSTS;
  let currentUrl = input.url;
  for (let hop = 0; hop <= 5; hop += 1) {
    assertHttpsAllowedHost(currentUrl, allowed);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 60_000);
    timer.unref?.();
    try {
      const response = await fetchImpl(currentUrl, {
        method: "GET",
        headers: { "User-Agent": "griha-cli-tools/1.0", ...(input.headers ?? {}) },
        redirect: "manual",
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) throw new CliToolError("cli_download_failed", `redirect without location (HTTP ${response.status})`);
        try {
          await response.body?.cancel();
        } catch {
          /* ignore */
        }
        if (hop === 5) throw new CliToolError("cli_download_failed", "too many redirects during download");
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (!response.ok) {
        throw new CliToolError("cli_download_failed", `download failed with HTTP ${response.status}`, { status: response.status });
      }
      const finalUrl = response.url || currentUrl;
      const finalHost = new URL(finalUrl).hostname.toLowerCase();
      if (!allowed.has(finalHost)) throw new CliToolError("cli_download_untrusted_host", `redirected to untrusted host: ${finalHost}`);
      const contentLength = Number(response.headers.get("content-length") ?? "");
      if (Number.isFinite(contentLength) && contentLength > input.maxBytes) {
        throw new CliToolError("cli_download_too_large", `download is larger than ${input.maxBytes} bytes`, { contentLength });
      }
      const buffer = await readLimitedBody(response, input.maxBytes);
      const contentType = response.headers.get("content-type") ?? undefined;
      return { buffer, finalUrl, ...(contentType ? { contentType } : {}) };
    } catch (error) {
      if (error instanceof CliToolError) throw error;
      if (controller.signal.aborted) throw new CliToolError("cli_download_timeout", `request timed out: ${currentUrl}`);
      throw new CliToolError("cli_download_failed", `download failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new CliToolError("cli_download_failed", "too many redirects during download");
}

export function parseGitHubUrl(raw: string): { owner: string; repo: string; ref?: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new CliToolError("cli_source_unsupported", "invalid URL");
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "github.com") throw new CliToolError("cli_source_unsupported", "only github.com repository URLs are supported");
  const parts = parsed.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  const owner = parts[0] ?? "";
  const repoRaw = parts[1] ?? "";
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repoRaw)) {
    throw new CliToolError("cli_source_unsupported", "GitHub URL must point to a repository: https://github.com/owner/repo");
  }
  const repo = repoRaw.replace(/\.git$/i, "");
  if (!owner || !repo) throw new CliToolError("cli_source_unsupported", "GitHub repository owner/repo is required");
  let ref: string | undefined;
  if (parts[2] === "releases" && parts[3] === "tag" && parts[4]) ref = parts.slice(4).join("/");
  else if (parts[2] === "tree" && parts[3]) ref = parts.slice(3).join("/");
  else if (parts.length > 2 && !["releases", "issues", "pulls", "blob"].includes(parts[2]!)) {
    throw new CliToolError("cli_source_unsupported", "unsupported GitHub URL path");
  }
  return { owner, repo, ...(ref ? { ref } : {}) };
}

export function parseNpmSpec(raw: string): { name: string; version?: string } {
  const spec = raw.trim().replace(/^npm:/i, "");
  if (!spec) throw new CliToolError("cli_source_unsupported", "empty npm package specification");
  if (spec.startsWith("@")) {
    const slash = spec.indexOf("/");
    if (slash < 2) throw new CliToolError("cli_source_unsupported", "invalid scoped npm package");
    const at = spec.indexOf("@", slash);
    const name = at > 0 ? spec.slice(0, at) : spec;
    const version = at > 0 ? spec.slice(at + 1) : undefined;
    if (!/^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new CliToolError("cli_source_unsupported", "invalid npm package name");
    return { name, ...(version ? { version } : {}) };
  }
  const at = spec.startsWith("@") ? -1 : spec.indexOf("@");
  const name = at > 0 ? spec.slice(0, at) : spec;
  const version = at > 0 ? spec.slice(at + 1) : undefined;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new CliToolError("cli_source_unsupported", "invalid npm package name");
  return { name, ...(version ? { version } : {}) };
}

function githubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "griha-cli-tools/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJson<T>(fetchImpl: typeof fetch, url: string, headers: Record<string, string>, code: string): Promise<T> {
  let response: Response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, { method: "GET", headers }, 30_000);
  } catch (error) {
    if (error instanceof CliToolError) throw error;
    throw new CliToolError(code, `GitHub API request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    const message = response.status === 404 ? `${code}: not found` : response.status === 403 ? "GitHub API rate limit or access denied" : `GitHub API returned HTTP ${response.status}`;
    throw new CliToolError(code, message, { status: response.status });
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new CliToolError(code, "GitHub API returned invalid JSON");
  }
}

interface GitHubRelease {
  tag_name?: string;
  name?: string;
  prerelease?: boolean;
  draft?: boolean;
  target_commitish?: string;
  assets?: Array<{
    name?: string;
    browser_download_url?: string;
    digest?: string | null;
    size?: number;
  }>;
}

function platformTokens(platform: string): { match: RegExp; wrong: RegExp } {
  switch (platform) {
    case "darwin":
      return { match: /(darwin|macos|mac(?:os)?[-_]|osx|apple)/i, wrong: /(linux|windows|win32|win64|\.exe$)/i };
    case "win32":
      return { match: /(windows|win32|win64|\.exe$)/i, wrong: /(linux|darwin|macos|osx)/i };
    case "linux":
    default:
      return { match: /linux/i, wrong: /(darwin|macos|osx|windows|win32|win64|\.exe$)/i };
  }
}

function archTokens(arch: string): { match: RegExp; wrong: RegExp } {
  if (arch === "arm64" || arch === "aarch64") {
    return { match: /(aarch64|arm64)/i, wrong: /(x86_64|x64|amd64|x86-64|i386|i686|armv7|armhf)/i };
  }
  if (arch === "x64" || arch === "x86_64" || arch === "amd64") {
    return { match: /(x86_64|x64|amd64|x86-64)/i, wrong: /(aarch64|arm64|armv7|armhf|i386|i686)/i };
  }
  return { match: new RegExp(arch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), wrong: /(?!)/ };
}

function scoreAsset(name: string, input: { platform: string; arch: string; libc: string; recipe?: CliRecipe }): number {
  const lower = name.toLowerCase();
  if (lower.length > 200 || lower.includes("\0")) return -1;
  if (/(checksum|sha256|sha512|sha1sum|\.sig$|\.asc$|sbom)/i.test(lower)) return -1;
  if (/\.(deb|rpm|apk|msi|pkg|dmg|exe|msix)$/i.test(lower) && !(input.platform === "win32" && lower.endsWith(".exe"))) return -1;
  if (/(source\s*code|sources?\.(tar\.gz|tgz|zip))/.test(lower)) return -1;
  const os = platformTokens(input.platform);
  if (os.wrong.test(lower)) return -1;
  const arch = archTokens(input.arch);
  if (arch.wrong.test(lower)) return -1;
  if (input.libc === "glibc" && /musl/i.test(lower)) return -1;
  if (input.libc === "musl" && /(glibc|gnu)/i.test(lower)) return -1;
  let score = 1;
  if (os.match.test(lower)) score += 20;
  if (arch.match.test(lower)) score += 10;
  if (input.libc === "glibc" && /(gnu|glibc)/i.test(lower)) score += 3;
  if (input.libc === "musl" && /musl/i.test(lower)) score += 5;
  if (/(static)/i.test(lower)) score += 2;
  if (/(linux|darwin|macos|osx)/i.test(lower) && !os.match.test(lower)) return -1;
  if (/(x86_64|x64|amd64|aarch64|arm64)/i.test(lower) && !arch.match.test(lower)) return -1;
  if (input.recipe?.binaryHints.some((hint) => lower.includes(hint.toLowerCase()))) score += 15;
  if (/\.(tar\.gz|tgz|zip)$/i.test(lower)) score += 2;
  return score;
}

function extractShaFromChecksumText(text: string, assetName: string): string | undefined {
  const base = assetName.split("/").pop() ?? assetName;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const slash = line.lastIndexOf("/");
    const lineBase = slash >= 0 ? line.slice(slash + 1).trim() : line;
    const tokens = lineBase.split(/\s+/);
    if (tokens.length >= 2 && /^[a-f0-9]{64}$/i.test(tokens[0]!)) {
      const file = tokens.slice(1).join(" ").replace(/^\*/, "").trim();
      if (file === base) return tokens[0]!.toLowerCase();
    }
    const gnu = /^SHA256\s*\(([^)]+)\)\s*=\s*([a-f0-9]{64})$/i.exec(line);
    if (gnu && gnu[1] === base) return gnu[2]!.toLowerCase();
    if (tokens.length === 1 && /^[a-f0-9]{64}$/i.test(tokens[0]!)) {
      // checksum file named after the asset, or single-entry checksum
      if (/(checksum|sha256)/i.test(assetName)) return tokens[0]!.toLowerCase();
    }
  }
  return undefined;
}

async function resolveGitHub(input: SourceResolutionInput): Promise<SourceResolution> {
  const parsed = parseGitHubUrl(input.url);
  const requestedRef = input.ref?.trim() || parsed.ref;
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers = githubHeaders(input.githubToken);
  const platform = String(input.platform ?? process.platform);
  const arch = String(input.arch ?? process.arch);
  const libc = String(input.libc ?? (platform === "linux" ? "glibc" : ""));
  const repoInfo = await fetchJson<{ full_name?: string; default_branch?: string }>(
    fetchImpl,
    `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`,
    headers,
    "cli_repo_not_found",
  );
  const fullName = repoInfo.full_name || `${parsed.owner}/${parsed.repo}`;
  const [owner = parsed.owner, repo = parsed.repo] = fullName.split("/");
  const recipe = getRecipeForRepo(owner, repo);
  const releaseUrl = requestedRef
    ? `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(requestedRef)}`
    : `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
  const release = await fetchJson<GitHubRelease>(fetchImpl, releaseUrl, headers, "cli_release_not_found");
  if (release.draft) throw new CliToolError("cli_release_not_found", "latest release is a draft");
  const assets = (release.assets ?? []).filter((asset): asset is { name: string; browser_download_url: string; digest?: string | null; size?: number } =>
    Boolean(asset && typeof asset.name === "string" && typeof asset.browser_download_url === "string"),
  );
  if (assets.length === 0) throw new CliToolError("cli_asset_not_found", "release has no downloadable assets");
  const scored = assets
    .map((asset) => ({ asset, score: scoreAsset(asset.name, { platform, arch, libc, ...(recipe ? { recipe } : {}) }) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.asset.name.localeCompare(b.asset.name));
  if (scored.length === 0) {
    throw new CliToolError("cli_asset_not_found", `no release asset matches ${platform}/${arch}${libc ? `/${libc}` : ""}`, {
      assets: assets.map((asset) => asset.name),
    });
  }
  const top = scored[0]!;
  const tied = scored.filter((item) => item.score === top.score);
  if (tied.length > 1) {
    throw new CliToolError("cli_asset_ambiguous", "multiple release assets match this platform; choose a specific release or add a recipe", {
      candidates: tied.map((item) => item.asset.name),
    });
  }
  const asset = top.asset;
  const tag = (release.tag_name ?? requestedRef ?? "unknown").trim();
  const version = tag.replace(/^v(?=\d)/, "");
  const warnings: string[] = [];
  if (release.prerelease) warnings.push("prerelease");
  let checksumType: SourceResolution["checksumType"] = "none";
  let checksum: string | undefined;
  const digest = typeof asset.digest === "string" ? asset.digest.trim().toLowerCase() : "";
  if (/^sha256:[a-f0-9]{64}$/.test(digest)) {
    checksumType = "sha256";
    checksum = digest.slice("sha256:".length);
  }
  if (!checksum) {
    const checksumAsset = assets.find((candidate) => candidate.name !== asset.name && /(checksum|sha256|sha256sums)/i.test(candidate.name) && !/\.sig$|\.asc$/i.test(candidate.name));
    if (checksumAsset) {
      try {
        const downloaded = await downloadBuffer({
          url: checksumAsset.browser_download_url,
          fetchImpl,
          maxBytes: 2 * 1024 * 1024,
          timeoutMs: 30_000,
          ...(input.githubToken ? { headers: { Authorization: `Bearer ${input.githubToken}` } } : {}),
        });
        const found = extractShaFromChecksumText(downloaded.buffer.toString("utf8"), asset.name);
        if (found) {
          checksumType = "sha256";
          checksum = found;
        } else {
          warnings.push("checksum_file_missing_asset");
        }
      } catch {
        warnings.push("checksum_file_unavailable");
      }
    }
  }
  if (!checksum) warnings.push("no_checksum");
  const slug = recipe?.slug ?? normalizeSlug(repo);
  const manifest = recipe?.createManifest(version);
  let manifestJson: string | undefined;
  let manifestHash: string | undefined;
  if (manifest) {
    const validated = validateManifest(manifest);
    manifestJson = JSON.stringify(validated);
    manifestHash = hashJson(validated);
  }
  const targetCommit = typeof release.target_commitish === "string" && /^[a-f0-9]{40}$/i.test(release.target_commitish) ? release.target_commitish : undefined;
  return {
    sourceKind: "github_release",
    sourceUrl: input.url.trim(),
    ...(requestedRef ? { requestedRef } : {}),
    resolvedRef: tag,
    ...(targetCommit ? { resolvedCommit: targetCommit } : {}),
    version,
    strategy: "github_release",
    platform,
    arch,
    libc,
    assetName: asset.name,
    assetUrl: asset.browser_download_url,
    binaryHints: recipe?.binaryHints ?? [slug, repo.toLowerCase()],
    checksumType,
    ...(checksum ? { checksum } : {}),
    risk: checksum ? "high" : "high",
    warnings,
    slug,
    displayName: recipe?.displayName ?? repo,
    ...(recipe?.description ? { description: recipe.description } : {}),
    repoOwner: owner,
    repoName: repo,
    ...(manifestJson ? { manifestJson } : {}),
    ...(manifestHash ? { manifestHash } : {}),
  };
}

interface NpmPackageDoc {
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, {
    version?: string;
    name?: string;
    description?: string;
    bin?: string | Record<string, string>;
    dist?: { tarball?: string; integrity?: string; shasum?: string };
  }>;
}

function parseSRI(integrity: string): { type: "sha512" | "sha256" | "sha1"; digest: string } | undefined {
  const first = integrity.trim().split(/\s+/)[0] ?? "";
  const match = /^(sha512|sha256|sha1)-([A-Za-z0-9+/=]+)$/.exec(first);
  if (!match) return undefined;
  return { type: match[1] as "sha512" | "sha256" | "sha1", digest: match[2]! };
}

function compareNpmVersions(a: string, b: string): number {
  const parse = (value: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value)?.slice(1).map(Number);
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function highestNpmVersion(versions: readonly string[]): string | undefined {
  return [...versions].sort(compareNpmVersions).pop();
}

async function resolveNpm(input: SourceResolutionInput): Promise<SourceResolution> {
  const spec = parseNpmSpec(input.url);
  const requestedRef = input.ref?.trim() || spec.version;
  const fetchImpl = input.fetchImpl ?? fetch;
  const platform = String(input.platform ?? process.platform);
  const arch = String(input.arch ?? process.arch);
  const libc = String(input.libc ?? (platform === "linux" ? "glibc" : ""));
  const encoded = spec.name.startsWith("@") ? spec.name.replace("/", "%2f") : spec.name;
  const doc = await fetchJson<NpmPackageDoc>(fetchImpl, `https://registry.npmjs.org/${encoded}`, { Accept: "application/json", "User-Agent": "griha-cli-tools/1.0" }, "cli_package_not_found");
  const versions = doc.versions ?? {};
  let versionKey: string | undefined;
  if (requestedRef) {
    if (versions[requestedRef]) versionKey = requestedRef;
    else {
      const tagged = doc["dist-tags"]?.[requestedRef];
      if (tagged && versions[tagged]) versionKey = tagged;
    }
    if (!versionKey) throw new CliToolError("cli_package_not_found", `npm package ${spec.name}@${requestedRef} not found`);
  } else {
    const latest = doc["dist-tags"]?.latest;
    versionKey = latest && versions[latest] ? latest : highestNpmVersion(Object.keys(versions));
  }
  if (!versionKey || !versions[versionKey]) throw new CliToolError("cli_package_not_found", `npm package ${spec.name}${requestedRef ? `@${requestedRef}` : ""} not found`);
  const meta = versions[versionKey]!;
  const version = meta.version ?? versionKey;
  const tarball = meta.dist?.tarball ?? "";
  if (!tarball) throw new CliToolError("cli_asset_not_found", "npm package has no tarball");
  const warnings: string[] = [];
  let checksumType: SourceResolution["checksumType"] = "none";
  let checksum: string | undefined;
  const integrity = meta.dist?.integrity;
  if (integrity && parseSRI(integrity)) {
    checksumType = "sri";
    checksum = integrity.trim().split(/\s+/)[0]!;
  } else if (meta.dist?.shasum && /^[a-f0-9]{40}$/i.test(meta.dist.shasum)) {
    // Old npm packages only expose sha1; encode as SRI so it can be verified uniformly.
    const sha1 = Buffer.from(meta.dist.shasum, "hex").toString("base64");
    checksumType = "sri";
    checksum = `sha1-${sha1}`;
  } else {
    warnings.push("no_checksum");
  }
  const slug = normalizeSlug(spec.name.replace(/^@[^/]+\//, ""));
  const recipe = getRecipeForSlug(slug);
  if (!recipe && !meta.bin) throw new CliToolError("cli_asset_not_found", "npm package has no bin entry");
  const manifest = recipe?.createManifest(version);
  let manifestJson: string | undefined;
  let manifestHash: string | undefined;
  if (manifest) {
    const validated = validateManifest(manifest);
    manifestJson = JSON.stringify(validated);
    manifestHash = hashJson(validated);
  }
  return {
    sourceKind: "npm",
    sourceUrl: input.url.trim(),
    ...(requestedRef ? { requestedRef } : {}),
    resolvedRef: version,
    version,
    strategy: "npm_tarball",
    platform,
    arch,
    libc,
    assetName: `${spec.name.replace(/^@/, "").replace(/\//g, "-")}-${version}.tgz`,
    assetUrl: tarball,
    binaryHints: recipe?.binaryHints ?? [slug, spec.name.split("/").pop() ?? slug],
    checksumType,
    ...(checksum ? { checksum } : {}),
    risk: "high",
    warnings,
    slug,
    displayName: recipe?.displayName ?? meta.name ?? spec.name,
    ...(meta.description ? { description: meta.description.slice(0, 500) } : {}),
    ...(manifestJson ? { manifestJson } : {}),
    ...(manifestHash ? { manifestHash } : {}),
  };
}

export async function resolveCliSource(input: SourceResolutionInput): Promise<SourceResolution> {
  const raw = input.url?.trim() ?? "";
  if (!raw) throw new CliToolError("cli_source_unsupported", "url is required");
  if (/^npm:/i.test(raw)) return resolveNpm(input);
  return resolveGitHub(input);
}
