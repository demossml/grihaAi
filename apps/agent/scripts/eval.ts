/**
 * CLI: `npm run eval -w @griha/agent` — offline golden evaluation.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runEvals } from "../src/services/eval/runner.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = process.env.GRIHA_EVAL_FIXTURES ?? path.join(here, "..", "evals");
const summary = runEvals(fixturesDir);
console.log(JSON.stringify(summary, null, 2));
if (!summary.ok) process.exitCode = 1;
