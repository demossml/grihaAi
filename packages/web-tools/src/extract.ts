import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

export interface ExtractedPage {
  title?: string;
  text: string;
  extractor: "readability" | "raw" | "json";
  contentType: string;
}

function collapseWhitespace(text: string): string {
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
}

function looksLikeHtml(contentType: string, body: string): boolean {
  if (contentType.includes("text/html") || contentType.includes("application/xhtml")) return true;
  const head = body.slice(0, 500).toLowerCase();
  return head.includes("<html") || head.includes("<!doctype html") || head.includes("<body");
}

export function extractReadableContent(input: {
  body: string;
  contentType: string;
  url: string;
  mode: "markdown" | "text";
}): ExtractedPage {
  const contentType = input.contentType.toLowerCase();
  if (contentType.includes("application/json") || contentType.includes("+json")) {
    try {
      const parsed = JSON.parse(input.body) as unknown;
      return { text: JSON.stringify(parsed, null, 2), extractor: "json", contentType };
    } catch {
      return { text: input.body, extractor: "raw", contentType };
    }
  }
  if (!looksLikeHtml(contentType, input.body)) {
    return { text: input.body, extractor: "raw", contentType };
  }

  const { document } = parseHTML(input.body);
  const title = document.querySelector("title")?.textContent?.trim() || undefined;
  let article: { title?: string; content?: string; textContent?: string } | null = null;
  try {
    const reader = new Readability(document as unknown as Document);
    article = reader.parse() as { title?: string; content?: string; textContent?: string } | null;
  } catch {
    article = null;
  }

  if (article?.content) {
    const normalizedTitle = article.title?.trim() || title;
    if (input.mode === "text") {
      const text = collapseWhitespace(article.textContent ?? input.body);
      return { ...(normalizedTitle ? { title: normalizedTitle } : {}), text, extractor: "readability", contentType: "text/html" };
    }
    try {
      const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced" });
      turndown.remove(["script", "style", "noscript"]);
      const markdown = collapseWhitespace(turndown.turndown(article.content));
      if (markdown) {
        return { ...(normalizedTitle ? { title: normalizedTitle } : {}), text: markdown, extractor: "readability", contentType: "text/html" };
      }
    } catch {
      // fall through to plain text
    }
    const text = collapseWhitespace(article.textContent ?? input.body);
    return { ...(normalizedTitle ? { title: normalizedTitle } : {}), text, extractor: "readability", contentType: "text/html" };
  }

  const text = collapseWhitespace(document.body?.textContent ?? input.body);
  return { ...(title ? { title } : {}), text, extractor: "raw", contentType: "text/html" };
}
