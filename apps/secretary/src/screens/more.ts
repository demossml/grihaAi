/** "More" screen: everyday tools for everyone, admin console for owners/admins. */
import { esc } from "../lib/html.js";

export function moreScreenHtml(input: { canUse: (capability?: string) => boolean; isOwner: boolean; isAdmin: boolean }): string {
  const button = (capability: string | undefined, attrs: string, label: string, dot = "•"): string =>
    input.canUse(capability)
      ? `<button class="btn sec more-item" ${attrs}><span class="ic" aria-hidden="true">${esc(dot)}</span><span>${esc(label)}</span></button>`
      : "";
  const adminButton = (capability: string | undefined, attrs: string, label: string, dot = "•"): string =>
    input.isAdmin ? button(capability, attrs, label, dot) : "";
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
      <button class="btn sec" data-action="open-command-palette"><span>⌘</span> Поиск и команды <kbd>⌘K</kbd></button>
    </div>
    ${section("Инструменты", [
      button("widgets.read", 'data-action="go-screen" data-screen="widgets"', "Мои страницы", "▣"),
      button("integrations", 'data-action="go-screen" data-screen="connectors"', "Календарь и почта", "⇄"),
      button("finance.read", 'data-action="go-screen" data-screen="finance"', "Финансы", "₽"),
      button("tasks", 'data-action="go-screen" data-screen="digest"', "Сводка дня", "☀"),
      button("chat", 'data-action="go-screen" data-screen="action-center"', "Центр действий", "◉"),
      button("chat", 'data-action="go-screen" data-screen="inbox"', "Входящие запросы", "✉"),
      button("chat", 'data-action="open-search"', "Поиск по всему", "⌕"),
      button("chat", 'data-action="new-shared-chat"', "Создать общий чат", "＋"),
      button("chat", 'data-action="go-screen" data-screen="design"', "Дизайн-система 2027", "◐"),
    ])}
    ${section("Пульт администратора", [
      adminButton("automation.manage", 'data-action="go-screen" data-screen="automations"', "Автоматизации и цели", "↻"),
      adminButton("plan.approve", 'data-action="go-screen" data-screen="plans"', "Планы и профили агентов", "◈"),
      adminButton("hooks.manage", 'data-action="go-screen" data-screen="governance"', "Безопасность и правила", "⚙"),
      adminButton("kanban.manage", 'data-action="go-screen" data-screen="workspace-ops"', "Workspace: Kanban, watch, QA", "▦"),
      adminButton("providers.read", 'data-action="go-screen" data-screen="providers"', "Модель Гриши и API-ключи", "✦"),
      adminButton("remote.control", 'data-action="go-screen" data-screen="environments"', "Окружения и MCP", "◌"),
      adminButton("chat", 'data-action="go-screen" data-screen="skills"', "Скиллы", "◇"),
      adminButton("chat", 'data-action="go-screen" data-screen="workflows"', "Workflows", "⇢"),
      adminButton("usage.read", 'data-action="go-screen" data-screen="traces"', "Рабочие чаты и трейсы", "⌁"),
      adminButton("jobs.read", 'data-action="go-screen" data-screen="jobs"', "Фоновые задачи", "⏱"),
      adminButton("approvals.read", 'data-action="go-screen" data-screen="approvals"', "Подтверждения", "✓"),
      adminButton("remote.control", 'data-action="go-screen" data-screen="members"', "Участники и права", "♙"),
      adminButton("assignments.read", 'data-action="go-screen" data-screen="assignments"', "Поручения сотрудникам", "↗"),
      adminButton("remote.control", 'data-action="go-screen" data-screen="devices"', "Устройства и pairing", "▯"),
      input.isOwner ? adminButton("chat", 'data-action="go-screen" data-screen="host"', "Доступ к машине / self-changes", "⌘") : "",
    ], "Для владельца и администратора: автоматизации, доступы, разработка и диагностика.")}
    ${section("Система", [
      `<button class="btn sec more-item" data-action="go-screen" data-screen="settings"><span class="ic" aria-hidden="true">☼</span><span>Настройки</span></button>`,
    ])}
    <div class="card"><small>Гриша-Секретарь: чат, голос, задачи, память, BYOK. Тот же агент, что в Telegram.</small></div>
  </div>`;
}
