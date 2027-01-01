import { esc } from "../lib/html.js";
import type { Screen } from "../types.js";

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  group: "navigate" | "action" | "recent" | "ai";
  keywords?: string[];
  capability?: string;
  screen?: Screen;
}

export function navigationPaletteCommands(canUse: (capability?: string) => boolean, options: { people?: boolean } = {}): PaletteCommand[] {
  const entries: Array<[string, string, string | undefined, string[]]> = [
    ["chat", "Чат", "chat", []],
    ["rooms", "Комнаты", "rooms", []],
    ...(options.people ? [["people", "Люди", "rooms", ["контакты", "участники", "пригласить"]] as [string, string, string, string[]]] : []),
    ["tasks", "Задачи и напоминания", "tasks", ["напоминания"]],
    ["memory", "Память", "memory.read", ["факты"]],
    ["approvals", "Подтверждения", "approvals.read", ["approval", "guardian"]],
    ["jobs", "Фоновые задачи", "remote.control", ["inbox"]],
    ["digest", "Сводка дня", "tasks", ["дайджест"]],
    ["search", "Поиск по всему", "chat", ["найти"]],
    ["widgets", "Виджеты", "widgets.read", ["ui"]],
    ["providers", "Провайдеры", "providers.read", ["api", "byok"]],
    ["skills", "Скиллы", "remote.control", ["skills"]],
    ["workflows", "Workflows", "remote.control", ["automation"]],
    ["control", "Центр управления", "hooks.manage", ["governance", "plans", "automations"]],
    ["settings", "Настройки", undefined, ["theme", "push"]],
    ["more", "Ещё", undefined, []],
  ];
  return entries
    .filter(([, , capability]) => canUse(capability))
    .map(([id, label, , keywords]) => ({
      id: `nav:${id}`,
      label,
      hint: "Перейти",
      group: "navigate" as const,
      keywords,
      ...(id === "control" ? { screen: "governance" as Screen } : id === "people" ? { screen: "rooms" as Screen } : { screen: id as Screen }),
    }));
}

export function filterPaletteCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return commands;
  return commands.filter((item) => `${item.label} ${item.hint ?? ""} ${(item.keywords ?? []).join(" ")}`.toLowerCase().includes(needle));
}

/** F6: перемещение активной строки палитры по кругу (ArrowUp/ArrowDown/Home/End). */
export function movePaletteIndex(current: number, key: "ArrowDown" | "ArrowUp" | "Home" | "End", total: number): number {
  if (total <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return total - 1;
  if (current < 0) return key === "ArrowDown" ? 0 : total - 1;
  const delta = key === "ArrowDown" ? 1 : -1;
  return (current + delta + total) % total;
}

export function paletteRowsHtml(commands: PaletteCommand[], activeIndex = -1): string {
  if (commands.length === 0) return `<div class="tiny" style="padding:8px">Ничего не найдено. Нажмите Enter, чтобы спросить Гришу.</div>`;
  return commands.map((item, index) => {
    const active = index === activeIndex;
    return `<button class="ui-palette-item${active ? " active" : ""}" id="palette-opt-${index}" role="option" aria-selected="${active}" type="button" data-action="palette-run" data-id="${esc(item.id)}" ${item.screen ? `data-screen="${esc(item.screen)}"` : ""}>
    <span>${esc(item.label)}</span>
    ${item.hint ? `<span class="tiny">${esc(item.hint)}</span>` : ""}
  </button>`;
  }).join("");
}

export function paletteContentHtml(commands: PaletteCommand[], query: string, activeIndex = 0): string {
  return `<div class="ui-palette">
    <label class="sr-only" for="command-palette-input">Команда или запрос</label>
    <input id="command-palette-input" class="ui-field" type="text" value="${esc(query)}" placeholder="Команда, раздел или вопрос…" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant="${activeIndex >= 0 && commands.length > 0 ? `palette-opt-${activeIndex}` : ""}" />
    <div class="ui-palette-list" id="palette-list" role="listbox" aria-label="Команды">${paletteRowsHtml(commands, activeIndex)}</div>
    <div class="tiny ui-palette-foot">↑↓ — выбрать · Enter — выполнить / спросить · Esc — закрыть</div>
  </div>`;
}

export type PaletteOutcome =
  | { kind: "people" }
  | { kind: "rooms" }
  | { kind: "screen"; screen: Screen }
  | { kind: "none" };

function outcomeFor(item: PaletteCommand | undefined): PaletteOutcome {
  if (!item) return { kind: "none" };
  if (item.id === "nav:people") return { kind: "people" };
  if (item.id === "nav:rooms") return { kind: "rooms" };
  if (item.screen) return { kind: "screen", screen: item.screen };
  return { kind: "none" };
}

/**
 * AUD-06: чистое решение по Enter в палитре — что делать с выбранной строкой.
 * Активная строка важнее текста запроса; строка «Спросить Гришу» (ai:ask) уступает
 * первому совпадению по запросу, а если совпадений нет — запрос уходит в чат.
 */
export function resolvePaletteSelection(
  commands: PaletteCommand[],
  rows: PaletteCommand[],
  activeIndex: number,
  query: string,
): PaletteOutcome {
  const chosen = rows[activeIndex] ?? rows[0];
  if (chosen && chosen.id !== "ai:ask") return outcomeFor(chosen);
  const needle = query.trim();
  if (!needle) return { kind: "none" };
  return outcomeFor(filterPaletteCommands(commands, needle)[0]);
}
