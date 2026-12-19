/**
 * Linked-environment registry and relay client.
 *
 * A link stores the target base URL, a scoped bearer token and a mode ceiling.
 * The link's own scope can only narrow the target's rights; every forwarded
 * request carries `X-Griha-Mode-Limit` so the receiving side clamps scopes.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { defaultProviderUrlPolicy, validateProviderBaseUrl } from "@griha/providers";
import type { GrihaRuntimeMode, GrihaSessionScope, GrihaStreamEventContract } from "@griha/shared-types";

export interface PeerLinkRecord {
  id: string;
  name: string;
  baseUrl: string;
  token: string;
  linkOrigin: string;
  modeCeiling: GrihaRuntimeMode;
  scopes: GrihaSessionScope[];
  createdAt: string;
  revokedAt?: string;
}

export interface PublicPeerLink {
  id: string;
  name: string;
  baseUrl: string;
  linkOrigin: string;
  modeCeiling: GrihaRuntimeMode;
  scopes: GrihaSessionScope[];
  createdAt: string;
  hasToken: boolean;
  revokedAt?: string;
}

interface PeerLinksFile {
  version: 1;
  links: PeerLinkRecord[];
}

export function defaultPeerLinksPath(configDir: string = getConfigDir()): string {
  return path.join(configDir, "peer-links.json");
}

const DEFAULT_SCOPES: GrihaSessionScope[] = [
  "read",
  "chat:read",
  "chat:send",
  "docs:ingest",
  "report:render",
  "mcp:call",
  "learning:approve",
  "tools:read",
  "tools:write",
];

export class PeerLinkStore {
  private readonly filePath: string;
  private readonly now: () => Date;

  constructor(options: { filePath?: string; now?: () => Date } = {}) {
    this.filePath = options.filePath ?? defaultPeerLinksPath();
    this.now = options.now ?? (() => new Date());
  }

  private read(): PeerLinksFile {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<PeerLinksFile>;
      return { version: 1, links: Array.isArray(raw.links) ? raw.links : [] };
    } catch {
      return { version: 1, links: [] };
    }
  }

  private write(data: PeerLinksFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  add(input: {
    name: string;
    baseUrl: string;
    token: string;
    modeCeiling?: GrihaRuntimeMode;
    scopes?: GrihaSessionScope[];
  }): PublicPeerLink {
    const url = new URL(input.baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("peer baseUrl must be http(s)");
    }
    // R-31: peers go through the same SSRF policy as provider base URLs
    // (private/loopback hosts are rejected unless explicitly allowed).
    validateProviderBaseUrl(input.baseUrl, { ...defaultProviderUrlPolicy(), allowHttp: url.protocol === "http:" });
    const id = `peer_${randomUUID()}`;
    const record: PeerLinkRecord = {
      id,
      name: input.name,
      baseUrl: url.origin + url.pathname.replace(/\/+$/, ""),
      token: input.token,
      linkOrigin: id,
      modeCeiling: input.modeCeiling ?? "standard",
      scopes: input.scopes ?? DEFAULT_SCOPES,
      createdAt: this.now().toISOString(),
    };
    const data = this.read();
    data.links.push(record);
    this.write(data);
    return toPublic(record);
  }

  list(includeRevoked = false): PublicPeerLink[] {
    return this.read()
      .links.filter((l) => includeRevoked || !l.revokedAt)
      .map(toPublic);
  }

  get(id: string): PeerLinkRecord | undefined {
    return this.read().links.find((l) => l.id === id && !l.revokedAt);
  }

  revoke(id: string): boolean {
    const data = this.read();
    const link = data.links.find((l) => l.id === id && !l.revokedAt);
    if (!link) return false;
    link.revokedAt = this.now().toISOString();
    this.write(data);
    return true;
  }
}

function toPublic(record: PeerLinkRecord): PublicPeerLink {
  const { token, ...rest } = record;
  return { ...rest, hasToken: token.length > 0 };
}

export class PeerRelay {
  constructor(
    private readonly store: PeerLinkStore,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private headers(link: PeerLinkRecord): Record<string, string> {
    return {
      Authorization: `Bearer ${link.token}`,
      "X-Griha-Mode-Limit": link.modeCeiling,
      "Content-Type": "application/json",
    };
  }

  async fetchEvents(linkId: string, since = 0, limit = 100): Promise<GrihaStreamEventContract[]> {
    const link = this.store.get(linkId);
    if (!link) throw new Error("peer link not found");
    const url = `${link.baseUrl}/api/events?since=${since}&limit=${limit}`;
    const res = await this.fetchFn(url, { headers: this.headers(link) });
    if (!res.ok) throw new Error(`peer events failed: ${res.status}`);
    const json = (await res.json()) as { events?: GrihaStreamEventContract[] };
    return Array.isArray(json.events) ? json.events : [];
  }

  async callMcp(linkId: string, body: Record<string, unknown>): Promise<unknown> {
    const link = this.store.get(linkId);
    if (!link) throw new Error("peer link not found");
    const res = await this.fetchFn(`${link.baseUrl}/mcp`, {
      method: "POST",
      headers: this.headers(link),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`peer mcp failed: ${res.status}`);
    return res.json();
  }
}

export { DEFAULT_SCOPES as DEFAULT_PEER_SCOPES };
