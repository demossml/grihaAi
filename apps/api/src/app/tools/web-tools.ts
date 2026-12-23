import type { WebFetchService, WebSearchService } from "@griha/web-tools";
import { scanForInjection, wrapExternalContent } from "../security/prompt-guard.js";

export async function executeWebFetch(
  service: WebFetchService,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (typeof args.url !== "string" || !args.url.trim()) {
    return { ok: false, error: "url_required", message: "Нужен параметр url" };
  }
  const extractMode = args.extractMode === "text" ? "text" : "markdown";
  const result = await service.fetch({
    url: args.url.trim(),
    extractMode,
    ...(typeof args.maxChars === "number" ? { maxChars: args.maxChars } : {}),
    ...(typeof args.offset === "number" ? { offset: args.offset } : {}),
  });
  if (!result.ok) return result;
  if (scanForInjection(result.text, "web-result").issues.length > 0) {
    return { ok: false, error: "content_blocked_by_security", message: "Страница содержит подозрительные инструкции" };
  }
  return { ...result, text: wrapExternalContent("web-result", result.text, Math.max(8000, result.text.length)) };
}

export async function executeWebSearch(
  service: WebSearchService,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (typeof args.query !== "string" || !args.query.trim()) {
    return { ok: false, error: "query_required", message: "Нужен параметр query" };
  }
  const result = await service.search({
    query: args.query.trim(),
    ...(typeof args.count === "number" ? { count: args.count } : {}),
    ...(args.freshness === "day" || args.freshness === "week" || args.freshness === "month" || args.freshness === "year" || args.freshness === "any"
      ? { freshness: args.freshness }
      : {}),
  });
  if (!result.ok) return result;
  const serialized = JSON.stringify(result.results);
  if (scanForInjection(serialized, "web-result").issues.length > 0) {
    return { ok: false, error: "content_blocked_by_security", message: "Результаты поиска содержат подозрительные инструкции" };
  }
  return {
    ...result,
    results: result.results,
    text: wrapExternalContent(
      "web-result",
      result.results.map((hit, index) => `${index + 1}. ${hit.title}\n${hit.url}${hit.snippet ? `\n${hit.snippet}` : ""}`).join("\n\n"),
      12_000,
    ),
  };
}
