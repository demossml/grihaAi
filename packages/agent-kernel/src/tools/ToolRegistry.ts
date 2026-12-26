import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan } from "../contracts/plan.js";
import type { ToolDescriptor, ToolRegistrationSource, ToolSpec } from "../contracts/tool.js";
import { validateToolSpec } from "../contracts/tool.js";
import type { ToolResult } from "../contracts/result.js";
import { errorToolResult } from "../contracts/result.js";
import { PolicyEngine } from "../policy/PolicyEngine.js";
import { ToolPolicy } from "./ToolPolicy.js";
import { ToolInvoker, type ToolInvocationOptions } from "./ToolInvoker.js";
import { packHash } from "./ToolPackResolver.js";

export type ToolResolution =
  | {
      readonly ok: true;
      readonly spec: ToolSpec;
      readonly requestedName: string;
      readonly canonicalName: string;
      readonly version: string;
    }
  | { readonly ok: false; readonly code: "tool_not_found" | "version_not_found"; readonly requestedName: string };

export class ToolRegistry {
  private readonly specs = new Map<string, ToolSpec>();
  private readonly byName = new Map<string, ToolSpec>();
  private readonly aliases = new Map<string, string>();
  private readonly descriptorCache = new Map<string, readonly ToolDescriptor[]>();
  private frozen = false;

  constructor(
    specs: readonly ToolSpec[] = [],
    private readonly options: { readonly policy?: PolicyEngine; readonly invoker?: ToolInvoker } = {},
  ) {
    for (const spec of specs) this.register(spec);
  }

  register(spec: ToolSpec): void {
    if (this.frozen) throw new Error("tool_registry_frozen");
    validateToolSpec(spec);
    const key = `${spec.name}@${spec.version}`;
    if (this.specs.has(key)) throw new Error(`tool_already_registered:${key}`);
    this.specs.set(key, spec);
    const existing = this.byName.get(spec.name);
    if (!existing || compareVersion(spec.version, existing.version) > 0) {
      this.byName.set(spec.name, spec);
    }
    for (const alias of spec.aliases ?? []) {
      const canonical = this.aliases.get(alias);
      if (canonical && canonical !== spec.name) throw new Error(`tool_alias_conflict:${alias}`);
      this.aliases.set(alias, spec.name);
    }
    this.descriptorCache.clear();
  }

  async registerSource(source: ToolRegistrationSource): Promise<void> {
    for (const spec of await source.list()) this.register(spec);
  }

  freeze(): void {
    this.frozen = true;
  }

  resolve(name: string, version?: string): ToolResolution {
    const canonicalName = this.aliases.get(name) ?? name;
    const exact = version ? this.specs.get(`${canonicalName}@${version}`) : this.byName.get(canonicalName);
    if (exact) {
      return {
        ok: true,
        spec: exact,
        requestedName: name,
        canonicalName: exact.name,
        version: exact.version,
      };
    }
    if (version) return { ok: false, code: "version_not_found", requestedName: name };
    return { ok: false, code: "tool_not_found", requestedName: name };
  }

  has(name: string, version?: string): boolean {
    return this.resolve(name, version).ok;
  }

  specsForNames(names: readonly string[]): readonly ToolSpec[] {
    const out: ToolSpec[] = [];
    for (const name of names) {
      const resolved = this.resolve(name);
      if (resolved.ok && !out.includes(resolved.spec)) out.push(resolved.spec);
    }
    return out;
  }

  allSpecs(): readonly ToolSpec[] {
    return [...this.byName.values()];
  }

  advertise(actor: ActorContext, packNames: readonly string[], plan?: DecisionPlan, explicitNames?: readonly string[]): readonly ToolDescriptor[] {
    const selected = explicitNames ? this.specsForNames(explicitNames) : this.allSpecs();
    const cacheKey = JSON.stringify({
      channel: actor.channel,
      role: actor.role,
      tenantId: actor.tenantId,
      userId: actor.userId,
      scopes: [...actor.scopes].sort(),
      packs: packHash(packNames),
      explicit: explicitNames ? packHash(explicitNames) : "all",
      planHash: plan?.planHash ?? "",
      planAllowed: plan ? packHash(plan.allowedTools) : "noplan",
      planApproval: plan?.approval.required ?? false,
    });
    const cached = this.descriptorCache.get(cacheKey);
    if (cached) return cached;
    const policy = new ToolPolicy(this.options.policy ?? new PolicyEngine());
    const visible = selected
      .filter((spec) => policy.evaluate(spec, actor, plan).allowed)
      .map((spec) => descriptorOf(spec))
      .sort((a, b) => a.name.localeCompare(b.name));
    const cap = plan?.lane === "fast" ? 8 : 24;
    const capped = visible.slice(0, cap);
    this.descriptorCache.set(cacheKey, capped);
    return capped;
  }

  async invoke(
    actor: ActorContext,
    plan: DecisionPlan | undefined,
    name: string,
    args: Record<string, unknown>,
    options: ToolInvocationOptions = {},
  ): Promise<ToolResult> {
    const resolved = this.resolve(name, options.version);
    if (!resolved.ok) return errorToolResult("tool_not_found", `tool not found: ${name}`);
    const invoker = this.options.invoker ?? new ToolInvoker(this.options.policy ?? new PolicyEngine());
    return invoker.invoke({
      spec: resolved.spec,
      actor,
      plan,
      args,
      requestedName: resolved.requestedName,
      ...options,
    });
  }

  clearCacheForTests(): void {
    this.descriptorCache.clear();
  }
}

function compareVersion(a: string, b: string): number {
  const parse = (version: string): number[] => version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

export function descriptorOf(spec: ToolSpec): ToolDescriptor {
  return {
    name: spec.name,
    version: spec.version,
    description: spec.description,
    inputSchema: spec.inputSchema,
    risk: spec.risk,
    sideEffect: spec.sideEffect,
    costClass: spec.costClass,
  };
}
