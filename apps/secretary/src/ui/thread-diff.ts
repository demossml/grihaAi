/**
 * W10.2: дифференциальный рендер ленты сообщений.
 * Ядро — чистая функция planThreadDiffKeys (проверяется без DOM),
 * обёртка applyThreadDiff работает с реальным контейнером.
 */
export type ThreadDiffOp =
  | { type: "insert"; key: string; beforeKey: string | null }
  | { type: "replace"; key: string }
  | { type: "move"; key: string; beforeKey: string | null }
  | { type: "remove"; key: string };

export interface ThreadDiffDecision {
  prevKeys: string[];
  nextKeys: string[];
  /** Ключи, у которых изменился HTML. */
  changedKeys?: Iterable<string>;
}

/**
 * Планирует минимальные мутации: insert для новых, replace для изменённых,
 * move при смене позиции, remove для исчезнувших.
 */
export function planThreadDiffKeys(input: ThreadDiffDecision): ThreadDiffOp[] {
  const prev = input.prevKeys;
  const prevSet = new Set(prev);
  const nextSet = new Set(input.nextKeys);
  const changed = new Set(input.changedKeys ?? []);
  const ops: ThreadDiffOp[] = [];
  // Сначала удаляем исчезнувшие узлы, иначе сдвиг индексов даёт лишние move.
  for (const key of prev) {
    if (!nextSet.has(key)) ops.push({ type: "remove", key });
  }
  const working = prev.filter((key) => nextSet.has(key));
  for (let i = 0; i < input.nextKeys.length; i += 1) {
    const key = input.nextKeys[i]!;
    const beforeKey = input.nextKeys[i + 1] ?? null;
    if (!prevSet.has(key)) {
      ops.push({ type: "insert", key, beforeKey });
      const at = beforeKey ? working.indexOf(beforeKey) : -1;
      if (at >= 0) working.splice(at, 0, key);
      else working.push(key);
      continue;
    }
    if (changed.has(key)) ops.push({ type: "replace", key });
    const currentIndex = working.indexOf(key);
    const targetIndex = beforeKey ? working.indexOf(beforeKey) : working.length;
    const normalizedTarget = targetIndex < 0 ? working.length : targetIndex;
    if (currentIndex !== -1 && currentIndex !== normalizedTarget && currentIndex !== normalizedTarget - 1) {
      ops.push({ type: "move", key, beforeKey });
      working.splice(currentIndex, 1);
      const at = beforeKey ? working.indexOf(beforeKey) : -1;
      if (at >= 0) working.splice(at, 0, key);
      else working.push(key);
    }
  }
  return ops;
}

export interface ThreadItem {
  key: string;
  html: string;
}

function keyOf(node: Element): string | null {
  return node.getAttribute("data-key") ?? node.getAttribute("data-message-id");
}

/** Применяет HTML ленты к контейнеру, трогая только изменившиеся узлы. */
export function applyThreadDiff(container: HTMLElement, items: ThreadItem[], setHtml: (el: HTMLElement, html: string) => void, doc: Document = document): void {
  const existing = new Map<string, Element>();
  const prevKeys: string[] = [];
  for (const child of Array.from(container.children)) {
    const key = keyOf(child);
    if (key) {
      existing.set(key, child);
      prevKeys.push(key);
    }
  }
  const changedKeys = new Set<string>();
  for (const item of items) {
    const node = existing.get(item.key);
    if (node && node.outerHTML !== item.html) changedKeys.add(item.key);
  }
  const ops = planThreadDiffKeys({ prevKeys, nextKeys: items.map((item) => item.key), changedKeys });
  const byKey = new Map(items.map((item) => [item.key, item]));
  const build = (key: string): Element => {
    const holder = doc.createElement("div");
    setHtml(holder, byKey.get(key)?.html ?? "");
    return holder.firstElementChild as Element;
  };
  const reference = (beforeKey: string | null): Element | null => {
    if (!beforeKey) return null;
    for (const child of Array.from(container.children)) {
      if (keyOf(child) === beforeKey) return child;
    }
    return null;
  };
  for (const op of ops) {
    if (op.type === "remove") {
      existing.get(op.key)?.remove();
      existing.delete(op.key);
    } else if (op.type === "insert") {
      const node = build(op.key);
      if (!node) continue;
      container.insertBefore(node, reference(op.beforeKey));
      existing.set(op.key, node);
    } else if (op.type === "replace") {
      const current = existing.get(op.key);
      const node = build(op.key);
      if (!current || !node) continue;
      container.replaceChild(node, current);
      existing.set(op.key, node);
    } else if (op.type === "move") {
      const current = existing.get(op.key);
      if (!current) continue;
      container.insertBefore(current, reference(op.beforeKey));
    }
  }
}
