import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface RepoMapFile {
  path: string;
  language: string;
  symbols: string[];
  imports: string[];
  size: number;
  hash: string;
  score?: number;
}

export interface RepoMapResult {
  rootHash: string;
  files: RepoMapFile[];
  mapText: string;
  tokens: number;
  truncated: boolean;
}

export interface BuildRepoMapOptions {
  root: string;
  budgetTokens?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  mentioned?: string[];
  chatPaths?: string[];
}

const IGNORED = new Set([".git", "node_modules", "dist", "build", ".turbo", ".next", ".griha", "coverage"]);
const TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".py", ".go", ".rs", ".sql", ".yml", ".yaml", ".toml",
]);
const SYMBOL_PATTERNS: Array<{ language: string; regex: RegExp }> = [
  { language: "typescript", regex: /^\s*(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|enum)\s+([A-Za-z_$][\w$]*)/ },
  { language: "python", regex: /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/ },
  { language: "go", regex: /^\s*(?:func|type)\s+([A-Za-z_]\w*)/ },
  { language: "rust", regex: /^\s*(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|type|const)\s+([A-Za-z_]\w*)/ },
];
const IMPORT_PATTERNS: Array<{ language: string; regex: RegExp }> = [
  { language: "typescript", regex: /(?:from\s+|import\s*\(|require\s*\()\s*["']([^"']+)["']/ },
  { language: "typescript", regex: /^\s*import\s+["']([^"']+)["']/ },
  { language: "python", regex: /^\s*(?:from\s+([.\w]+)\s+import|import\s+([.\w]+))/ },
];

function languageOf(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") return "typescript";
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") return "javascript";
  if (ext === ".py") return "python";
  if (ext === ".go") return "go";
  if (ext === ".rs") return "rust";
  if (ext === ".json") return "json";
  if (ext === ".md") return "markdown";
  return "text";
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function walk(root: string, maxFiles: number, maxFileBytes: number): string[] {
  const result: string[] = [];
  const stack: string[] = [""];
  while (stack.length > 0 && result.length < maxFiles) {
    const relDir = stack.pop() ?? "";
    const dir = path.join(root, relDir);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (result.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (IGNORED.has(entry.name)) continue;
        stack.push(path.join(relDir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.join(relDir, entry.name);
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext)) continue;
      try {
        const stat = fs.statSync(path.join(root, rel));
        if (stat.size > maxFileBytes) continue;
      } catch {
        continue;
      }
      result.push(rel);
    }
  }
  return result.sort();
}

function analyzeFile(root: string, rel: string): RepoMapFile {
  const full = path.join(root, rel);
  const text = fs.readFileSync(full, "utf8");
  const language = languageOf(rel);
  const symbols: string[] = [];
  const imports: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const matcher of SYMBOL_PATTERNS) {
      if (language === matcher.language || (language === "javascript" && matcher.language === "typescript")) {
        const match = matcher.regex.exec(line);
        if (match?.[1] && !symbols.includes(match[1])) symbols.push(match[1]);
      }
    }
    for (const matcher of IMPORT_PATTERNS) {
      if (language === matcher.language || (language === "javascript" && matcher.language === "typescript")) {
        const match = matcher.regex.exec(line);
        const value = match?.[1] ?? match?.[2];
        if (value && !imports.includes(value)) imports.push(value);
      }
    }
  }
  return {
    path: rel.replaceAll(path.sep, "/"),
    language,
    symbols: symbols.slice(0, 40),
    imports: imports.slice(0, 40),
    size: Buffer.byteLength(text),
    hash: createHash("sha256").update(text).digest("hex").slice(0, 16),
  };
}

export function buildRepoMap(options: BuildRepoMapOptions): RepoMapResult {
  const root = path.resolve(options.root);
  const budgetTokens = Math.max(1, options.budgetTokens ?? 800);
  const maxFiles = Math.max(1, options.maxFiles ?? 2000);
  const maxFileBytes = Math.max(1024, options.maxFileBytes ?? 256_000);
  const files = walk(root, maxFiles, maxFileBytes).map((rel) => analyzeFile(root, rel));
  const mentioned = new Set((options.mentioned ?? []).map((item) => item.toLowerCase()));
  const chatPaths = new Set((options.chatPaths ?? []).map((item) => item.replaceAll("\\", "/")));
  const byPath = new Map(files.map((file) => [file.path, file]));
  const degree = new Map<string, number>();
  for (const file of files) {
    for (const imp of file.imports) {
      const normalized = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), imp)).replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, "");
      for (const candidate of byPath.keys()) {
        const stem = candidate.replace(/\.(ts|tsx|js|jsx|mjs|cjs|py)$/, "");
        if (stem === normalized || stem.endsWith(`/${normalized}`)) degree.set(candidate, (degree.get(candidate) ?? 0) + 1);
      }
    }
  }
  const maxDegree = Math.max(1, ...degree.values());
  for (const file of files) {
    const stem = file.path.replace(/\.(ts|tsx|js|jsx|mjs|cjs|py)$/, "");
    const chatWeight = chatPaths.has(file.path) ? 1 : chatPaths.has(stem) ? 0.8 : 0;
    const mentionWeight = [...mentioned].some((needle) => file.path.toLowerCase().includes(needle) || file.symbols.some((symbol) => symbol.toLowerCase().includes(needle))) ? 1 : 0;
    const depth = file.path.split("/").length;
    const pathAffinity = 1 / Math.max(1, depth);
    const graphNorm = (degree.get(file.path) ?? 0) / maxDegree;
    file.score = 0.35 * chatWeight + 0.25 * mentionWeight + 0.2 * pathAffinity + 0.2 * graphNorm;
  }
  files.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.path.localeCompare(b.path));
  const lines: string[] = [];
  let usedTokens = 0;
  let truncated = false;
  for (const file of files) {
    const line = `${file.path}${file.symbols.length ? `: ${file.symbols.slice(0, 12).join(", ")}` : ""}`;
    const lineTokens = estimateTokens(line);
    if (usedTokens + lineTokens > budgetTokens) {
      truncated = true;
      break;
    }
    lines.push(line);
    usedTokens += lineTokens;
  }
  const rootHash = createHash("sha256").update(files.map((file) => `${file.path}:${file.hash}`).join("|")).digest("hex");
  return { rootHash, files: files.sort((a, b) => a.path.localeCompare(b.path)), mapText: lines.join("\n"), tokens: usedTokens, truncated };
}
