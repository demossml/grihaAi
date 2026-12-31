/**
 * Custom Highlights API для поиска в треде (план Platform 2027, волна 2).
 * Ищем по данным (а не по DOM) — совместимо с content-visibility и виртуализацией.
 */

export interface FindMatch {
  readonly messageId: string;
  readonly partIndex: number;
  readonly start: number;
  readonly end: number;
}

export interface HighlightRegistry {
  readonly supported: boolean;
  set(name: "griha-find", matches: readonly FindMatch[], root: ParentNode): number;
  clear(name: string): void;
  next(): FindMatch | null;
  prev(): FindMatch | null;
  current(): FindMatch | null;
}

export function highlightsSupported(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
}

/** Простой поиск подстрок без учёта регистра (данные — плоские части сообщения). */
export function findMatches(
  parts: readonly { readonly messageId: string; readonly partIndex: number; readonly text: string }[],
  query: string,
): FindMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: FindMatch[] = [];
  for (const part of parts) {
    const haystack = part.text.toLowerCase();
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      matches.push({ messageId: part.messageId, partIndex: part.partIndex, start: at, end: at + needle.length });
      from = at + needle.length;
    }
  }
  return matches;
}

/** Вычисляет DOM-диапазоны для подсветки внутри узлов с data-message-id/data-part-index. */
export function buildRanges(matches: readonly FindMatch[], root: ParentNode): Range[] {
  const ranges: Range[] = [];
  if (typeof document === "undefined") return ranges;
  for (const match of matches) {
    const selector = `[data-message-id="${match.messageId.replace(/"/g, '\\"')}"][data-part-index="${match.partIndex}"]`;
    let host: Element | null = null;
    try {
      host = root.querySelector(selector);
    } catch {
      host = null;
    }
    const textNode = host?.firstChild;
    if (!textNode || textNode.nodeType !== 3) continue;
    const length = textNode.textContent?.length ?? 0;
    if (match.end > length) continue;
    const range = document.createRange();
    range.setStart(textNode, match.start);
    range.setEnd(textNode, match.end);
    ranges.push(range);
  }
  return ranges;
}

export function createHighlightRegistry(): HighlightRegistry {
  let matches: FindMatch[] = [];
  let cursor = -1;

  const apply = (name: string, ranges: Range[]): void => {
    if (!highlightsSupported()) return;
    try {
      const HighlightCtor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight;
      const registry = (CSS as unknown as { highlights: Map<string, unknown> }).highlights;
      registry.set(name, new HighlightCtor(...ranges));
    } catch {
      /* API недоступен — молча пропускаем */
    }
  };

  const clear = (name: string): void => {
    if (!highlightsSupported()) return;
    try {
      (CSS as unknown as { highlights: Map<string, unknown> }).highlights.delete(name);
    } catch {
      /* noop */
    }
  };

  return {
    supported: highlightsSupported(),
    set(name, nextMatches, root) {
      matches = [...nextMatches];
      cursor = matches.length > 0 ? 0 : -1;
      const ranges = buildRanges(matches, root);
      if (highlightsSupported()) apply(name, ranges);
      return ranges.length;
    },
    clear,
    next() {
      if (matches.length === 0) return null;
      cursor = (cursor + 1) % matches.length;
      return matches[cursor] ?? null;
    },
    prev() {
      if (matches.length === 0) return null;
      cursor = (cursor - 1 + matches.length) % matches.length;
      return matches[cursor] ?? null;
    },
    current() {
      return cursor >= 0 ? matches[cursor] ?? null : null;
    },
  };
}
