import { CliToolError, type CliAction, type CliArgvToken, type CliConfigField, type CliManifest, type CliRisk, type CliToolDescriptor } from "./types.js";
import { hashJson, normalizeSlug } from "./hash.js";

const APP_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;
const TOOL_NAME_RE = /^cli_[a-z0-9][a-z0-9_-]{0,59}$/;
const CONFIG_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const SECRET_REF_RE = /^secret:[A-Za-z0-9_.-]{1,64}$/;
const RESERVED_TOOL_PREFIXES = ["cli_install_", "cli_tool_", "cli_tools_"];
export const CLI_META_TOOL_NAMES = [
  "cli_install_prepare",
  "cli_install_apply",
  "cli_tools_list",
  "cli_tool_describe",
  "cli_tool_inspect",
  "cli_tool_register",
  "cli_tool_config",
  "cli_tool_update",
  "cli_tool_rollback",
  "cli_tool_remove",
  "cli_tool_enable",
  "cli_tool_disable",
  "cli_tool_call",
] as const;

export function isValidAppSlug(value: string): boolean {
  return APP_SLUG_RE.test(value);
}

function invalid(message: string, details?: Record<string, unknown>): never {
  throw new CliToolError("cli_manifest_invalid", message, details);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateParamSchema(schema: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(schema)) invalid(`${path}: schema must be an object`);
  const allowed = new Set(["type", "description", "enum", "format", "maxLength", "minimum", "maximum", "items", "minItems", "maxItems"]);
  for (const key of Object.keys(schema)) {
    if (!allowed.has(key)) invalid(`${path}: unsupported schema keyword ${key}`);
  }
  const type = schema.type;
  if (type === "array") {
    if (!isPlainObject(schema.items)) invalid(`${path}: array items schema is required`);
    validateParamSchema(schema.items, `${path}[]`);
  } else if (type !== "string" && type !== "number" && type !== "integer" && type !== "boolean") {
    invalid(`${path}: type must be string|number|integer|boolean|array`);
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0 || schema.enum.length > 50) invalid(`${path}: enum must be a non-empty array`);
    for (const item of schema.enum) {
      if (type === "string" && typeof item !== "string") invalid(`${path}: enum values must match type`);
      if ((type === "number" || type === "integer") && typeof item !== "number") invalid(`${path}: enum values must match type`);
      if (type === "boolean" && typeof item !== "boolean") invalid(`${path}: enum values must match type`);
    }
  }
  if (schema.format !== undefined && schema.format !== "uri") invalid(`${path}: unsupported format`);
  if (schema.maxLength !== undefined && (typeof schema.maxLength !== "number" || schema.maxLength < 1 || schema.maxLength > 65536)) invalid(`${path}: invalid maxLength`);
  if (schema.minimum !== undefined && typeof schema.minimum !== "number") invalid(`${path}: invalid minimum`);
  if (schema.maximum !== undefined && typeof schema.maximum !== "number") invalid(`${path}: invalid maximum`);
  if (schema.minItems !== undefined && (typeof schema.minItems !== "number" || schema.minItems < 0)) invalid(`${path}: invalid minItems`);
  if (schema.maxItems !== undefined && (typeof schema.maxItems !== "number" || schema.maxItems < 1 || schema.maxItems > 100)) invalid(`${path}: invalid maxItems`);
  return schema;
}

function validateParameters(parameters: unknown, actionName: string): void {
  if (!isPlainObject(parameters) || parameters.type !== "object") invalid(`${actionName}: parameters must be an object schema`);
  if (parameters.additionalProperties !== undefined && parameters.additionalProperties !== false) {
    invalid(`${actionName}: additionalProperties must be false`);
  }
  const properties = parameters.properties;
  if (properties !== undefined && !isPlainObject(properties)) invalid(`${actionName}: properties must be an object`);
  if (isPlainObject(properties)) {
    for (const [key, schema] of Object.entries(properties)) {
      if (!CONFIG_KEY_RE.test(key)) invalid(`${actionName}: invalid parameter name ${key}`);
      validateParamSchema(schema, `${actionName}.${key}`);
    }
  }
  const required = parameters.required;
  if (required !== undefined) {
    if (!Array.isArray(required) || required.some((item) => typeof item !== "string")) invalid(`${actionName}: required must be a string array`);
    const props = isPlainObject(properties) ? properties : {};
    for (const name of required as string[]) {
      if (!(name in props)) invalid(`${actionName}: required parameter ${name} is not declared`);
    }
  }
}

function validateArgvToken(token: CliArgvToken, actionName: string, declared: Set<string>): void {
  if (typeof token === "string") {
    if (token.includes("\0")) invalid(`${actionName}: NUL is not allowed in argv`);
    return;
  }
  if (!isPlainObject(token)) invalid(`${actionName}: argv token must be a string or object`);
  const keys = Object.keys(token);
  const allowed = new Set(["param", "option", "positional", "after", "repeat", "when", "map"]);
  for (const key of keys) {
    if (!allowed.has(key)) invalid(`${actionName}: unsupported argv token field ${key}`);
  }
  const param = token.param;
  if (typeof param !== "string" || !declared.has(param)) invalid(`${actionName}: argv references unknown parameter ${String(param)}`);
  if (token.option !== undefined && (typeof token.option !== "string" || !/^-{1,2}[A-Za-z0-9][A-Za-z0-9-]*$/.test(token.option))) {
    invalid(`${actionName}: invalid option ${String(token.option)}`);
  }
  if (token.positional !== undefined && typeof token.positional !== "boolean") invalid(`${actionName}: positional must be boolean`);
  if (token.repeat !== undefined && typeof token.repeat !== "boolean") invalid(`${actionName}: repeat must be boolean`);
  if (token.when !== undefined && typeof token.when !== "boolean") invalid(`${actionName}: when must be boolean`);
  if (token.after !== undefined && token.after !== "--") invalid(`${actionName}: after must be "--"`);
  if (token.map !== undefined) {
    if (!isPlainObject(token.map)) invalid(`${actionName}: map must be an object`);
    for (const [key, value] of Object.entries(token.map)) {
      if (typeof value !== "string") invalid(`${actionName}: map values must be strings`);
      if (value.includes("\0")) invalid(`${actionName}: NUL is not allowed in map values`);
      void key;
    }
  }
  if (token.option === undefined && token.positional !== true) {
    // plain value substitution is allowed only for non-boolean use; keep explicit in manifest validation
    invalid(`${actionName}: argv token for ${String(param)} must define option or positional`);
  }
  if (token.option !== undefined && token.positional === true) invalid(`${actionName}: token cannot be both option and positional`);
}

export function validateManifest(manifest: unknown, options: { expectedApp?: string } = {}): CliManifest {
  if (!isPlainObject(manifest)) invalid("manifest must be an object");
  if (manifest.schemaVersion !== 1) invalid("schemaVersion must be 1");
  const app = typeof manifest.app === "string" ? manifest.app.trim() : "";
  if (!APP_SLUG_RE.test(app)) invalid("app slug must match [a-z0-9][a-z0-9_-]{1,23}");
  if (options.expectedApp && app !== options.expectedApp) invalid(`manifest app ${app} does not match ${options.expectedApp}`);
  const displayName = typeof manifest.displayName === "string" && manifest.displayName.trim() ? manifest.displayName.trim() : app;
  if (displayName.length > 100) invalid("displayName is too long");
  if (manifest.description !== undefined && (typeof manifest.description !== "string" || manifest.description.length > 1000)) invalid("invalid description");
  if (!Array.isArray(manifest.actions) || manifest.actions.length === 0 || manifest.actions.length > 25) invalid("actions must contain 1..25 items");

  const seenNames = new Set<string>();
  const actions: CliAction[] = [];
  for (const raw of manifest.actions) {
    if (!isPlainObject(raw)) invalid("action must be an object");
    const name = typeof raw.name === "string" ? raw.name.trim().toLowerCase() : "";
    if (!TOOL_NAME_RE.test(name)) invalid(`invalid tool name ${name} (must start cli_ and be <=64 chars)`);
    if (!name.startsWith(`cli_${app}_`)) invalid(`${name}: tool name must start with cli_${app}_`);
    if (RESERVED_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))) invalid(`${name}: tool name uses a reserved CLI meta-tool prefix`);
    if (seenNames.has(name)) invalid(`duplicate tool name ${name}`);
    seenNames.add(name);
    const description = typeof raw.description === "string" ? raw.description.trim() : "";
    if (description.length < 5 || description.length > 1200) invalid(`${name}: description must be 5..1200 chars`);
    if (!isPlainObject(raw.parameters)) invalid(`${name}: parameters must be an object schema`);
    const rawParams: Record<string, unknown> = raw.parameters;
    const parameters: Record<string, unknown> = {
      ...rawParams,
      additionalProperties: rawParams.additionalProperties === undefined ? false : rawParams.additionalProperties,
    };
    validateParameters(parameters, name);
    const properties = isPlainObject(parameters) && isPlainObject(parameters.properties) ? parameters.properties : {};
    const declared = new Set(Object.keys(properties));
    if (!Array.isArray(raw.argv) || raw.argv.length === 0 || raw.argv.length > 100) invalid(`${name}: argv must contain 1..100 tokens`);
    for (const token of raw.argv) validateArgvToken(token as CliArgvToken, name, declared);
    if (raw.risk !== "low" && raw.risk !== "medium" && raw.risk !== "high") invalid(`${name}: risk must be low|medium|high`);
    if (typeof raw.write !== "boolean") invalid(`${name}: write must be boolean`);
    if (typeof raw.requiresApproval !== "boolean") invalid(`${name}: requiresApproval must be boolean`);
    if (raw.timeoutMs !== undefined && (typeof raw.timeoutMs !== "number" || raw.timeoutMs < 1000 || raw.timeoutMs > 600000)) invalid(`${name}: timeoutMs must be 1000..600000`);
    if (raw.cwd !== undefined && raw.cwd !== "run") invalid(`${name}: cwd must be "run"`);
    if (raw.output !== undefined) {
      if (!isPlainObject(raw.output)) invalid(`${name}: output must be an object`);
      if (raw.output.format !== undefined && raw.output.format !== "text" && raw.output.format !== "json") invalid(`${name}: output.format must be text|json`);
      if (raw.output.maxBytes !== undefined && (typeof raw.output.maxBytes !== "number" || raw.output.maxBytes < 1024 || raw.output.maxBytes > 4_000_000)) invalid(`${name}: output.maxBytes out of range`);
    }
    if (raw.artifacts !== undefined) {
      if (!isPlainObject(raw.artifacts)) invalid(`${name}: artifacts must be an object`);
      if (raw.artifacts.maxFiles !== undefined && (typeof raw.artifacts.maxFiles !== "number" || raw.artifacts.maxFiles < 1 || raw.artifacts.maxFiles > 100)) invalid(`${name}: artifacts.maxFiles out of range`);
      if (raw.artifacts.maxBytes !== undefined && (typeof raw.artifacts.maxBytes !== "number" || raw.artifacts.maxBytes < 1024 || raw.artifacts.maxBytes > 1_000_000_000)) invalid(`${name}: artifacts.maxBytes out of range`);
    }
    actions.push({
      name,
      description,
      parameters: parameters as Record<string, unknown>,
      argv: raw.argv as CliArgvToken[],
      ...(raw.cwd ? { cwd: raw.cwd as "run" } : {}),
      risk: raw.risk as CliRisk,
      write: raw.write,
      requiresApproval: raw.requiresApproval,
      ...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs } : {}),
      ...(raw.output ? { output: raw.output as CliAction["output"] } : {}),
      ...(raw.artifacts ? { artifacts: raw.artifacts as CliAction["artifacts"] } : {}),
    });
  }

  const config: CliConfigField[] = [];
  if (manifest.config !== undefined) {
    if (!Array.isArray(manifest.config) || manifest.config.length > 20) invalid("config must be an array of <=20 items");
    const seenKeys = new Set<string>();
    for (const raw of manifest.config) {
      if (!isPlainObject(raw)) invalid("config item must be an object");
      const key = typeof raw.key === "string" ? raw.key : "";
      const env = typeof raw.env === "string" ? raw.env : "";
      if (!CONFIG_KEY_RE.test(key)) invalid(`invalid config key ${key}`);
      if (!ENV_NAME_RE.test(env)) invalid(`invalid config env ${env}`);
      if (seenKeys.has(key)) invalid(`duplicate config key ${key}`);
      seenKeys.add(key);
      if (raw.secretRef !== undefined && (typeof raw.secretRef !== "string" || !SECRET_REF_RE.test(raw.secretRef))) invalid(`invalid secretRef for ${key}`);
      if (raw.value !== undefined && typeof raw.value !== "string") invalid(`invalid value for ${key}`);
      if (raw.value !== undefined && raw.value.includes("\0")) invalid(`invalid value for ${key}`);
      if (raw.required !== undefined && typeof raw.required !== "boolean") invalid(`invalid required for ${key}`);
      if (!raw.secretRef && raw.value === undefined) invalid(`config ${key} must declare secretRef or value`);
      if (raw.secretRef && raw.value !== undefined) invalid(`config ${key} cannot declare both secretRef and value`);
      config.push({
        key,
        env,
        ...(typeof raw.secretRef === "string" ? { secretRef: raw.secretRef } : {}),
        ...(typeof raw.value === "string" ? { value: raw.value } : {}),
        ...(typeof raw.required === "boolean" ? { required: raw.required } : {}),
      });
    }
  }

  let keywords: string[] = [];
  if (manifest.keywords !== undefined) {
    if (!Array.isArray(manifest.keywords) || manifest.keywords.length > 40 || manifest.keywords.some((item) => typeof item !== "string")) {
      invalid("keywords must be an array of strings");
    }
    keywords = (manifest.keywords as string[]).map((item) => item.trim().toLowerCase()).filter(Boolean);
  }
  if (typeof manifest.version === "string" && manifest.version.length > 80) invalid("version is too long");

  return {
    schemaVersion: 1,
    app,
    displayName,
    ...(typeof manifest.description === "string" ? { description: manifest.description } : {}),
    ...(typeof manifest.version === "string" ? { version: manifest.version } : {}),
    actions,
    ...(config.length ? { config } : {}),
    ...(keywords.length ? { keywords } : {}),
  };
}

export function manifestHashFor(manifest: CliManifest): string {
  const normalized = validateManifest(manifest);
  return hashJson(normalized);
}

/** Hash of the executable contract of a manifest, ignoring release/version label. */
export function manifestContractHash(manifest: CliManifest): string {
  const normalized = validateManifest(manifest);
  return hashJson({
    schemaVersion: normalized.schemaVersion,
    app: normalized.app,
    displayName: normalized.displayName,
    description: normalized.description ?? null,
    actions: normalized.actions,
    config: normalized.config ?? [],
    keywords: normalized.keywords ?? [],
  });
}

export function parseManifestJson(json: string, options: { expectedApp?: string } = {}): CliManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    invalid("manifestJson is not valid JSON");
  }
  return validateManifest(parsed, options);
}

export function getAction(manifest: CliManifest, actionNameOrTool: string): CliAction | undefined {
  const needle = actionNameOrTool.trim().toLowerCase();
  if (!needle) return undefined;
  const prefix = `cli_${manifest.app}_`;
  return manifest.actions.find((action) => action.name === needle || action.name === `${prefix}${needle}` || action.name.slice(prefix.length) === needle);
}

function coerceValue(value: unknown, schema: Record<string, unknown>, path: string): unknown {
  const type = schema.type;
  if (value === undefined || value === null) return value;
  if (type === "string") {
    if (typeof value !== "string") {
      if (typeof value === "number" || typeof value === "boolean") value = String(value);
      else invalid(`${path}: expected string`);
    }
    const str = value as string;
    if (str.includes("\0")) invalid(`${path}: NUL is not allowed`);
    if (typeof schema.maxLength === "number" && str.length > schema.maxLength) invalid(`${path}: exceeds maxLength`);
    if (Array.isArray(schema.enum) && !schema.enum.includes(str)) invalid(`${path}: value is not allowed`);
    if (schema.format === "uri") {
      let parsed: URL;
      try {
        parsed = new URL(str);
      } catch {
        invalid(`${path}: invalid URI`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") invalid(`${path}: only http/https URIs are allowed`);
    }
    return str;
  }
  if (type === "number" || type === "integer") {
    let num: number;
    if (typeof value === "number") num = value;
    else if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) num = Number(value);
    else invalid(`${path}: expected number`);
    if (!Number.isFinite(num)) invalid(`${path}: invalid number`);
    if (type === "integer" && !Number.isInteger(num)) invalid(`${path}: expected integer`);
    if (typeof schema.minimum === "number" && num < schema.minimum) invalid(`${path}: below minimum`);
    if (typeof schema.maximum === "number" && num > schema.maximum) invalid(`${path}: above maximum`);
    if (Array.isArray(schema.enum) && !schema.enum.includes(num)) invalid(`${path}: value is not allowed`);
    return num;
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
    invalid(`${path}: expected boolean`);
  }
  if (type === "array") {
    if (!Array.isArray(value)) invalid(`${path}: expected array`);
    const minItems = typeof schema.minItems === "number" ? schema.minItems : 0;
    const maxItems = typeof schema.maxItems === "number" ? schema.maxItems : 50;
    if (value.length < minItems || value.length > maxItems) invalid(`${path}: array length out of range`);
    const itemSchema = isPlainObject(schema.items) ? schema.items : { type: "string" };
    return value.map((item, index) => coerceValue(item, itemSchema, `${path}[${index}]`));
  }
  invalid(`${path}: unsupported schema type`);
}

export function validateActionArgs(action: CliAction, rawArgs: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainObject(rawArgs)) throw new CliToolError("cli_manifest_invalid", "arguments must be an object");
  const parameters = action.parameters;
  const properties = isPlainObject(parameters.properties) ? (parameters.properties as Record<string, Record<string, unknown>>) : {};
  for (const key of Object.keys(rawArgs)) {
    if (!(key in properties)) throw new CliToolError("cli_manifest_invalid", `unknown argument: ${key}`);
  }
  const required = Array.isArray(parameters.required) ? (parameters.required as string[]) : [];
  for (const key of required) {
    if (rawArgs[key] === undefined || rawArgs[key] === null) throw new CliToolError("cli_manifest_invalid", `missing required argument: ${key}`);
  }
  const coerced: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(properties)) {
    if (rawArgs[key] === undefined || rawArgs[key] === null) continue;
    coerced[key] = coerceValue(rawArgs[key], schema, key);
  }
  return coerced;
}

export function buildArgv(action: CliAction, rawArgs: Record<string, unknown>): { argv: string[]; args: Record<string, unknown> } {
  const args = validateActionArgs(action, rawArgs);
  const argv: string[] = [];
  const positionals: Array<{ value: string; afterDash: boolean }> = [];
  let positionalSeparatorAdded = false;
  const pushValue = (value: string): void => {
    if (value.includes("\0")) throw new CliToolError("cli_arg_injection", "NUL is not allowed in arguments");
    argv.push(value);
  };
  const stringify = (value: unknown, token: Extract<CliArgvToken, object>): string => {
    if (token.map) {
      const key = String(value);
      if (!(key in token.map)) throw new CliToolError("cli_manifest_invalid", `value ${key} is not mapped in argv template`);
      return token.map[key]!;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
    throw new CliToolError("cli_manifest_invalid", `argv template cannot render ${typeof value}`);
  };

  for (const token of action.argv) {
    if (typeof token === "string") {
      pushValue(token);
      continue;
    }
    const value = args[token.param];
    if (value === undefined || value === null) continue;
    if (token.when !== undefined) {
      const truthy = Boolean(value);
      if (token.when ? !truthy : truthy) continue;
    }
    if (token.repeat) {
      if (!Array.isArray(value)) throw new CliToolError("cli_manifest_invalid", `${token.param} must be an array`);
      for (const item of value) {
        if (token.option) pushValue(token.option);
        pushValue(stringify(item, token));
      }
      continue;
    }
    if (typeof value === "boolean" && token.option) {
      if (value) pushValue(token.option);
      continue;
    }
    const rendered = stringify(value, token);
    if (token.positional) {
      const afterDash = token.after === "--";
      if (!afterDash && rendered.startsWith("-")) throw new CliToolError("cli_arg_injection", `positional argument ${token.param} must not start with -`);
      positionals.push({ value: rendered, afterDash });
      continue;
    }
    if (token.option) {
      pushValue(token.option);
      pushValue(rendered);
      continue;
    }
    throw new CliToolError("cli_manifest_invalid", `cannot render argv token for ${token.param}`);
  }
  for (const positional of positionals) {
    if (positional.afterDash && !positionalSeparatorAdded) {
      pushValue("--");
      positionalSeparatorAdded = true;
    }
    if (!positional.afterDash && positional.value.startsWith("-")) throw new CliToolError("cli_arg_injection", "positional argument must not start with -");
    pushValue(positional.value);
  }
  if (argv.length > 200) throw new CliToolError("cli_manifest_invalid", "too many argv tokens");
  return { argv, args };
}

export function compiledRisk(action: CliAction): CliRisk {
  return action.write || action.requiresApproval ? "high" : action.risk;
}

export function actionToolDescriptor(input: {
  manifest: CliManifest;
  action: CliAction;
  manifestHash: string;
  binarySha256?: string;
}): CliToolDescriptor {
  const { manifest, action, manifestHash, binarySha256 } = input;
  const prefix = `cli_${manifest.app}_`;
  const actionName = action.name.startsWith(prefix) ? action.name.slice(prefix.length) : action.name.replace(/^cli_/, "");
  const keywords = [
    manifest.app,
    manifest.displayName,
    ...(manifest.keywords ?? []),
    action.name.toLowerCase(),
    actionName,
  ]
    .map((item) => item.toLowerCase())
    .filter(Boolean);
  return {
    toolName: action.name,
    app: manifest.app,
    appDisplayName: manifest.displayName,
    actionName,
    description: action.description,
    parameters: action.parameters,
    risk: compiledRisk(action),
    write: action.write,
    requiresApproval: action.requiresApproval || action.write || action.risk === "high",
    keywords: [...new Set(keywords)],
    manifestHash,
    ...(binarySha256 ? { binarySha256 } : {}),
  };
}

export function allToolDescriptors(input: {
  manifest: CliManifest;
  manifestHash: string;
  binarySha256?: string;
}): CliToolDescriptor[] {
  return input.manifest.actions.map((action) =>
    actionToolDescriptor({ manifest: input.manifest, action, manifestHash: input.manifestHash, ...(input.binarySha256 ? { binarySha256: input.binarySha256 } : {}) }),
  );
}

export function normalizeManifestApp(value: string): string {
  return normalizeSlug(value);
}
