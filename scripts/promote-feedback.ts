import fs from "node:fs";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";

const GOLDEN_EXPECT_KEYS = [
  "replyIncludes",
  "promptIncludes",
  "promptExcludes",
  "tools",
  "toolError",
  "taskTitle",
  "tasks",
  "reminders",
  "memoryIncludes",
  "maxOutputTokens",
  "providerCalls",
  "budgetExceeded",
  "status",
  "error",
] as const;

const SCENARIO_KEYS = [
  "id",
  "name",
  "kind",
  "role",
  "mode",
  "user",
  "mockTool",
  "assignment",
  "dailyBudget",
  "preUsageTokens",
  "attachment",
  "request",
  "cases",
  "expect",
] as const;

type JsonRecord = Record<string, unknown>;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : undefined;
}

function parseRating(raw: string | undefined): -1 | 0 | 1 | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (parsed !== -1 && parsed !== 0 && parsed !== 1) throw new Error("rating must be -1, 0 or 1");
  return parsed;
}

function hasUsableExpectation(value: unknown): value is JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const expect = value as JsonRecord;
  for (const key of GOLDEN_EXPECT_KEYS) {
    const current = expect[key];
    if (current === undefined) continue;
    if (typeof current === "string" && current.trim().length === 0) continue;
    return true;
  }
  return false;
}

function normalizeScenario(raw: unknown, label: string): JsonRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${label}: scenario must be an object`);
  const source = raw as JsonRecord;
  const id = typeof source.id === "string" ? source.id.trim() : "";
  const name = typeof source.name === "string" ? source.name.trim() : "";
  const user = typeof source.user === "string" ? source.user.trim() : "";
  if (!id) throw new Error(`${label}: scenario.id is required`);
  if (!name) throw new Error(`${label}: scenario.name is required`);
  if (!user) throw new Error(`${label}: scenario.user is required`);
  if (!hasUsableExpectation(source.expect)) {
    throw new Error(`${label}: scenario.expect must contain at least one deterministic expectation before approval`);
  }
  const scenario: JsonRecord = {};
  for (const key of SCENARIO_KEYS) {
    if (source[key] !== undefined) scenario[key] = source[key];
  }
  if (!scenario.kind) scenario.kind = "turn";
  return scenario;
}

function readJson(filePath: string): JsonRecord {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as JsonRecord;
}

function writeJsonAtomic(filePath: string, payload: JsonRecord): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, filePath);
}

function prepareCandidates(): void {
  const rating = parseRating(arg("rating"));
  const limitRaw = Number(arg("limit") ?? "100");
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 500) : 100;
  const outPath = path.resolve(arg("out") ?? "evals/feedback-candidates.json");
  const store = openSecretaryStore(arg("db"));
  try {
    const items = store.listTurnFeedbackCandidates({
      ...(rating !== undefined ? { rating } : {}),
      limit,
    });
    const payload = {
      version: 1,
      generatedAt: new Date().toISOString(),
      source: "turn_feedback",
      items: items.map((item) => ({
        ...item,
        approved: false,
        scenario: {
          id: `feedback-${item.id}`,
          name: `Feedback candidate (${item.rating === -1 ? "negative" : item.rating === 1 ? "positive" : "neutral"}): ${item.turnId}`,
          kind: "turn",
          role: "owner",
          user: item.userMessage ?? "",
          expect: {
            replyIncludes: "",
          },
        },
      })),
    };
    writeJsonAtomic(outPath, payload);
    console.log(`feedback candidates: ${items.length} → ${outPath}`);
    console.log("Review each scenario: fill a deterministic expect.* and set approved=true (or pass --ids on --apply).");
  } finally {
    store.close();
  }
}

function applyCandidates(): void {
  const fromPath = path.resolve(arg("from") ?? arg("out") ?? "evals/feedback-candidates.json");
  const targetPath = path.resolve(arg("target") ?? "evals/golden-dialogues.json");
  const dryRun = process.argv.includes("--dry-run");
  const candidateFile = readJson(fromPath);
  const items = Array.isArray(candidateFile.items) ? (candidateFile.items as JsonRecord[]) : [];
  if (items.length === 0) throw new Error(`no feedback candidates found in ${fromPath}`);
  const requestedIds = new Set(
    (arg("ids") ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const selected = items.filter((item) => {
    if (requestedIds.size > 0) {
      const scenario = item.scenario && typeof item.scenario === "object" && !Array.isArray(item.scenario)
        ? (item.scenario as JsonRecord)
        : {};
      const scenarioId = typeof scenario.id === "string" ? scenario.id : "";
      const feedbackId = item.id !== undefined ? String(item.id) : "";
      return requestedIds.has(scenarioId) || requestedIds.has(feedbackId);
    }
    return item.approved === true;
  });
  if (selected.length === 0) {
    throw new Error("no approved candidates selected; set approved=true or pass --ids <feedback-id,scenario-id>");
  }
  if (requestedIds.size > 0) {
    for (const requested of requestedIds) {
      const present = selected.some((item) => {
        const scenario = item.scenario && typeof item.scenario === "object" && !Array.isArray(item.scenario)
          ? (item.scenario as JsonRecord)
          : {};
        return String(item.id ?? "") === requested || scenario.id === requested;
      });
      if (!present) throw new Error(`candidate id not found: ${requested}`);
    }
  }
  const golden = fs.existsSync(targetPath)
    ? readJson(targetPath)
    : { version: 1, description: "Golden dialogue scenarios", scenarios: [] };
  if (!Array.isArray(golden.scenarios)) golden.scenarios = [];
  const scenarios = golden.scenarios as JsonRecord[];
  const existingIds = new Set(scenarios.map((scenario) => String(scenario.id ?? "")));
  let added = 0;
  let skipped = 0;
  for (const [index, item] of selected.entries()) {
    const label = `candidate ${String(item.id ?? item.scenarioId ?? index)}`;
    const scenario = normalizeScenario(item.scenario, label);
    const id = String(scenario.id);
    if (existingIds.has(id)) {
      skipped += 1;
      continue;
    }
    existingIds.add(id);
    scenarios.push(scenario);
    added += 1;
  }
  if (!dryRun && added > 0) writeJsonAtomic(targetPath, golden);
  console.log(
    `feedback golden promotion: selected=${selected.length} added=${added} skippedDuplicates=${skipped}${dryRun ? " (dry-run)" : ""}`,
  );
  console.log(`target: ${targetPath}`);
}

function main(): void {
  if (process.argv.includes("--apply")) {
    applyCandidates();
    return;
  }
  prepareCandidates();
}

main();
