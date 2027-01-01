/** "More" screen: everyday tools for everyone, admin console for owners/admins. */
import { esc, icon } from "../lib/html.js";

export function moreScreenHtml(input: { canUse: (capability?: string) => boolean; isOwner: boolean; isAdmin: boolean }): string {
  const ic = (name: string): string => `<span class="ic" aria-hidden="true">${icon(name).replace("<svg ", '<svg width="14" height="14" ')}</span>`;
  const button = (capability: string | undefined, attrs: string, label: string, iconName = "grid"): string =>
    input.canUse(capability)
      ? `<button class="btn sec more-item" ${attrs}>${ic(iconName)}<span>${esc(label)}</span></button>`
      : "";
  const adminButton = (capability: string | undefined, attrs: string, label: string, iconName = "grid"): string =>
    input.isAdmin ? button(capability, attrs, label, iconName) : "";
  const section = (title: string, items: string[], note = ""): string => {
    const visible = items.filter(Boolean);
    return visible.length
      ? `<section class="more-section"><div class="lbl section-title">${esc(title)}</div>${note ? `<p class="tiny muted">${esc(note)}</p>` : ""}<div class="more-grid">${visible.join("")}</div></section>`
      : "";
  };
  return `<div class="screen more-screen">
    <div class="card more-hero">
      <div class="lbl">AI workspace</div>
      <h2 class="more-title">Возможности Гриши</h2>
      <p class="tiny muted">Чат, голос, задачи, память и подключения — в одном установленном приложении.</p>
      <button class="btn sec" data-action="open-command-palette">${ic("search")}<span>Поиск и команды</span> <kbd>⌘K</kbd></button>
    </div>
    ${section("Инструменты", [
      button("widgets.read", 'data-action="go-screen" data-screen="widgets"', "Мои страницы", "grid"),
      button("integrations", 'data-action="go-screen" data-screen="connectors"', "Календарь и почта", "link"),
      button("finance.read", 'data-action="go-screen" data-screen="finance"', "Финансы", "wallet"),
      button("tasks", 'data-action="go-screen" data-screen="digest"', "Сводка дня", "sun"),
      button("chat", 'data-action="go-screen" data-screen="action-center"', "Центр действий", "sparkles"),
      button("chat", 'data-action="go-screen" data-screen="inbox"', "Входящие запросы", "message"),
      button("chat", 'data-action="go-screen" data-screen="search"', "Поиск по всему", "search"),
      button("chat", 'data-action="go-screen" data-screen="artifacts"', "Артефакты", "file"),
      button("rooms", 'data-action="go-screen" data-screen="rooms"', "Комнаты", "users"),
      button("chat", 'data-action="new-shared-chat"', "Создать общий чат", "plus"),
      button("chat", 'data-action="go-screen" data-screen="design"', "Дизайн-система 2027", "edit"),
    ])}
    ${section("Пульт администратора", [
      adminButton("automation.manage", 'data-action="go-screen" data-screen="automations"', "Автоматизации и цели", "retry"),
      adminButton("plan.approve", 'data-action="go-screen" data-screen="plans"', "Планы и профили агентов", "tasks"),
      adminButton("hooks.manage", 'data-action="go-screen" data-screen="governance"', "Безопасность и правила", "shield"),
      adminButton("kanban.manage", 'data-action="go-screen" data-screen="workspace-ops"', "Workspace: Kanban, watch, QA", "grid"),
      adminButton("providers.read", 'data-action="go-screen" data-screen="providers"', "Модель Гриши и API-ключи", "sparkles"),
      adminButton("remote.control", 'data-action="go-screen" data-screen="environments"', "Окружения и MCP", "link"),
      adminButton("chat", 'data-action="go-screen" data-screen="skills"', "Скиллы", "book"),
      adminButton("chat", 'data-action="go-screen" data-screen="workflows"', "Workflows", "branch"),
      adminButton("usage.read", 'data-action="go-screen" data-screen="traces"', "Рабочие чаты и трейсы", "chat"),
      adminButton("jobs.read", 'data-action="go-screen" data-screen="jobs"', "Фоновые задачи", "clock"),
      adminButton("approvals.read", 'data-action="go-screen" data-screen="approvals"', "Подтверждения", "select"),
      adminButton("remote.control", 'data-action="go-screen" data-screen="members"', "Участники и права", "users"),
      adminButton("assignments.read", 'data-action="go-screen" data-screen="assignments"', "Поручения сотрудникам", "userPlus"),
      adminButton("remote.control", 'data-action="go-screen" data-screen="devices"', "Устройства и pairing", "smartphone"),
      input.isOwner ? adminButton("chat", 'data-action="go-screen" data-screen="host"', "Доступ к машине / self-changes", "shield") : "",
    ], "Для владельца и администратора: автоматизации, доступы, разработка и диагностика.")}
    ${section("Система", [
      `<button class="btn sec more-item" data-action="go-screen" data-screen="settings">${ic("settings")}<span>Настройки</span></button>`,
    ])}
    <div class="card"><small>Гриша-Секретарь: чат, голос, задачи, память, BYOK. Тот же агент, что в Telegram.</small></div>
  </div>`;
}
