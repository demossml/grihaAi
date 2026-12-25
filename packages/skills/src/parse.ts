/**
 * Minimal line-based frontmatter parser (no pi dependency).
 *
 * Parses the `--- ... ---` YAML-ish block for the keys the skills runtime
 * needs: name, description, version, tags, autoCreated, commands and the
 * agentskills.io provenance/capability fields. Supports:
 *   - `key: value`
 *   - `key: [a, b]` (flow array)
 *   - `key:` followed by indented `- item` lines (block list)
 */

export interface SkillFrontmatter {
  name?: string;
  description?: string;
  version?: string;
  tags?: string[] | string;
  autoCreated?: boolean;
  /** F7: slash-команды (строка, flow-список или block-список). */
  commands?: string[] | string;
  license?: string;
  compatibility?: string;
  "allowed-tools"?: string[] | string;
  allowedTools?: string[] | string;
  required_capabilities?: string[] | string;
  requiredCapabilities?: string[] | string;
  trigger_keywords?: string[] | string;
  trigger_tasks?: string[] | string;
  trigger_paths?: string[] | string;
  inject?: string;
  [key: string]: unknown;
}

function parseFlow(value: string): string[] | string {
  const t = value.trim();
  if (t.startsWith("[") && t.endsWith("]")) {
    return t
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  return t;
}

export function parseFrontmatter(raw: string): SkillFrontmatter {
  const fm: Record<string, unknown> = {};
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return fm;

  let i = 1;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "---") break;

    const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!match) continue;

    const key = match[1]!;
    const value = match[2]!.trim();

    if (value === "") {
      // block list continuation (`tags:` then `  - item`)
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s+-\s?/.test(lines[i + 1]!)) {
        i++;
        items.push(lines[i]!.replace(/^\s+-\s?/, "").trim());
      }
      if (items.length > 0) {
        fm[key] = items;
        continue;
      }
    }

    if (key === "tags" || key === "commands") {
      fm[key] = parseFlow(value);
    } else if (
      key === "allowed-tools" ||
      key === "allowedTools" ||
      key === "required_capabilities" ||
      key === "requiredCapabilities" ||
      key === "trigger_keywords" ||
      key === "trigger_tasks" ||
      key === "trigger_paths"
    ) {
      fm[key] = parseFlow(value);
    } else if (key === "autoCreated") {
      fm[key] = value === "true" || value === "1" || value.toLowerCase() === "yes";
    } else {
      fm[key] = value;
    }
  }

  return fm;
}

export function parseStringList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const items = trimmed
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}
