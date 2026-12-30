import { esc, safeUrl } from "../lib/html.js";

export type TranscriptPart =
  | { type: "text"; id: string; text: string; streaming?: boolean }
  | { type: "reasoning"; id: string; text: string; collapsed?: boolean }
  | { type: "tool"; id: string; name: string; status: string; summary?: string }
  | { type: "approval"; id: string; approvalId: string; toolName: string; status: string; risk?: string }
  | { type: "artifact"; id: string; artifactId: string; title: string; kind?: string; url?: string }
  | { type: "run-line"; id: string; label: string; steps?: string[]; status?: string }
  | { type: "file"; id: string; name: string; url?: string; mime?: string }
  | { type: "mention"; id: string; label: string; target?: string }
  | { type: "compaction"; id: string; summary: string }
  | { type: "handoff"; id: string; from: string; to: string }
  | { type: "error"; id: string; message: string; retryable?: boolean };

export function normalizeTranscriptParts(input: unknown): TranscriptPart[] {
  if (!Array.isArray(input)) return [];
  const parts: TranscriptPart[] = [];
  for (const [idx, raw] of input.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : `part_${idx}`;
    const type = typeof item.type === "string" ? item.type : "";
    if (type === "text" && typeof item.text === "string") parts.push({ type: "text", id, text: item.text, ...(item.streaming === true ? { streaming: true } : {}) });
    else if (type === "reasoning" && typeof item.text === "string") parts.push({ type: "reasoning", id, text: item.text, ...(item.collapsed === true ? { collapsed: true } : {}) });
    else if (type === "tool" && typeof item.name === "string") parts.push({ type: "tool", id, name: item.name, status: typeof item.status === "string" ? item.status : "running", ...(typeof item.summary === "string" ? { summary: item.summary } : {}) });
    else if (type === "approval" && typeof item.approvalId === "string") parts.push({ type: "approval", id, approvalId: item.approvalId, toolName: typeof item.toolName === "string" ? item.toolName : "tool", status: typeof item.status === "string" ? item.status : "pending", ...(typeof item.risk === "string" ? { risk: item.risk } : {}) });
    else if (type === "artifact" && typeof item.artifactId === "string") parts.push({ type: "artifact", id, artifactId: item.artifactId, title: typeof item.title === "string" ? item.title : item.artifactId, ...(typeof item.kind === "string" ? { kind: item.kind } : {}), ...(typeof item.url === "string" ? { url: item.url } : {}) });
    else if (type === "run-line") parts.push({ type: "run-line", id, label: typeof item.label === "string" ? item.label : "Выполнение", ...(Array.isArray(item.steps) ? { steps: item.steps.map(String) } : {}), ...(typeof item.status === "string" ? { status: item.status } : {}) });
    else if (type === "file" && typeof item.name === "string") parts.push({ type: "file", id, name: item.name, ...(typeof item.url === "string" ? { url: item.url } : {}), ...(typeof item.mime === "string" ? { mime: item.mime } : {}) });
    else if (type === "mention" && typeof item.label === "string") parts.push({ type: "mention", id, label: item.label, ...(typeof item.target === "string" ? { target: item.target } : {}) });
    else if (type === "compaction" && typeof item.summary === "string") parts.push({ type: "compaction", id, summary: item.summary });
    else if (type === "handoff" && typeof item.from === "string" && typeof item.to === "string") parts.push({ type: "handoff", id, from: item.from, to: item.to });
    else if (type === "error" && typeof item.message === "string") parts.push({ type: "error", id, message: item.message, ...(item.retryable === true ? { retryable: true } : {}) });
  }
  return parts;
}

export function transcriptPartsHtml(parts: readonly TranscriptPart[]): string {
  return parts.map((part) => {
    switch (part.type) {
      case "text":
        return `<div class="msg-body ${part.streaming ? "streaming" : ""}" data-part-id="${esc(part.id)}">${esc(part.text)}</div>`;
      case "reasoning":
        return `<details class="card flat" data-part-id="${esc(part.id)}" ${part.collapsed ? "" : "open"}><summary class="tiny">Размышления</summary><div class="tiny">${esc(part.text)}</div></details>`;
      case "tool":
        return `<div class="card flat" data-part="tool" data-id="${esc(part.id)}"><div class="row between"><b>${esc(part.name)}</b><span class="chip">${esc(part.status)}</span></div>${part.summary ? `<div class="tiny">${esc(part.summary)}</div>` : ""}</div>`;
      case "approval":
        return `<div class="card flat" data-part="approval" data-id="${esc(part.id)}"><div class="row between"><b>Нужно подтверждение: ${esc(part.toolName)}</b><span class="chip warn">${esc(part.risk ?? "medium")}</span></div><div class="row-actions"><button class="btn small" data-action="approval-approve" data-id="${esc(part.approvalId)}">Разрешить</button><button class="btn small sec" data-action="approval-reject" data-id="${esc(part.approvalId)}">Отклонить</button></div></div>`;
      case "artifact":
        return `<div class="card flat" data-part="artifact" data-id="${esc(part.id)}"><b>${esc(part.title)}</b>${part.kind ? `<span class="chip">${esc(part.kind)}</span>` : ""}${part.url ? `<a class="btn small sec" href="${esc(safeUrl(part.url))}" target="_blank" rel="noopener">Открыть</a>` : ""}</div>`;
      case "run-line":
        return `<details class="card flat" data-part="run-line" data-id="${esc(part.id)}"><summary>${esc(part.label)}${part.status ? ` · ${esc(part.status)}` : ""}</summary>${(part.steps ?? []).map((step) => `<div class="tiny">• ${esc(step)}</div>`).join("")}</details>`;
      case "file":
        return `<span class="chip" data-part="file">${part.url ? `<a href="${esc(safeUrl(part.url))}" target="_blank" rel="noopener">${esc(part.name)}</a>` : esc(part.name)}</span>`;
      case "mention":
        return `<span class="chip" data-part="mention">@${esc(part.label)}</span>`;
      case "compaction":
        return `<div class="tiny" data-part="compaction">Контекст сжат: ${esc(part.summary)}</div>`;
      case "handoff":
        return `<div class="tiny" data-part="handoff">Передача: ${esc(part.from)} → ${esc(part.to)}</div>`;
      case "error":
        return `<div class="card flat danger" data-part="error">${esc(part.message)}${part.retryable ? `<span class="chip warn">можно повторить</span>` : ""}</div>`;
    }
  }).join("");
}

export function citationsHtml(citations: unknown): string {
  if (!Array.isArray(citations) || citations.length === 0) return "";
  const items = citations
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const id = typeof item.id === "string" ? item.id : "";
      if (!id) return "";
      const text = typeof item.text === "string" ? item.text : "";
      const preview = text.length > 80 ? `${text.slice(0, 79)}…` : text;
      return `<li><button class="chip link-chip" type="button" data-action="open-source" data-id="${esc(id)}" title="${esc(text)}">${esc(preview || id)}</button></li>`;
    })
    .filter(Boolean);
  if (items.length === 0) return "";
  return `<details class="sources"><summary>Источники (${items.length})</summary><ul>${items.join("")}</ul></details>`;
}

export function progressCardHtml(card: { plan?: unknown; markdown?: string }): string {
  const plan = Array.isArray(card.plan)
    ? card.plan
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => ({
          step: typeof item.step === "string" ? item.step : "",
          status: item.status === "completed" || item.status === "in_progress" ? item.status : "pending",
        }))
        .filter((item) => item.step)
    : [];
  const total = plan.length;
  const completed = plan.filter((item) => item.status === "completed").length;
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
  const stepsHtml = plan
    .map((item) => {
      const icon = item.status === "completed" ? "✓" : item.status === "in_progress" ? "◐" : "○";
      return `<li class="progress-step ${esc(item.status)}"><span aria-hidden="true">${icon}</span> ${esc(item.step)}</li>`;
    })
    .join("");
  const bar = total > 0
    ? `<div class="progressbar" role="progressbar" aria-valuenow="${completed}" aria-valuemin="0" aria-valuemax="${total}" data-percent="${percent}" aria-label="Прогресс выполнения"><div class="progressbar-fill" style="width:${percent}%"></div></div>`
    : "";
  return `<div class="card flat progress-card" data-part="progress-card"><div class="row between"><b>Прогресс</b><span class="chip">${completed}/${total}</span></div>${bar}<ul class="progress-steps">${stepsHtml}</ul>${card.markdown ? `<div class="tiny">${esc(card.markdown)}</div>` : ""}</div>`;
}
