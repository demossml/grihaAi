export interface AutomationDeepLink {
  name?: string;
  cron?: string;
  prompt?: string;
  tz?: string;
  notify?: "always" | "on_condition";
}

function clamp(value: string | null, max: number): string | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

export function parseAutomationDeepLink(hash: string): AutomationDeepLink | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const queryIndex = raw.indexOf("?");
  const pathPart = (queryIndex >= 0 ? raw.slice(0, queryIndex) : raw).replace(/^\/+/, "");
  if (pathPart !== "automation/new") return null;
  const params = new URLSearchParams(queryIndex >= 0 ? raw.slice(queryIndex + 1) : "");
  const name = clamp(params.get("name"), 200);
  const cron = clamp(params.get("cron"), 200);
  const prompt = clamp(params.get("prompt"), 20_000);
  const tz = clamp(params.get("tz"), 80);
  const notifyRaw = params.get("notify");
  const notify = notifyRaw === "always" || notifyRaw === "on_condition" ? notifyRaw : undefined;
  return {
    ...(name !== undefined ? { name } : {}),
    ...(cron !== undefined ? { cron } : {}),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(tz !== undefined ? { tz } : {}),
    ...(notify !== undefined ? { notify } : {}),
  };
}

export function buildAutomationTemplateUrl(
  base: { origin: string; pathname: string },
  input: { name: string; cron?: string; prompt: string; tz?: string; notify?: "always" | "on_condition" },
): string {
  const params = new URLSearchParams();
  params.set("name", input.name.slice(0, 200));
  if (input.cron) params.set("cron", input.cron.slice(0, 200));
  params.set("prompt", input.prompt.slice(0, 20_000));
  if (input.tz) params.set("tz", input.tz.slice(0, 80));
  if (input.notify) params.set("notify", input.notify);
  return `${base.origin}${base.pathname}#automation/new?${params.toString()}`;
}
