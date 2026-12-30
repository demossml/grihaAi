#!/usr/bin/env node
import { createHmac, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

export function parseTriggerArgs(argv) {
  const args = argv.slice(2);
  const automationId = (args[0] ?? "").trim();
  const promptArg = typeof args[1] === "string" ? args[1] : undefined;
  return { automationId, prompt: promptArg };
}

export async function readStdin(stream = process.stdin) {
  if (!stream || stream.isTTY) return "";
  let data = "";
  for await (const chunk of stream) data += String(chunk);
  return data;
}

export function validateConfig(env = process.env) {
  const apiUrl = (env.GRIHA_API_URL ?? "").trim();
  const webhookKey = (env.GRIHA_WEBHOOK_KEY ?? "").trim();
  if (!apiUrl) return { ok: false, error: "GRIHA_API_URL is required" };
  if (!webhookKey) return { ok: false, error: "GRIHA_WEBHOOK_KEY is required" };
  return { ok: true, apiUrl, webhookKey };
}

export function buildWebhookRequest(input) {
  const eventId = input.eventId ?? randomUUID();
  const timestamp = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ prompt: input.prompt });
  const signature = createHmac("sha256", input.webhookKey).update(`${timestamp}.${body}`).digest("hex");
  return {
    url: `${input.apiUrl.replace(/\/+$/, "")}/automations/webhook/${encodeURIComponent(input.automationId)}`,
    body,
    headers: {
      "content-type": "application/json",
      "x-griha-signature": `sha256=${signature}`,
      "x-griha-timestamp": timestamp,
      "x-griha-event-id": eventId,
    },
  };
}

export async function runTrigger(argv, options = {}) {
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const parsed = parseTriggerArgs(argv);
  if (!parsed.automationId) {
    stderr.write("automationId is required\n");
    return 2;
  }
  const config = validateConfig(env);
  if (!config.ok) {
    stderr.write(`${config.error}\n`);
    return 2;
  }
  let prompt = parsed.prompt ?? "";
  if (!prompt) prompt = await readStdin(options.stdin);
  prompt = prompt.trim();
  if (!prompt) {
    stderr.write("prompt is required (arg or stdin)\n");
    return 2;
  }
  const request = buildWebhookRequest({
    apiUrl: config.apiUrl,
    webhookKey: config.webhookKey,
    automationId: parsed.automationId,
    prompt,
    ...(options.eventId ? { eventId: options.eventId } : {}),
    ...(options.timestamp ? { timestamp: options.timestamp } : {}),
  });
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(request.url, { method: "POST", headers: request.headers, body: request.body });
    const text = await res.text();
    if (!res.ok) {
      stderr.write(`HTTP ${res.status}: ${text}\n`);
      return 1;
    }
    let parsedBody = null;
    try { parsedBody = JSON.parse(text); } catch { parsedBody = null; }
    const runId = parsedBody?.run?.id ?? null;
    const turnId = parsedBody?.turnId ?? null;
    stdout.write(`${JSON.stringify({ runId, turnId })}\n`);
    return 0;
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runTrigger(process.argv);
  process.exitCode = code;
}
