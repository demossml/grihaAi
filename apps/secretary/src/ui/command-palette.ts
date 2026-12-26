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

export function paletteRowsHtml(commands: PaletteCommand[]): string {
  if (commands.length === 0) return `<div class="tiny" style="padding:8px">Ничего не найдено. Нажмите Enter, чтобы спросить Гришу.</div>`;
  return commands.map((item) => `<button class="ui-palette-item" type="button" data-action="palette-run" data-id="${esc(item.id)}" ${item.screen ? `data-screen="${esc(item.screen)}"` : ""}>
    <span>${esc(item.label)}</span>
    ${item.hint ? `<span class="tiny">${esc(item.hint)}</span>` : ""}
  </button>`).join("");
}

export function paletteContentHtml(commands: PaletteCommand[], query: string): string {
  return `<div class="ui-palette">
    <label class="sr-only" for="command-palette-input">Команда или запрос</label>
    <input id="command-palette-input" class="ui-field" type="text" value="${esc(query)}" placeholder="Команда, раздел или вопрос…" autocomplete="off" spellcheck="false" />
    <div class="ui-palette-list" role="listbox" aria-label="Команды">${paletteRowsHtml(commands)}</div>
    <div class="tiny ui-palette-foot">Enter — выполнить / спросить · Esc — закрыть</div>
  </div>`;
}
