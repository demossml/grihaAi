#!/usr/bin/env node
/** Микробенч Zod parse: обычный parse против schema.compile() (zod 4.6+). */
import { z } from "zod";

const iterations = Number(process.env.BENCH_ITERATIONS ?? 20_000);
const schema = z.object({
  conversationId: z.string().min(1),
  text: z.string().min(1).max(4000),
  meta: z.object({ clientId: z.string().optional(), retries: z.number().int().nonnegative().default(0) }).optional(),
});
const payload = { conversationId: "c1", text: "привет мир", meta: { clientId: "web", retries: 1 } };

function bench(label, parse) {
  const started = performance.now();
  for (let i = 0; i < iterations; i += 1) parse(payload);
  const elapsed = performance.now() - started;
  return { label, elapsed, opsPerSec: Math.round(iterations / (elapsed / 1000)) };
}

const plain = bench("parse", (input) => schema.parse(input));
let compiled = null;
try {
  const compiledSchema = typeof schema.compile === "function" ? schema.compile() : null;
  if (compiledSchema) compiled = bench("compile", (input) => compiledSchema.parse(input));
} catch (error) {
  console.error(`compile() недоступен: ${error instanceof Error ? error.message : String(error)}`);
}

console.log(JSON.stringify({ iterations, results: [plain, ...(compiled ? [compiled] : [])] }, null, 2));
if (compiled) console.log(`speedup: ${(compiled.opsPerSec / plain.opsPerSec).toFixed(2)}x`);
